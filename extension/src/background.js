importScripts('propel.js', 'myitp.js', 'so.js', 'vanta.js', 'drata.js', 'halo-setup.js', 'at-setup.js', 'cw-setup.js', 'lci.js', 'lci-migrate-bg.js', 'cpq-lib.js', 'cpq.js');

const API_BASE = 'https://api.scalepad.com';
const DIAGNOSTIC_ENDPOINT = 'https://scalepad-migration-support.tulsie.workers.dev/api/v1/diagnostic-reports';
const LMX_REQUEST_TIMEOUT_MS = 30000;
const LMX_RETRY_DELAYS_MS = [500, 1200];

async function configurePrimarySidePanel() {
  if (!chrome.sidePanel?.setPanelBehavior) return;
  try {
    await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });
  } catch (error) {
    console.warn('Could not make the ScalePad CS side panel the primary action:', error);
  }
}

configurePrimarySidePanel();
chrome.runtime.onInstalled.addListener(configurePrimarySidePanel);
chrome.runtime.onStartup.addListener(configurePrimarySidePanel);

function timeoutError(label, milliseconds) {
  return new Error(`${label} timed out after ${Math.round(milliseconds / 1000)} seconds.`);
}

function reportMigrationProgress(message) {
  // No live log listens any more (the old pop-up progress page is gone); keep retries visible in the worker console.
  console.debug(message);
}

// ---------- storage helpers ----------

async function submitDiagnosticReport(report) {
  const body = JSON.stringify(report || {});
  if (body.length > 880000) throw new Error('The diagnostic report is too large to send. Download it and send it manually.');
  const response = await fetch(DIAGNOSTIC_ENDPOINT, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body,
  });
  let data = null;
  try { data = await response.json(); } catch (_error) { /* handled below */ }
  if (!response.ok || !data?.ok) throw new Error(data?.error || 'The diagnostic report could not be sent.');
  return data;
}

async function getConfig() {
  const { apiKey, evaluateUserId } = await chrome.storage.local.get(['apiKey', 'evaluateUserId']);
  return {
    apiKey: apiKey || null,
    evaluateUserId: evaluateUserId || null,
    extensionVersion: chrome.runtime.getManifest().version,
  };
}

async function setApiKey(apiKey) {
  await chrome.storage.local.set({ apiKey });
}

async function setEvaluateUser(evaluateUserId) {
  await chrome.storage.local.set({ evaluateUserId });
}

function shouldRetryLmx(method, error) {
  // GET/PUT/PATCH/DELETE are idempotent, so a retry can't duplicate anything. POST never retries.
  if (method === 'POST') return false;
  const message = error?.message || String(error);
  return error?.retryable === true || /-> (429|500|502|503|504):/.test(message) || /timed out|network|fetch failed/i.test(message);
}

async function lmxFetchOnce(path, { method, body, key }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), LMX_REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(`${API_BASE}${path}`, {
      method,
      headers: {
        'x-api-key': key,
        ...(body && !(body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body instanceof FormData ? body : body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
    const text = await res.text();
    let data = null;
    if (text) {
      try { data = JSON.parse(text); } catch { data = text; }
    }
    if (!res.ok) {
      // ScalePad's API firewall answers with an HTML "403 Forbidden" page, not a JSON error.
      if (res.status === 403 && typeof data === 'string' && /^\s*</.test(data)) {
        const error = new Error(`LMX API ${method} ${path} -> 403: blocked by ScalePad's API firewall (some of the text looks like database code)`);
        error.firewall = true;
        throw error;
      }
      let detail = data?.errors?.[0]?.detail || data?.errors?.[0]?.title || res.statusText;
      const feature = String(detail).match(/Permissions missing: (Feature\w+)/);
      if (feature) detail += feature[1] === 'FeatureScorecardRoadmap'
        ? ' — this ScalePad client has no ScalePad CS or Lifecycle Manager licence, so ScalePad refuses roadmap items for it. Assign a licence in ScalePad, then retry.'
        : ' — the ScalePad licence on this client or account doesn’t include this feature.';
      const error = new Error(`LMX API ${method} ${path} -> ${res.status}: ${detail}`);
      error.retryable = [429, 500, 502, 503, 504].includes(res.status);
      throw error;
    }
    return data;
  } catch (err) {
    if (err.name === 'AbortError') throw timeoutError(`LMX API ${method} ${path}`, LMX_REQUEST_TIMEOUT_MS);
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

// Text left out because ScalePad's API firewall blocks it; drained into the run's notes.
const lmxFirewallNotes = [];
const FIREWALL_NOTE_TEXT = '[Left out: ScalePad’s API firewall blocks this text. See the source for it.]';
const FIREWALL_FIELD_LABELS = { name: 'name', executive_summary_json: 'summary', business_value_json: 'business value', recurring_line_items: 'recurring costs', budget_line_items: 'one-time costs', description: 'description', comment: 'comment' };

/** True when the firewall blocks this body. The probe is an initiative create with no client, so ScalePad never stores it. */
async function lmxFirewallBlocks(body, key) {
  const { client_key, client_id, ...probe } = body;
  try { await lmxFetchOnce('/lifecycle-manager/v1/initiatives', { method: 'POST', body: probe, key }); return false; }
  catch (error) { return !!error.firewall; }
}

/** The text pieces in a value: string lines, and the text nodes of rich-text (ProseMirror) JSON strings. */
function firewallUnits(value, path = []) {
  if (typeof value === 'string') {
    if (/^\s*\{/.test(value)) {
      try {
        const doc = JSON.parse(value);
        if (doc && doc.type === 'doc') {
          const out = [];
          const walk = (node, p) => { if (node?.type === 'text' && typeof node.text === 'string') out.push({ path, doc: p }); (node?.content || []).forEach((n, i) => walk(n, [...p, 'content', i])); };
          walk(doc, []);
          return out;
        }
      } catch { /* plain text */ }
    }
    return value.split('\n').map((_, line) => ({ path, line }));
  }
  if (Array.isArray(value)) return value.flatMap((v, i) => firewallUnits(v, [...path, i]));
  if (value && typeof value === 'object') return Object.entries(value).flatMap(([k, v]) => firewallUnits(v, [...path, k]));
  return [];
}

const getAt = (obj, path) => path.reduce((o, k) => (o == null ? o : o[k]), obj);
function setAt(obj, path, v) { if (!path.length) return v; const copy = Array.isArray(obj) ? [...obj] : { ...obj }; copy[path[0]] = setAt(obj[path[0]], path.slice(1), v); return copy; }

/** Apply one unit's text (or a replacement) inside a field value. */
function withUnit(value, unit, fn) {
  const leaf = getAt(value, unit.path);
  if (unit.doc) {
    const doc = JSON.parse(leaf); const node = getAt(doc, unit.doc);
    node.text = fn(node.text);
    return setAt(value, unit.path, JSON.stringify(doc));
  }
  const lines = leaf.split('\n'); lines[unit.line] = fn(lines[unit.line]);
  return setAt(value, unit.path, lines.join('\n'));
}

/** Only this unit's text kept: every other string in the field emptied, so the probe tests it alone. */
function isolateUnit(value, unit) {
  const units = firewallUnits(value);
  let out = value;
  for (const u of units) if (u !== unit && !(String(u.path) === String(unit.path) && u.line === unit.line && String(u.doc) === String(unit.doc))) out = withUnit(out, u, () => '');
  return out;
}

/** Leave out the text the firewall blocks. Returns the cleaned body, or null when nothing could be isolated. */
async function lmxFirewallRepair(body, key) {
  let cleaned = body; const notes = [];
  for (const field of Object.keys(body)) {
    if (field === 'client_key' || field === 'client_id' || body[field] == null) continue;
    if (!(await lmxFirewallBlocks({ [field]: body[field] }, key))) continue;
    let value = body[field]; let left = 0;
    for (const unit of firewallUnits(value)) {
      if (!(await lmxFirewallBlocks({ [field]: isolateUnit(body[field], unit) }, key))) continue;
      // A required short field (the name) keeps its words, minus the punctuation that looks like code.
      value = withUnit(value, unit, (t) => (field === 'name' ? String(t).replace(/['";()]|--/g, ' ').replace(/\s+/g, ' ').trim() : FIREWALL_NOTE_TEXT));
      left++;
    }
    if (left) { cleaned = { ...cleaned, [field]: value }; notes.push(left + ' piece' + (left === 1 ? '' : 's') + ' of text in the ' + (FIREWALL_FIELD_LABELS[field] || field.replace(/_/g, ' '))); }
  }
  if (!notes.length) return null;
  const label = body.name ? '"' + String(body.name).slice(0, 80) + '": ' : '';
  lmxFirewallNotes.push(label + 'ScalePad’s API firewall blocked ' + notes.join(' and ') + ' (it looks like database code), so ' + (notes.length > 1 || /pieces/.test(notes[0]) ? 'they were' : 'it was') + ' left out. The full text stays in the source.');
  return cleaned;
}

async function lmxFetch(path, { method = 'GET', body, apiKey } = {}) {
  const key = apiKey || (await getConfig()).apiKey;
  if (!key) throw new Error('No LMX API key configured yet.');
  let attempt = 0;
  let repaired = false;
  while (true) {
    try {
      return await lmxFetchOnce(path, { method, body, key });
    } catch (error) {
      if (error.firewall && !repaired && ['POST', 'PUT', 'PATCH'].includes(method) && body && typeof body === 'object' && !(body instanceof FormData)) {
        repaired = true;
        const cleaned = await lmxFirewallRepair(body, key).catch(() => null);
        if (cleaned) { body = cleaned; continue; }
      }
      if (!shouldRetryLmx(method, error) || attempt >= LMX_RETRY_DELAYS_MS.length) throw error;
      const delay = LMX_RETRY_DELAYS_MS[attempt++];
      reportMigrationProgress(`LMX ${method} ${path} failed; retrying in ${delay}ms (${attempt}/${LMX_RETRY_DELAYS_MS.length})…`);
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
}

const lmx = {
  lookupClients: (search) => lmxFetch(`/lifecycle-manager/v1/clients/lookup?search=${encodeURIComponent(search)}`),
  lookupClientsPage: ({ pageSize = 50, cursor } = {}) => lmxFetch(`/lifecycle-manager/v1/clients/lookup?page_size=${pageSize}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`),
  listUsers: () => lmxFetch('/lifecycle-manager/v1/users'),
  listTemplates: () => lmxFetch('/lifecycle-manager/v1/assessment-templates'),
  getTemplate: (id) => lmxFetch(`/cs/v1/assessment-templates/${id}`),
  createTemplate: (body) => lmxFetch('/lifecycle-manager/v1/assessment-templates', { method: 'POST', body }),
  setQuestionPublicComment: (id, questionId, text) =>
    lmxFetch(`/lifecycle-manager/v1/assessments/${id}/questions/${questionId}/comment/public`, {
      method: 'PUT', body: { comment_plain_text: text },
    }),
  // Initiative endpoints are documented under /cs/v1 (verified for templates; initiatives verified in the live test).
  createInitiative: (body) => lmxFetch('/cs/v1/initiatives', { method: 'POST', body }),
  applyInitiativeTemplate: (id, templateId) => lmxFetch(`/cs/v1/initiatives/${id}/template/${templateId}/apply`, { method: 'POST' }),
  setInitiativeBudget: (id, items) => lmxFetch(`/cs/v1/initiatives/${id}/budget`, { method: 'PUT', body: { budget_line_items: items } }),
  setInitiativeRecurring: (id, items) => lmxFetch(`/cs/v1/initiatives/${id}/recurring`, { method: 'PUT', body: { recurring_line_items: items } }),
  setInitiativeSchedule: (id, body) => lmxFetch(`/cs/v1/initiatives/${id}/schedule`, { method: 'PUT', body: clampSchedule(body).body }),
  setInitiativeStatus: (id, status) => lmxFetch(`/cs/v1/initiatives/${id}/status`, { method: 'PUT', body: { status } }),
  setInitiativeAssignedUser: (id, userId) => lmxFetch(`/cs/v1/initiatives/${id}/assigned-user`, { method: 'PUT', body: { assigned_user_id: userId } }),
  setInitiativePriority: (id, priority) => lmxFetch(`/cs/v1/initiatives/${id}/priority`, { method: 'PUT', body: { priority } }),
  linkQuestionInitiative: (assessmentId, questionId, initiativeId) =>
    lmxFetch(`/cs/v1/assessments/${assessmentId}/questions/${questionId}/initiative`, { method: 'POST', body: { initiative_id: initiativeId } }),
  listInitiativeTemplatesPage: (cursor) => lmxFetch(`/lifecycle-manager/v1/initiative-templates?page_size=100${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`),
  createInitiativeTemplate: (body) => lmxFetch('/lifecycle-manager/v1/initiative-templates', { method: 'POST', body }),
  listInitiativeTags: () => lmxFetch('/app/v1/tags?filter%5Bdomain%5D=eq%3AInitiative'),
  createTag: (body) => lmxFetch('/app/v1/tags', { method: 'POST', body }),
  updateTemplate: (id, body) => lmxFetch(`/cs/v1/assessment-templates/${id}`, { method: 'PUT', body }),
  // The criterion labels are a closed vocabulary per label type, not free text.
  listCriterionLabels: () => lmxFetch('/cs/v1/assessments/criteria/labels'),
  listAssessments: (pageSize = 50) => lmxFetch(`/lifecycle-manager/v1/assessments?page_size=${pageSize}`),
  createAssessment: (body) => lmxFetch('/lifecycle-manager/v1/assessments', { method: 'POST', body }),
  getAssessment: (id) => lmxFetch(`/lifecycle-manager/v1/assessments/${id}`),
  evaluate: (id, body) => lmxFetch(`/lifecycle-manager/v1/assessments/${id}/evaluate`, { method: 'PUT', body }),
  setQuestionInternalComment: (id, questionId, text) =>
    lmxFetch(`/lifecycle-manager/v1/assessments/${id}/questions/${questionId}/comment/internal`, {
      method: 'PUT', body: { comment_plain_text: text },
    }),
  setAssessmentInternalComment: (id, text) =>
    lmxFetch(`/lifecycle-manager/v1/assessments/${id}/internal-comment`, {
      method: 'PUT', body: { internal_comment: text },
    }),
  setCompletionStatus: (id, isCompleted) =>
    lmxFetch(`/lifecycle-manager/v1/assessments/${id}/completion-status`, {
      method: 'PUT', body: { is_completed: isCompleted },
    }),

  createInitiative: (body) => lmxFetch('/lifecycle-manager/v1/initiatives', { method: 'POST', body }),
  updateInitiativeSchedule: (id, body) => lmxFetch(`/lifecycle-manager/v1/initiatives/${id}/schedule`, { method: 'PUT', body }),
  updateInitiativeStatus: (id, body) => lmxFetch(`/lifecycle-manager/v1/initiatives/${id}/status`, { method: 'PUT', body }),
  updateInitiativeBudget: (id, body) => lmxFetch(`/lifecycle-manager/v1/initiatives/${id}/budget`, { method: 'PUT', body }),
};

async function allLmxClients() {
  const clients = new Map();
  let cursor = null;
  for (let page = 0; page < 100; page++) {
    const result = await lmx.lookupClientsPage({ pageSize: 50, cursor });
    for (const client of result.data || []) clients.set(client.id || client.label, client);
    if (!result.next_cursor) break;
    cursor = result.next_cursor;
  }
  return Array.from(clients.values());
}

async function recentEvaluators() {
  const list = await lmx.listUsers();
  return (list.data || []).filter((user) => user.status !== 'Disabled');
}

// ---------- side panel prototype state ----------

const SIDE_PANEL_STATE_KEY = 'sidePanelStateByTab';
const sidePanelStore = () => chrome.storage.session || chrome.storage.local;

function sidePanelTabId(value) {
  const parsed = Number(value);
  return Number.isInteger(parsed) ? parsed : null;
}

function newSidePanelState(tabId) {
  return {
    workspaceId: 'tab-' + tabId,
    context: null,
    events: [],
    notes: [],
    followUp: false,
  };
}

async function readSidePanelStates() {
  const stored = await sidePanelStore().get(SIDE_PANEL_STATE_KEY);
  return stored[SIDE_PANEL_STATE_KEY] || {};
}

async function getSidePanelState(tabId) {
  const normalizedTabId = sidePanelTabId(tabId);
  if (normalizedTabId === null) return newSidePanelState('unavailable');
  const states = await readSidePanelStates();
  if (!states[normalizedTabId]) {
    states[normalizedTabId] = newSidePanelState(normalizedTabId);
    await sidePanelStore().set({ [SIDE_PANEL_STATE_KEY]: states });
  }
  return states[normalizedTabId];
}

async function saveSidePanelState(tabId, nextState) {
  const normalizedTabId = sidePanelTabId(tabId);
  if (normalizedTabId === null) return nextState;
  const states = await readSidePanelStates();
  states[normalizedTabId] = nextState;
  await sidePanelStore().set({ [SIDE_PANEL_STATE_KEY]: states });
  return nextState;
}

async function emitSidePanelState(tabId) {
  const data = await getSidePanelState(tabId);
  chrome.runtime.sendMessage({ type: 'SIDE_PANEL_CONTEXT_UPDATED', tabId: sidePanelTabId(tabId), data }).catch(() => {});
  return data;
}

// Only what the panel actually shows: the page title and host in the context bar. Earlier
// versions also took the user's text selection, the first 420 characters of the page body and
// its headings; nothing ever read them, so they are no longer captured.
function pageContextFromDocument() {
  const clean = (value) => String(value || '').replace(/\s+/g, ' ').trim();
  return {
    reason: 'script-request',
    url: window.location.href,
    title: clean(document.title) || window.location.hostname,
    host: window.location.hostname,
    capturedAt: new Date().toISOString(),
  };
}

async function requestSidePanelPageContext(tabId) {
  const normalizedTabId = sidePanelTabId(tabId);
  if (normalizedTabId === null) return null;
  const contentResponse = await new Promise((resolve) => {
    chrome.tabs.sendMessage(normalizedTabId, { type: 'SIDE_PANEL_GET_CONTEXT' }, (response) => {
      if (chrome.runtime.lastError) {
        resolve(null);
        return;
      }
      resolve(response || null);
    });
  });
  if (contentResponse?.ok && contentResponse.context) {
    return contentResponse.context;
  }
  try {
    await chrome.scripting.executeScript({
      target: { tabId: normalizedTabId },
      files: ['src/sidepanel-context.js'],
    });
    const injectedResponse = await new Promise((resolve) => {
      chrome.tabs.sendMessage(normalizedTabId, { type: 'SIDE_PANEL_GET_CONTEXT' }, (response) => {
        if (chrome.runtime.lastError) {
          resolve(null);
          return;
        }
        resolve(response || null);
      });
    });
    if (injectedResponse?.ok && injectedResponse.context) return injectedResponse.context;
  } catch (_error) {
    // The current tab may be a restricted page or a domain without access.
  }
  try {
    const result = await chrome.scripting.executeScript({
      target: { tabId: normalizedTabId },
      func: pageContextFromDocument,
    });
    return result?.[0]?.result || null;
  } catch (_error) {
    return null;
  }
}

async function updateSidePanelPageContext(tabId, context) {
  const normalizedTabId = sidePanelTabId(tabId);
  if (normalizedTabId === null || !context) return getSidePanelState(tabId);
  const current = await getSidePanelState(normalizedTabId);
  const previousUrl = current.context?.url;
  const next = {
    ...current,
    context,
  };
  if (previousUrl && previousUrl !== context.url) {
    next.events = [
      ...(current.events || []),
      {
        label: 'Page changed',
        detail: context.title || context.host || context.url,
        icon: '→',
        createdAt: new Date().toISOString(),
      },
    ].slice(-30);
  }
  const saved = await saveSidePanelState(normalizedTabId, next);
  chrome.runtime.sendMessage({ type: 'SIDE_PANEL_CONTEXT_UPDATED', tabId: normalizedTabId, data: saved }).catch(() => {});
  return saved;
}

async function resolveSidePanelTabId(candidate) {
  const normalized = sidePanelTabId(candidate);
  if (normalized !== null) return normalized;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return sidePanelTabId(tab?.id);
}

async function clearSidePanelPageContext(tabId) {
  const normalizedTabId = sidePanelTabId(tabId);
  if (normalizedTabId === null) return null;
  const current = await getSidePanelState(normalizedTabId);
  const next = { ...current, context: null };
  const saved = await saveSidePanelState(normalizedTabId, next);
  chrome.runtime.sendMessage({ type: 'SIDE_PANEL_NAVIGATION', tabId: normalizedTabId, data: saved }).catch(() => {});
  return saved;
}

chrome.tabs.onActivated.addListener(async ({ tabId }) => {
  const data = await getSidePanelState(tabId);
  chrome.runtime.sendMessage({ type: 'SIDE_PANEL_ACTIVE_TAB_CHANGED', tabId, data }).catch(() => {});
});

chrome.tabs.onUpdated.addListener(async (tabId, changeInfo) => {
  if (changeInfo.status === 'loading') {
    await clearSidePanelPageContext(tabId);
    return;
  }
  if (changeInfo.status === 'complete') {
    chrome.runtime.sendMessage({ type: 'SIDE_PANEL_NAVIGATION', tabId }).catch(() => {});
  }
});

if (chrome.webNavigation?.onHistoryStateUpdated) {
  chrome.webNavigation.onHistoryStateUpdated.addListener((details) => {
    if (details.frameId !== 0) return;
    chrome.runtime.sendMessage({ type: 'SIDE_PANEL_NAVIGATION', tabId: details.tabId }).catch(() => {});
  });
}

chrome.tabs.onRemoved.addListener(async (tabId) => {
  const states = await readSidePanelStates();
  if (!states[tabId]) return;
  delete states[tabId];
  await sidePanelStore().set({ [SIDE_PANEL_STATE_KEY]: states });
});

// ---------- initiative tags ----------

const INITIATIVE_TAG_COLORS = ['Info400', 'Primary400', 'Positive400', 'Caution200', 'Secondary200', 'Positive700', 'Primary800', 'Excellent300'];

/** Resolve tag names to Initiative-domain tag ids, creating any that are missing. */
async function ensureInitiativeTags(names) {
  const wanted = [...new Set((names || []).map((n) => String(n).trim().slice(0, 100)).filter(Boolean))];
  if (!wanted.length) return [];
  const existing = (await lmx.listInitiativeTags())?.data || [];
  const byName = new Map(existing.map((t) => [t.name.trim().toLowerCase(), t.tag_id]));
  const ids = [];
  for (const name of wanted) {
    let id = byName.get(name.toLowerCase());
    if (!id) {
      const color = name.startsWith('Priority: ') ? 'Caution200' : INITIATIVE_TAG_COLORS[byName.size % INITIATIVE_TAG_COLORS.length];
      // Same-name tags in other domains get the Initiative domain added rather than duplicated.
      const created = await lmx.createTag({ tag: { name, color, domain: 'Initiative' } });
      id = created.tag_id;
      byName.set(name.toLowerCase(), id);
    }
    ids.push(id);
  }
  return ids;
}

// ---------- Schedule window ----------
// ScalePad CS returns HTTP 500 for schedules more than ~12 months in the past (confirmed by probing:
// the quarter containing "today minus 12 months" is the earliest accepted). Clamp instead of failing.

function earliestQuarter(now = new Date()) {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 12, 1));
  return { year: d.getUTCFullYear(), quarter: Math.floor(d.getUTCMonth() / 3) + 1 };
}
const quarterIndex = (q) => q.year * 4 + (q.quarter - 1);

/** Returns { body, clamped } with any too-early schedule moved to the earliest accepted quarter. */
function clampSchedule(body) {
  if (!body) return { body, clamped: false };
  const min = earliestQuarter();
  if (body.fiscal_quarter && quarterIndex(body.fiscal_quarter) < quarterIndex(min)) return { body: { fiscal_quarter: min }, clamped: true };
  if (body.target_start_date) {
    const minStart = new Date(Date.UTC(min.year, (min.quarter - 1) * 3, 1)).toISOString().slice(0, 10);
    const start = String(body.target_start_date).slice(0, 10);
    const end = String(body.target_end_date || '').slice(0, 10);
    if (end && end < minStart) return { body: { fiscal_quarter: min }, clamped: true };
    if (start < minStart) return { body: { ...body, target_start_date: minStart }, clamped: true };
  }
  return { body, clamped: false };
}

/** Collapse "Label: LMX API PUT ... -> 403: detail" warnings into one line per failure reason. */
function collapseWarnings(warnings) {
  const groups = new Map();
  const other = [];
  for (const w of warnings) {
    const m = String(w).match(/^(.+?): LMX API \S+ \S+ -> (\d{3}):?\s*(.*)$/);
    if (!m) { other.push(w); continue; }
    const key = m[2] + '|' + m[3].slice(0, 120);
    if (!groups.has(key)) groups.set(key, { code: m[2], detail: m[3], labels: [] });
    groups.get(key).labels.push(m[1].toLowerCase());
  }
  const lines = [...groups.values()].map((g) => 'Could not set ' + [...new Set(g.labels)].join(', ') + ' (HTTP ' + g.code + (g.detail ? ': ' + g.detail.slice(0, 140) : '') + ')');
  return [...lines, ...other];
}

// ---------- Propel client data migration (one audit / one project per call) ----------

const PROPEL_LEDGER_KEY = 'propelMigrationLedger';

async function propelLedger() {
  const { [PROPEL_LEDGER_KEY]: ledger } = await chrome.storage.local.get(PROPEL_LEDGER_KEY);
  return ledger || { audits: {}, projects: {} };
}
async function recordPropelLedger(kind, propelId, scalepadId, extra = {}) {
  const ledger = await propelLedger();
  ledger[kind][propelId] = { ...(ledger[kind][propelId] || {}), id: scalepadId, at: new Date().toISOString(), ...extra };
  await chrome.storage.local.set({ [PROPEL_LEDGER_KEY]: ledger });
}

/** Run a step; collect a warning instead of failing the whole item. */
async function attempt(warnings, label, fn) {
  try {
    const result = await fn();
    return result == null ? true : result; // many ScalePad writes return 204/empty bodies; null means failure
  } catch (error) {
    warnings.push(label + ': ' + error.message);
    return null;
  }
}

// ---------- Assessment template response types ----------
// PUT /cs/v1/assessment-templates/{id} is an id-keyed upsert, not a rewrite: a category,
// question or criterion sent with its existing id is updated in place, and one sent with a
// null id is added. Every answer ever given points back at its template criterion id, so the
// payload is built by round-tripping what GET returned rather than regenerating it — that is
// what keeps remediation tips, scoring instructions, default comments, scope and custom
// wording intact, and what keeps historical answers attached to their criteria.

/** Echo a criterion back unchanged. Null comment fields are omitted, which the API preserves. */
function echoCriterion(criterion) {
  const out = {
    assessment_template_criterion_id: criterion.assessment_template_criterion_id,
    label_enum: criterion.label_enum,
    description: criterion.description,
  };
  if (criterion.default_public_comment != null) out.default_public_comment = criterion.default_public_comment;
  if (criterion.default_internal_comment != null) out.default_internal_comment = criterion.default_internal_comment;
  if (criterion.follow_up_template != null) out.follow_up_template = criterion.follow_up_template;
  return out;
}

/**
 * Build the update payload that adds one response type to every question that lacks it.
 * Returns { payload, stats } and touches nothing.
 */
function planTemplateResponse(template, options) {
  const { labelEnum, description, defaultPublicComment, defaultInternalComment, labelTypeEnum } = options;
  if (!labelEnum) throw new Error('A response label is required.');
  const stats = { categories: 0, questions: 0, added: 0, addedAlongside: 0, alreadyPresent: 0, labelTypes: [] };
  // A question may hold the same label more than once (e.g. two Acceptable Risk options with
  // different wording), so only an identical label + description counts as already present.
  // That keeps re-runs from stacking copies while still allowing a deliberate extra option.
  const sameText = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();
  const newDescription = description || labelEnum;
  const labelTypes = new Set();
  const categories = (template.categories || []).map((category) => {
    stats.categories++;
    return {
      assessment_template_category_id: category.assessment_template_category_id,
      title: category.title,
      description: category.description ?? null,
      is_question_weight_evenly_distributed: !!category.is_question_weight_evenly_distributed,
      weight_in_percentage: category.weight_in_percentage ?? null,
      scope: category.scope ?? null,
      questions: (category.questions || []).map((question) => {
        stats.questions++;
        if (question.criterion_label_type_enum) labelTypes.add(question.criterion_label_type_enum);
        const criteria = (question.criteria || []).map(echoCriterion);
        if (criteria.some((c) => c.label_enum === labelEnum && sameText(c.description, newDescription))) {
          stats.alreadyPresent++;
        } else {
          if (criteria.some((c) => c.label_enum === labelEnum)) stats.addedAlongside++;
          const added = { assessment_template_criterion_id: null, label_enum: labelEnum, description: newDescription };
          if (defaultPublicComment) added.default_public_comment = defaultPublicComment;
          if (defaultInternalComment) added.default_internal_comment = defaultInternalComment;
          criteria.push(added);
          stats.added++;
        }
        return {
          assessment_template_question_id: question.assessment_template_question_id,
          title: question.title,
          description: question.description,
          remediation_tips: question.remediation_tips ?? null,
          criterion_label_type_enum: labelTypeEnum || question.criterion_label_type_enum || null,
          criteria,
          scoring_instructions: question.scoring_instructions ?? null,
          weight_in_percentage: question.weight_in_percentage ?? null,
          // GET returns whole tag objects; PUT takes ids. The one shape change in the round trip.
          tag_ids: (question.tags || []).map((tag) => tag.tag_id).filter(Boolean),
          scope: question.scope ?? null,
        };
      }),
    };
  });
  stats.labelTypes = [...labelTypes];
  return {
    stats,
    payload: {
      assessment_template: {
        title: template.title,
        description: template.description,
        is_category_weight_evenly_distributed: !!template.is_category_weight_evenly_distributed,
        categories,
      },
    },
  };
}

/** Preview (apply false) or carry out (apply true) adding a response type to a template. */
/** The labels a question's label type allows, and which of them the template already uses. */
function templateLabelOptions(template, labelTypes) {
  const used = new Set();
  const inUse = new Set();
  for (const category of template.categories || []) {
    for (const question of category.questions || []) {
      if (question.criterion_label_type_enum) inUse.add(question.criterion_label_type_enum);
      for (const criterion of question.criteria || []) used.add(criterion.label_enum);
    }
  }
  const options = [];
  for (const type of labelTypes || []) {
    if (inUse.size && !inUse.has(type.type_key)) continue;
    for (const label of type.assessment_criterion_labels || []) {
      options.push({
        labelEnum: label.label_key,
        display: label.label || label.label_key,
        labelType: type.type_key,
        order: label.order ?? 0,
        alreadyUsed: used.has(label.label_key),
      });
    }
  }
  options.sort((a, b) => a.order - b.order);
  return { options, labelTypes: [...inUse] };
}

async function addTemplateResponse({ templateId, apply = false, ...options }) {
  const template = (await lmx.getTemplate(templateId))?.assessment_template;
  if (!template) throw new Error('That assessment template could not be read.');
  const labelTypes = (await lmx.listCriterionLabels().catch(() => null))?.data || [];
  const choices = templateLabelOptions(template, labelTypes);
  const { payload, stats } = planTemplateResponse(template, options);
  if (!apply) return { stats, template, choices };
  if (!stats.added) return { stats, applied: false, choices };
  // ScalePad answers an unrecognised label with a 500, so check before writing rather than
  // handing the user a server error with nothing to act on.
  const allowed = choices.options.map((o) => o.labelEnum);
  if (allowed.length && !allowed.includes(options.labelEnum)) {
    throw new Error('ScalePad does not have a response called "' + options.labelEnum + '". '
      + 'This template uses the ' + (choices.labelTypes.join(', ') || 'default') + ' label set, which allows: ' + allowed.join(', ') + '.');
  }
  await lmx.updateTemplate(templateId, payload);
  return { stats, applied: true, choices };
}

// ---------- Cross-profile adoption ----------
// The ledger lives in chrome.storage.local, so a run started on another machine, in another
// Chrome profile, or after a reinstall begins with no memory of what was already migrated and
// would create a second copy of everything. Before creating anything we look for a copy an
// earlier run left behind: assessments carry a migration ref in their internal comment, and
// initiatives are matched by name within the same client. Anything adopted is written back to
// the local ledger, so this costs at most one scan per client per run.

const MIGRATION_REF_LABEL = 'Migration ref: ';
const ASSESSMENT_SUMMARY_MAX = 1000;
const ADOPTION_TTL_MS = 15 * 60 * 1000;
const ADOPTION_SCAN_CAP = 200;
const adoptionCache = new Map();

function migrationRef(kind, sourceId) {
  return MIGRATION_REF_LABEL + kind + ':' + sourceId;
}

/** Append the ref to an assessment summary, keeping the whole thing inside ScalePad's limit. */
function withMigrationRef(summary, ref) {
  const tail = '\n\n' + ref;
  const room = ASSESSMENT_SUMMARY_MAX - tail.length;
  const head = String(summary || '');
  return (head.length > room ? head.slice(0, room - 1).trimEnd() + '\u2026' : head) + tail;
}

/** Everything an earlier run already migrated for one client, by ref (assessments) and name (initiatives). */
async function clientMigratedIndex(clientId) {
  const cached = adoptionCache.get(clientId);
  if (cached && Date.now() - cached.at < ADOPTION_TTL_MS) return cached.index;
  const index = { assessments: new Map(), initiatives: new Map() };
  try {
    const ids = (await listClientRecords('assessments', clientId)).slice(0, ADOPTION_SCAN_CAP);
    for (const id of ids) {
      const comment = (await lmx.getAssessment(id).catch(() => null))?.assessment?.internal_comment || '';
      const found = comment.match(/Migration ref: (\S+)/);
      if (found && !index.assessments.has(found[1])) index.assessments.set(found[1], id);
    }
  } catch (_error) { /* best effort: a failed scan just means nothing is adopted */ }
  try {
    for (const initiative of await lmClientInitiatives(clientId)) {
      const key = self.Propel.normName(initiative.name || '');
      if (key && !index.initiatives.has(key)) index.initiatives.set(key, initiative.id);
    }
  } catch (_error) { /* ditto */ }
  adoptionCache.set(clientId, { at: Date.now(), index });
  return index;
}

function forgetAdoptionCache() {
  adoptionCache.clear();
}

/**
 * What a run would do for one client, writing nothing. Each item is classified against the
 * same two sources of truth the real run uses: the local ledger first, then the live scan
 * that catches work done from another machine.
 */
async function preflightClient({ client, projects = [], audits = [] }) {
  const ledger = await propelLedger();
  const index = await clientMigratedIndex(client.id);
  const classify = {
    project: (item) => {
      const known = ledger.projects[item.id];
      if (known) return known.needsRepair ? 'update' : 'skip';
      const key = self.Propel.normName(item.name || '');
      return key && index.initiatives.has(key) ? 'adopt' : 'create';
    },
    audit: (item) => {
      const known = ledger.audits[item.id];
      if (known) return known.needsRepair || known.incomplete ? 'update' : 'skip';
      return index.assessments.has(migrationRef('audit', item.id)) ? 'adopt' : 'create';
    },
  };
  return {
    projects: projects.map((item) => ({ id: item.id, name: item.name, action: classify.project(item) })),
    audits: audits.map((item) => ({ id: item.id, name: item.name, action: classify.audit(item) })),
  };
}

async function migratePropelAudit({ audit, answers, client, templateId, evaluatorId }) {
  const ledger = await propelLedger();
  const warnings = [];
  let assessmentId = ledger.audits[audit.id]?.id || null;
  let instance = null;
  let repaired = false;
  const notes = [];
  if (assessmentId) {
    const entry = ledger.audits[audit.id];
    try {
      instance = (await lmx.getAssessment(assessmentId))?.assessment || null;
    } catch (_error) {
      instance = null; // deleted in ScalePad since the last run
    }
    if (!instance || instance.assessment_template_is_deleted) {
      // Gone, or its template was deleted (ScalePad then refuses answers): start a fresh assessment.
      if (instance) notes.push('Its template was deleted, so a new assessment was created. Remove the old one (' + assessmentId + ') with Client Clean Up if it is no longer needed');
      delete ledger.audits[audit.id];
      await chrome.storage.local.set({ [PROPEL_LEDGER_KEY]: ledger });
      assessmentId = null;
      instance = null;
    } else if (!entry.needsRepair && !entry.incomplete) {
      return { skipped: true, assessmentId, links: [], warnings: [] };
    } else {
      repaired = true;
      // Completed assessments are locked: reopen, fix, then complete again.
      if (instance.status === 'Completed') await attempt(warnings, 'Reopen', () => lmx.setCompletionStatus(assessmentId, false));
    }
  }
  const ref = migrationRef('audit', audit.id);
  if (!assessmentId) {
    // No local ledger entry: an earlier run on another machine may still have migrated this audit.
    const adoptedId = (await clientMigratedIndex(client.id)).assessments.get(ref);
    const adopted = adoptedId ? (await lmx.getAssessment(adoptedId).catch(() => null))?.assessment : null;
    if (adopted && !adopted.assessment_template_is_deleted) {
      assessmentId = adoptedId;
      instance = adopted;
      repaired = true;
      notes.push('An earlier run (on another browser or machine) already created this assessment, so it was updated instead of duplicated');
      await recordPropelLedger('audits', audit.id, assessmentId);
      if (adopted.status === 'Completed') await attempt(warnings, 'Reopen', () => lmx.setCompletionStatus(assessmentId, false));
    }
  }
  if (!assessmentId) {
    const created = await lmx.createAssessment(self.Propel.assessmentCreatePayload(audit, { clientId: client.id, clientName: client.name, templateId, evaluatorId }));
    assessmentId = created.id;
    await recordPropelLedger('audits', audit.id, assessmentId); // record first so a retry never duplicates
    instance = (await lmx.getAssessment(assessmentId))?.assessment || {};
  }
  const plan = self.Propel.planAssessment(audit, answers, instance);
  for (let i = 0; i < plan.evaluations.length; i += 25) {
    await attempt(warnings, 'Answers ' + (i + 1) + '–' + Math.min(i + 25, plan.evaluations.length), () =>
      lmx.evaluate(assessmentId, { question_evaluations: plan.evaluations.slice(i, i + 25) }));
  }
  for (const c of plan.comments) {
    await attempt(warnings, c.kind + ' comment', () => (c.kind === 'public'
      ? lmx.setQuestionPublicComment(assessmentId, c.questionId, c.text)
      : lmx.setQuestionInternalComment(assessmentId, c.questionId, c.text)));
  }
  // The ref is what lets a run from another profile find this assessment instead of duplicating it.
  await attempt(warnings, 'Assessment summary', () => lmx.setAssessmentInternalComment(assessmentId, withMigrationRef(plan.summary, ref)));
  // In-progress Propel audits stay open in ScalePad so they can be finished there (or re-synced later).
  if (!audit.incomplete) await attempt(warnings, 'Mark complete', () => lmx.setCompletionStatus(assessmentId, true));
  else notes.push('Still in progress in ' + (String(audit.id).startsWith('mitp-') ? 'MyITProcess' : 'Propel') + ', so the assessment was left open');
  await recordPropelLedger('audits', audit.id, assessmentId, { needsRepair: warnings.length > 0, incomplete: !!audit.incomplete });
  return { assessmentId, repaired, links: plan.links, stats: plan.stats, unmatched: plan.unmatched.length, warnings: [...collapseWarnings(warnings), ...notes] };
}

/** Set the schedule, falling back to the start quarter if ScalePad rejects the date range. */
async function setPropelSchedule(initiativeId, schedule, warnings, notes) {
  if (!schedule) return;
  if (clampSchedule(schedule.primary).clamped && notes) {
    const q = earliestQuarter();
    notes.push({ kind: 'schedule', detail: 'Planned date is earlier than ScalePad CS allows; scheduled for Q' + q.quarter + ' ' + q.year + ' instead' });
  }
  try {
    await lmx.setInitiativeSchedule(initiativeId, schedule.primary);
  } catch (error) {
    if (!schedule.fallback) { warnings.push('Schedule: ' + error.message); return; }
    await attempt(warnings, 'Schedule (quarter fallback)', () => lmx.setInitiativeSchedule(initiativeId, schedule.fallback));
  }
}

/** The idempotent setters: safe to re-run on an existing initiative (used for repair on retry). */
async function applyPropelProjectDetails(initiativeId, plan, warnings) {
  await attempt(warnings, 'One-time budget', () => lmx.setInitiativeBudget(initiativeId, plan.budgetLineItems));
  await attempt(warnings, 'Recurring costs', () => lmx.setInitiativeRecurring(initiativeId, plan.recurringLineItems));
  await setPropelSchedule(initiativeId, plan.schedule, warnings, plan.notes);
  if (plan.priority) await attempt(warnings, 'Priority', () => lmx.setInitiativePriority(initiativeId, plan.priority));
  if (plan.status) await attempt(warnings, 'Status', () => lmx.setInitiativeStatus(initiativeId, plan.status));
  if (plan.assignedUserId) await attempt(warnings, 'Owner', () => lmx.setInitiativeAssignedUser(initiativeId, plan.assignedUserId));
}

async function migratePropelProject({ project, client, templateIdByName, rich, assignedUserId }) {
  const ledger = await propelLedger();
  const warnings = [];
  const plan = self.Propel.planInitiative(project, {
    clientId: client.id, clientName: client.name, rich,
    templateIdByName: new Map(templateIdByName || []),
  });
  plan.assignedUserId = assignedUserId || null;
  let existing = ledger.projects[project.id];
  if (existing) {
    // Check it still exists before touching it: a deleted initiative answers every update with 403.
    const alive = await lmxFetch('/cs/v1/initiatives/' + existing.id).then(() => true).catch((e) => !/-> (404|403)/.test(e.message));
    if (!alive) {
      delete ledger.projects[project.id];
      await chrome.storage.local.set({ [PROPEL_LEDGER_KEY]: ledger });
      plan.notes.push({ kind: 'recreated', detail: 'The earlier copy was deleted in ScalePad CS, so it was created again' });
      existing = null;
    }
  }
  if (!existing) {
    // Same story as assessments: without a ledger entry, look for a copy an earlier run made.
    // Matched on name within this client, since initiatives carry no ref of their own.
    const key = self.Propel.normName(plan.create?.name || project.name || '');
    const adoptedId = key ? (await clientMigratedIndex(client.id)).initiatives.get(key) : null;
    if (adoptedId) {
      // templateApplied is set so an initiative someone has been working on is never
      // overwritten by re-applying its template; only the project's own fields are refreshed.
      existing = { id: adoptedId, needsRepair: true, templateApplied: true };
      await recordPropelLedger('projects', project.id, adoptedId, { templateApplied: true });
      plan.notes.push({ kind: 'adopted', detail: 'An initiative with this name already existed for this client, so it was updated instead of duplicated' });
    }
  }
  if (existing) {
    const templatePending = plan.templateId && !existing.templateApplied;
    if (!existing.needsRepair && !templatePending) return { skipped: true, initiativeId: existing.id, notes: [], warnings: [] };
    // Only items that had problems last time are touched again.
    if (templatePending) {
      const ok = await attempt(warnings, 'Apply template', () => lmx.applyInitiativeTemplate(existing.id, plan.templateId));
      if (ok !== null) await recordPropelLedger('projects', project.id, existing.id, { templateApplied: true });
    }
    await applyPropelProjectDetails(existing.id, plan, warnings);
    await recordPropelLedger('projects', project.id, existing.id, { needsRepair: warnings.length > 0 });
    return { skipped: true, repaired: true, initiativeId: existing.id, notes: plan.notes, warnings: collapseWarnings(warnings) };
  }
  const created = await lmx.createInitiative(plan.create);
  const initiativeId = created.id;
  await recordPropelLedger('projects', project.id, initiativeId);
  // Template first (it replaces budget/recurring/action items), then the project's own numbers win.
  if (plan.templateId) {
    const ok = await attempt(warnings, 'Apply template', () => lmx.applyInitiativeTemplate(initiativeId, plan.templateId));
    if (ok !== null) await recordPropelLedger('projects', project.id, initiativeId, { templateApplied: true });
  }
  await applyPropelProjectDetails(initiativeId, plan, warnings);
  await recordPropelLedger('projects', project.id, initiativeId, { needsRepair: warnings.length > 0 });
  return { initiativeId, notes: plan.notes, warnings: collapseWarnings(warnings) };
}

/** Link failed assessment items to the initiatives migrated from their Propel projects. */
async function linkPropelFindings({ assessmentId, links }) {
  const ledger = await propelLedger();
  const warnings = [];
  let linked = 0;
  for (const link of links || []) {
    const initiative = ledger.projects[link.projectId];
    if (!initiative) continue; // project not migrated (yet)
    const ok = await attempt(warnings, 'Link finding', () => lmx.linkQuestionInitiative(assessmentId, link.questionId, initiative.id));
    if (ok !== null) linked++;
  }
  return { linked, warnings };
}

// ---------- Client Clean Up (port of sp-marketplace src/lib/cleanup-api.ts) ----------
// Deletes Lifecycle Manager records for ONE client, children first. Every listed record is
// re-checked against the client id before deletion, so an ignored filter can't widen scope.

const CLEANUP_TYPES = ['action-items', 'notes', 'assessments', 'deliverables', 'meetings', 'contracts', 'goals', 'initiatives'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function recordClientId(rec) {
  return rec?.client?.id || rec?.client?.client_id || rec?.client_id || rec?.clientId || null;
}
function recordId(rec, type) {
  const singular = type.replace(/s$/, '').replace(/-/g, '_');
  return rec?.id || rec?.[singular + '_id'] || rec?.[type.replace(/-/g, '_') + '_id'] || null;
}

async function listAllPages(path) {
  const out = [];
  let cursor = null;
  for (let page = 0; page < 500; page++) {
    const sep = path.includes('?') ? '&' : '?';
    const res = await lmxFetch(path + sep + 'page_size=100' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''));
    out.push(...(res?.data || []));
    cursor = res?.next_cursor;
    if (!cursor) break;
  }
  return out;
}

// Current ScalePad CS routes for each clean-up type. The older lifecycle-manager routes can miss records the
// migration created, so both are listed together and a delete tries the current route first.
const CLEANUP_MODERN = {
  'action-items': { list: (c) => '/app/v1/tasks?filter%5Bclient.id%5D=eq%3A' + c, del: (id) => '/app/v1/tasks/' + id },
  notes: { list: (c) => '/cs/v1/notes?filter%5Bclient.id%5D=eq%3A' + c, del: (id) => '/cs/v1/notes/' + id },
  assessments: { list: (c) => '/cs/v1/assessments?filter%5Bclient.id%5D=eq%3A' + c, del: (id) => '/cs/v1/assessments/' + id },
  deliverables: { list: (c) => '/cs/v1/deliverables?filter%5Bclient.id%5D=eq%3A' + c + '&filter%5Bis_test%5D=in%3Atrue%2Cfalse', del: (id) => '/cs/v1/deliverables/' + id },
  meetings: { list: (c) => '/cs/v1/meetings?filter%5Bclient.id%5D=eq%3A' + c, del: (id) => '/cs/v1/meetings/' + id },
  contracts: { list: (c) => '/cs/v1/agreements?filter%5Bclient.id%5D=eq%3A' + c, del: (id) => '/cs/v1/agreements/' + id },
  goals: { list: (c) => '/cs/v1/goals?filter%5Bclient.id%5D=eq%3A' + c, del: (id) => '/cs/v1/goals/' + id },
  initiatives: { list: (c) => '/lifecycle-manager/v2/initiatives?filter%5Bclient.id%5D=eq%3A' + c + '&include_internal=true&include_unscheduled=true', del: (id) => '/cs/v1/initiatives/' + id },
};

/** List one record type for a client: raw filter → eq: filter → unfiltered scan; always client-guarded. */
async function listClientRecords(type, clientId) {
  const base = '/lifecycle-manager/v1/' + type;
  let records = null;
  for (const value of [clientId, 'eq:' + clientId]) {
    try { records = await listAllPages(base + '?filter%5Bclient.id%5D=' + encodeURIComponent(value)); break; } catch (_e) { /* try next form */ }
  }
  if (records === null) records = await listAllPages(base);
  let ids = records.filter((r) => recordClientId(r) === clientId).map((r) => recordId(r, type)).filter(Boolean);
  if (type === 'action-items' && !ids.length) {
    // Fallback: action items hang off the client's initiatives and meetings.
    for (const parent of ['initiatives', 'meetings']) {
      const parents = await listClientRecords(parent, clientId).catch(() => []);
      for (const pid of parents) {
        const res = await lmxFetch('/lifecycle-manager/v1/' + parent + '/' + pid + '/action-items').catch(() => null);
        ids.push(...(res?.action_item_ids || []));
      }
    }
    ids = [...new Set(ids)];
  }
  const modern = CLEANUP_MODERN[type];
  if (modern) {
    try {
      const rows = await listAllPages(modern.list(encodeURIComponent(clientId)));
      for (const r of rows) {
        const rc = recordClientId(r);
        const id = r?.id || r?.[type.replace(/s$/, '').replace(/-/g, '_') + '_id'];
        if (id && (!rc || rc === clientId)) ids.push(id);
      }
    } catch (_e) { /* the older listing above still applies */ }
    ids = [...new Set(ids)];
  }
  return ids;
}

/** DELETE with backoff on 429/5xx (honours the retry hints lmxFetch already applies). */
async function deleteRecord(type, id) {
  const delays = [1000, 3000, 8000];
  const key = (await getConfig()).apiKey;
  const modern = CLEANUP_MODERN[type];
  if (modern) {
    try { await lmxFetchOnce(modern.del(id), { method: 'DELETE', key }); return; }
    catch (error) { if (/-> (429|500|502|503|504)/.test(error.message)) await sleep(1500); /* otherwise try the older route */ }
  }
  for (let attempt = 0; ; attempt++) {
    try {
      await lmxFetchOnce('/lifecycle-manager/v1/' + type + '/' + id, { method: 'DELETE', key });
      return;
    } catch (error) {
      const retryable = /-> (429|500|502|503|504)/.test(error.message);
      if (!retryable || attempt >= delays.length) throw error;
      await sleep(delays[attempt]);
    }
  }
}

async function cleanupPreview({ clientId, types }) {
  const counts = {};
  for (const type of (types || CLEANUP_TYPES).filter((t) => CLEANUP_TYPES.includes(t))) {
    try { counts[type] = (await listClientRecords(type, clientId)).length; } catch (error) { counts[type] = { error: error.message }; }
  }
  return counts;
}

async function cleanupDeleteType({ clientId, type, jobId, base = 0, grand = 0, label = '' }) {
  if (!CLEANUP_TYPES.includes(type)) throw new Error('Unknown record type: ' + type);
  const ids = await listClientRecords(type, clientId);
  const failures = [];
  let deleted = 0;
  let n = 0;
  for (const id of ids) {
    try { await deleteRecord(type, id); deleted++; } catch (error) { failures.push({ id, detail: error.message }); }
    n++;
    // Live progress per record: the panel's bar counts every record, not just finished clients.
    if (jobId) emitProgress(jobId, label + ' ' + n + ' of ' + ids.length, Math.min(base + n, grand || base + n), grand || base + ids.length, n === ids.length);
    await sleep(120);
  }
  // Forget migration history for records that no longer exist, so the next migration copies them again.
  const LEDGER_OF = { 'action-items': 'task', notes: 'note', assessments: 'assessment', deliverables: 'deliverable', meetings: 'meeting', contracts: 'agreement', goals: 'goal', initiatives: 'initiative' };
  if (LEDGER_OF[type]) await healLedger(clientId, [LEDGER_OF[type]]).catch(() => 0);
  return { type, total: ids.length, deleted, failures };
}

// ---------- Template & tag clean up (account level) ----------
// Only the account's own items are ever listed: ScalePad-provided templates
// (scope "Application", or deliverable templates with is_custom=false) are filtered out here.

const TEMPLATE_TYPES = {
  'assessment-templates': { label: 'Assessment template', list: '/cs/v1/assessment-templates', id: 'assessment_template_id', name: 'title', del: (id) => '/cs/v1/assessment-templates/' + id },
  'initiative-templates': { label: 'Initiative template', list: '/cs/v1/initiative-templates', id: 'initiative_template_id', name: 'name', del: (id) => '/cs/v1/initiative-templates/' + id },
  'roadmap-templates': { label: 'Roadmap template', list: '/cs/v1/roadmap-templates', id: 'roadmap_template_id', name: 'name', del: (id) => '/cs/v1/roadmap-templates/' + id },
  'goal-templates': { label: 'Goal template', list: '/cs/v1/goal-templates', id: 'goal_template_id', name: 'title', del: (id) => '/cs/v1/goal-templates/' + id },
  'task-templates': { label: 'Task template', list: '/app/v1/task-templates', id: 'task_template_id', name: 'title', del: (id) => '/app/v1/task-templates/' + id },
  'deliverable-templates': { label: 'Deliverable template', list: '/cs/v1/deliverables/templates', id: 'id', name: 'name', custom: (r) => r.is_custom === true, del: (id) => '/cs/v1/deliverables/templates/' + id },
  'agreement-templates': { label: 'Agreement template', list: '/cs/v1/agreement-templates', id: 'agreement_template_id', name: 'title', del: (id) => '/cs/v1/agreement-templates/' + id },
  tags: { label: 'Tag', list: '/app/v1/tags', id: 'tag_id', name: 'name', detail: (r) => (r.domains || []).join(', '), del: (id) => '/app/v1/tags/' + id },
};

async function listAccountItems(types) {
  const out = [];
  for (const type of types) {
    const t = TEMPLATE_TYPES[type];
    if (!t) continue;
    const rows = [];
    let cursor = null;
    for (let page = 0; page < 100; page++) {
      const sep = t.list.includes('?') ? '&' : '?';
      const res = await lmxFetch(t.list + (type === 'tags' ? '' : sep + 'page_size=100' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : '')));
      rows.push(...(Array.isArray(res) ? res : res?.data || []));
      cursor = res?.next_cursor;
      if (!cursor || type === 'tags') break;
    }
    // When a list carries scope (or is_custom), only rows that say they are the account's own
    // count: a row missing the field is treated as built-in, never as deletable.
    const scoped = rows.some((r) => r.scope != null);
    for (const r of rows) {
      const isOwn = t.custom ? t.custom(r) : scoped ? r.scope === 'Account' : true;
      if (!isOwn) continue;
      out.push({ type, label: t.label, id: r[t.id], name: r[t.name] || '(untitled)', detail: t.detail ? t.detail(r) : '' });
    }
  }
  return out;
}

async function deleteAccountItems(items) {
  const results = [];
  for (const item of items) {
    const t = TEMPLATE_TYPES[item.type];
    if (!t) { results.push({ ...item, ok: false, detail: 'Unknown type' }); continue; }
    try {
      const key = (await getConfig()).apiKey;
      const delays = [1000, 3000];
      for (let attemptNo = 0; ; attemptNo++) {
        try { await lmxFetchOnce(t.del(item.id), { method: 'DELETE', key }); break; } catch (error) {
          if (!/-> (429|503)/.test(error.message) || attemptNo >= delays.length) throw error;
          await sleep(delays[attemptNo]);
        }
      }
      results.push({ ...item, ok: true });
    } catch (error) {
      results.push({ ...item, ok: false, detail: error.message.replace(/^LMX API DELETE \S+ -> /, '') });
    }
    await sleep(120);
  }
  return results;
}

// ---------- ControlMap tenant → tenant migration ----------
// Source key in session storage, destination key from Settings, exactly like the ScalePad CS
// tenant migration. Three things make ControlMap different and shape everything below:
//   1. Every writable object is client-scoped. There is no account-level create, so a client
//      mapping is mandatory for the whole feature rather than for some object types.
//   2. Lists are POST .../search and nest the page one level deeper than LM lists:
//      { client, <x>_summary, controls: { data, next_cursor } }.
//   3. Several things a record refers to cannot be created through the API at all — frameworks,
//      users, control sets and families, risk categories, departments, teams, tags. Anything
//      naming one that the destination lacks will fail, so we look before we write.

const CMT_LEDGER_KEY = 'controlmapTenantLedger';
const CMT_PAGE_SIZE = 200; // the documented maximum; over it the API returns 400

const cmtNorm = (s) => String(s || '').trim().toLowerCase();
const cmtBase = (clientId) => '/controlmap/v1/clients/' + encodeURIComponent(clientId);

/** POST .../search pager. `pick` reaches the nested page box. */
async function cmtSearch(side, path, { body = {}, pick } = {}) {
  const out = [];
  let cursor = null;
  for (let page = 0; page < 200; page++) {
    const res = await tenantFetch(side, path, { method: 'POST', body: { ...body, page_size: CMT_PAGE_SIZE, ...(cursor ? { cursor } : {}) } });
    const box = pick ? pick(res) : res;
    out.push(...(box?.data || []));
    cursor = box?.next_cursor;
    if (!cursor) break;
  }
  return out;
}

/** GET-style pager for the two catalog reads, which are flat. */
async function cmtGetPages(side, path) {
  const out = [];
  let cursor = null;
  for (let page = 0; page < 200; page++) {
    const sep = path.includes('?') ? '&' : '?';
    const res = await tenantFetch(side, path + sep + 'page_size=' + CMT_PAGE_SIZE + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''));
    out.push(...(res?.data || []));
    cursor = res?.next_cursor;
    if (!cursor) break;
  }
  return out;
}

/** This API has no GET /clients; the health aggregate is the only way to enumerate them. */
async function cmtClients(side) {
  const rows = await cmtGetPages(side, '/controlmap/v1/clients/health');
  return rows
    .map((r) => ({ id: r.client?.id, tenantId: r.client?.tenant_id || null, name: r.client?.name || 'Unnamed client' }))
    .filter((c) => c.id);
}

async function cmtLedger() {
  const { [CMT_LEDGER_KEY]: ledger } = await chrome.storage.local.get(CMT_LEDGER_KEY);
  return ledger || {};
}
async function cmtRecord(pairKey, type, sourceKey, destId) {
  const ledger = await cmtLedger();
  ledger[pairKey] = ledger[pairKey] || {};
  ledger[pairKey][type] = ledger[pairKey][type] || {};
  ledger[pairKey][type][sourceKey] = { id: destId, at: new Date().toISOString() };
  await chrome.storage.local.set({ [CMT_LEDGER_KEY]: ledger });
}

/**
 * What the source client holds, and what the destination is missing before a run can succeed.
 * Only the names the source data actually uses are reported, so the list is something to act on
 * rather than a diff of two catalogues.
 */
async function cmtPreflight({ sourceClientId, destClientId }) {
  const srcBase = cmtBase(sourceClientId);
  const dstBase = cmtBase(destClientId);
  const [controls, policies, procedures, governance, questions] = await Promise.all([
    cmtSearch('source', srcBase + '/controls/search', { pick: (r) => r?.controls }).catch(() => []),
    cmtSearch('source', srcBase + '/policies/search', { pick: (r) => r?.policies }).catch(() => []),
    cmtSearch('source', srcBase + '/procedures/search', { pick: (r) => r?.procedures }).catch(() => []),
    cmtSearch('source', srcBase + '/governance/search', { pick: (r) => r?.governance || r?.procedures }).catch(() => []),
    cmtSearch('source', srcBase + '/assessments/common/questions', { pick: (r) => r?.questions }).catch(() => []),
  ]);
  const [destSets, destFamilies, srcFrameworks, destFrameworks] = await Promise.all([
    cmtGetPages('dest', dstBase + '/control-sets').catch(() => []),
    cmtGetPages('dest', dstBase + '/control-families').catch(() => []),
    tenantFetch('source', srcBase + '/frameworks/objectives/summary').then((r) => r?.framework_stats || []).catch(() => []),
    tenantFetch('dest', dstBase + '/frameworks/objectives/summary').then((r) => r?.framework_stats || []).catch(() => []),
  ]);

  const have = (rows) => new Set(rows.map((r) => cmtNorm(r.name)));
  const haveSets = have(destSets);
  const haveFamilies = have(destFamilies);
  const haveFrameworks = have(destFrameworks);

  const wantSets = new Set(controls.map((c) => c.control_set?.name).filter(Boolean));
  const wantFamilies = new Set(controls.map((c) => c.control_family?.name).filter(Boolean));
  const missingSets = [...wantSets].filter((n) => !haveSets.has(cmtNorm(n)));
  const missingFamilies = [...wantFamilies].filter((n) => !haveFamilies.has(cmtNorm(n)));
  const missingFrameworks = srcFrameworks.map((f) => f.name).filter((n) => n && !haveFrameworks.has(cmtNorm(n)));

  // A control whose set or family is absent cannot be created at all: the create resolves both by name.
  const blockedControls = controls.filter((c) =>
    (c.control_set?.name && !haveSets.has(cmtNorm(c.control_set.name))) ||
    (c.control_family?.name && !haveFamilies.has(cmtNorm(c.control_family.name)))).length;
  const answered = questions.filter((q) => q.answer || q.selected_answer).length;

  return {
    counts: {
      controls: controls.length, policies: policies.length, procedures: procedures.length,
      governance: governance.length, assessmentAnswers: answered,
    },
    blocked: { controls: blockedControls },
    missing: { controlSets: missingSets, controlFamilies: missingFamilies, frameworks: missingFrameworks },
    notes: [
      missingFrameworks.length ? 'The destination does not have ' + missingFrameworks.join(', ') + '. Frameworks cannot be enabled through the API, so objective state for them cannot be copied.' : null,
      missingSets.length || missingFamilies.length ? blockedControls + ' control(s) name a control set or family the destination does not have. Control sets and families cannot be created through the API, so those controls would be skipped.' : null,
      'Owners, approvers, contributors and teams are matched by the name or email they carry in the source. The API cannot create users, so any that do not already exist in the destination are left unset.',
    ].filter(Boolean),
  };
}

const CMT_DOC_TYPES = {
  policies: { label: 'Policy', path: 'policies', pick: (r) => r?.policies, detail: (d) => d?.policy || d },
  procedures: { label: 'Procedure', path: 'procedures', pick: (r) => r?.procedures, detail: (d) => d?.procedure || d },
  governance: { label: 'Governance', path: 'governance', pick: (r) => r?.governance || r?.procedures, detail: (d) => d?.governance || d?.procedure || d },
};

/** Fields a document create accepts. Policies carry sections; the other two carry one description. */
function cmtDocCreateBody(type, detail) {
  if (type === 'policies') {
    const sections = (detail.sections || []).map((s) => ({ title: s.title || 'Section', description: s.description || '' }));
    return { title: detail.title || 'Untitled', ...(sections.length ? { sections } : {}) };
  }
  return { title: detail.title || 'Untitled', ...(detail.description ? { description: detail.description } : {}) };
}

/** Fields that only a follow-up PATCH can set. Omitted keys are left as the create made them. */
function cmtDocPatchBody(detail) {
  const owner = detail.owner?.email || detail.owner?.name || null;
  const approver = detail.approver?.email || detail.approver?.name || null;
  const body = {};
  if (detail.code) body.code = detail.code;
  if (detail.status) body.status = detail.status;
  if (detail.data_classification) body.data_classification = detail.data_classification;
  if (detail.review_date) body.review_date = detail.review_date;
  if (owner) body.owner = owner;
  if (approver) body.approver = approver;
  if (detail.team?.name || typeof detail.team === 'string') body.team = detail.team?.name || detail.team;
  const tags = (detail.tags || []).map((t) => t?.name || t).filter(Boolean);
  if (tags.length) body.tags = tags;
  return body;
}

/** Fields a control create accepts; the rest need the PATCH below. */
function cmtControlCreateBody(detail) {
  return {
    name: detail.name || 'Untitled control',
    ...(detail.description ? { description: detail.description } : {}),
    ...(detail.type ? { type: detail.type } : {}),
    ...(detail.control_set?.name ? { control_set_name: detail.control_set.name } : {}),
    ...(detail.control_family?.name ? { control_family_name: detail.control_family.name } : {}),
  };
}

function cmtControlPatchBody(detail) {
  const body = {};
  if (detail.code) body.code = detail.code;
  if (detail.status) body.status = detail.status;
  if (detail.implementation_notes) body.implementation_notes = detail.implementation_notes;
  // The list row gives the owner as { id, name } with no email; PATCH takes an email or the
  // exact display name, so the name is the only thing we can carry across.
  if (detail.owner?.name) body.owner = detail.owner.name;
  if (detail.frequency) body.frequency = detail.frequency;
  const tags = (detail.tags || []).map((t) => t?.name || t).filter(Boolean);
  if (tags.length) body.tags = tags;
  return body;
}

/** Find a destination record that an earlier run (or a human) already created, by its code. */
async function cmtFindByCode(side, base, path, pick, code) {
  if (!code) return null;
  const rows = await cmtSearch(side, base + '/' + path + '/search', { body: { filter: { code: 'eq:' + code } }, pick }).catch(() => []);
  // Exact code only: falling back to the first search hit could overwrite an unrelated record.
  return rows.find((r) => cmtNorm(r.code) === cmtNorm(code)) || null;
}

/** The destination id an earlier run in this browser recorded for this source record. */
async function cmtKnownId(pairKey, type, sourceKey) {
  return (await cmtLedger())[pairKey]?.[type]?.[sourceKey]?.id || null;
}

// People and labels the destination may not have. They're applied after the record's code and
// status, so a rejected owner or tag never leaves a record without its code (which is what makes
// a re-run find it instead of creating a second copy).
const CMT_OPTIONAL_FIELDS = ['owner', 'approver', 'team', 'tags'];

async function cmtApplyPatch(url, patch, label, out) {
  const core = {}; const optional = {};
  for (const [k, v] of Object.entries(patch)) (CMT_OPTIONAL_FIELDS.includes(k) ? optional : core)[k] = v;
  if (Object.keys(core).length) await tenantFetch('dest', url, { method: 'PATCH', body: core });
  if (!Object.keys(optional).length) return;
  try { await tenantFetch('dest', url, { method: 'PATCH', body: optional }); return; } catch { /* try one at a time below */ }
  const left = [];
  for (const [k, v] of Object.entries(optional)) {
    try { await tenantFetch('dest', url, { method: 'PATCH', body: { [k]: v } }); } catch { left.push(k === 'tags' ? 'tags (' + v.join(', ') + ')' : k + ' "' + v + '"'); }
  }
  if (left.length) out.notes.push(label + ': the destination doesn’t have ' + left.join(', ') + ', so ' + (left.length > 1 ? 'they were' : 'it was') + ' left unset.');
}

/**
 * Copy one client's compliance content from the source tenant to the destination.
 * Nothing is written when dryRun is set; the counts come back the same either way, which is
 * what makes the preview worth trusting.
 */
async function cmtMigrateClient({ source, dest, objects = [], dryRun = false, onPhase, onProgress } = {}) {
  const want = new Set(objects);
  const pairKey = source.id + '->' + dest.id;
  const srcBase = cmtBase(source.id);
  const dstBase = cmtBase(dest.id);
  const out = { counts: {}, errors: [], notes: [] };
  const bump = (type, key) => {
    out.counts[type] = out.counts[type] || { created: 0, updated: 0, skipped: 0, failed: 0 };
    out.counts[type][key]++;
  };
  const order = ['controls', 'policies', 'procedures', 'governance', 'assessmentAnswers'].filter((type) => want.has(type));
  const TYPE_LABEL = { controls: 'Controls', policies: 'Policies', procedures: 'Procedures', governance: 'Governance documents', assessmentAnswers: 'Assessment answers' };
  const phase = (text, type) => {
    if (onPhase) onPhase(text);
    if (onProgress && type) onProgress(text.charAt(0).toUpperCase() + text.slice(1), order.indexOf(type), order.length);
  };
  const tick = (type, index, count) => {
    if (onProgress) onProgress(TYPE_LABEL[type] + ' ' + (index + 1) + ' of ' + count + (dryRun ? ' (preview)' : ''), order.indexOf(type) + index / Math.max(count, 1), order.length);
  };
  const fail = (type, label, error) => { bump(type, 'failed'); out.errors.push(label + ': ' + (error?.message || error)); };

  // Control sets and families cannot be created, so a control naming one the destination lacks
  // is skipped rather than attempted — the create would fail on name resolution.
  let haveSets = null;
  let haveFamilies = null;
  if (want.has('controls')) {
    haveSets = new Set((await cmtGetPages('dest', dstBase + '/control-sets').catch(() => [])).map((r) => cmtNorm(r.name)));
    haveFamilies = new Set((await cmtGetPages('dest', dstBase + '/control-families').catch(() => [])).map((r) => cmtNorm(r.name)));
  }

  if (want.has('controls')) {
    phase('reading controls…', 'controls');
    const rows = await cmtSearch('source', srcBase + '/controls/search', { pick: (r) => r?.controls });
    for (const [ri, row] of rows.entries()) {
      tick('controls', ri, rows.length);
      const label = 'Control ' + (row.code || row.name);
      const setName = row.control_set?.name;
      const familyName = row.control_family?.name;
      if ((setName && !haveSets.has(cmtNorm(setName))) || (familyName && !haveFamilies.has(cmtNorm(familyName)))) {
        bump('controls', 'skipped');
        out.notes.push(label + ' needs control set "' + (setName || '—') + '" / family "' + (familyName || '—') + '", which the destination does not have.');
        continue;
      }
      try {
        const sourceKey = row.code || row.name;
        const knownId = await cmtKnownId(pairKey, 'controls', sourceKey);
        const existing = knownId ? { id: knownId } : await cmtFindByCode('dest', dstBase, 'controls', (r) => r?.controls, row.code);
        if (dryRun) { bump('controls', existing ? 'updated' : 'created'); continue; }
        let id = existing?.id;
        if (!id) {
          const created = await tenantFetch('dest', dstBase + '/controls', { method: 'POST', body: cmtControlCreateBody(row) });
          id = created?.id || created?.control?.id || created?.data?.id;
          if (!id) throw new Error('the create returned no id');
          await cmtRecord(pairKey, 'controls', sourceKey, id); // recorded before anything else can fail
        }
        await cmtApplyPatch(dstBase + '/controls/' + id, cmtControlPatchBody(row), label, out);
        await cmtRecord(pairKey, 'controls', sourceKey, id);
        bump('controls', existing ? 'updated' : 'created');
      } catch (error) { fail('controls', label, error); }
    }
  }

  for (const type of ['policies', 'procedures', 'governance']) {
    if (!want.has(type)) continue;
    const cfg = CMT_DOC_TYPES[type];
    phase('reading ' + type + '…', type);
    const rows = await cmtSearch('source', srcBase + '/' + cfg.path + '/search', { pick: cfg.pick }).catch((e) => { out.errors.push(cfg.label + ' list: ' + e.message); return []; });
    for (const [ri, row] of rows.entries()) {
      tick(type, ri, rows.length);
      const label = cfg.label + ' ' + (row.code || row.title);
      try {
        // Section bodies and the procedure/governance description only come from the detail read.
        const detailRes = await tenantFetch('source', srcBase + '/' + cfg.path + '/' + (row.id || row.code));
        const detail = { ...row, ...(cfg.detail(detailRes) || {}) };
        const sourceKey = row.code || row.title;
        const knownId = await cmtKnownId(pairKey, type, sourceKey);
        const existing = knownId ? { id: knownId } : await cmtFindByCode('dest', dstBase, cfg.path, cfg.pick, row.code);
        if (dryRun) { bump(type, existing ? 'updated' : 'created'); continue; }
        let id = existing?.id;
        if (!id) {
          const created = await tenantFetch('dest', dstBase + '/' + cfg.path, { method: 'POST', body: cmtDocCreateBody(type, detail) });
          id = created?.id || created?.[type.replace(/s$/, '')]?.id || created?.data?.id;
          if (!id) throw new Error('the create returned no id');
          await cmtRecord(pairKey, type, sourceKey, id); // recorded before anything else can fail
        } else if (type === 'policies') {
          for (const section of detail.sections || []) {
            await tenantFetch('dest', dstBase + '/policies/' + id + '/sections', { method: 'PUT', body: { title: section.title || 'Section', description: section.description || '' } })
              .catch((e) => out.errors.push(label + ' section "' + (section.title || '') + '": ' + e.message));
          }
        }
        await cmtApplyPatch(dstBase + '/' + cfg.path + '/' + id, cmtDocPatchBody(detail), label, out);
        await cmtRecord(pairKey, type, sourceKey, id);
        bump(type, existing ? 'updated' : 'created');
      } catch (error) { fail(type, label, error); }
    }
    if (rows.length) out.notes.push(cfg.label + ' version history, publish state and approval history stay behind: the API accepts neither on create nor on update.');
  }

  if (want.has('assessmentAnswers')) {
    phase('reading assessment answers…', 'assessmentAnswers');
    const rows = await cmtSearch('source', srcBase + '/assessments/common/questions', { pick: (r) => r?.questions }).catch((e) => { out.errors.push('Assessment questions: ' + e.message); return []; });
    for (const [ri, row] of rows.entries()) {
      tick('assessmentAnswers', ri, rows.length);
      const answer = row.answer || row.selected_answer || null;
      const code = row.code || row.question_code;
      if (!answer || !code) { bump('assessmentAnswers', 'skipped'); continue; }
      if (dryRun) { bump('assessmentAnswers', 'updated'); continue; }
      try {
        await tenantFetch('dest', dstBase + '/assessments/common/questions/' + encodeURIComponent(code) + '/answer', { method: 'PUT', body: { answer } });
        bump('assessmentAnswers', 'updated');
      } catch (error) { fail('assessmentAnswers', 'Answer ' + code, error); }
    }
  }

  return out;
}

// ---------- ControlMap → ScalePad CS workstream sync ----------
// Same account and key: ControlMap lives at /controlmap/v1. Items become LM initiatives named
// "{code} · title"; the code prefix + a stored fingerprint keep re-syncs idempotent.

const CM_SYNC_KEY = 'controlmapSyncItems';
const CM_STATUS = { 'not started': 'Proposed', 'in progress': 'InProgress', review: 'InProgress', completed: 'Completed', closed: 'Completed', remediated: 'Completed' };
const CM_PRIORITY = { critical: 'High', severe: 'High', high: 'High', medium: 'Medium', moderate: 'Medium', low: 'Low' };

async function cmPages(path, pick) {
  const out = [];
  let cursor = null;
  for (let page = 0; page < 200; page++) {
    const sep = path.includes('?') ? '&' : '?';
    const res = await lmxFetch(path + (cursor ? sep + 'cursor=' + encodeURIComponent(cursor) : ''));
    const box = pick ? pick(res) : res;
    out.push(...(box?.data || []));
    cursor = box?.next_cursor;
    if (!cursor) break;
    await sleep(120);
  }
  return out;
}

async function cmPortfolio() {
  const [health, risks] = await Promise.all([
    cmPages('/controlmap/v1/clients/health?fields=compliance_score,risk_score,work_progress&page_size=200'),
    cmPages('/controlmap/v1/clients/risks-summary?page_size=200').catch(() => []),
  ]);
  const riskById = new Map(risks.map((r) => [r.client?.id, r.risk_summary]));
  return health.map((h) => {
    const rs = h.risk_score || riskById.get(h.client?.id) || {};
    const br = rs.risk_breakdown || {};
    return {
      id: h.client?.id, name: h.client?.name || 'Unnamed client', tenantId: h.client?.tenant_id || null,
      riskLevel: rs.risk_level || null, severe: br.severe || 0, high: br.high || 0, medium: br.medium || 0, low: br.low || 0,
      compliance: h.compliance_score?.overall_score ?? null, complianceTrend: h.compliance_score?.trend?.last_30_days ?? null,
      actionItemsPct: h.work_progress?.action_items?.completion_percentage ?? null,
    };
  });
}

async function cmClientItems(clientId) {
  // Plain GET lists (same fields as the search endpoint) so transient failures retry automatically.
  // Risks and action items load independently: one failing never blanks the other.
  const base = '/controlmap/v1/clients/' + clientId;
  const [risks, actions] = await Promise.allSettled([
    cmPages(base + '/risks?page_size=100&sort=-current_risk', (r) => r?.risks),
    cmPages(base + '/action-items?page_size=200', (r) => r?.action_items),
  ]);
  const explain = (label, r) => {
    const msg = r.reason?.message || String(r.reason);
    const code = (msg.match(/-> (\d{3})/) || [])[1];
    return 'Could not load ' + label + ' from ControlMap' + (code ? ' (HTTP ' + code + ')' : '') +
      (code === '403' ? '. The API turned the request away; this is usually temporary, so try again in a moment.' : ': ' + msg);
  };
  const errors = [];
  if (risks.status === 'rejected') errors.push(explain('risks', risks));
  if (actions.status === 'rejected') errors.push(explain('action items', actions));
  return {
    risks: risks.status === 'fulfilled' ? risks.value : [],
    actionItems: actions.status === 'fulfilled' ? actions.value : [],
    error: errors.join(' ') || null,
  };
}

function cmQuarter(dateStr, horizonMonths) {
  const d = dateStr ? new Date(dateStr) : new Date();
  if (!dateStr || Number.isNaN(d.getTime())) d.setUTCMonth(d.getUTCMonth() + (horizonMonths || 6));
  return { year: d.getUTCFullYear(), quarter: Math.floor(d.getUTCMonth() / 3) + 1 };
}

/** Desired initiative state for one ControlMap item. */
function cmSpec(item, sourceType, horizonMonths) {
  const code = item.code || (sourceType === 'risks' ? 'RSK-' : 'AI-') + item.id;
  const title = item.weakness_name || item.name || item.title || 'Untitled';
  const text = (s) => String(s || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  const para = (t) => ({ type: 'paragraph', content: [{ type: 'text', text: t }] });
  const lines = [
    text(item.weakness_description || item.description) && 'Description: ' + text(item.weakness_description || item.description),
    text(item.corrective_action || item.treatment) && (item.corrective_action ? 'Corrective action: ' : 'Treatment: ') + text(item.corrective_action || item.treatment),
    item.current_risk_label && 'Current risk: ' + item.current_risk_label + (item.target_risk_label ? ' → target ' + item.target_risk_label : ''),
    'Synced from ControlMap ' + code + '.',
  ].filter(Boolean).map((t) => t.slice(0, 2000));
  const status = String(item.status || '').toLowerCase();
  const cost = Number(item.cost) || 0;
  return {
    code,
    name: (code + ' · ' + title).slice(0, 200),
    summary: JSON.stringify({ type: 'doc', content: lines.map(para) }),
    status: CM_STATUS[status] || 'Proposed',
    priority: CM_PRIORITY[String(item.priority || item.current_risk_label || '').toLowerCase()] || 'None',
    quarter: cmQuarter(item.planned_completion_date || item.planned_end_date || item.due_date || item.planned_start_date, horizonMonths),
    budgetLine: cost > 0 ? { label: 'ControlMap ' + code + ' remediation', cost_subunits: Math.round(cost * 100), cost_type: 'Fixed' } : null,
  };
}

async function lmClientInitiatives(lmClientId) {
  const out = [];
  let cursor = null;
  for (let page = 0; page < 50; page++) {
    const res = await lmxFetch('/lifecycle-manager/v2/initiatives?filter%5Bclient.id%5D=eq%3A' + encodeURIComponent(lmClientId) + '&include_unscheduled=true&page_size=200' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''));
    out.push(...(res?.data || []));
    cursor = res?.next_cursor;
    if (!cursor) break;
  }
  return out;
}

/**
 * Sync selected ControlMap items into initiatives for one client.
 * payload: { cmClientId, lmClient:{id,name}, sourceType:'risks'|'action_items', items:[...], horizonMonths, dryRun }
 */
async function cmSync({ cmClientId, lmClient, sourceType, items, horizonMonths = 6, dryRun = true }) {
  const { [CM_SYNC_KEY]: store = {} } = await chrome.storage.local.get(CM_SYNC_KEY);
  const existing = await lmClientInitiatives(lmClient.id).catch(() => []);
  const byCode = new Map(existing.map((i) => [String(i.name || '').split(' · ')[0], i]));
  const summary = { created: 0, updated: 0, unchanged: 0, skipped: 0, errors: [] };
  for (const [ii, item] of items.entries()) {
    emitProgress('controlmap-sync', 'Item ' + (ii + 1) + ' of ' + items.length, ii, items.length);
    if (String(item.status || '').toLowerCase() === 'not applicable') { summary.skipped++; continue; }
    const spec = cmSpec(item, sourceType, horizonMonths);
    const key = cmClientId + '|' + sourceType + '|' + item.id;
    const fingerprint = JSON.stringify(spec);
    const known = store[key];
    let initiativeId = known?.initiativeId || byCode.get(spec.code)?.id || byCode.get(spec.code)?.initiative_id || null;
    if (known && known.fingerprint === fingerprint && initiativeId) { summary.unchanged++; continue; }
    if (dryRun) { initiativeId ? summary.updated++ : summary.created++; continue; }
    const warnings = [];
    try {
      if (initiativeId) {
        await attempt(warnings, 'Rename/summary', () => lmxFetch('/cs/v1/initiatives/' + initiativeId, { method: 'PATCH', body: { name: spec.name, executive_summary_json: spec.summary } }));
        summary.updated++;
      } else {
        const created = await lmx.createInitiative({ client_key: { id: lmClient.id, name: lmClient.name }, name: spec.name, executive_summary_json: spec.summary });
        initiativeId = created.id;
        summary.created++;
      }
      store[key] = { initiativeId, fingerprint: null, code: spec.code }; // null until all steps land, so a retry re-applies
      await attempt(warnings, 'Status', () => lmx.setInitiativeStatus(initiativeId, spec.status));
      if (spec.priority !== 'None') await attempt(warnings, 'Priority', () => lmx.setInitiativePriority(initiativeId, spec.priority));
      await attempt(warnings, 'Schedule', () => lmx.setInitiativeSchedule(initiativeId, { fiscal_quarter: spec.quarter }));
      if (spec.budgetLine) {
        // Replace only our own labelled line; keep anything the user added.
        const current = (byCode.get(spec.code)?.budget?.line_items || []).filter((l) => l.label !== spec.budgetLine.label);
        await attempt(warnings, 'Budget', () => lmx.setInitiativeBudget(initiativeId, [...current, spec.budgetLine]));
      }
      if (!warnings.length) store[key].fingerprint = fingerprint;
      else summary.errors.push(spec.name + ': ' + warnings.join('; '));
    } catch (error) {
      summary.errors.push(spec.name + ': ' + error.message);
    }
    await chrome.storage.local.set({ [CM_SYNC_KEY]: store });
    await sleep(120);
  }
  return summary;
}

// ---------- Tenant migration (v1: initiatives, goals, notes, assessments + goal→initiative links) ----------
// Source key lives only in chrome.storage.session (memory; cleared when the browser closes).
// Destination = the key configured in Settings. A ledger prevents duplicates on re-runs.

const TENANT_SOURCE_KEY = 'tenantSourceApiKey';
const TENANT_LEDGER_KEY = 'tenantMigrationLedger';

async function tenantKey(side) {
  if (side === 'dest') return (await getConfig()).apiKey;
  const { [TENANT_SOURCE_KEY]: key } = await chrome.storage.session.get(TENANT_SOURCE_KEY);
  if (!key) throw new Error('Add the source tenant API key first.');
  return key;
}

/** Fetch with an explicit tenant key; retries 429/5xx with backoff. */
async function tenantFetch(side, path, { method = 'GET', body } = {}) {
  const key = await tenantKey(side);
  const delays = [800, 2000, 5000];
  for (let attempt = 0; ; attempt++) {
    try {
      return await lmxFetchOnce(path, { method, body, key });
    } catch (error) {
      if (!/-> (429|500|502|503|504)/.test(error.message) || attempt >= delays.length || (method !== 'GET' && !/-> 429/.test(error.message))) throw error;
      await sleep(delays[attempt]);
    }
  }
}

async function tenantPages(side, path) {
  const out = [];
  let cursor = null;
  for (let page = 0; page < 200; page++) {
    const sep = path.includes('?') ? '&' : '?';
    const res = await tenantFetch(side, path + sep + 'page_size=100' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''));
    out.push(...(res?.data || []));
    cursor = res?.next_cursor;
    if (!cursor) break;
  }
  return out;
}

async function tenantSetSourceKey(apiKey, probe = 'lifecycle-manager') {
  const key = String(apiKey || '').trim();
  if (!key) { await chrome.storage.session.remove(TENANT_SOURCE_KEY); return { cleared: true }; }
  // Validate against the product the key will actually be used for: a ControlMap-scoped key has
  // no reason to answer on the Lifecycle Manager path, and turning it away here would be wrong.
  const path = probe === 'controlmap'
    ? '/controlmap/v1/clients/health?page_size=1'
    : '/lifecycle-manager/v1/users?page_size=1';
  await lmxFetchOnce(path, { method: 'GET', key });
  await chrome.storage.session.set({ [TENANT_SOURCE_KEY]: key });
  const dest = (await getConfig()).apiKey;
  return { sameTenant: key === dest };
}

/** Tell an open side panel how far a job has got, so its shared progress bar can move (no-op when none listens). */
const progressSentAt = {};
function emitProgress(jobId, text, done, total, force) {
  const now = Date.now();
  if (!force && now - (progressSentAt[jobId] || 0) < 150) return;
  progressSentAt[jobId] = now;
  try { chrome.runtime.sendMessage({ type: 'JOB_PROGRESS', jobId, text, done, total }, () => void chrome.runtime.lastError); } catch (_e) { /* panel closed */ }
}

/** Tell an open side panel what the tenant migration is doing right now (no-op when none listens). */
function tenantPhase(phase) {
  try { chrome.runtime.sendMessage({ type: 'TENANT_PROGRESS', phase }, () => void chrome.runtime.lastError); } catch (_e) { /* panel closed */ }
}

/** Account names of both tenants, for the panel's source → destination header. */
async function tenantAccounts() {
  const name = async (side) => {
    try { return (await tenantFetch(side, '/app/v1/account/settings'))?.settings?.account_name || null; } catch (_e) { return null; }
  };
  const [source, dest] = await Promise.all([name('source'), name('dest')]);
  return { source, dest };
}

async function tenantClients(side) {
  const rows = await tenantPages(side, '/lifecycle-manager/v1/clients?sort=name');
  return rows.map((r) => ({ id: r.client?.client_id || r.client_id || r.id, name: r.client?.display_name || r.display_name || r.name || '' })).filter((c) => c.id);
}

async function tenantUsers(side) {
  const rows = await tenantPages(side, '/lifecycle-manager/v1/users');
  return rows.map((u) => ({
    id: u.user_id || u.id,
    email: (u.email || u.contact_info?.email || '').trim().toLowerCase() || null,
    name: ((u.first_name || '') + ' ' + (u.last_name || '')).trim() || u.name || u.email || 'Unnamed user',
    disabled: u.status === 'Disabled',
  })).filter((u) => u.id);
}

/**
 * Pair every source user with a destination user: email first, then an unambiguous full name.
 * Owners and evaluators that find no pair fall back to the chosen destination user.
 */
async function tenantUserMatch() {
  const [source, dest] = await Promise.all([tenantUsers('source'), tenantUsers('dest')]);
  const active = dest.filter((u) => !u.disabled);
  const byEmail = new Map(active.filter((u) => u.email).map((u) => [u.email, u.id]));
  const norm = (s) => (s || '').trim().toLowerCase().replace(/\s+/g, ' ');
  const byName = new Map();
  for (const u of active) byName.set(norm(u.name), [...(byName.get(norm(u.name)) || []), u.id]);
  const rows = source.map((u) => {
    const row = { key: u.id, sourceId: u.id, sourceName: u.name, sourceEmail: u.email, destId: null, matchedBy: 'none' };
    if (u.email && byEmail.has(u.email)) return { ...row, destId: byEmail.get(u.email), matchedBy: 'email' };
    const named = byName.get(norm(u.name)) || [];
    if (named.length === 1) return { ...row, destId: named[0], matchedBy: 'name' };
    return row;
  }).sort((a, b) => (!!a.destId - !!b.destId) || a.sourceName.localeCompare(b.sourceName));
  return { rows, destUsers: active.map(({ id, email, name }) => ({ id, email, name })).sort((a, b) => a.name.localeCompare(b.name)) };
}

async function tenantLedger() {
  const { [TENANT_LEDGER_KEY]: l } = await chrome.storage.local.get(TENANT_LEDGER_KEY);
  return l || {};
}
async function tenantRecord(key, dstId) {
  const l = await tenantLedger();
  l[key] = dstId;
  await chrome.storage.local.set({ [TENANT_LEDGER_KEY]: l });
}

// A ledger entry points at the destination record a source record was copied to. When that record has been deleted
// (clean up, or by hand), the entry is stale and would make a re-run skip it as "already migrated". Only a 404 on
// the destination record itself drops an entry, so a listing hiccup can never cause duplicates.
const LEDGER_GET = {
  initiative: (id) => '/cs/v1/initiatives/' + id, goal: (id) => '/cs/v1/goals/' + id, meeting: (id) => '/cs/v1/meetings/' + id,
  note: (id) => '/cs/v1/notes/' + id, assessment: (id) => '/cs/v1/assessments/' + id, agreement: (id) => '/cs/v1/agreements/' + id,
  deliverable: (id) => '/cs/v1/deliverables/' + id, task: (id) => '/app/v1/tasks/' + id,
};
// A deleted assessment keeps answering GET /cs/v1/assessments/{id} with its old body, client and all, so a 404
// never comes and the entry looks healthy. The client's own list is the truth: ScalePad drops the assessment from
// it (and from the UI) the moment it is deleted. Only types whose client-scoped list is known to be complete belong
// here — an incomplete list would drop a live entry and copy the record twice, which is worse than a stale skip.
// Tasks are deliberately absent: they also hang off initiatives and meetings, so the client filter can miss them.
const LEDGER_LIST = {
  assessment: (c) => '/cs/v1/assessments?filter%5Bclient.id%5D=eq%3A' + c,
};
async function healLedger(dstClientId, types) {
  const ledger = await tenantLedger();
  const stale = [];
  for (const t of types) {
    const get = LEDGER_GET[t];
    if (!get) continue;
    // Fetch the live set once per type. If the listing fails, leave it null and fall back to the 404 probe alone,
    // so a hiccup still cannot cause duplicates.
    let live = null;
    if (LEDGER_LIST[t]) {
      try { live = new Set((await tenantPages('dest', LEDGER_LIST[t](encodeURIComponent(dstClientId)))).map((r) => r?.id).filter(Boolean)); }
      catch (_e) { live = null; }
    }
    const prefix = dstClientId + '|' + t + '|';
    for (const [k, v] of Object.entries(ledger)) {
      if (!k.startsWith(prefix)) continue;
      if (!v || v === 'created' || typeof v !== 'string') { stale.push(k); continue; }
      if (live && !live.has(v)) { stale.push(k); continue; } // deleted: readable by id, gone from the client
      try { await tenantFetch('dest', get(encodeURIComponent(v))); }
      catch (error) { if (/-> 404/.test(error.message)) stale.push(k); }
    }
  }
  if (stale.length) {
    const l = await tenantLedger();
    for (const k of stale) delete l[k];
    if (types.includes('initiative')) for (const k of Object.keys(l)) if (k.startsWith(dstClientId + '|initiative-extras|')) delete l[k];
    await chrome.storage.local.set({ [TENANT_LEDGER_KEY]: l });
  }
  return stale.length;
}

const cleanLines = (lines) => (lines || []).map(({ item_id, product_id, assigned_asset_count, ...rest }) => rest);

// ---------- Tenant migration: assessment templates ----------
// Templates are matched by title. Question tags are carried by tag name (source tag id ->
// destination tag id), and every response keeps its default comments and follow-up text.

const tplNorm = (s) => String(s || '').trim().toLowerCase();
const TPL_CRITERION_TEXT = { Satisfactory: 'Satisfactory', NeedsAttention: 'Needs attention', AtRisk: 'At risk', NotApplicable: 'Not applicable' };

// Each response type accepts a closed set of response labels (GET /cs/v1/assessments/criteria/labels).
// A question whose responses don't fit its type is answered with a bare HTTP 500, not a 422.
const TPL_LABEL_TYPES = {
  MultiResponse: ['Satisfactory', 'NeedsAttention', 'AtRisk', 'AcceptableRisk', 'Unknown', 'NotApplicable'],
  YesNo: ['Yes', 'No'],
  Partial: ['PartialYes', 'Partial', 'PartialNo'],
};
const TPL_LABEL_SWAP = { Partial: { Yes: 'PartialYes', No: 'PartialNo' }, YesNo: { PartialYes: 'Yes', PartialNo: 'No' } };
const TPL_TYPE_NAMES = { MultiResponse: 'Multi Response', YesNo: 'Yes/No', Partial: 'Yes/No/Partial' };

/** Make every question's responses fit its response type, so the write doesn't fail with a blank 500. */
function tplFixLabels(payload, warnings) {
  for (const c of payload.assessment_template.categories) {
    for (const q of c.questions) {
      const fits = (t) => q.criteria.every((cr) => TPL_LABEL_TYPES[t].includes(cr.label_enum));
      let type = TPL_LABEL_TYPES[q.criterion_label_type_enum] ? q.criterion_label_type_enum : null;
      if (type && fits(type)) continue;
      // Yes/No written the other type's way (Yes ↔ PartialYes): rename to the declared type's labels.
      const swap = type && TPL_LABEL_SWAP[type];
      if (swap && q.criteria.every((cr) => TPL_LABEL_TYPES[type].includes(cr.label_enum) || swap[cr.label_enum])) {
        for (const cr of q.criteria) cr.label_enum = swap[cr.label_enum] || cr.label_enum;
        continue;
      }
      const other = Object.keys(TPL_LABEL_TYPES).find(fits);
      if (other) {
        warnings.push('"' + q.title + '": its responses are ' + TPL_TYPE_NAMES[other] + ' ones, so the question was copied as ' + TPL_TYPE_NAMES[other] + (type ? ' (it said ' + TPL_TYPE_NAMES[type] + ')' : '') + '.');
        q.criterion_label_type_enum = other; continue;
      }
      // Mixed responses: keep the ones that fit the type most of them belong to.
      type = Object.keys(TPL_LABEL_TYPES).map((t) => [t, q.criteria.filter((cr) => TPL_LABEL_TYPES[t].includes(cr.label_enum)).length])
        .sort((a, b) => b[1] - a[1] || (a[0] === q.criterion_label_type_enum ? -1 : 1))[0][0];
      const dropped = q.criteria.filter((cr) => !TPL_LABEL_TYPES[type].includes(cr.label_enum));
      q.criteria = q.criteria.filter((cr) => TPL_LABEL_TYPES[type].includes(cr.label_enum));
      q.criterion_label_type_enum = type;
      warnings.push('"' + q.title + '": responses ' + dropped.map((cr) => cr.label_enum).join(', ') + ' don’t belong to ' + TPL_TYPE_NAMES[type] + ', so they were left out.');
    }
  }
  return payload;
}

/** One source criterion as a write payload; `id` is the destination criterion to update, or null to add. */
function tplCriterion(cr, id, mapFollowUp = () => null) {
  const label = cr.label_enum || cr.label_key;
  // The API rejects empty descriptions (422), so blank criteria get their rating label.
  const out = { assessment_template_criterion_id: id || null, label_enum: label,
    description: String(cr.description || '').trim() || TPL_CRITERION_TEXT[label] || label || 'No description' };
  if (cr.default_public_comment != null) out.default_public_comment = cr.default_public_comment;
  if (cr.default_internal_comment != null) out.default_internal_comment = cr.default_internal_comment;
  // "Initiative:<id>" / "Task:<id>" name a source-tenant template: re-point it at the destination's.
  const followUp = cr.follow_up_template != null ? mapFollowUp(cr.follow_up_template) : null;
  if (followUp) out.follow_up_template = followUp;
  return out;
}

/**
 * "Create … on assessment completion" follow-ups (follow_up_template: "Initiative:<id>", "Task:<id>"
 * or "Ticket:<id>") point at templates in the source tenant. Match each by name in the destination,
 * copying the template there when it's missing, and return a function that rewrites the reference.
 * Ticket templates have no API, so those follow-ups are reported and left off.
 */
async function tplFollowUpMapper(src, warnings) {
  const refs = new Map();
  for (const c of src.categories || []) for (const q of c.questions || []) for (const cr of q.criteria || []) {
    const v = cr.follow_up_template; if (v == null) continue;
    const m = String(v).match(/^(\w+):(.+)$/); if (!m) continue;
    refs.set(String(v), { kind: m[1], id: m[2], count: (refs.get(String(v))?.count || 0) + 1 });
  }
  const map = {};
  if (!refs.size) return () => null;
  const kinds = new Set([...refs.values()].map((r) => r.kind));
  const tally = (kind) => [...refs.values()].filter((r) => r.kind === kind).reduce((n, r) => n + r.count, 0);

  if (kinds.has('Initiative')) {
    const [sl, dl] = await Promise.all([tenantList('source', '/cs/v1/initiative-templates?visibility=all'), tenantList('dest', '/cs/v1/initiative-templates?visibility=all')]);
    const byName = new Map(dl.map((t) => [tplNorm(t.name), t.initiative_template_id]));
    let destTags = null;
    for (const [ref, r] of refs) {
      if (r.kind !== 'Initiative') continue;
      const st = sl.find((t) => t.initiative_template_id === r.id);
      if (!st) { warnings.push('A response follow-up points at an initiative template the source no longer has; it was left off.'); continue; }
      let destId = byName.get(tplNorm(st.name));
      if (!destId) {
        try {
          const x = (await tenantFetch('source', '/cs/v1/initiative-templates/' + r.id))?.initiative_template || st;
          destTags = destTags || await tenantList('dest', '/app/v1/tags');
          const tagIds = (x.tags || []).map((g) => destTags.find((d) => tplNorm(d.name) === tplNorm(g.name || g.label))?.tag_id).filter(Boolean);
          const lines = (rows) => (rows || []).map(({ budget_line_item_id, recurring_line_item_id, id, ...rest }) => rest);
          destId = (await tenantFetch('dest', '/cs/v1/initiative-templates', { method: 'POST', body: { initiative_template: {
            name: x.name, executive_summary_json: x.executive_summary_json || null, business_value_json: x.business_value_json || null,
            budget_line_items: lines(x.budget_line_items), recurring_line_items: lines(x.recurring_line_items),
            action_items: x.action_items || [], estimated_hours: x.estimated_hours || null, tag_ids: tagIds,
            budget_model: x.budget_model || null, cost_type: x.cost_type || null, recurrence: x.recurrence ?? null, duration: x.duration ?? null,
          } } }))?.initiative_template_id;
          if (destId) { byName.set(tplNorm(x.name), destId); warnings.push('Initiative template "' + x.name + '" was copied to the destination for a response follow-up.'); }
        } catch (error) { warnings.push('Initiative template "' + st.name + '" couldn’t be copied for a response follow-up: ' + error.message); }
      }
      if (destId) map[ref] = 'Initiative:' + destId;
    }
  }

  if (kinds.has('Task')) {
    const [sl, dl] = await Promise.all([tenantList('source', '/app/v1/task-templates'), tenantList('dest', '/app/v1/task-templates')]);
    const byTitle = new Map(dl.map((t) => [tplNorm(t.title), t.task_template_id]));
    for (const [ref, r] of refs) {
      if (r.kind !== 'Task') continue;
      const st = sl.find((t) => t.task_template_id === r.id);
      if (!st) { warnings.push('A response follow-up points at a task template the source no longer has; it was left off.'); continue; }
      let destId = byTitle.get(tplNorm(st.title));
      if (!destId) {
        try {
          destId = (await tenantFetch('dest', '/app/v1/task-templates', { method: 'POST', body: { task_template: { title: st.title, description_json: st.description_json || null, category: st.category || null } } }))?.task_template_id;
          if (destId) { byTitle.set(tplNorm(st.title), destId); warnings.push('Task template "' + st.title + '" was copied to the destination for a response follow-up.'); }
        } catch (error) { warnings.push('Task template "' + st.title + '" couldn’t be copied for a response follow-up: ' + error.message); }
      }
      if (destId) map[ref] = 'Task:' + destId;
    }
  }

  for (const kind of kinds) {
    if (kind === 'Initiative' || kind === 'Task') continue;
    { const n = tally(kind); warnings.push(n + ' response follow-up' + (n === 1 ? ' that creates a ' : 's that create a ') + kind.toLowerCase() + (n === 1 ? ' wasn’t' : ' weren’t') + ' copied: ScalePad has no API for ' + kind.toLowerCase() + ' templates. Set ' + (n === 1 ? 'it' : 'them') + ' in ScalePad CS.'); }
  }
  const copied = [...refs].filter(([ref]) => map[ref]).reduce((n, [, r]) => n + r.count, 0);
  if (copied) warnings.push(copied + ' response follow-up' + (copied === 1 ? '' : 's') + ' (create on assessment completion) copied.');
  return (ref) => map[String(ref)] || null;
}

/**
 * Create a template in the destination. If ScalePad answers with a blank 500, find the questions it
 * rejects (each check is a temporary template, deleted straight away), then create the template
 * without them and name them in the warnings.
 */
async function tplCreateSafe(payload, warnings) {
  tplFixLabels(payload, warnings);
  const post = (b) => tenantFetch('dest', '/lifecycle-manager/v1/assessment-templates', { method: 'POST', body: b });
  try { return await tplWrite(post, payload, warnings); }
  catch (error) {
    if (!/-> 5\d\d/.test(error.message)) throw error;
    const t = payload.assessment_template;
    const probe = async (categories) => {
      const body = { assessment_template: { ...t, title: t.title + ' (checking, safe to delete)', categories } };
      try {
        const made = await post(body);
        const id = made?.assessment_template_id || made?.assessment_template?.assessment_template_id;
        if (id) await tenantFetch('dest', '/cs/v1/assessment-templates/' + id, { method: 'DELETE' })
          .catch(() => warnings.push('A temporary template "' + body.assessment_template.title + '" could not be deleted; delete it in ScalePad CS.'));
        return true;
      } catch (e) { if (/-> 5\d\d/.test(e.message)) return false; throw e; }
    };
    const rejected = [];
    for (const c of t.categories) {
      if (await probe([c])) continue;
      for (const q of c.questions) if (!(await probe([{ ...c, questions: [q] }]))) rejected.push({ c, q });
    }
    if (!rejected.length) throw new Error(error.message + ' — ScalePad gave no details, and every category copies on its own. Try again, or copy the template in two halves.');
    const skip = new Set(rejected.map((r) => r.q));
    for (const c of t.categories) c.questions = c.questions.filter((q) => !skip.has(q));
    const created = await tplWrite(post, payload, warnings);
    for (const { c, q } of rejected) {
      warnings.push('Question "' + q.title + '" in "' + c.title + '" was refused by ScalePad (HTTP 500, no details) and wasn’t copied. Its response type is '
        + (TPL_TYPE_NAMES[q.criterion_label_type_enum] || q.criterion_label_type_enum || 'unset') + ' with responses ' + q.criteria.map((cr) => cr.label_enum).join(', ') + '. Add it by hand in ScalePad CS.');
    }
    return created;
  }
}

function tplQuestion(q, id, criteria, mapTag) {
  return {
    assessment_template_question_id: id || null,
    title: q.title, description: String(q.description || '').trim() || q.title, remediation_tips: q.remediation_tips || null,
    scoring_instructions: q.scoring_instructions || null, criterion_label_type_enum: q.criterion_label_type_enum || 'MultiResponse',
    weight_in_percentage: q.weight_in_percentage ?? null,
    tag_ids: [...new Set((q.tags || []).map((g) => mapTag(g.tag_id)).filter(Boolean))],
    criteria,
  };
}

function tplCategory(c, id, questions) {
  return {
    assessment_template_category_id: id || null,
    title: c.title, description: c.description || null,
    is_question_weight_evenly_distributed: !!c.is_question_weight_evenly_distributed,
    weight_in_percentage: c.weight_in_percentage ?? null,
    questions,
  };
}

/** Payload that creates a copy of `src` in the destination. */
function tplCreatePayload(src, mapTag, mapFollowUp) {
  return { assessment_template: {
    title: src.title, description: String(src.description || '').trim() || src.title,
    is_category_weight_evenly_distributed: !!src.is_category_weight_evenly_distributed,
    categories: (src.categories || []).map((c) => tplCategory(c, null,
      (c.questions || []).map((q) => tplQuestion(q, null, (q.criteria || []).map((cr) => tplCriterion(cr, null, mapFollowUp)), mapTag)))),
  } };
}

/**
 * Payload that brings an existing destination template in line with `src`. The PUT is an id-keyed
 * upsert, so categories, questions and responses are matched to the destination's by title (and
 * response label) and sent with their ids: answers already given on the destination stay attached.
 * Anything only the destination has is echoed back unchanged and listed in `kept`, never deleted.
 */
function tplUpdatePayload(src, dest, mapTag, mapFollowUp) {
  const kept = [];
  const take = (pool, test) => { const i = pool.findIndex(test); return i < 0 ? null : pool.splice(i, 1)[0]; };
  const destCats = [...(dest.categories || [])];
  const categories = (src.categories || []).map((c) => {
    const dc = take(destCats, (x) => tplNorm(x.title) === tplNorm(c.title));
    const destQs = [...(dc?.questions || [])];
    const questions = (c.questions || []).map((q) => {
      const dq = take(destQs, (x) => tplNorm(x.title) === tplNorm(q.title));
      const destCr = [...(dq?.criteria || [])];
      const criteria = (q.criteria || []).map((cr) => {
        const label = cr.label_enum || cr.label_key;
        const dcr = take(destCr, (x) => x.label_enum === label && tplNorm(x.description) === tplNorm(cr.description))
          || take(destCr, (x) => x.label_enum === label);
        return tplCriterion(cr, dcr?.assessment_template_criterion_id, mapFollowUp);
      });
      // Responses only the destination has may already hold answers: keep them.
      for (const x of destCr) { criteria.push(echoCriterion(x)); kept.push('Response "' + (x.description || x.label_enum) + '" on "' + q.title + '"'); }
      return { ...tplQuestion(q, dq?.assessment_template_question_id, criteria, mapTag), scope: dq?.scope ?? null };
    });
    for (const x of destQs) { questions.push(tplEcho(x)); kept.push('Question "' + x.title + '"'); }
    return { ...tplCategory(c, dc?.assessment_template_category_id, questions), scope: dc?.scope ?? null };
  });
  for (const x of destCats) { categories.push({ ...tplCategory(x, x.assessment_template_category_id, (x.questions || []).map(tplEcho)), scope: x.scope ?? null }); kept.push('Category "' + x.title + '"'); }
  return { kept, payload: { assessment_template: {
    title: dest.title, description: String(src.description || '').trim() || dest.description || src.title,
    is_category_weight_evenly_distributed: !!src.is_category_weight_evenly_distributed,
    categories,
  } } };
}

/** A destination question sent back as it is. */
function tplEcho(q) {
  return {
    assessment_template_question_id: q.assessment_template_question_id,
    title: q.title, description: q.description, remediation_tips: q.remediation_tips ?? null,
    scoring_instructions: q.scoring_instructions ?? null, criterion_label_type_enum: q.criterion_label_type_enum || null,
    weight_in_percentage: q.weight_in_percentage ?? null,
    tag_ids: (q.tags || []).map((g) => g.tag_id).filter(Boolean),
    criteria: (q.criteria || []).map(echoCriterion),
    scope: q.scope ?? null,
  };
}

/** Templates are owned (copyable) unless ScalePad ships them. */
const tplOwn = (t) => (t.scope || 'Account') !== 'Application';

async function tenantTemplateList() {
  const [src, dst] = await Promise.all([tenantList('source', '/lifecycle-manager/v1/assessment-templates'), tenantList('dest', '/lifecycle-manager/v1/assessment-templates')]);
  const byTitle = new Map(dst.map((d) => [tplNorm(d.title), d.assessment_template_id || d.id]));
  return src.filter((t) => !t.is_deleted && !t.assessment_template_is_deleted).map((t) => ({
    id: t.assessment_template_id || t.id, title: t.title || '(untitled)', builtIn: !tplOwn(t),
    destId: byTitle.get(tplNorm(t.title)) || null,
  })).sort((a, b) => a.title.localeCompare(b.title));
}

/**
 * Source tag id -> destination tag id, by tag name, for the tags in `usedIds`. A destination tag
 * that is missing is created in the Assessment domain; one that exists but isn't usable on
 * assessments gets that domain added (POST /app/v1/tags adds a domain to a same-named tag).
 */
async function tenantTagMap(usedIds) {
  const [s, d] = await Promise.all([tenantList('source', '/app/v1/tags'), tenantList('dest', '/app/v1/tags')]);
  const byName = new Map(d.map((t) => [tplNorm(t.name), t]));
  const map = {}; const warnings = []; let made = 0;
  for (const t of s.filter((x) => usedIds.has(x.tag_id))) {
    let hit = byName.get(tplNorm(t.name));
    if (!hit || !(hit.domains || []).includes('Assessment')) {
      try {
        const r = await tenantFetch('dest', '/app/v1/tags', { method: 'POST', body: { tag: { name: t.name, color: hit?.color || t.color || 'Primary500', domain: 'Assessment' } } });
        if (!hit) made++;
        hit = { ...(hit || {}), tag_id: hit?.tag_id || r?.tag_id, name: t.name, domains: [...(hit?.domains || []), 'Assessment'] };
        byName.set(tplNorm(t.name), hit);
      } catch (error) { warnings.push('Tag "' + t.name + '" could not be set up for assessments: ' + error.message); }
    }
    if (hit?.tag_id) map[t.tag_id] = hit.tag_id;
  }
  return { map, warnings, made };
}

const tplUsedTags = (src) => new Set((src.categories || []).flatMap((c) => (c.questions || []).flatMap((q) => (q.tags || []).map((g) => g.tag_id))));

/**
 * Read the destination template back and set each question's tags with the dedicated tag
 * endpoint wherever they differ from the source. Questions are paired by category and title.
 */
async function tplApplyTags(src, destId, mapTag, warnings) {
  const dest = (await tenantFetch('dest', '/cs/v1/assessment-templates/' + destId))?.assessment_template;
  if (!dest) return 0;
  const take = (pool, test) => { const i = pool.findIndex(test); return i < 0 ? null : pool.splice(i, 1)[0]; };
  const destCats = [...(dest.categories || [])];
  let fixed = 0;
  for (const c of src.categories || []) {
    const dc = take(destCats, (x) => tplNorm(x.title) === tplNorm(c.title));
    const destQs = [...(dc?.questions || [])];
    for (const q of c.questions || []) {
      const dq = take(destQs, (x) => tplNorm(x.title) === tplNorm(q.title));
      if (!dq) continue;
      const want = [...new Set((q.tags || []).map((g) => mapTag(g.tag_id)).filter(Boolean))].sort();
      const have = (dq.tags || []).map((g) => g.tag_id).filter(Boolean).sort();
      if (want.join() === have.join()) continue;
      try {
        await tenantFetch('dest', '/cs/v1/assessments/templates/questions/' + encodeURIComponent(dq.assessment_template_question_id) + '/tags', { method: 'PUT', body: { assessment_tag_ids: want } });
        fixed++;
      } catch (error) { warnings.push('Tags on "' + q.title + '": ' + error.message); }
    }
  }
  return fixed;
}

/** Write a template, and if tags are what the API refuses, write it again without them. */
async function tplWrite(write, payload, warnings) {
  try { return await write(payload); }
  catch (error) {
    const hasTags = payload.assessment_template.categories.some((c) => c.questions.some((q) => q.tag_ids?.length));
    if (!/-> (400|422)/.test(error.message) || !hasTags) throw error;
    for (const c of payload.assessment_template.categories) for (const q of c.questions) q.tag_ids = [];
    const out = await write(payload);
    warnings.push('ScalePad refused the question tags (' + error.message.replace(/^.*-> /, 'HTTP ') + '); copied without tags.');
    return out;
  }
}

/**
 * Copy one source assessment template into the destination. mode 'skip' leaves a same-titled
 * destination template alone; 'update' brings it in line with the source (see tplUpdatePayload).
 */
async function tenantCopyTemplateTo({ templateId, mode = 'skip' }) {
  const src = (await tenantFetch('source', '/lifecycle-manager/v1/assessment-templates/' + templateId))?.assessment_template;
  if (!src) throw new Error('Source assessment template not found.');
  if (!tplOwn(src)) throw new Error('Built-in ScalePad template: it already exists in every account.');
  const dstList = await tenantList('dest', '/lifecycle-manager/v1/assessment-templates');
  const match = dstList.find((t) => tplNorm(t.title) === tplNorm(src.title) && !t.is_deleted);
  const matchId = match && (match.assessment_template_id || match.id);
  const warnings = [];
  if (matchId && mode !== 'update') return { action: 'skipped', templateId: matchId, warnings };
  const tags = await tenantTagMap(tplUsedTags(src));
  warnings.push(...tags.warnings);
  const mapTag = (id) => tags.map[id] || null;
  const questions = (src.categories || []).reduce((n, c) => n + (c.questions || []).length, 0);
  const tagged = (src.categories || []).reduce((n, c) => n + (c.questions || []).filter((q) => (q.tags || []).length).length, 0);
  const mapFollowUp = await tplFollowUpMapper(src, warnings);
  if (!matchId) {
    const created = await tplCreateSafe(tplCreatePayload(src, mapTag, mapFollowUp), warnings);
    if (tagged) await tplApplyTags(src, created.assessment_template_id, mapTag, warnings);
    return { action: 'created', templateId: created.assessment_template_id, questions, tagged, tagsCreated: tags.made, warnings };
  }
  const dest = (await tenantFetch('dest', '/cs/v1/assessment-templates/' + matchId))?.assessment_template;
  if (!dest) throw new Error('The destination template "' + src.title + '" could not be read.');
  const { payload, kept } = tplUpdatePayload(src, dest, mapTag, mapFollowUp);
  tplFixLabels(payload, warnings);
  await tplWrite((b) => tenantFetch('dest', '/cs/v1/assessment-templates/' + matchId, { method: 'PUT', body: b }), payload, warnings);
  await tplApplyTags(src, matchId, mapTag, warnings);
  return { action: 'updated', templateId: matchId, questions, tagged, tagsCreated: tags.made, kept, backup: dest, warnings };
}

/** Used by client migration: reuse a same-titled destination template, else create a copy (tags included). */
async function tenantCopyTemplate(srcTemplateId, destTemplates, mapTag = () => null) {
  const src = (await tenantFetch('source', '/lifecycle-manager/v1/assessment-templates/' + srcTemplateId))?.assessment_template;
  if (!src) throw new Error('Source assessment template not found.');
  const match = destTemplates.find((t) => tplNorm(t.title) === tplNorm(src.title));
  if (match) return match.assessment_template_id || match.id;
  const created = await tplCreateSafe(tplCreatePayload(src, mapTag, await tplFollowUpMapper(src, [])), []);
  if (tplUsedTags(src).size) await tplApplyTags(src, created.assessment_template_id, mapTag, []).catch(() => 0);
  destTemplates.push({ title: src.title, assessment_template_id: created.assessment_template_id });
  return created.assessment_template_id;
}

// ---------- Tenant migration phase 2: account setup (copied once per run, matched by name) ----------

const TENANT_MAPS_KEY = 'tenantAccountMaps';

/** List endpoints are a mix of paged and plain {data[]}; this reads either. */
async function tenantList(side, path) {
  try { return await tenantPages(side, path); }
  catch (error) {
    if (!/-> 4\d\d/.test(error.message)) throw error;
    return (await tenantFetch(side, path))?.data || [];
  }
}

/** Raw fetch for binary bodies (attachments). */
async function tenantRaw(side, path, init = {}) {
  const key = await tenantKey(side);
  const res = await fetch(API_BASE + path, { ...init, headers: { 'x-api-key': key, ...(init.headers || {}) } });
  if (!res.ok) throw new Error('LMX API ' + (init.method || 'GET') + ' ' + path + ' -> ' + res.status);
  return res;
}

/**
 * A copied note's body. ScalePad's Create Note API sets the author and date to the API key's user and now,
 * so the original author and date go in a first line of the note.
 */
function tenantNoteBody(n) {
  let doc = null;
  try { doc = n.description_json ? JSON.parse(n.description_json) : null; } catch { doc = null; }
  if (!doc || doc.type !== 'doc') {
    const raw = typeof n.description_json === 'string' && !doc ? n.description_json.trim() : '';
    doc = { type: 'doc', content: raw ? [{ type: 'paragraph', content: [{ type: 'text', text: raw }] }] : [] };
  }
  if (!Array.isArray(doc.content)) doc.content = [];
  const who = String(n.created_by?.label || '').trim();
  const at = n.created_at ? new Date(n.created_at) : null;
  const when = at && !isNaN(at) ? at.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '';
  if (who || when) {
    const text = 'Originally written' + (who ? ' by ' + who : '') + (when ? ' on ' + when : '') + '.';
    const first = doc.content[0];
    const already = first?.type === 'paragraph' && (first.content || []).map((c) => c.text || '').join('').startsWith('Originally written');
    if (!already) doc.content.unshift({ type: 'paragraph', content: [{ type: 'text', text }] });
  }
  if (!doc.content.length) doc.content.push({ type: 'paragraph' });
  return JSON.stringify(doc);
}

/**
 * Copy account-level setup from source to destination and build source→destination id maps
 * (tags, statuses, outcomes, meeting types, templates). Existing destination items with the same
 * name are reused, never duplicated. Types not selected are still matched so client records can map to them.
 */
async function tenantAccountSetup({ types = [], userMap } = {}) {
  const want = new Set(types);
  const out = { counts: {}, warnings: [], errors: [] };
  const maps = { tags: {}, statuses: {}, outcomes: {}, meetingTypes: {}, initiativeTemplates: {}, goalTemplates: {}, deliverableTemplates: {} };
  const norm = (s) => String(s || '').trim().toLowerCase();
  const bump = (type, key) => { out.counts[type] = out.counts[type] || { created: 0, skipped: 0, failed: 0 }; out.counts[type][key]++; };
  const own = (x) => (x.scope || 'Account') !== 'Application';
  const mapUser = (id) => (id && userMap?.byId?.[id]) || null;
  const LABELS = {
    tags: 'Tag', statuses: 'Initiative status', outcomes: 'Goal outcome', meetingTypes: 'Meeting type', meetingTemplates: 'Meeting template',
    taskTemplates: 'Task template', initiativeTemplates: 'Initiative template', goalTemplates: 'Goal template',
    agreementTemplates: 'Agreement template', deliverableTemplates: 'Deliverable template', roadmapTemplates: 'Roadmap template',
  };
  // Match every source row to a destination row by name; create the missing ones when the type is selected.
  async function sync(type, srcRows, dstRows, { keyOf, srcId, dstId, create, mapName, creatable = () => true }) {
    const byKey = new Map(dstRows.map((d) => [norm(keyOf(d)), dstId(d)]));
    for (const s of srcRows) {
      const k = norm(keyOf(s));
      if (!k) continue;
      let id = byKey.get(k);
      if (id) { if (want.has(type) && creatable(s)) bump(type, 'skipped'); }
      else if (want.has(type) && creatable(s)) {
        try { id = await create(s); if (id) byKey.set(k, id); bump(type, 'created'); }
        catch (error) { bump(type, 'failed'); out.errors.push(LABELS[type] + ' "' + keyOf(s) + '": ' + error.message); }
        await sleep(100);
      }
      if (id && mapName) maps[mapName][srcId(s)] = id;
    }
  }
  const step = async (type, fn) => { tenantPhase('Copying ' + (LABELS[type] || type).toLowerCase() + 's'); try { await fn(); } catch (error) { out.errors.push(LABELS[type] + 's: ' + error.message); } };

  await step('tags', async () => {
    const [s, d] = await Promise.all([tenantList('source', '/app/v1/tags'), tenantList('dest', '/app/v1/tags')]);
    await sync('tags', s, d, { keyOf: (t) => t.name, srcId: (t) => t.tag_id, dstId: (t) => t.tag_id, mapName: 'tags',
      create: async (t) => {
        let id = null;
        for (const domain of t.domains?.length ? t.domains : ['Initiative']) {
          const r = await tenantFetch('dest', '/app/v1/tags', { method: 'POST', body: { tag: { name: t.name, color: t.color || 'Primary500', domain } } });
          id = id || r?.tag_id;
        }
        return id;
      } });
  });

  await step('statuses', async () => {
    const [s, d] = await Promise.all([tenantList('source', '/cs/v1/initiatives/statuses/labels'), tenantList('dest', '/cs/v1/initiatives/statuses/labels')]);
    const labelOf = (x) => x.custom_label || x.default_label || x.status;
    for (const x of s.filter((x) => !x.is_custom)) maps.statuses[x.initiative_status_id] = x.initiative_status_id;
    await sync('statuses', s.filter((x) => x.is_custom), d, { keyOf: labelOf, srcId: (x) => x.initiative_status_id, dstId: (x) => x.initiative_status_id, mapName: 'statuses',
      create: async (x) => (await tenantFetch('dest', '/cs/v1/initiatives/statuses/custom', { method: 'POST', body: { label: labelOf(x), base_status: x.base_status } }))?.data?.initiative_status_id });
    if (want.has('statuses')) {
      for (const x of s.filter((x) => !x.is_custom && x.custom_label)) {
        const dx = d.find((y) => y.initiative_status_id === x.initiative_status_id);
        if (dx && dx.custom_label === x.custom_label) continue;
        await attempt(out.warnings, 'Status label "' + x.custom_label + '"', () => tenantFetch('dest', '/cs/v1/initiatives/statuses/' + encodeURIComponent(x.initiative_status_id) + '/label', { method: 'PUT', body: { custom_label: x.custom_label } }));
      }
    }
  });

  await step('outcomes', async () => {
    const [s, d] = await Promise.all([tenantList('source', '/cs/v1/goals/outcomes?visibility=all'), tenantList('dest', '/cs/v1/goals/outcomes?visibility=all')]);
    await sync('outcomes', s, d, { keyOf: (o) => o.label, srcId: (o) => o.outcome_id, dstId: (o) => o.outcome_id, mapName: 'outcomes', creatable: (o) => own(o) && !o.is_archived,
      create: async (o) => (await tenantFetch('dest', '/cs/v1/goals/outcomes', { method: 'POST', body: { label: o.label, description: o.description || null, group_key: o.group_key || null } }))?.outcome_id });
  });

  await step('meetingTypes', async () => {
    const [s, d] = await Promise.all([tenantList('source', '/cs/v1/meeting-types'), tenantList('dest', '/cs/v1/meeting-types')]);
    await sync('meetingTypes', s, d, { keyOf: (t) => t.label, srcId: (t) => t.meeting_type_id, dstId: (t) => t.meeting_type_id, mapName: 'meetingTypes',
      create: async (t) => (await tenantFetch('dest', '/cs/v1/meeting-types', { method: 'POST', body: { label: t.label } }))?.meeting_type_id });
  });

  await step('meetingTemplates', async () => {
    if (!want.has('meetingTemplates')) return;
    const [s, d] = await Promise.all([tenantList('source', '/cs/v1/meeting-templates'), tenantList('dest', '/cs/v1/meeting-templates')]);
    await sync('meetingTemplates', s, d, { keyOf: (t) => t.title, srcId: (t) => t.meeting_template_id, dstId: (t) => t.meeting_template_id,
      create: async (t) => {
        const typeId = maps.meetingTypes[t.meeting_type?.meeting_type_id];
        if (!typeId) throw new Error('its meeting type "' + (t.meeting_type?.label || '?') + '" is missing in the destination; include Meeting types.');
        return (await tenantFetch('dest', '/cs/v1/meeting-templates', { method: 'POST', body: {
          title: t.title, meeting_type_id: typeId, agenda_json: t.agenda_json || null,
          assigned_user_ids: (t.assigned_user_ids || []).map(mapUser).filter(Boolean),
        } }))?.meeting_template_id;
      } });
  });

  await step('taskTemplates', async () => {
    if (!want.has('taskTemplates')) return;
    const [s, d] = await Promise.all([tenantList('source', '/app/v1/task-templates'), tenantList('dest', '/app/v1/task-templates')]);
    await sync('taskTemplates', s, d, { keyOf: (t) => t.title, srcId: (t) => t.task_template_id, dstId: (t) => t.task_template_id, creatable: own,
      create: async (t) => (await tenantFetch('dest', '/app/v1/task-templates', { method: 'POST', body: { task_template: { title: t.title, description_json: t.description_json || null, category: t.category || null } } }))?.task_template_id });
  });

  // Initiative templates are listed with visibility=all: by default ScalePad leaves out the built-in
  // templates an account has hidden, and a goal template can still link to those.
  const initDestByName = new Map();
  const copyInitTemplate = async (x) => (await tenantFetch('dest', '/cs/v1/initiative-templates', { method: 'POST', body: { initiative_template: {
    name: x.name, executive_summary_json: x.executive_summary_json || null, business_value_json: x.business_value_json || null,
    budget_line_items: cleanLines(x.budget_line_items), recurring_line_items: cleanLines(x.recurring_line_items),
    action_items: x.action_items || [], estimated_hours: x.estimated_hours || null,
    tag_ids: (x.tags || []).map((g) => maps.tags[g.tag_id]).filter(Boolean),
    budget_model: x.budget_model || null, cost_type: x.cost_type || null, recurrence: x.recurrence ?? null, duration: x.duration ?? null,
  } } }))?.initiative_template_id;
  await step('initiativeTemplates', async () => {
    const [s, d] = await Promise.all([tenantList('source', '/cs/v1/initiative-templates?visibility=all'), tenantList('dest', '/cs/v1/initiative-templates?visibility=all')]);
    for (const t of d) if (t.name) initDestByName.set(norm(t.name), t.initiative_template_id);
    await sync('initiativeTemplates', s, d, { keyOf: (t) => t.name, srcId: (t) => t.initiative_template_id, dstId: (t) => t.initiative_template_id, mapName: 'initiativeTemplates', creatable: own,
      create: async (t) => copyInitTemplate((await tenantFetch('source', '/cs/v1/initiative-templates/' + t.initiative_template_id))?.initiative_template || t) });
  });

  // A goal template needs at least one initiative template. Find each linked one in the destination,
  // copying the partner's own ones when Initiative templates weren't selected or the list missed them.
  const initResolved = {};
  const initTemplateFor = async (i, goalTitle) => {
    const sid = i.initiative_template_id;
    if (maps.initiativeTemplates[sid]) return maps.initiativeTemplates[sid];
    if (sid in initResolved) return initResolved[sid];
    let id = null;
    try {
      const x = (await tenantFetch('source', '/cs/v1/initiative-templates/' + encodeURIComponent(sid)))?.initiative_template;
      if (x) {
        id = initDestByName.get(norm(x.name)) || null;
        if (!id && x.scope === 'Application') {
          id = (await tenantFetch('dest', '/cs/v1/initiative-templates/' + encodeURIComponent(sid)).catch(() => null))?.initiative_template?.initiative_template_id || null;
        }
        if (!id && own(x)) {
          id = await copyInitTemplate(x);
          if (id) { bump('initiativeTemplates', 'created'); out.warnings.push('Initiative template "' + x.name + '" was copied because goal template "' + goalTitle + '" uses it.'); }
        }
        if (id) initDestByName.set(norm(x.name), id);
      }
    } catch (error) { /* reported by the goal template as missing */ }
    if (id) maps.initiativeTemplates[sid] = id;
    return (initResolved[sid] = id);
  };

  await step('goalTemplates', async () => {
    const [s, d] = await Promise.all([tenantList('source', '/cs/v1/goal-templates?visibility=all'), tenantList('dest', '/cs/v1/goal-templates?visibility=all')]);
    await sync('goalTemplates', s, d, { keyOf: (t) => t.title, srcId: (t) => t.goal_template_id, dstId: (t) => t.goal_template_id, mapName: 'goalTemplates', creatable: own,
      create: async (t) => {
        const x = (await tenantFetch('source', '/cs/v1/goal-templates/' + t.goal_template_id))?.goal_template || t;
        const linked = x.initiative_templates || [];
        const initIds = [], missing = [];
        for (const i of linked) {
          const id = await initTemplateFor(i, x.title);
          if (id) { if (!initIds.includes(id)) initIds.push(id); } else missing.push(i.name || i.initiative_template_id);
        }
        if (!initIds.length) {
          throw new Error(linked.length
            ? 'its initiative templates (' + missing.join(', ') + ') couldn’t be found or copied in the destination.'
            : 'it has no initiative templates, and ScalePad CS needs at least one.');
        }
        if (missing.length) out.warnings.push('Goal template "' + x.title + '" was copied without ' + missing.length + ' initiative template(s) that couldn’t be found or copied: ' + missing.join(', ') + '.');
        return (await tenantFetch('dest', '/cs/v1/goal-templates', { method: 'POST', body: { goal_template: {
          title: x.title, description: x.description || null, initiative_template_ids: initIds,
          outcome_ids: (x.outcomes || []).map((o) => maps.outcomes[o.outcome_id]).filter(Boolean),
        } } }))?.goal_template_id;
      } });
  });

  await step('agreementTemplates', async () => {
    if (!want.has('agreementTemplates')) return;
    const [s, d] = await Promise.all([tenantList('source', '/cs/v1/agreement-templates'), tenantList('dest', '/cs/v1/agreement-templates')]);
    await sync('agreementTemplates', s, d, { keyOf: (t) => t.name_display || t.title, srcId: (t) => t.agreement_template_id, dstId: (t) => t.agreement_template_id, creatable: own,
      create: async (t) => {
        const x = (await tenantFetch('source', '/cs/v1/agreement-templates/' + t.agreement_template_id))?.agreement_template || t;
        return (await tenantFetch('dest', '/cs/v1/agreement-templates', { method: 'POST', body: { agreement_template: {
          name_display: x.name_display || x.title, title: x.title || x.name_display, impact: x.impact || 'Unspecified', status: x.status || 'Active',
          billing_cycle: x.billing_cycle || 'Unknown', billing_cost_subunits: x.billing_cost_subunits || 0, billing_cost_type: x.billing_cost_type || 'Actual',
          notify_days_before_end_date: x.notify_days_before_end_date ?? 30, category: x.category || null, description: x.description || null,
          billing_number_of_seats: x.billing_number_of_seats == null ? null : Math.round(x.billing_number_of_seats),
          billing_is_auto_renew: x.billing_is_auto_renew ?? null, is_third_party: x.is_third_party ?? null,
        } } }))?.agreement_template_id;
      } });
  });

  await step('deliverableTemplates', async () => {
    const [s, d] = await Promise.all([tenantList('source', '/cs/v1/deliverables/templates'), tenantList('dest', '/cs/v1/deliverables/templates')]);
    // Components such as Assessments name source assessment templates by id: point them at the destination's copy
    // (matched by title, copied first when the destination doesn't have it).
    let tplIds = null;
    let destTpls = null;
    const srcTplTitle = new Map();
    const assessmentTemplateMap = async () => {
      if (tplIds) return tplIds;
      const [st, dt] = await Promise.all([tenantList('source', '/lifecycle-manager/v1/assessment-templates'), tenantList('dest', '/lifecycle-manager/v1/assessment-templates')]);
      destTpls = dt;
      tplIds = new Map();
      const byTitle = new Map(dt.map((x) => [tplNorm(x.title), x.assessment_template_id || x.id]));
      for (const x of st) {
        const id = x.assessment_template_id || x.id;
        srcTplTitle.set(id, x.title);
        if (byTitle.get(tplNorm(x.title))) tplIds.set(id, byTitle.get(tplNorm(x.title)));
      }
      return tplIds;
    };
    const remapConfig = async (value, tplName) => {
      if (typeof value === 'string') {
        const ids = await assessmentTemplateMap();
        if (ids.has(value)) return ids.get(value);
        if (srcTplTitle.has(value)) {
          const id = await tenantCopyTemplate(value, destTpls, (t) => maps.tags?.[t] || null);
          ids.set(value, id);
          out.warnings.push('Deliverable template "' + tplName + '": copied assessment template "' + srcTplTitle.get(value) + '", which it uses.');
          return id;
        }
        return value;
      }
      if (Array.isArray(value)) { const r = []; for (const v of value) r.push(await remapConfig(v, tplName)); return r; }
      if (value && typeof value === 'object') { const r = {}; for (const [k, v] of Object.entries(value)) r[k] = await remapConfig(v, tplName); return r; }
      return value;
    };
    await sync('deliverableTemplates', s, d, { keyOf: (t) => t.name, srcId: (t) => t.id, dstId: (t) => t.id, mapName: 'deliverableTemplates', creatable: (t) => t.is_custom !== false,
      create: async (t) => {
        const x = (await tenantFetch('source', '/cs/v1/deliverables/templates/' + t.id))?.deliverable_template || t;
        let dropped = 0;
        const sections = [];
        for (const sec of x.sections || []) {
          const components = [];
          // Vendor components point at the source tenant's integrations, which don't exist in the destination.
          for (const c of sec.components || []) {
            if (c.component_type_configuration?.type === 'Vendor') { dropped++; continue; }
            components.push({
              component_key: c.component_key, component_type_configuration: { type: c.component_type_configuration?.type || 'LifecycleManager' },
              configuration: c.configuration ? await remapConfig(c.configuration, x.name) : null, display_order: c.display_order ?? null,
            });
          }
          sections.push({
            section_key: sec.section_key, display_order: sec.display_order ?? 0, name: sec.name || null, summary: sec.summary || null,
            include_cover_page: sec.include_cover_page ?? true, use_landscape_cover_page: !!sec.use_landscape_cover_page, include_exec_summary: sec.include_exec_summary ?? true,
            components,
          });
        }
        if (dropped) out.warnings.push('Deliverable template "' + x.name + '": ' + dropped + ' integration component(s) left out; re-add them in the destination.');
        // A component ScalePad still refuses (its settings don't fit the destination) is left out, and named, rather than losing the template.
        for (let tries = 0; ; tries++) {
          try {
            const r = await tenantFetch('dest', '/cs/v1/deliverables/templates', { method: 'POST', body: { name: x.name, description: x.description || null, sections } });
            return r?.deliverable_template?.id;
          } catch (error) {
            const bad = error.message.match(/-> 422: Invalid configuration for component '([^']+)'/);
            if (!bad || tries > 5) throw error;
            let removed = 0;
            for (const sec of sections) {
              const before = sec.components.length;
              sec.components = sec.components.filter((c) => c.component_key !== bad[1]);
              removed += before - sec.components.length;
            }
            if (!removed) throw error;
            out.warnings.push('Deliverable template "' + x.name + '": the "' + bad[1] + '" component was left out because its settings don\'t fit the destination; add it again there.');
          }
        }
      } });
  });

  await step('roadmapTemplates', async () => {
    if (!want.has('roadmapTemplates')) return;
    const [s, d] = await Promise.all([tenantList('source', '/cs/v1/roadmap-templates'), tenantList('dest', '/cs/v1/roadmap-templates')]);
    const owner = (o) => (o?.kind === 'user' && mapUser(o.user_id) ? { kind: 'user', user_id: mapUser(o.user_id) } : null);
    await sync('roadmapTemplates', s, d, { keyOf: (t) => t.name, srcId: (t) => t.roadmap_template_id, dstId: (t) => t.roadmap_template_id, creatable: own,
      create: async (t) => {
        const x = (await tenantFetch('source', '/cs/v1/roadmap-templates/' + t.roadmap_template_id))?.roadmap_template || t;
        const its = (x.initiative_templates || []).filter((i) => maps.initiativeTemplates[i.initiative_template_id]).map((i) => ({
          initiative_template_id: maps.initiativeTemplates[i.initiative_template_id], target_quarter_offset: i.target_quarter_offset ?? null, default_owner: owner(i.default_owner),
        }));
        const manual = (x.manual_initiatives || []).map((m) => ({
          id: m.id, position: m.position ?? 0, target_quarter_offset: m.target_quarter_offset ?? null, default_owner: owner(m.default_owner),
          initiative_template: m.initiative_template ? { ...m.initiative_template, budget_line_items: cleanLines(m.initiative_template.budget_line_items), recurring_line_items: cleanLines(m.initiative_template.recurring_line_items), tag_ids: [], dependency_initiative_template_ids: [] } : null,
        }));
        if (!its.length && !manual.length) throw new Error('none of its initiatives exist in the destination; include Initiative templates.');
        const r = await tenantFetch('dest', '/cs/v1/roadmap-templates', { method: 'POST', body: { roadmap_template: {
          name: x.name, description_json: x.description_json || null, category: x.category || null, initiative_templates: its, manual_initiatives: manual,
          goal_template_ids: (x.goal_template_ids || []).map((g) => maps.goalTemplates[g]).filter(Boolean),
        } } });
        return r?.roadmap_template_id;
      } });
  });

  await chrome.storage.session.set({ [TENANT_MAPS_KEY]: maps });
  return out;
}

/**
 * Fill in a destination assessment from its source: answers, comments, summary and completion.
 * Answers are matched by category + question title (then by position), and criteria by response
 * label. Nothing is assumed to have saved: the destination is read back and every answer that is
 * missing, unmatched or unsaved is returned in `problems`. When repairing an earlier copy, one that
 * already has answers is left alone so edits made in the destination are kept.
 */
/**
 * The destination response for a source answer, matched by the response's text, never by its rating
 * alone: two responses can share a rating ("Needs Attention"), and a template edit can move a response
 * to another rating (N/A to Satisfactory). Returns null when no response has the same text, so the
 * question is left unanswered instead of guessing. A response with no text falls back to its rating,
 * but only when exactly one destination response has that rating and no text either.
 */
function tenantPickCriterion(sel, crit) {
  const text = (s) => String(s || '').replace(/\s+/g, ' ').trim().toLowerCase().replace(/[.\s]+$/, '');
  const want = text(sel.description || sel.custom_label);
  if (want) {
    const hits = crit.filter((x) => text(x.description || x.custom_label) === want);
    return hits.find((x) => text(x.label_key) === text(sel.label_key)) || hits[0] || null;
  }
  const bare = crit.filter((x) => !text(x.description || x.custom_label) && text(x.label_key) === text(sel.label_key));
  return bare.length === 1 ? bare[0] : null;
}

function tenantTicketLabel(t) {
  if (!t) return '';
  const v = t.ticket_link?.external_id || t.external_id || t.ticket_number || t.number || t.title || t.summary || '';
  return v ? String(v) : 'a ticket';
}

async function tenantReplayAnswers(detail, a, newId, repairing, force = false) {
  const norm = (s) => String(s || '').trim().toLowerCase();
  const warnings = [];
  const problems = [];
  const selOf = (q) => (q.criteria_list || []).find((x) => x.is_selected);
  const readDest = async () => (await tenantFetch('dest', '/lifecycle-manager/v1/assessments/' + newId))?.assessment || {};
  const inst = await readDest();
  const destQs = [];
  (inst.category_list || []).forEach((c, ci) => (c.question_list || []).forEach((q, qi) => destQs.push({ c, q, ci, qi })));
  if (repairing && !force && destQs.some(({ q }) => selOf(q))) return { skipped: true, warnings, problems };
  const byTitle = new Map(destQs.map(({ c, q }) => [norm(c.title) + '|' + norm(q.title), q]));
  const byPos = new Map(destQs.map(({ q, ci, qi }) => [ci + '|' + qi, q]));
  const evaluations = [];
  const comments = [];
  const lost = [];
  const unmatched = [];
  const tickets = [];
  (detail.category_list || []).forEach((c, ci) => (c.question_list || []).forEach((q, qi) => {
    const sel = selOf(q);
    const label = (c.title || 'Category ' + (ci + 1)) + ' / ' + (q.title || 'Question ' + (qi + 1));
    if (q.linked_ticket) tickets.push(label + ' (ticket ' + tenantTicketLabel(q.linked_ticket) + ')');
    let t = byTitle.get(norm(c.title) + '|' + norm(q.title));
    if (!t) {
      const p = byPos.get(ci + '|' + qi);
      if (p && (!p.title || !q.title || norm(p.title) === norm(q.title))) t = p;
    }
    if (!t) { if (sel) lost.push(label); return; }
    if (sel) {
      const tc = tenantPickCriterion(sel, t.criteria_list || []);
      if (tc) evaluations.push({ question_id: t.assessment_question_id, selected_criteria_id: tc.assessment_criterion_id });
      else unmatched.push({ label, text: String(sel.description || sel.custom_label || sel.display_label || '').replace(/\s+/g, ' ').trim(), had: !!selOf(t) });
    }
    const pub = typeof q.public_comment === 'string' ? q.public_comment : q.public_comment?.comment_plain_text;
    if (pub) comments.push({ id: t.assessment_question_id, kind: 'public', text: pub });
    const ic = q.internal_comments;
    const internal = (Array.isArray(ic) ? ic : ic ? [ic] : []).map((x) => (typeof x === 'string' ? x : x?.comment_plain_text || x?.comment)).filter(Boolean).join('\n');
    if (internal) comments.push({ id: t.assessment_question_id, kind: 'internal', text: internal });
  }));
  // ScalePad refuses answers on a completed assessment ("not in a state that allows evaluation"),
  // which is what a re-applied copy usually is. Reopen it first; it is completed again below.
  const wasDone = inst.status === 'Completed' || !!inst.completed_at || inst.is_completed === true;
  let reopened = false;
  if (wasDone && (evaluations.length || comments.length)) {
    reopened = !!(await attempt(problems, 'Reopen to update answers', () => tenantFetch('dest', '/lifecycle-manager/v1/assessments/' + newId + '/completion-status', { method: 'PUT', body: { is_completed: false } })));
  }
  let sent = true;
  for (let i = 0; i < evaluations.length; i += 25) {
    const ok = await attempt(problems, 'Answers', () => tenantFetch('dest', '/lifecycle-manager/v1/assessments/' + newId + '/evaluate', { method: 'PUT', body: { question_evaluations: evaluations.slice(i, i + 25) } }));
    if (!ok) sent = false;
  }
  if (sent && evaluations.length) {
    const saved = new Map();
    for (const c of (await readDest()).category_list || []) for (const q of c.question_list || []) { const s = selOf(q); if (s) saved.set(q.assessment_question_id, s.assessment_criterion_id); }
    const missing = evaluations.filter((e) => saved.get(e.question_id) !== e.selected_criteria_id).length;
    if (missing) problems.push(missing + ' of ' + evaluations.length + ' answer(s) were sent but are not saved on the destination assessment');
  }
  // Re-running can't fix these: the destination template no longer has the question or the response.
  // They are reported and left unanswered for a person to answer.
  const list = (xs) => xs.slice(0, 8).join('; ') + (xs.length > 8 ? '; and ' + (xs.length - 8) + ' more' : '');
  if (lost.length) warnings.push(lost.length + ' answer(s) left unanswered: the destination template has no matching question (' + list(lost) + ')');
  if (unmatched.length) warnings.push(unmatched.length + ' answer(s) left unanswered: no response in the destination has the same text (' + list(unmatched.map((u) => u.label + ': "' + u.text.slice(0, 90) + '"')) + ')');
  const stale = unmatched.filter((u) => u.had).map((u) => u.label);
  if (force && stale.length) warnings.push(stale.length + ' question(s) still show an earlier answer the copy could not confirm; check them by hand (' + list(stale) + ')');
  if (tickets.length) warnings.push(tickets.length + ' question(s) were linked to a PSA ticket. ScalePad can only create a new ticket for a question, not link an existing one, so link these by hand (' + list(tickets) + ')');
  for (const cm of comments) await attempt(warnings, cm.kind + ' comment', () => tenantFetch('dest', '/lifecycle-manager/v1/assessments/' + newId + '/questions/' + cm.id + '/comment/' + cm.kind, { method: 'PUT', body: { comment_plain_text: cm.text.slice(0, 1000) } }));
  if (detail.internal_comment) await attempt(warnings, 'Summary', () => tenantFetch('dest', '/lifecycle-manager/v1/assessments/' + newId + '/internal-comment', { method: 'PUT', body: { internal_comment: String(detail.internal_comment).slice(0, 1000) } }));
  if (a.status === 'Completed' || a.completed_at || reopened) await attempt(warnings, 'Mark complete', () => tenantFetch('dest', '/lifecycle-manager/v1/assessments/' + newId + '/completion-status', { method: 'PUT', body: { is_completed: true } }));
  // Answers go in batches, so one refusal can repeat; report each message once.
  return { skipped: false, warnings: [...new Set(warnings)], problems: [...new Set(problems)] };
}

/**
 * Migrate one client. payload: { src:{id,name}, dst:{id,name}, objects:{initiatives,goals,notes,assessments,…}, primaryUserId }
 * Returns per-type counts, warnings, and errors. Never re-creates anything already in the ledger.
 */
const tenantProductCache = new Map();
// ----- meeting contact attendees -----
// A contact attendee is matched to the destination client's own contact: by email first, then by full name.
// The same person can be synced twice (for example from a PSA and from Microsoft 365), so a match picks
// one real contact id rather than an email that may point at two records.
function tenantNormName(value) { return String(value || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim(); }
function tenantContactName(d) { return d?.name?.full || [d?.name?.first, d?.name?.last].filter(Boolean).join(' ') || d?.label || ''; }
function tenantContactEmail(d) { return String(d?.contact_info?.email || d?.email || '').trim().toLowerCase(); }
function tenantMatchContact(attendee, list) {
  const email = String(attendee?.email || '').trim().toLowerCase();
  if (email) {
    const hits = list.filter((d) => tenantContactEmail(d) === email);
    if (hits.length) return hits[0];
  }
  const name = tenantNormName(attendee?.label);
  if (name) {
    const hits = list.filter((d) => tenantNormName(tenantContactName(d)) === name);
    if (hits.length) return hits[0];
  }
  return null;
}
async function tenantClientContacts(side, clientId) {
  const out = [];
  let cursor = null;
  for (let page = 0; page < 50; page++) {
    const path = '/core/v1/contacts?filter[client.id]=eq:' + encodeURIComponent(clientId) + '&page_size=200' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : '');
    const res = await tenantFetch(side, path, { method: 'POST', body: {} });
    out.push(...(res?.data || []));
    cursor = res?.next_cursor;
    if (!cursor) break;
  }
  return out;
}

async function tenantMigrateClient({ src, dst, objects, primaryUserId, userMap, options = {} }) {
  const ledger = await tenantLedger();
  const out = { counts: {}, warnings: [], errors: [] };
  const { [TENANT_SOURCE_KEY]: sourceKey } = await chrome.storage.session.get(TENANT_SOURCE_KEY);
  const sameTenant = sourceKey === (await getConfig()).apiKey;
  // Source owner/evaluator -> destination user via the reviewed matching; fallback is the chosen user.
  const resolveUser = (sourceId, sourceEmail, label, recordName) => {
    if (!sourceId && !sourceEmail) return primaryUserId || null;
    if (sameTenant && sourceId) return sourceId;
    const mapped = (sourceId && userMap?.byId?.[sourceId]) || (sourceEmail && userMap?.byEmail?.[String(sourceEmail).toLowerCase()]);
    if (mapped) return mapped;
    out.warnings.push(recordName + " — " + label + " \"" + (sourceEmail || sourceId) + "\" has no matching destination user; " + (primaryUserId ? "assigned the default user." : "left unassigned."));
    return primaryUserId || null;
  };
  // Drop ledger entries whose destination record was deleted since the last run, so those records are copied again.
  {
    const OBJ_LEDGER = { initiatives: 'initiative', goals: 'goal', notes: 'note', assessments: 'assessment', meetings: 'meeting', tasks: 'task', agreements: 'agreement', deliverables: 'deliverable' };
    const want = new Set(Object.keys(OBJ_LEDGER).filter((k) => objects[k]).map((k) => OBJ_LEDGER[k]));
    if (objects.extras || objects.linkGoals) { want.add('initiative'); want.add('goal'); }
    const healed = await healLedger(dst.id, [...want]).catch(() => 0);
    if (healed) { for (const k of Object.keys(ledger)) delete ledger[k]; Object.assign(ledger, await tenantLedger()); out.warnings.push(healed + ' earlier-migrated record(s) no longer exist in the destination, so they are being copied again.'); }
  }
  const filt = (type) => '/lifecycle-manager/v1/' + type + '?filter%5Bclient.id%5D=' + encodeURIComponent(src.id);
  // A source list the licence doesn't cover has nothing to copy: note it and carry on with the other types.
  const srcList = async (path, label) => {
    try { return await tenantPages('source', path); }
    catch (error) {
      const f = error.message.match(/-> 403: .*Permissions missing: (Feature\w+)/);
      if (!f) throw error;
      // ScalePad can refuse the client-filtered list with a licence error while the unfiltered list works
      // (seen on /lifecycle-manager/v1/assessments): list everything and keep this client's records.
      const unfiltered = path.replace(/[?&]filter%5Bclient\.id%5D=[^&]*/, (m) => (m[0] === '?' ? '?' : '')).replace(/\?&/, '?').replace(/\?$/, '');
      if (unfiltered !== path) {
        try {
          const all = await tenantPages('source', unfiltered);
          return all.filter((r) => (r.client?.id || r.client_key?.id || r.client_id) === src.id);
        } catch (e2) { if (!/-> 403/.test(e2.message)) throw e2; }
      }
      out.warnings.push(label + ' skipped: the source tenant\'s ScalePad licence for this client doesn\'t include them (' + f[1] + ').');
      return [];
    }
  };
  const clientFilter = 'filter%5Bclient.id%5D=eq%3A' + encodeURIComponent(src.id);
  const bump = (type, key) => { out.counts[type] = out.counts[type] || { created: 0, skipped: 0, failed: 0 }; out.counts[type][key]++; };
  const initiativeMap = {};
  const goalMap = {};
  // Destination id of any record copied for this client pair, in this run or an earlier one.
  const dstOf = (type, srcId) => (srcId ? ledger[dst.id + '|' + type + '|' + srcId] || null : null);
  const record = async (lk, id) => { ledger[lk] = id; await tenantRecord(lk, id); };
  // Source user id -> destination user key, without warnings (attendees and assignees are optional).
  const mapUserQuiet = (id, email) => {
    if (sameTenant && id) return id;
    return (id && userMap?.byId?.[id]) || (email && userMap?.byEmail?.[String(email).toLowerCase()]) || null;
  };
  // Account-level ids (tags, statuses, meeting types, templates) from the run's account setup step.
  const { [TENANT_MAPS_KEY]: maps = {} } = sameTenant ? {} : await chrome.storage.session.get(TENANT_MAPS_KEY);
  const mapId = (kind, id) => (!id ? null : sameTenant ? id : maps[kind]?.[id] || null);
  // Source product (catalog item) -> destination product with the same SKU. Catalogs are synced from the PSA in each tenant, so ids differ but SKUs match.
  const unwrap = (r) => (r && (r.product || r.data || r)) || null;
  const destProduct = async (srcProductId) => {
    if (!srcProductId) return null;
    if (sameTenant) return { id: srcProductId };
    if (tenantProductCache.has(srcProductId)) return tenantProductCache.get(srcProductId);
    let found = null;
    try {
      const sp = unwrap(await tenantFetch('source', '/cs/v1/products/' + encodeURIComponent(srcProductId)));
      const sku = sp?.source_product_identifier;
      if (sku) {
        let q = '/cs/v1/products?filter%5Bsource_product_identifier%5D=eq%3A' + encodeURIComponent(sku);
        if (sp.source_system) q += '&filter%5Bsource_system%5D=eq%3A' + encodeURIComponent(sp.source_system);
        const list = await tenantFetch('dest', q);
        const rows = list?.data || list?.products || [];
        const hit = rows.find((r) => r.source_product_identifier === sku) || rows[0];
        if (hit) found = { id: hit.id, sku, name: hit.name };
        else found = { missing: true, sku, name: sp.name };
      } else found = { missing: true, sku: null, name: sp?.name };
    } catch (error) { found = { missing: true, sku: null, error: error.message }; }
    tenantProductCache.set(srcProductId, found);
    return found;
  };
  // After the budget lines are written, re-apply each line's product by SKU through the unified items endpoint.
  const reapplyProducts = async (srcInitId, dstInitId, label) => {
    const srcItems = (await tenantFetch('source', '/cs/v1/initiatives/' + srcInitId + '/items').catch(() => null))?.data || [];
    const withProduct = srcItems.filter((i) => i.product_id);
    if (!withProduct.length) return;
    const dstItems = (await tenantFetch('dest', '/cs/v1/initiatives/' + dstInitId + '/items').catch(() => null))?.data || [];
    if (!dstItems.length) return;
    const sig = (i) => [String(i.label || '').trim().toLowerCase(), Number(i.cost_subunits ?? 0), !!i.is_recurring].join('|');
    const pool = new Map();
    for (const i of withProduct) { const k = sig(i); pool.set(k, [...(pool.get(k) || []), i]); }
    let applied = 0; const missing = new Set();
    const items = [];
    for (const di of dstItems) {
      const { created_at, updated_at, product, ...rest } = di;
      const list = pool.get(sig(di));
      const si = list?.shift();
      if (si && !di.product_id) {
        const p = await destProduct(si.product_id);
        if (p?.id) { rest.product_id = p.id; applied++; }
        else missing.add(p?.sku || p?.name || si.product_id);
      }
      if (!Array.isArray(rest.assigned_hardware_keys)) rest.assigned_hardware_keys = [];
      items.push(rest);
    }
    if (applied) await tenantFetch('dest', '/cs/v1/initiatives/' + dstInitId + '/items', { method: 'PUT', body: { items } });
    if (applied) bump('budget products', 'created');
    if (missing.size) out.warnings.push(label + ' — product SKU not found in the destination catalog: ' + [...missing].join(', ') + ' (line left as "No product").');
  };

  if (objects.initiatives) tenantPhase('Copying initiatives');
  if (objects.initiatives) {
    const rows = await srcList('/lifecycle-manager/v2/initiatives?filter%5Bclient.id%5D=eq%3A' + encodeURIComponent(src.id) + '&include_internal=true&include_unscheduled=true', 'Initiatives');
    for (const it of rows) {
      const lk = dst.id + '|initiative|' + it.id;
      if (ledger[lk]) { initiativeMap[it.id] = ledger[lk]; bump('initiatives', 'skipped'); continue; }
      try {
        const detail = await tenantFetch('source', '/cs/v1/initiatives/' + it.id).catch(() => null);
        const d = detail?.initiative || detail || {};
        const created = await tenantFetch('dest', '/cs/v1/initiatives', { method: 'POST', body: {
          client_key: { id: dst.id, name: dst.name }, name: it.name,
          executive_summary_json: d.executive_summary_json || null,
        } });
        const id = created.id;
        await record(lk, id);
        initiativeMap[it.id] = id;
        const w = [];
        const put = (label, path, body) => attempt(w, label, () => tenantFetch('dest', '/cs/v1/initiatives/' + id + path, { method: 'PUT', body }));
        if (it.status) await put('Status', '/status', { status: mapId('statuses', it.status) || it.status });
        if (it.priority) await put('Priority', '/priority', { priority: it.priority });
        if (it.fiscal_quarter?.year) await put('Schedule', '/schedule', clampSchedule({ fiscal_quarter: { year: it.fiscal_quarter.year, quarter: it.fiscal_quarter.quarter } }).body);
        else if (it.target_start_date && it.target_end_date) await put('Schedule', '/schedule', clampSchedule({ target_start_date: it.target_start_date, target_end_date: it.target_end_date, target_precision: it.target_precision || 'Month' }).body);
        if (it.budget?.line_items?.length) await put('Budget', '/budget', { budget_line_items: cleanLines(it.budget.line_items) });
        if (it.budget?.recurring_line_items?.length) await put('Recurring', '/recurring', { recurring_line_items: cleanLines(it.budget.recurring_line_items) });
        if (it.budget?.line_items?.length || it.budget?.recurring_line_items?.length) await attempt(w, 'Budget products (by SKU)', () => reapplyProducts(it.id, id, 'Budget'));
        const owner = resolveUser(it.assigned_user_id || it.assigned_user?.id || d.assigned_user_id || d.assigned_user?.id || null,
          it.assigned_user?.email || d.assigned_user?.email || null, "Owner", it.name);
        if (owner) await put('Owner', '/assigned-user', { assigned_user_id: owner });
        for (const x of w) out.warnings.push(it.name + ' — ' + x);
        bump('initiatives', 'created');
      } catch (error) { bump('initiatives', 'failed'); out.errors.push('Initiative "' + it.name + '": ' + error.message); }
      await sleep(120);
    }
  }

  if (objects.goals) tenantPhase('Copying goals');
  if (objects.goals) {
    for (const g of await srcList(filt('goals'), 'Goals')) {
      const lk = dst.id + '|goal|' + g.id;
      if (ledger[lk]) { goalMap[g.id] = ledger[lk]; bump('goals', 'skipped'); continue; }
      try {
        const created = await tenantFetch('dest', '/lifecycle-manager/v1/goals', { method: 'POST', body: {
          client_key: { id: dst.id }, title: g.title, description: g.description || '', status: g.status || 'OnTrack', target_period: g.period || g.target_period || null,
        } });
        const id = created.id || created.goal_id;
        await record(lk, id);
        goalMap[g.id] = id;
        bump('goals', 'created');
      } catch (error) { bump('goals', 'failed'); out.errors.push('Goal "' + g.title + '": ' + error.message); }
      await sleep(120);
    }
  }

  if (objects.notes) tenantPhase('Copying notes');
  if (objects.notes) {
    for (const n of await srcList(filt('notes'), 'Notes')) {
      const nid = n.note_id || n.id;
      const lk = dst.id + '|note|' + nid;
      if (ledger[lk]) { bump('notes', 'skipped'); continue; }
      try {
        const created = await tenantFetch('dest', '/lifecycle-manager/v1/notes', { method: 'POST', body: { client_key: { id: dst.id }, title: n.title || null, description_json: tenantNoteBody(n) } });
        await record(lk, created.id || created.note_id);
        bump('notes', 'created');
      } catch (error) { bump('notes', 'failed'); out.errors.push('Note "' + (n.title || nid) + '": ' + error.message); }
      await sleep(120);
    }
  }

  if (objects.assessments) tenantPhase('Copying assessments');
  if (objects.assessments) {
    const destTemplates = (await tenantFetch('dest', '/lifecycle-manager/v1/assessment-templates'))?.data || [];
    for (const a of await srcList(filt('assessments'), 'Assessments')) {
      const lk = dst.id + '|assessment|' + a.id;
      const ak = dst.id + '|assessmentAnswers|' + a.id; // written only once the answers are confirmed saved
      const reapply = !!options.reapplyAnswers && !!ledger[lk];
      if (ledger[lk] && ledger[ak] && !reapply) { bump('assessments', 'skipped'); continue; }
      try {
        const detail = (await tenantFetch('source', '/lifecycle-manager/v1/assessments/' + a.id))?.assessment;
        const repairing = !!ledger[lk];
        let newId = ledger[lk];
        if (!repairing) {
          const evaluatorId = resolveUser(detail.evaluate_user_id || detail.evaluate_user?.id || a.evaluate_user_id || null,
            detail.evaluate_user?.email || detail.evaluate_user?.contact_info?.email || null, "Evaluator", a.title);
          if (!evaluatorId) throw new Error('Choose a destination evaluating user.');
          const templateId = await tenantCopyTemplate(detail.assessment_template_id, destTemplates, (id) => mapId('tags', id));
          const created = await tenantFetch('dest', '/lifecycle-manager/v1/assessments', { method: 'POST', body: {
            client_key: { id: dst.id }, title: a.title, assessment_template_id: templateId,
            evaluate_user_id: evaluatorId, evaluate_at: detail.evaluated_at || a.evaluated_at || a.completed_at || new Date().toISOString(),
          } });
          newId = created.id;
          await record(lk, newId);
        }
        const replay = await tenantReplayAnswers(detail, a, newId, repairing, reapply);
        for (const x of replay.warnings) out.warnings.push(a.title + ' — ' + x);
        if (replay.problems.length) {
          // Not recorded as complete, so the next run repairs this copy instead of skipping or duplicating it.
          for (const p of replay.problems) out.errors.push('Assessment "' + a.title + '": ' + p + '. Run again to retry the answers.');
          bump('assessments', 'failed');
        } else {
          await record(ak, 'ok');
          bump(repairing ? 'assessment answers' : 'assessments', replay.skipped ? 'skipped' : 'created');
        }
      } catch (error) { bump('assessments', 'failed'); out.errors.push('Assessment "' + a.title + '": ' + error.message); }
      await sleep(120);
    }
  }

  // ----- Phase 2 client records -----
  const createdMeetings = [];
  let outlookNoted = false;
  let destContacts = null;
  let contactListNoted = false;
  const loadDestContacts = async () => {
    if (destContacts) return destContacts;
    try { destContacts = await tenantClientContacts('dest', dst.id); }
    catch (error) {
      destContacts = [];
      if (!contactListNoted) { contactListNoted = true; out.warnings.push('Meetings — could not list the destination client\'s contacts (' + error.message + '); customer attendees are matched by email only.'); }
    }
    return destContacts;
  };
  // Source contact attendees -> [{ key, name }] for the destination, plus the names with no destination contact.
  const resolveContactAttendees = async (attendees) => {
    const keys = [];
    const missing = [];
    const seen = new Set();
    if (sameTenant) {
      for (const c of attendees) if (c?.id && !c.is_deleted && !seen.has(c.id)) { seen.add(c.id); keys.push({ key: { id: c.id }, id: c.id, email: tenantContactEmail(c), name: c.label || c.email || c.id }); }
      return { keys, missing };
    }
    const list = attendees.length ? await loadDestContacts() : [];
    for (const c of attendees) {
      const name = c?.label || c?.email || c?.id || 'Unknown contact';
      const hit = list.length ? tenantMatchContact(c, list) : null;
      if (hit) {
        if (!seen.has(hit.id)) { seen.add(hit.id); keys.push({ key: { id: hit.id }, id: hit.id, email: tenantContactEmail(hit), name }); }
      } else if (!list.length && c?.email && !c.is_deleted) {
        // No contact list to match against: fall back to the email lookup the API offers.
        const email = String(c.email).trim().toLowerCase();
        if (!seen.has(email)) { seen.add(email); keys.push({ key: { email: c.email, client_key: { id: dst.id } }, id: null, email, name }); }
      } else if (!c?.is_deleted) missing.push(name);
    }
    return { keys, missing };
  };
  // Add every resolved contact the destination meeting does not have yet; returns the names that still did not land.
  const syncContactAttendees = async (meetingId, keys) => {
    const mp = '/cs/v1/meetings/' + meetingId;
    const present = async () => {
      const got = (await tenantFetch('dest', mp).catch(() => null))?.meeting?.contact_attendees || [];
      return { ids: new Set(got.map((c) => c.id)), emails: new Set(got.map((c) => tenantContactEmail(c)).filter(Boolean)) };
    };
    const has = (p, k) => (k.id && p.ids.has(k.id)) || (k.email && p.emails.has(k.email));
    let p = await present();
    const toAdd = keys.filter((k) => !has(p, k));
    if (!toAdd.length) return { added: 0, failed: [] };
    try { await tenantFetch('dest', mp + '/attendees/contacts', { method: 'POST', body: { contact_keys: toAdd.map((k) => k.key) } }); }
    catch {
      // One bad key must not drop the rest: add them one at a time.
      for (const k of toAdd) { try { await tenantFetch('dest', mp + '/attendees/contacts', { method: 'POST', body: { contact_keys: [k.key] } }); } catch { /* reported below */ } }
    }
    p = await present();
    const failed = toAdd.filter((k) => !has(p, k)).map((k) => k.name);
    return { added: toAdd.length - failed.length, failed };
  };
  const attendeeWarnings = (title, missing, failed) => {
    if (missing.length) out.warnings.push('Meeting "' + title + '" — no matching contact in the destination client for: ' + missing.join(', ') + '. Add them to the client, then run again.');
    if (failed.length) out.warnings.push('Meeting "' + title + '" — the destination did not accept these attendees: ' + failed.join(', ') + '.');
  };

  if (objects.meetings) tenantPhase('Copying meetings');
  if (objects.meetings) {
    for (const m of await srcList('/cs/v1/meetings?' + clientFilter, 'Meetings')) {
      const lk = dst.id + '|meeting|' + m.id;
      if (ledger[lk]) {
        bump('meetings', 'skipped');
        if (typeof ledger[lk] === 'string') createdMeetings.push([m.id, ledger[lk], m.title || 'Meeting']);
        // Copied on an earlier run: bring over any customer attendees that copy is missing.
        if (typeof ledger[lk] === 'string' && !sameTenant) {
          try {
            const x = (await tenantFetch('source', '/cs/v1/meetings/' + m.id))?.meeting || m;
            const { keys, missing } = await resolveContactAttendees(x.contact_attendees || []);
            const r = keys.length ? await syncContactAttendees(ledger[lk], keys) : { added: 0, failed: [] };
            if (r.added) bump('meetings with attendees restored', 'created');
            attendeeWarnings(x.title || 'Meeting', missing, r.failed);
          } catch { /* the meeting copy itself is fine; attendees are retried on the next run */ }
        }
        continue;
      }
      try {
        const x = (await tenantFetch('source', '/cs/v1/meetings/' + m.id))?.meeting || m;
        const ob = x.owned_by;
        const obId = typeof ob === 'string' ? ob : ob?.id;
        const obEmail = typeof ob === 'object' ? ob?.email : null;
        const owner = obId || obEmail ? (mapUserQuiet(obId, obEmail) || primaryUserId) : null;
        const contacts = await resolveContactAttendees(x.contact_attendees || []);
        const body = {
          client_key: { id: dst.id }, title: x.title || 'Meeting', type: mapId('meetingTypes', x.meeting_type?.meeting_type_id),
          starts_at: x.starts_at || null, ends_at: x.ends_at || null, agenda_json: x.agenda_json || null,
          owned_by: owner ? { id: owner } : null,
          user_attendee_keys: (x.user_attendee_ids || []).map((u) => mapUserQuiet(u, null)).filter(Boolean).map((id) => ({ id })),
          contact_attendee_keys: contacts.keys.map((k) => k.key),
          external_attendees: (x.external_attendees || []).filter(Boolean),
          outlook_linking_disabled: true, // copies must not create calendar events
        };
        if (outlookNoted) delete body.outlook_linking_disabled;
        let created;
        const post = async (b) => {
          try { return await tenantFetch('dest', '/cs/v2/meetings', { method: 'POST', body: b }); }
          catch (error) {
            // Only the meeting owner may set the Outlook flags; for anyone else, leave them to the owner's own setting.
            if (!/-> 403: .*outlook_/i.test(error.message) || !('outlook_linking_disabled' in b)) throw error;
            const { outlook_linking_disabled, ...rest } = b;
            if (!outlookNoted) { outlookNoted = true; out.warnings.push('Meetings — Outlook sync for the copies follows each owner\'s own Outlook setting (only the owner can change it).'); }
            delete body.outlook_linking_disabled;
            return tenantFetch('dest', '/cs/v2/meetings', { method: 'POST', body: rest });
          }
        };
        try { created = await post(body); }
        catch (error) {
          if (!body.contact_attendee_keys.length || !/-> (400|404|422)/.test(error.message)) throw error;
          // One unknown contact must not drop everyone: create without contacts, then add them below.
          created = await post({ ...body, contact_attendee_keys: [] });
        }
        await record(lk, created.id);
        createdMeetings.push([m.id, created.id, body.title]);
        const mp = '/cs/v1/meetings/' + created.id;
        // Verify what the destination stored and add any contact that did not land.
        const synced = contacts.keys.length ? await syncContactAttendees(created.id, contacts.keys) : { failed: [] };
        attendeeWarnings(body.title, contacts.missing, synced.failed);
        if (x.is_complete) {
          const setDone = () => tenantFetch('dest', mp + '/completion-status', { method: 'PUT', body: { is_completed: true } });
          await attempt(out.warnings, 'Meeting "' + body.title + '" complete', setDone);
          const stuck = (await tenantFetch('dest', mp).catch(() => null))?.meeting;
          if (stuck && stuck.is_complete === false) {
            await sleep(400);
            await attempt(out.warnings, 'Meeting "' + body.title + '" complete (retry)', setDone);
            const again = (await tenantFetch('dest', mp).catch(() => null))?.meeting;
            if (again && again.is_complete === false) out.warnings.push('Meeting "' + body.title + '" — could not be marked Completed in the destination.');
          }
        }
        bump('meetings', 'created');
      } catch (error) { bump('meetings', 'failed'); out.errors.push('Meeting "' + (m.title || m.id) + '": ' + error.message); }
      await sleep(120);
    }
    // Links from every copied meeting (this run or an earlier one) to its initiatives, goals and note.
    // Only links the destination copy is missing are added, so a re-run repairs meetings copied before.
    tenantPhase('Linking meetings to notes, initiatives and goals');
    const unlinked = { initiative: 0, goal: 0 };
    for (const [srcM, dstM, title] of createdMeetings) {
      let srcLinks;
      try {
        srcLinks = await Promise.all(['initiatives', 'goals', 'notes'].map((k) => tenantFetch('source', '/cs/v1/meetings/' + srcM + '/' + k)));
      } catch (error) { out.warnings.push('Meeting "' + title + '" — could not read its linked items in the source (' + error.message + '); run again to link them.'); continue; }
      const [inits, goals, notes] = srcLinks;
      const [dI, dG, dN] = await Promise.all(['initiatives', 'goals', 'notes'].map((k) => tenantFetch('dest', '/cs/v1/meetings/' + dstM + '/' + k).catch(() => null)));
      const hasI = new Set(dI?.initiative_ids || []);
      const hasG = new Set(dG?.goal_ids || []);
      const hasN = new Set((dN?.data || []).map((n) => n.note_id));
      for (const i of inits?.initiative_ids || []) {
        const d = dstOf('initiative', i);
        if (!d) { unlinked.initiative++; continue; }
        if (hasI.has(d)) continue;
        const ok = await attempt(out.warnings, 'Meeting "' + title + '" — link initiative', () => tenantFetch('dest', '/cs/v1/meetings/' + dstM + '/initiatives/' + d, { method: 'POST' }));
        if (ok !== null) bump('meeting links', 'created');
      }
      for (const g of goals?.goal_ids || []) {
        const d = dstOf('goal', g);
        if (!d) { unlinked.goal++; continue; }
        if (hasG.has(d)) continue;
        const ok = await attempt(out.warnings, 'Meeting "' + title + '" — link goal', () => tenantFetch('dest', '/cs/v1/meetings/' + dstM + '/goals/' + d, { method: 'POST' }));
        if (ok !== null) bump('meeting links', 'created');
      }
      for (const n of notes?.data || []) {
        const nlk = dst.id + '|note|' + n.note_id;
        let d = dstOf('note', n.note_id);
        // A meeting's note may not be in the client's notes list, so copy it here when it wasn't copied.
        if (!d) {
          try {
            const created = await tenantFetch('dest', '/lifecycle-manager/v1/notes', { method: 'POST', body: { client_key: { id: dst.id }, title: n.title || null, description_json: tenantNoteBody(n) } });
            d = created.id || created.note_id;
            await record(nlk, d);
            bump('notes', 'created');
          } catch (error) { out.warnings.push('Meeting "' + title + '" — its note could not be copied (' + error.message + ').'); continue; }
        }
        if (hasN.has(d)) continue;
        if (hasN.size) { out.warnings.push('Meeting "' + title + '" — the destination copy already has a different note linked (a meeting holds one note), so "' + (n.title || 'Note') + '" was left unlinked.'); continue; }
        const ok = await attempt(out.warnings, 'Meeting "' + title + '" — link note', () => tenantFetch('dest', '/cs/v1/meetings/' + dstM + '/notes/' + d, { method: 'POST' }));
        if (ok !== null) { bump('meeting links', 'created'); hasN.add(d); }
      }
      await sleep(80);
    }
    if (unlinked.initiative || unlinked.goal) out.warnings.push('Meetings — ' + [unlinked.initiative && unlinked.initiative + ' linked initiative(s)', unlinked.goal && unlinked.goal + ' linked goal(s)'].filter(Boolean).join(' and ') + ' were not linked because they haven\'t been copied for this client. Include Initiatives and Goals in the run, then run again.');
  }

  if (objects.tasks) tenantPhase('Copying tasks');
  if (objects.tasks) {
    for (const t of await srcList('/app/v1/tasks?' + clientFilter, 'Tasks')) {
      const tid = t.engagement_action_id || t.id;
      const lk = dst.id + '|task|' + tid;
      if (ledger[lk]) { bump('tasks', 'skipped'); continue; }
      try {
        // Assignees first, then the task's creator, then the default assigned user.
        let assignees = (t.assigned_user_ids || []).map((u) => mapUserQuiet(u, null)).filter(Boolean);
        if (!assignees.length && t.created_by_user_id) assignees = [mapUserQuiet(t.created_by_user_id, null)].filter(Boolean);
        if (!assignees.length && primaryUserId) assignees = [primaryUserId];
        const created = await tenantFetch('dest', '/app/v1/tasks', { method: 'POST', body: {
          client_key: { id: dst.id }, title: t.title || 'Task', description_json: t.description_json || null,
          assigned_user_ids: assignees.map((id) => ({ id })), due_at: t.due_at || null,
        } });
        const id = created.id;
        await record(lk, id);
        const w = [];
        if (t.is_completed) await attempt(w, 'Completed', () => tenantFetch('dest', '/app/v1/tasks/' + id + '/completion-status', { method: 'PUT', body: { is_completed: true } }));
        if (t.is_pinned) await attempt(w, 'Pinned', () => tenantFetch('dest', '/app/v1/tasks/' + id + '/pin', { method: 'PUT', body: { is_pinned: true } }));
        const li = dstOf('initiative', t.initiative_links?.initiative_id);
        if (li) await attempt(w, 'Link to initiative', () => tenantFetch('dest', '/cs/v1/initiatives/' + li + '/tasks/' + id, { method: 'POST' }));
        for (const g of t.goal_links || []) { const d = dstOf('goal', g.goal_id); if (d) await attempt(w, 'Link to goal', () => tenantFetch('dest', '/cs/v1/goals/' + d + '/tasks/' + id, { method: 'POST' })); }
        for (const ml of t.meeting_links || []) { const d = dstOf('meeting', ml.meeting_id); if (d) await attempt(w, 'Link to meeting', () => tenantFetch('dest', '/cs/v1/meetings/' + d + '/tasks/' + id, { method: 'POST' })); }
        for (const x of w) out.warnings.push('Task "' + t.title + '" — ' + x);
        bump('tasks', 'created');
      } catch (error) { bump('tasks', 'failed'); out.errors.push('Task "' + (t.title || tid) + '": ' + error.message); }
      await sleep(120);
    }
  }

  if (objects.agreements) tenantPhase('Copying agreements');
  if (objects.agreements) {
    let synced = 0; let destAgreementNames = null; const syncedNames = [];
    const srcListDest = async (path) => { try { return await tenantPages('dest', path); } catch { return []; } };
    for (const a of await srcList('/cs/v1/agreements?' + clientFilter, 'Agreements')) {
      // PSA-synced agreements arrive through the destination's own PSA sync; only manual ones are copied.
      const looksSynced = (r) => (r.source && r.source !== 'Manual') || !!(r.external_id || r.last_synced_at || r.parent_agreement_external_id);
      const whySynced = (r) => (r.source && r.source !== 'Manual' ? 'source ' + r.source : r.external_id ? 'has a PSA id' : r.last_synced_at ? 'has a sync date' : 'has a PSA parent agreement');
      if (options.skipSyncedAgreements !== false && looksSynced(a)) { synced++; syncedNames.push((a.name || a.id) + ' [' + whySynced(a) + ']'); continue; }
      const lk = dst.id + '|agreement|' + a.id;
      if (ledger[lk]) { bump('agreements', 'skipped'); continue; }
      try {
        const x = (await tenantFetch('source', '/cs/v1/agreements/' + a.id))?.agreement || a;
        if (options.skipSyncedAgreements !== false && looksSynced(x)) { synced++; syncedNames.push((x.name || a.name || a.id) + ' [' + whySynced(x) + ']'); continue; }
        // Duplicate guard: an agreement with the same name already on the destination client is left alone.
        if (!destAgreementNames) destAgreementNames = new Set((await srcListDest('/cs/v1/agreements?filter%5Bclient.id%5D=eq%3A' + encodeURIComponent(dst.id))).map((r) => String(r.name || r.title || '').trim().toLowerCase()));
        if (destAgreementNames.has(String(x.name || '').trim().toLowerCase())) { bump('agreements', 'skipped'); out.warnings.push('Agreement "' + x.name + '" — already exists on the destination client; not duplicated.'); continue; }
        // ScalePad requires billing cost = per-seat cost x seats whenever both are given.
        const perSeat = x.billing_per_seat_cost_subunits ?? null;
        const seats = x.billing_number_of_seats ?? null;
        const billing = perSeat != null && seats != null ? Math.round(perSeat * seats) : (x.billing_cost_subunits ?? 0);
        if (perSeat != null && seats != null && x.billing_cost_subunits != null && billing !== x.billing_cost_subunits) {
          out.warnings.push('Agreement "' + x.name + '" — billing total set to per-seat cost × seats, as ScalePad requires.');
        }
        const created = await tenantFetch('dest', '/cs/v1/agreements', { method: 'POST', body: { client_key: { id: dst.id }, create_payload: {
          title: x.name, category: x.category || null, impact: x.impact || 'Unspecified', status: x.status || 'Active', location: x.location || null,
          description: x.description || null, is_third_party: x.is_third_party ?? null, billing_cycle: x.billing_cycle || 'Unknown',
          billing_cost_subunits: billing, billing_cost_currency_code: x.billing_cost_currency_code || x.currency_code || null,
          billing_cost_type: x.billing_cost_type || 'Actual', billing_per_seat_cost_subunits: x.billing_per_seat_cost_subunits ?? null,
          billing_number_of_seats: x.billing_number_of_seats ?? null, billing_start_at: x.start_at || null, billing_is_auto_renew: x.is_auto_renew ?? null,
          end_at: x.end_at || null, should_budget_past_end_date: !!x.should_budget_past_end_date, notify_days_before_end_date: x.notify_days_before_end_date ?? 30,
          is_billable: !!x.is_billable,
        } } });
        const id = created.agreement_id || created.id;
        await record(lk, id);
        // Creating an agreement may add its own first line item; skip source items already present by name.
        const have = new Set(((await tenantFetch('dest', '/cs/v1/agreements/' + id).catch(() => null))?.agreement?.line_items || []).map((l) => String(l.name || '').trim().toLowerCase()));
        const cents = (v) => (v == null ? null : Math.round(Number(v) * 100));
        for (const li of x.line_items || []) {
          if (have.has(String(li.name || '').trim().toLowerCase())) continue;
          await attempt(out.warnings, 'Agreement "' + x.name + '" item "' + li.name + '"', () => tenantFetch('dest', '/cs/v1/agreements/' + id + '/items', { method: 'POST', body: { agreement_item: {
            name: li.name || x.name, description: li.description || null, start_at: li.start_at || null, end_at: li.end_at || null,
            total_price_subunits: cents(li.total_price) ?? 0, unit_price_subunits: cents(li.unit_price), quantity: li.quantity ?? null,
            price_type: li.price_type || 'Actual', is_billable: !!li.is_billable,
          } } }));
        }
        if (x.assets?.length) out.warnings.push('Agreement "' + x.name + '" — ' + x.assets.length + ' linked device(s) not carried over; attach them in the destination.');
        bump('agreements', 'created');
      } catch (error) { bump('agreements', 'failed'); out.errors.push('Agreement "' + (a.name || a.id) + '": ' + error.message); }
      await sleep(120);
    }
    if (synced) out.warnings.push(synced + ' PSA-synced agreement(s) skipped: they come from the destination\'s own PSA sync (Settings: "Skip PSA-synced agreements"): ' + syncedNames.slice(0, 15).join('; ') + (syncedNames.length > 15 ? '; and ' + (syncedNames.length - 15) + ' more' : ''));
  }

  if (objects.deliverables) tenantPhase('Copying deliverables');
  if (objects.deliverables) {
    let custom = 0;
    const dvRows = await srcList('/cs/v1/deliverables?' + clientFilter, 'Deliverables');
    if (!dvRows.length) out.warnings.push('Deliverables — none found for this client in the source tenant (meeting agendas are not included).');
    const toPublish = []; // [source deliverable, destination id]: reports that were Published in the source
    for (const dv of dvRows) {
      const lk = dst.id + '|deliverable|' + dv.id;
      if (ledger[lk]) { bump('deliverables', 'skipped'); if (dv.status === 'Published' && ledger[lk] !== 'created') toPublish.push([dv, ledger[lk]]); continue; }
      const tpl = mapId('deliverableTemplates', dv.template_id);
      try {
        let r = null;
        if (tpl) {
          try { r = await tenantFetch('dest', '/cs/v1/clients/' + encodeURIComponent(dst.id) + '/deliverables/create-from/template/' + encodeURIComponent(tpl), { method: 'POST', body: { name: dv.name || null } }); }
          catch (error) { out.warnings.push('Deliverable "' + dv.name + '" — template copy failed (' + error.message.slice(0, 120) + '); rebuilding it from its sections instead.'); }
        }
        if (!r) {
          // No matching template in the destination (or it failed): rebuild the report from the source's own sections and settings.
          const x = (await tenantFetch('source', '/cs/v1/deliverables/' + encodeURIComponent(dv.id)))?.deliverable;
          if (!x?.sections?.length) { custom++; out.warnings.push('Deliverable "' + dv.name + '" — no sections could be read from the source; not copied.'); continue; }
          let dropped = 0;
          const sections = x.sections.map((sec, i) => ({
            section_key: sec.section_key, name: sec.name || null, summary_json: sec.summary_json || null, display_order: sec.display_order ?? i,
            include_cover_page: sec.include_cover_page ?? true, use_landscape_cover_page: !!sec.use_landscape_cover_page, include_exec_summary: sec.include_exec_summary ?? true,
            components: (sec.components || []).filter((c) => { if (c.component_type_configuration?.type === 'Vendor') { dropped++; return false; } return true; }).map((c) => ({
              component_key: c.component_key, component_type_configuration: { type: c.component_type_configuration?.type || 'LifecycleManager' },
              configuration: c.configuration || null, display_order: c.display_order ?? null,
            })),
          }));
          for (let tries = 0; ; tries++) {
            try { r = await tenantFetch('dest', '/cs/v1/clients/' + encodeURIComponent(dst.id) + '/deliverables', { method: 'POST', body: { name: dv.name || x.name || null, sections } }); break; }
            catch (error) {
              const bad = error.message.match(/-> 4\d\d: .*component '([^']+)'/);
              if (!bad || tries > 8) throw error;
              let removed = 0;
              for (const sec of sections) { const n = sec.components.length; sec.components = sec.components.filter((c) => c.component_key !== bad[1]); removed += n - sec.components.length; }
              if (!removed) throw error;
              out.warnings.push('Deliverable "' + dv.name + '" — the "' + bad[1] + '" component was left out because its settings don\'t fit the destination.');
            }
          }
          if (dropped) out.warnings.push('Deliverable "' + dv.name + '" — ' + dropped + ' integration component(s) left out; re-add them in the destination.');
        }
        const newId = r?.deliverable?.id || r?.id || null;
        await record(lk, newId || 'created');
        if (newId && dv.status === 'Published') toPublish.push([dv, newId]);
        if (r?.omitted_component_keys?.length) out.warnings.push('Deliverable "' + dv.name + '" — ' + r.omitted_component_keys.length + ' integration section(s) skipped (integration not set up for this client).');
        bump('deliverables', 'created');
      } catch (error) { bump('deliverables', 'failed'); out.errors.push('Deliverable "' + (dv.name || dv.id) + '": ' + error.message); }
      await sleep(150);
    }
    // Reports that were Ready (Published) in the source: publish the copy once its sections have finished building.
    for (const [dv, id] of toPublish) {
      try {
        let failed = [];
        for (let i = 0; i < 20; i++) {
          const comps = ((await tenantFetch('dest', '/cs/v1/deliverables/' + encodeURIComponent(id)).catch(() => null))?.deliverable?.sections || []).flatMap((x) => x.components || []);
          if (comps.some((c) => c.snapshot_status === 'InProgress')) { await sleep(1500); continue; }
          failed = comps.filter((c) => c.snapshot_status === 'Failed').map((c) => c.id);
          break;
        }
        const body = { status: 'Published' };
        if (failed.length) body.omit_failed_components = failed;
        await tenantFetch('dest', '/cs/v1/deliverables/' + encodeURIComponent(id), { method: 'PATCH', body });
        if (failed.length) out.warnings.push('Deliverable "' + dv.name + '" — published without ' + failed.length + ' component(s) that failed to build.');
      } catch (error) { out.warnings.push('Deliverable "' + dv.name + '" — copied but could not be published (left as Draft): ' + error.message.slice(0, 160)); }
    }
    if (custom) out.warnings.push(custom + ' deliverable(s) without a matching template were not rebuilt (their content is generated from live data).');
  }

  if (objects.extras) tenantPhase('Copying initiative tags, links and files');
  if (objects.extras) {
    const srcInits = await srcList('/lifecycle-manager/v2/initiatives?filter%5Bclient.id%5D=eq%3A' + encodeURIComponent(src.id) + '&include_internal=true&include_unscheduled=true', 'Initiative extras');
    const destAssessments = {}; // dst assessment id -> Map(question title -> question id)
    for (const it of srcInits) {
      const dInit = dstOf('initiative', it.id);
      const lk = dst.id + '|initiative-extras|' + it.id;
      if (!dInit) continue;
      if (ledger[lk]) { bump('initiative extras', 'skipped'); continue; }
      const w = [];
      const d = (await tenantFetch('source', '/cs/v1/initiatives/' + it.id).catch(() => null))?.initiative || {};
      const tagIds = (d.tag_ids || d.tags || it.tag_ids || it.tags || []).map((g) => mapId('tags', g.tag_id || g.id || g)).filter(Boolean);
      if (tagIds.length) await attempt(w, 'Tags', () => tenantFetch('dest', '/cs/v1/initiatives/' + dInit + '/tags/assign', { method: 'PUT', body: { initiative_tag_ids: tagIds } }));
      for (const u of (await tenantFetch('source', '/cs/v1/initiatives/' + it.id + '/external-urls').catch(() => null))?.data || []) {
        await attempt(w, 'Link "' + u.label + '"', () => tenantFetch('dest', '/cs/v1/initiatives/' + dInit + '/external-urls', { method: 'POST', body: { url: u.url, label: u.label || u.url } }));
      }
      for (const f of (await tenantFetch('source', '/cs/v1/initiatives/' + it.id + '/attachments').catch(() => null))?.data || []) {
        await attempt(w, 'File "' + f.file_name + '"', async () => {
          const blob = await (await tenantRaw('source', '/cs/v1/initiatives/' + it.id + '/attachments/' + f.initiative_attachment_id + '/content')).blob();
          const form = new FormData();
          form.append('file', blob, f.file_name);
          await tenantRaw('dest', '/cs/v1/initiatives/' + dInit + '/attachments', { method: 'POST', body: form });
        });
      }
      // Assessment findings linked to this initiative, matched by question title in the copied assessment.
      const qs = (await tenantFetch('source', '/cs/v1/initiatives/' + it.id + '/assessment-questions').catch(() => null))?.data || [];
      const byAssessment = {};
      for (const q of qs) {
        const dA = dstOf('assessment', q.assessment_evaluation_id);
        if (!dA) continue;
        if (!destAssessments[dA]) {
          const inst = (await tenantFetch('dest', '/lifecycle-manager/v1/assessments/' + dA).catch(() => null))?.assessment || {};
          destAssessments[dA] = new Map();
          for (const c of inst.category_list || []) for (const qq of c.question_list || []) destAssessments[dA].set(String(qq.title || '').trim().toLowerCase(), qq.assessment_question_id);
        }
        const dq = destAssessments[dA].get(String(q.title || '').trim().toLowerCase());
        if (dq) (byAssessment[dA] = byAssessment[dA] || []).push(dq);
      }
      let linkFailed = false;
      for (const [dA, ids] of Object.entries(byAssessment)) {
        const ok = await attempt(w, 'Assessment findings', () => tenantFetch('dest', '/cs/v1/assessments/' + dA + '/questions/initiative-link', { method: 'POST', body: { initiative_id: dInit, assessment_evaluation_question_ids: ids } }));
        if (!ok) linkFailed = true;
      }
      // The link route and this payload are correct, so a 404 here means one of the ids it names is no
      // longer in the destination. Work out which, and say so instead of leaving a bare URL in the notes.
      if (linkFailed) {
        // A deleted assessment still answers GET by id, so ask the client's list instead.
        const liveA = await tenantPages('dest', '/cs/v1/assessments?filter%5Bclient.id%5D=eq%3A' + encodeURIComponent(dst.id))
          .then((rows) => new Set(rows.map((r) => r?.id).filter(Boolean))).catch(() => null);
        const gone = [];
        if (!(await tenantFetch('dest', '/cs/v1/initiatives/' + dInit).catch(() => null))) gone.push('initiative (' + dInit + ')');
        for (const dA of Object.keys(byAssessment)) if (liveA && !liveA.has(dA)) gone.push('assessment (' + dA + ')');
        if (gone.length) w.push('Assessment findings: the copied ' + gone.join(' and ') + ' has been deleted from the destination, so its findings could not be linked. Run again to copy it back');
        else w.push('Assessment findings: the destination refused the link even though the initiative and the assessment are both there, on the same client. Link these findings in the destination, or raise it with ScalePad support');
      }
      // Recorded only once the links land, so a re-run repairs them instead of skipping this initiative.
      if (!linkFailed) await record(lk, dInit);
      for (const x of w) out.warnings.push(it.name + ' — ' + x);
      bump('initiative extras', 'created');
      await sleep(120);
    }
  }

  if (objects.extras) tenantPhase('Linking hardware, opportunities and tickets to initiatives');
  if (objects.extras) {
    const norm = (v) => String(v || '').trim().toLowerCase();
    const list = (xs) => xs.slice(0, 8).join('; ') + (xs.length > 8 ? '; and ' + (xs.length - 8) + ' more' : '');
    let destHw = null; let destOpps = null; let destTickets = null;
    // Hardware comes from each tenant's own integrations, so ids differ: match by serial number.
    const hwMap = async () => {
      if (!destHw) {
        destHw = new Map();
        for (const h of await tenantPages('dest', '/core/v1/assets/hardware?filter%5Bclient.id%5D=eq%3A' + encodeURIComponent(dst.id)).catch(() => [])) {
          const k = norm(h.serial_number);
          if (!k) continue;
          const list = destHw.get(k) || [];
          if (!list.some((x) => x.id === h.id)) list.push({ id: h.id, name: norm(h.name) });
          destHw.set(k, list);
        }
      }
      return destHw;
    };
    destTickets = new Map();
    // The link takes the destination's own ticket id; the source link gives the PSA's id, which both share.
    const ticketId = async (ext) => {
      if (!destTickets.has(ext)) {
        const q = (f) => tenantFetch('dest', '/cs/v1/tickets?client_id=' + encodeURIComponent(dst.id) + '&page_size=5&filter%5B' + f + '%5D=' + encodeURIComponent('eq:' + ext)).catch(() => null);
        const hit = ((await q('external_id'))?.data || [])[0] || ((await q('ticket_number'))?.data || [])[0];
        destTickets.set(ext, hit?.ticket_id || null);
      }
      return destTickets.get(ext);
    };
    const srcInits = await srcList('/lifecycle-manager/v2/initiatives?filter%5Bclient.id%5D=eq%3A' + encodeURIComponent(src.id) + '&include_internal=true&include_unscheduled=true', 'Initiative links');
    for (const it of srcInits) {
      const dInit = dstOf('initiative', it.id);
      const lk = dst.id + '|initiative-links|' + it.id;
      if (!dInit) continue;
      if (ledger[lk]) { bump('initiative links', 'skipped'); continue; }
      const w = [];
      let failed = false;
      let linked = 0;
      // Hardware
      const assets = (await tenantFetch('source', '/cs/v1/initiatives/' + it.id + '/assets').catch(() => null))?.data || [];
      if (assets.length) {
        const map = await hwMap();
        const have = new Set(((await tenantFetch('dest', '/cs/v1/initiatives/' + dInit + '/assets').catch(() => null))?.data || []).map((x) => x.id));
        const add = []; const miss = [];
        for (const k of assets) {
          let sn = k.unique_key?.serial_number; let label = sn; let name = '';
          if (!sn && k.id) {
            const r = await tenantFetch('source', '/core/v1/assets/hardware/' + encodeURIComponent(k.id)).catch(() => null);
            const hw = r?.data || r || {};
            sn = hw.serial_number; name = norm(hw.name); label = [hw.name, sn].filter(Boolean).join(' · ') || k.id;
          }
          let hits = sn ? map.get(norm(sn)) || [] : [];
          if (hits.length > 1 && name) { const named = hits.filter((x) => x.name === name); if (named.length) hits = named; }
          // The same device synced twice (for example from the RMM and the PSA) keeps its name: either record is it.
          if (hits.length > 1 && name && hits.every((x) => x.name === name)) hits = [hits[0]];
          if (hits.length === 1) { if (!have.has(hits[0].id)) add.push({ id: hits[0].id }); }
          else miss.push((label || 'a device') + (hits.length > 1 ? ' (' + hits.length + ' destination devices share this serial number and none has the same name)' : sn ? '' : ' (no serial number)'));
        }
        for (let i = 0; i < add.length; i += 50) {
          const ok = await attempt(w, 'Hardware', () => tenantFetch('dest', '/cs/v1/initiatives/' + dInit + '/assets', { method: 'PUT', body: { hardware_keys: add.slice(i, i + 50) } }));
          if (ok) linked += add.slice(i, i + 50).length; else failed = true;
        }
        if (miss.length) w.push(miss.length + ' hardware asset(s) not attached; attach them by hand (' + list(miss) + ')');
      }
      // Opportunity, matched by title among the destination client's PSA opportunities.
      const op = (await tenantFetch('source', '/cs/v1/initiatives/' + it.id + '/opportunity').catch(() => null))?.opportunity;
      if (op) {
        const title = op.opportunity_create_status?.title || '';
        const cur = await tenantFetch('dest', '/cs/v1/initiatives/' + dInit + '/opportunity').catch(() => null);
        if (!cur?.opportunity) {
          if (!destOpps) destOpps = (await tenantFetch('dest', '/cs/v1/opportunities?client_id=' + encodeURIComponent(dst.id) + '&include_inactive=true&include_linked=true').catch(() => null))?.data || [];
          const hits = title ? destOpps.filter((o) => norm(o.title) === norm(title)) : [];
          if (hits.length === 1) {
            const ok = await attempt(w, 'Opportunity "' + title + '"', () => tenantFetch('dest', '/cs/v1/initiatives/' + dInit + '/opportunities/' + encodeURIComponent(hits[0].opportunity_id), { method: 'POST' }));
            if (ok) linked++; else failed = true;
          } else w.push('Opportunity "' + (title || 'untitled') + '" not linked: ' + (hits.length ? hits.length + ' destination opportunities have this title' : 'no destination opportunity for this client has this title') + '. Link it by hand');
        }
      }
      // PSA tickets, matched by ticket number among the destination client's tickets.
      const tks = ((await tenantFetch('source', '/cs/v1/initiatives/' + it.id + '/tickets').catch(() => null))?.data || []).map((t) => t.ticket_link?.external_id).filter(Boolean);
      if (tks.length) {
        const haveT = new Set(((await tenantFetch('dest', '/cs/v1/initiatives/' + dInit + '/tickets').catch(() => null))?.data || []).map((t) => norm(t.ticket_link?.external_id)));
        const miss = [];
        for (const n of tks) {
          if (haveT.has(norm(n))) continue;
          const id = await ticketId(String(n).replace(/^#/, ''));
          if (!id) { miss.push('#' + n); continue; }
          const ok = await attempt(w, 'Ticket #' + n, () => tenantFetch('dest', '/cs/v1/initiatives/' + dInit + '/tickets', { method: 'PUT', body: { ticket_id: id } }));
          if (ok) linked++; else failed = true;
        }
        if (miss.length) w.push(miss.length + ' ticket(s) not linked: not found for this client in the destination (' + list(miss) + ')');
      }
      // Recorded only once every link the API accepted has landed, so a re-run retries the failures.
      if (!failed) await record(lk, dInit);
      for (const x of w) out.warnings.push(it.name + ' — ' + x);
      bump('initiative links', linked ? 'created' : 'skipped');
      await sleep(120);
    }
  }

  if (objects.clientTags) tenantPhase('Copying client tags');
  if (objects.clientTags) {
    try {
      const [s, d] = await Promise.all([tenantFetch('source', '/app/v1/clients/' + src.id), tenantFetch('dest', '/app/v1/clients/' + dst.id)]);
      const tagsOf = (r) => ((r?.client || r)?.tags || []).map((g) => g.tag_id || g.id || g);
      const want = tagsOf(s).map((id) => mapId('tags', id)).filter(Boolean);
      const have = tagsOf(d);
      const merged = [...new Set([...have, ...want])];
      if (merged.length > have.length) {
        await tenantFetch('dest', '/app/v1/clients/' + dst.id + '/tags', { method: 'PUT', body: { tag_ids: merged } });
        bump('client tags', 'created');
      } else bump('client tags', 'skipped');
    } catch (error) { bump('client tags', 'failed'); out.errors.push('Client tags: ' + error.message); }
  }

  // Client team: each source team member (matched to a destination user) with their role. Members already
  // on the destination client are left exactly as they are, so edits made there are kept.
  if (objects.clientTeam) tenantPhase('Copying the client team');
  if (objects.clientTeam) {
    try {
      const norm = (s) => String(s || '').trim().toLowerCase();
      const [s, d] = await Promise.all([tenantFetch('source', '/app/v1/clients/' + src.id), tenantFetch('dest', '/app/v1/clients/' + dst.id)]);
      const teamOf = (r) => ((r?.client || r)?.account_team_members || []).filter((m) => m.is_active !== false);
      const wanted = teamOf(s);
      if (!wanted.length) bump('client team', 'skipped');
      else {
        const roles = await tenantList('dest', '/app/v1/account-team/roles');
        const roleIds = new Map(roles.map((r) => [norm(r.role_label), r.account_team_member_role_id]));
        const destUsers = await tenantUsers('dest');
        const destUserById = new Map(destUsers.map((u) => [u.id, u]));
        const destUserByEmail = new Map(destUsers.filter((u) => u.email).map((u) => [u.email, u.id]));
        const have = new Set(teamOf(d).map((m) => norm(m.email)));
        const expected = [];
        for (const m of wanted) {
          const email = norm(m.email);
          const name = email || [m.first_name, m.last_name].filter(Boolean).join(' ') || 'A team member';
          const userId = (email && (mapUserQuiet(null, email) || destUserByEmail.get(email))) || null;
          if (!userId) { out.warnings.push('Client team — ' + name + ' has no matching destination user, so was not added.'); bump('client team', 'failed'); continue; }
          const destEmail = destUserById.get(userId)?.email || email;
          expected.push({ name, destEmail });
          if (have.has(destEmail)) { bump('client team', 'skipped'); continue; }
          const roleId = m.role ? roleIds.get(norm(m.role)) : null;
          if (m.role && !roleId) out.warnings.push('Client team — role "' + m.role + '" does not exist in the destination, so ' + name + ' was added without a role.');
          try {
            await tenantFetch('dest', '/app/v1/clients/account-team', { method: 'PUT', body: { client_ids: [dst.id], members: [{ user_id: userId, ...(roleId ? { account_team_member_role_id: roleId } : {}) }] } });
            bump('client team', 'created');
          } catch (error) { bump('client team', 'failed'); out.errors.push('Client team (' + name + '): ' + error.message); }
        }
        // Read it back: anything that did not land is reported, not assumed.
        const landed = new Set(teamOf(await tenantFetch('dest', '/app/v1/clients/' + dst.id)).map((m) => norm(m.email)));
        for (const x of expected) if (!landed.has(x.destEmail)) out.errors.push('Client team: ' + x.name + ' was submitted but is not on the destination client.');
      }
    } catch (error) { bump('client team', 'failed'); out.errors.push('Client team: ' + error.message); }
  }

  // Goal → initiative links (both sides must have migrated).
  const linkGoals = objects.linkGoals || (objects.goals && objects.initiatives);
  if (linkGoals) tenantPhase('Linking goals and initiatives');
  if (linkGoals) {
    if (objects.linkGoals) for (const g of await srcList(filt('goals'), 'Goal links')) { const d = dstOf('goal', g.id); if (d) goalMap[g.id] = d; }
    for (const [srcGoal, dstGoal] of Object.entries(goalMap)) {
      const links = await tenantFetch('source', '/lifecycle-manager/v1/goals/' + srcGoal + '/initiatives').catch(() => null);
      for (const srcInit of links?.initiative_ids || []) {
        const dstInit = initiativeMap[srcInit] || dstOf('initiative', srcInit);
        if (!dstInit) continue;
        await attempt(out.warnings, 'Link goal→initiative', () => tenantFetch('dest', '/lifecycle-manager/v1/goals/' + dstGoal + '/initiatives/' + dstInit, { method: 'PUT' }));
      }
    }
  }
  return out;
}

// ---------- backup: settings and migration records ----------
// One file a user can carry to another computer or Chrome profile. API keys and connection
// secrets are never included. Records merge (an entry this browser already has wins); settings
// are applied only when the user says so.

const BACKUP_KIND = 'scalepad-migration-utility-backup';
// Everything that stops a re-run from duplicating work.
const BACKUP_LEDGER_KEYS = ['propelMigrationLedger', 'controlmapTenantLedger', 'tenantMigrationLedger', 'controlmapSyncItems', 'vantaMigrationLedger', 'drataMigrationLedger', 'lciMigrationLedger', 'cpqMigrationLedger'];
const BACKUP_SETTING_KEYS = ['evaluateUserId', 'uiPrefs'];
const BACKUP_SETTING_PREFIXES = ['propelClientMap']; // saved client matches, one key per source

async function exportBackup() {
  const all = await chrome.storage.local.get(null);
  const ledgers = {};
  for (const key of BACKUP_LEDGER_KEYS) if (all[key] != null) ledgers[key] = all[key];
  const settings = {};
  for (const key of BACKUP_SETTING_KEYS) if (all[key] != null) settings[key] = all[key];
  for (const key of Object.keys(all)) if (BACKUP_SETTING_PREFIXES.some((p) => key.startsWith(p))) settings[key] = all[key];
  return {
    kind: BACKUP_KIND, version: 2, exportedAt: new Date().toISOString(),
    extensionVersion: chrome.runtime.getManifest().version,
    settings, ledgers, summary: backupSummary(ledgers),
  };
}

/** Count leaf entries per record: an entry is anything with an id, or a plain value. */
function backupCount(node) {
  if (node == null || typeof node !== 'object') return 1;
  if (node.id != null) return 1;
  return Object.values(node).reduce((n, v) => n + backupCount(v), 0);
}
function backupSummary(ledgers) {
  return Object.fromEntries(Object.entries(ledgers).map(([k, v]) => [k, backupCount(v)]));
}

/** Merge b into a; entries already in a win. Returns the number of entries added. */
function backupMerge(a, b) {
  let added = 0;
  for (const [k, v] of Object.entries(b || {})) {
    if (!(k in a)) { a[k] = v; added += backupCount(v); continue; }
    const leaf = (x) => x == null || typeof x !== 'object' || x.id != null;
    if (!leaf(a[k]) && !leaf(v)) added += backupMerge(a[k], v);
  }
  return added;
}

async function importBackup({ file, applySettings = false }) {
  if (!file || typeof file !== 'object') throw new Error('That file is not a Migration Utility backup.');
  // Version 1 files held only the Propel record.
  const ledgers = file.kind === BACKUP_KIND ? file.ledgers || {}
    : file.kind === 'scalepad-migration-ledger' || file.ledger || file.audits ? { propelMigrationLedger: file.ledger || file } : null;
  if (!ledgers) throw new Error('That file is not a Migration Utility backup.');
  const current = await chrome.storage.local.get([...BACKUP_LEDGER_KEYS]);
  const added = {};
  const update = {};
  for (const key of BACKUP_LEDGER_KEYS) {
    if (!ledgers[key]) continue;
    const merged = current[key] && typeof current[key] === 'object' ? current[key] : {};
    added[key] = backupMerge(merged, ledgers[key]);
    update[key] = merged;
  }
  // The Propel record is read as { audits, projects }; never leave either missing.
  if (update.propelMigrationLedger) update.propelMigrationLedger = { audits: {}, projects: {}, ...update.propelMigrationLedger };
  let settingsApplied = [];
  if (applySettings && file.settings) {
    const allowed = Object.keys(file.settings).filter((k) => BACKUP_SETTING_KEYS.includes(k) || BACKUP_SETTING_PREFIXES.some((p) => k.startsWith(p)));
    const existing = await chrome.storage.local.get(allowed);
    for (const k of allowed) {
      const v = file.settings[k];
      // Client matches merge (this browser's choices win); other settings are replaced.
      if (BACKUP_SETTING_PREFIXES.some((p) => k.startsWith(p)) && existing[k] && typeof existing[k] === 'object') update[k] = { ...v, ...existing[k] };
      else update[k] = v;
    }
    settingsApplied = allowed;
  }
  await chrome.storage.local.set(update);
  forgetAdoptionCache();
  return { added, settingsApplied, total: backupSummary(await chrome.storage.local.get(BACKUP_LEDGER_KEYS)) };
}

// ---------- message router ----------

// ---------- Lifecycle Insights comparison report: ScalePad CS reads with an API key ----------
// Same requests the lm.scalepad.com tab reader makes (see lci.js), through the public API. GET only.

async function lcirSpRead(reqs = []) {
  const out = { ok: true, data: {}, errors: {} };
  await Promise.all(reqs.map(async (req) => {
    if (!/^\/(cs|app)\//.test(req.path || '')) { out.errors[req.key] = 'Not a ScalePad CS read path.'; return; }
    try {
      if (!req.paged) { out.data[req.key] = await lmxFetch(req.path); return; }
      const rows = [];
      let cursor = null;
      for (let page = 0; page < 200; page++) {
        const sep = req.path.includes('?') ? '&' : '?';
        const res = await lmxFetch(req.path + sep + 'page_size=100' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''));
        rows.push(...(res?.data || []));
        cursor = res?.next_cursor;
        if (!cursor) break;
      }
      out.data[req.key] = rows;
    } catch (error) {
      out.errors[req.key] = error.message || String(error);
    }
  }));
  for (const v of Object.values(out.data)) {
    for (const r of Array.isArray(v) ? v : v?.data || []) {
      if (r && typeof r === 'object') {
        if (r.agenda_json !== undefined) r.agenda_json = r.agenda_json ? String(r.agenda_json).length : 0;
        delete r.executive_summary_json; delete r.business_value_json;
      }
    }
  }
  return out;
}

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  (async () => {
    busyMessages++;
    try {
      switch (message.type) {
        case 'GET_UPDATE_STATUS':
          return sendResponse({ ok: true, data: await updateStatus() });
        case 'CHECK_FOR_UPDATE':
          await checkForUpdate();
          return sendResponse({ ok: true, data: await updateStatus() });
        case 'APPLY_UPDATE': {
          // This message counts itself; anything else in flight is a migration step still working.
          if (busyMessages > 1) return sendResponse({ ok: false, error: 'A migration is still working. Let it finish, then update.' });
          sendResponse({ ok: true });
          setTimeout(() => chrome.runtime.reload(), 250);
          return;
        }
        case 'GET_CONFIG':
          return sendResponse({ ok: true, data: await getConfig() });
        case 'SET_API_KEY':
          await setApiKey(message.apiKey);
          return sendResponse({ ok: true });
        case 'SET_EVALUATE_USER':
          await setEvaluateUser(message.evaluateUserId);
          return sendResponse({ ok: true });
        case 'LCIM_MIGRATE_CLIENT':
          return sendResponse({ ok: true, data: await lcimMigrateClient(message) });
        case 'LCIM_FORGET_CLIENT':
          return sendResponse({ ok: true, data: await lcimForgetClient(message.destClientId) });
        case 'LCIM_CREATE_INITIATIVE_TEMPLATE':
          return sendResponse({ ok: true, data: await lcimCreateInitiativeTemplate(message.template) });
        case 'LCIM_LEDGER':
          return sendResponse({ ok: true, data: await lcimLedger() });
        case 'REPORT_DELIVERABLES': {
          const c = encodeURIComponent('eq:' + message.payload.clientId);
          const list = await listAllPages('/cs/v1/deliverables?filter%5Bclient.id%5D=' + c + '&filter%5Bis_test%5D=in%3Atrue%2Cfalse');
          const rows = list.map((d) => ({ id: d.id, name: d.name, status: d.status, kind: d.kind, updated_at: d.updated_at }))
            .sort((a, z) => String(z.updated_at || '').localeCompare(String(a.updated_at || '')));
          return sendResponse({ ok: true, data: rows });
        }
        case 'REPORT_DELIVERABLE': {
          const res = await lmxFetch('/cs/v1/deliverables/' + encodeURIComponent(message.payload.id));
          return sendResponse({ ok: true, data: res?.deliverable || res });
        }
        case 'REPORT_MEETINGS': {
          const c = encodeURIComponent('eq:' + message.payload.clientId);
          const list = await listAllPages('/cs/v1/meetings?filter%5Bclient.id%5D=' + c);
          const rows = list.map((m) => ({ id: m.id, title: m.title || 'Meeting', starts_at: m.starts_at || null, is_complete: !!m.is_complete }))
            .sort((a, z) => String(z.starts_at || '').localeCompare(String(a.starts_at || '')));
          return sendResponse({ ok: true, data: rows });
        }
        case 'REPORT_MEETING_DETAIL': {
          // Read only: the meeting, its note and its tasks, for the report's agenda and recap pages.
          const id = encodeURIComponent(message.payload.id);
          const res = await lmxFetch('/cs/v1/meetings/' + id);
          const m = res?.meeting || res || {};
          const [notes, links] = await Promise.all([
            lmxFetch('/cs/v1/meetings/' + id + '/notes').catch(() => null),
            lmxFetch('/cs/v1/meetings/' + id + '/tasks').catch(() => null),
          ]);
          const taskIds = (links?.action_item_ids || []).slice(0, 12);
          const tasks = (await Promise.all(taskIds.map((t) => lmxFetch('/app/v1/tasks/' + encodeURIComponent(t)).catch(() => null))))
            .map((t) => t?.task || t?.data || t).filter((t) => t && t.title)
            .map((t) => ({ title: t.title, done: !!(t.is_completed ?? t.completed_at), due_at: t.due_at || null, who: (t.assigned_users || [])[0]?.label || (t.assigned_users || [])[0]?.name || '' }));
          const people = [...(m.contact_attendees || []).map((a) => a?.label || a?.name || [a?.first_name, a?.last_name].filter(Boolean).join(' ')), ...(m.external_attendees || []).map((a) => (typeof a === 'string' ? a : a?.name || a?.email))].filter(Boolean);
          return sendResponse({ ok: true, data: {
            id: m.id, title: m.title || 'Meeting', starts_at: m.starts_at || null, ends_at: m.ends_at || null, is_complete: !!m.is_complete,
            agenda: m.agenda || '', agenda_json: m.agenda_json || null, attendees: people,
            notes: (notes?.data || []).map((n) => ({ title: n.title || '', description_json: n.description_json || null })), tasks,
          } });
        }
        case 'LIST_LMX_CLIENTS':
          return sendResponse({ ok: true, data: await allLmxClients() });
        case 'RECENT_EVALUATORS':
          return sendResponse({ ok: true, data: await recentEvaluators() });
        case 'LIST_TEMPLATE_TITLES': {
          const list = await lmx.listTemplates();
          const titles = (list?.data || []).map((t) => ({ id: t.assessment_template_id, title: t.title || '' }));
          return sendResponse({ ok: true, data: titles });
        }
        case 'CREATE_PROPEL_TEMPLATE': {
          const builder = { myitprocess: self.MyItp, strategyoverview: self.SoAdapter }[message.source] || self.Propel;
          const { payload, omissions } = builder.prepareTemplate(message.questionnaire);
          try {
            const created = await lmx.createTemplate(payload);
            return sendResponse({ ok: true, data: { templateId: created.assessment_template_id, omissions } });
          } catch (error) {
            if (/-> 403/.test(error.message)) {
              return sendResponse({ ok: false, error: 'The ScalePad CS API firewall rejected some of this questionnaire\'s text (HTTP 403). Check the API key\'s permissions, or report the blocked content to ScalePad.' });
            }
            throw error;
          }
        }
        case 'TENANT_SET_SOURCE_KEY':
          return sendResponse({ ok: true, data: await tenantSetSourceKey(message.apiKey, message.probe) });
        case 'TENANT_STATUS': {
          const { [TENANT_SOURCE_KEY]: key } = await chrome.storage.session.get(TENANT_SOURCE_KEY);
          return sendResponse({ ok: true, data: { hasSourceKey: !!key, sameTenant: !!key && key === (await getConfig()).apiKey } });
        }
        case 'TENANT_ACCOUNTS':
          return sendResponse({ ok: true, data: await tenantAccounts() });
        case 'TENANT_CLIENTS':
          return sendResponse({ ok: true, data: { source: await tenantClients('source'), dest: await tenantClients('dest') } });
        case 'TENANT_USER_MATCH':
          return sendResponse({ ok: true, data: await tenantUserMatch() });
        case 'TENANT_ACCOUNT_SETUP':
          return sendResponse({ ok: true, data: await tenantAccountSetup(message.payload || {}) });
        case 'TENANT_TEMPLATE_LIST':
          return sendResponse({ ok: true, data: await tenantTemplateList() });
        case 'TENANT_TEMPLATE_COPY':
          return sendResponse({ ok: true, data: await tenantCopyTemplateTo(message.payload || {}) });
        case 'TENANT_MIGRATE_CLIENT':
          return sendResponse({ ok: true, data: await tenantMigrateClient(message.payload) });
        case 'CLEANUP_LIST_ACCOUNT_ITEMS':
          return sendResponse({ ok: true, data: await listAccountItems(message.types || Object.keys(TEMPLATE_TYPES)) });
        case 'CLEANUP_DELETE_ACCOUNT_ITEMS':
          return sendResponse({ ok: true, data: await deleteAccountItems(message.items || []) });
        case 'AT_SETUP_STATUS':
          return sendResponse({ ok: true, data: await self.AtSetup.atStatus() });
        case 'AT_SETUP_CONNECT':
          return sendResponse({ ok: true, data: await self.AtSetup.atConnect(message.payload || {}) });
        case 'AT_SETUP_DISCONNECT':
          return sendResponse({ ok: true, data: await self.AtSetup.atDisconnect() });
        case 'AT_SETUP_SCAN':
          return sendResponse({ ok: true, data: await self.AtSetup.atScan() });
        case 'AT_SETUP_RUN':
          return sendResponse({ ok: true, data: await self.AtSetup.atSetup(message.payload || {}) });
        case 'AT_SETUP_HEALTH':
          return sendResponse({ ok: true, data: await self.AtSetup.atHealth() });
        case 'AT_SETUP_UNINSTALL':
          return sendResponse({ ok: true, data: await self.AtSetup.atUninstall() });
        case 'CW_SETUP_STATUS':
          return sendResponse({ ok: true, data: await self.CwSetup.cwStatus() });
        case 'CW_SETUP_CONNECT':
          return sendResponse({ ok: true, data: await self.CwSetup.cwConnect(message.payload || {}) });
        case 'CW_SETUP_DISCONNECT':
          return sendResponse({ ok: true, data: await self.CwSetup.cwDisconnect() });
        case 'CW_SETUP_SCAN':
          return sendResponse({ ok: true, data: await self.CwSetup.cwScan() });
        case 'CW_SETUP_RUN':
          return sendResponse({ ok: true, data: await self.CwSetup.cwSetup(message.payload || {}) });
        case 'CW_SETUP_HEALTH':
          return sendResponse({ ok: true, data: await self.CwSetup.cwHealth() });
        case 'CW_SETUP_UNINSTALL':
          return sendResponse({ ok: true, data: await self.CwSetup.cwUninstall() });
        case 'HALO_SETUP_STATUS':
          return sendResponse({ ok: true, data: await self.HaloSetup.haloStatus() });
        case 'HALO_SETUP_CONNECT':
          return sendResponse({ ok: true, data: await self.HaloSetup.haloConnect(message.payload || {}) });
        case 'HALO_SETUP_DISCONNECT':
          return sendResponse({ ok: true, data: await self.HaloSetup.haloDisconnect() });
        case 'HALO_SETUP_SCAN':
          return sendResponse({ ok: true, data: await self.HaloSetup.haloScan() });
        case 'HALO_SETUP_RUN':
          return sendResponse({ ok: true, data: await self.HaloSetup.haloSetup(message.payload || {}) });
        case 'HALO_SETUP_UNINSTALL':
          return sendResponse({ ok: true, data: await self.HaloSetup.haloUninstall() });
        case 'DRATA_STATUS':
          return sendResponse({ ok: true, data: await self.Drata.drataStatus() });
        case 'DRATA_CONNECT':
          return sendResponse({ ok: true, data: await self.Drata.drataConnect(message.payload || {}) });
        case 'DRATA_DISCONNECT':
          return sendResponse({ ok: true, data: await self.Drata.drataDisconnect() });
        case 'DRATA_WORKSPACES':
          return sendResponse({ ok: true, data: await self.Drata.drataWorkspaces() });
        case 'DRATA_FRAMEWORKS':
          return sendResponse({ ok: true, data: await self.Drata.drataFrameworks(message.payload || {}) });
        case 'DRATA_CM_CLIENTS':
          return sendResponse({ ok: true, data: await cmtClients('dest') });
        case 'DRATA_CM_LOOKUPS':
          return sendResponse({ ok: true, data: await self.Vanta.vantaCmLookups(message.payload || {}) });
        case 'DRATA_PREFLIGHT':
          return sendResponse({ ok: true, data: await self.Drata.drataPreflight(message.payload || {}) });
        case 'DRATA_MIGRATE_STEP':
          return sendResponse({ ok: true, data: await self.Drata.drataStep(message.payload || {}) });
        case 'CPQ_LOOKUPS':
        case 'CPQ_LEDGER':
        case 'CPQ_RUN':
        case 'CPQ_FORGET':
          return sendResponse({ ok: true, data: await cpqHandle(message) });
        case 'VANTA_STATUS':
          return sendResponse({ ok: true, data: await self.Vanta.vantaStatus() });
        case 'VANTA_CONNECT':
          return sendResponse({ ok: true, data: await self.Vanta.vantaConnect(message.payload || {}) });
        case 'VANTA_DISCONNECT':
          return sendResponse({ ok: true, data: await self.Vanta.vantaDisconnect() });
        case 'VANTA_FRAMEWORKS':
          return sendResponse({ ok: true, data: await self.Vanta.vantaFrameworks() });
        case 'VANTA_CM_CLIENTS':
          return sendResponse({ ok: true, data: await cmtClients('dest') });
        case 'VANTA_CM_LOOKUPS':
          return sendResponse({ ok: true, data: await self.Vanta.vantaCmLookups(message.payload || {}) });
        case 'VANTA_PREFLIGHT':
          return sendResponse({ ok: true, data: await self.Vanta.vantaPreflight(message.payload || {}) });
        case 'VANTA_MIGRATE_STEP':
          return sendResponse({ ok: true, data: await self.Vanta.vantaStep(message.payload || {}) });
        case 'CMT_CLIENTS':
          return sendResponse({ ok: true, data: { source: await cmtClients('source'), dest: await cmtClients('dest') } });
        case 'CMT_PREFLIGHT':
          return sendResponse({ ok: true, data: await cmtPreflight(message.payload) });
        case 'CMT_MIGRATE_CLIENT':
          return sendResponse({ ok: true, data: await cmtMigrateClient({ ...message.payload, onProgress: (text, done, total) => emitProgress('controlmap-tenant', text, done, total) }) });
        case 'CM_PORTFOLIO':
          return sendResponse({ ok: true, data: await cmPortfolio() });
        case 'CM_CLIENT_ITEMS':
          return sendResponse({ ok: true, data: await cmClientItems(message.clientId) });
        case 'CM_SYNC':
          return sendResponse({ ok: true, data: await cmSync(message.payload) });
        case 'CLEANUP_PREVIEW':
          return sendResponse({ ok: true, data: await cleanupPreview(message.payload) });
        case 'CLEANUP_DELETE_TYPE':
          return sendResponse({ ok: true, data: await cleanupDeleteType(message.payload) });
        case 'MIGRATE_PROPEL_AUDIT':
        {
          lmxFirewallNotes.length = 0;
          const out = await migratePropelAudit(message.payload);
          if (lmxFirewallNotes.length) out.warnings = [...(out.warnings || []), ...lmxFirewallNotes.splice(0)];
          return sendResponse({ ok: true, data: out });
        }
        case 'MIGRATE_PROPEL_PROJECT':
        {
          lmxFirewallNotes.length = 0;
          const out = await migratePropelProject(message.payload);
          if (lmxFirewallNotes.length) out.notes = [...(out.notes || []), ...lmxFirewallNotes.splice(0).map((detail) => ({ kind: 'firewall', detail }))];
          return sendResponse({ ok: true, data: out });
        }
        case 'LINK_PROPEL_FINDINGS':
          return sendResponse({ ok: true, data: await linkPropelFindings(message.payload) });
        case 'TEMPLATE_GET': {
          const template = (await lmx.getTemplate(message.payload.templateId))?.assessment_template || null;
          const labelTypes = template ? ((await lmx.listCriterionLabels().catch(() => null))?.data || []) : [];
          return sendResponse({ ok: true, data: { template, choices: template ? templateLabelOptions(template, labelTypes) : null } });
        }
        case 'TEMPLATE_ADD_RESPONSE':
          return sendResponse({ ok: true, data: await addTemplateResponse(message.payload) });
        case 'PREFLIGHT_CLIENT':
          return sendResponse({ ok: true, data: await preflightClient(message.payload) });
        case 'LCIR_SP_READ':
          return sendResponse({ ok: true, data: await lcirSpRead(message.reqs) });
        case 'EXPORT_BACKUP':
          return sendResponse({ ok: true, data: await exportBackup() });
        case 'IMPORT_BACKUP':
          return sendResponse({ ok: true, data: await importBackup(message.payload || {}) });
        case 'GET_PROPEL_LEDGER':
          return sendResponse({ ok: true, data: await propelLedger() });
        case 'IMPORT_PROPEL_LEDGER': {
          // Carry what one machine already migrated over to another, so a second operator
          // picks up where the first left off instead of duplicating their work.
          const incoming = message.payload?.ledger;
          if (!incoming || typeof incoming !== 'object') throw new Error('That file is not a migration ledger.');
          const current = await propelLedger();
          const merged = { audits: { ...current.audits }, projects: { ...current.projects } };
          const added = { audits: 0, projects: 0 };
          for (const kind of ['audits', 'projects']) {
            for (const [sourceId, entry] of Object.entries(incoming[kind] || {})) {
              if (!entry?.id || merged[kind][sourceId]) continue; // a local entry is the fresher one
              merged[kind][sourceId] = entry;
              added[kind]++;
            }
          }
          await chrome.storage.local.set({ [PROPEL_LEDGER_KEY]: merged });
          forgetAdoptionCache();
          return sendResponse({ ok: true, data: { added, total: { audits: Object.keys(merged.audits).length, projects: Object.keys(merged.projects).length } } });
        }
        case 'LIST_SP_CLIENTS': {
          // All ScalePad clients with their PSA source ids, for Propel company matching.
          const clients = [];
          let cursor = null;
          for (let page = 0; page < 100; page++) {
            const res = await lmxFetch('/core/v1/clients?page_size=200' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''));
            for (const c of res?.data || []) {
              clients.push({
                id: c.id,
                name: c.name || '',
                psaIds: (c.record_lineage || [])
                  .filter((l) => l.source_record_id != null)
                  .map((l) => ({ vendor: l.integration_configuration?.vendor?.brand_name || '', id: String(l.source_record_id) })),
              });
            }
            cursor = res?.next_cursor;
            if (!cursor) break;
          }
          // Licence per client (the lookup carries it): ScalePad refuses roadmap items on unlicensed clients.
          try {
            const lic = new Map((await allLmxClients()).map((c) => [c.id, c.license ?? null]));
            for (const c of clients) if (lic.has(c.id)) c.license = lic.get(c.id);
          } catch { /* licence unknown: no warning shown */ }
          return sendResponse({ ok: true, data: clients });
        }
        case 'LIST_INITIATIVE_TEMPLATE_NAMES': {
          const names = [];
          let cursor = null;
          for (let page = 0; page < 50; page++) {
            const res = await lmx.listInitiativeTemplatesPage(cursor);
            for (const t of res?.data || []) names.push({ id: t.initiative_template_id, name: t.name || '' });
            cursor = res?.next_cursor;
            if (!cursor) break;
          }
          return sendResponse({ ok: true, data: names });
        }
        case 'CREATE_INITIATIVE_TEMPLATE': {
          const template = message.template;
          const tagIds = await ensureInitiativeTags(self.Propel.initiativeTagNames(template));
          const { payload, notes } = self.Propel.prepareInitiativeTemplate(template, { tagIds, rich: message.rich !== false });
          try {
            const created = await lmx.createInitiativeTemplate(payload);
            return sendResponse({ ok: true, data: { templateId: created.initiative_template_id, notes } });
          } catch (error) {
            if (/-> 403/.test(error.message)) {
              return sendResponse({ ok: false, error: 'The ScalePad CS API firewall rejected some of this template\'s text (HTTP 403). Check the API key\'s permissions, or report the blocked content to ScalePad.' });
            }
            throw error;
          }
        }
        case 'GET_VENDOR_ACCESS': {
          const origins = Array.isArray(message.origins) ? message.origins : [];
          // An origin the manifest doesn't declare makes contains() throw; that just means "no".
          const granted = origins.length ? await chrome.permissions.contains({ origins }).catch(() => false) : false;
          return sendResponse({ ok: true, data: { granted, origins } });
        }
        case 'REQUEST_VENDOR_ACCESS': {
          const origins = Array.isArray(message.origins) ? message.origins : [];
          if (!origins.length) return sendResponse({ ok: false, error: 'No vendor page access scope was supplied.' });
          const granted = await chrome.permissions.request({ origins });
          return sendResponse({ ok: true, data: { granted, origins } });
        }
        case 'GET_SIDE_PANEL_STATE': {
          const tabId = await resolveSidePanelTabId(message.tabId);
          return sendResponse({ ok: true, data: await getSidePanelState(tabId) });
        }
        case 'GET_SIDE_PANEL_CONTEXT': {
          const tabId = await resolveSidePanelTabId(message.tabId);
          const context = await requestSidePanelPageContext(tabId);
          const data = context ? await updateSidePanelPageContext(tabId, context) : await getSidePanelState(tabId);
          return sendResponse({ ok: true, data });
        }
        case 'SUBMIT_DIAGNOSTIC_REPORT': {
          return sendResponse({ ok: true, data: await submitDiagnosticReport(message.report || {}) });
        }
        case 'SIDE_PANEL_PAGE_CONTEXT': {
          const tabId = message.tabId ?? _sender?.tab?.id;
          const data = await updateSidePanelPageContext(tabId, message.context);
          return sendResponse({ ok: true, data });
        }
        case 'RECORD_SIDE_PANEL_EVENT': {
          const tabId = await resolveSidePanelTabId(message.tabId);
          const current = await getSidePanelState(tabId);
          const event = message.event || {};
          const next = {
            ...current,
            events: [
              ...(current.events || []),
              {
                label: String(event.label || 'Workspace action').slice(0, 120),
                detail: String(event.detail || '').slice(0, 240),
                icon: String(event.icon || '•').slice(0, 3),
                createdAt: new Date().toISOString(),
              },
            ].slice(-30),
          };
          return sendResponse({ ok: true, data: await saveSidePanelState(tabId, next) });
        }
        case 'TOGGLE_SIDE_PANEL_FOLLOW_UP': {
          const tabId = await resolveSidePanelTabId(message.tabId);
          const current = await getSidePanelState(tabId);
          return sendResponse({ ok: true, data: await saveSidePanelState(tabId, { ...current, followUp: !current.followUp }) });
        }
        case 'CLEAR_SIDE_PANEL_ACTIVITY': {
          const tabId = await resolveSidePanelTabId(message.tabId);
          const current = await getSidePanelState(tabId);
          return sendResponse({ ok: true, data: await saveSidePanelState(tabId, { ...current, events: [] }) });
        }
        case 'SAVE_SIDE_PANEL_NOTE': {
          const tabId = await resolveSidePanelTabId(message.tabId);
          const current = await getSidePanelState(tabId);
          const text = String(message.text || '').trim().slice(0, 2000);
          if (!text) return sendResponse({ ok: false, error: 'Note text is empty.' });
          const createdAt = new Date().toISOString();
          const next = {
            ...current,
            notes: [...(current.notes || []), { text, createdAt }].slice(-30),
            events: [
              ...(current.events || []),
              { label: 'Added a note', detail: text.slice(0, 180), icon: '+', createdAt },
            ].slice(-30),
          };
          return sendResponse({ ok: true, data: await saveSidePanelState(tabId, next) });
        }
        default:
          return sendResponse({ ok: false, error: `Unknown message type: ${message.type}` });
      }
    } catch (err) {
      return sendResponse({ ok: false, error: err.message || String(err) });
    } finally {
      busyMessages--;
      if (!busyMessages) applyUpdateWhenIdle();
    }
  })();
  return true; // keep the message channel open for the async response
});

// ---------- updates from the Chrome Web Store ----------
// Chrome downloads a new version on its own; with an onUpdateAvailable listener it waits for us to apply it.
// It is applied straight away when no panel is open and nothing is running; otherwise the panel shows an
// Update button, and it is applied when the last panel closes. Copies loaded unpacked never report one.
const UPDATE_KEY = 'pendingUpdate';
let busyMessages = 0;

function versionNewer(a, b) {
  const x = String(a || '').split('.').map(Number);
  const y = String(b || '').split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  }
  return false;
}

async function updateStatus() {
  const current = chrome.runtime.getManifest().version;
  const { [UPDATE_KEY]: pending } = await chrome.storage.local.get(UPDATE_KEY);
  const fresh = pending && versionNewer(pending.version, current) ? pending : null;
  if (pending && !fresh) await chrome.storage.local.remove(UPDATE_KEY);
  const { [UPDATE_CHECK_KEY]: lastCheck } = await chrome.storage.local.get(UPDATE_CHECK_KEY);
  return { current, version: fresh?.version || null, ready: !!fresh?.ready, checkedAt: fresh?.checkedAt || null, lastCheck: lastCheck || null };
}

// The store's latest version, through the support relay (the store itself sends no CORS headers).
const LATEST_VERSION_ENDPOINT = 'https://scalepad-migration-support.tulsie.workers.dev/api/v1/latest-version';
const UPDATE_CHECK_KEY = 'updateCheck';

async function notePending(version) {
  const { [UPDATE_KEY]: pending } = await chrome.storage.local.get(UPDATE_KEY);
  if (!pending || pending.version !== version) await chrome.storage.local.set({ [UPDATE_KEY]: { version, ready: false, checkedAt: new Date().toISOString() } });
}

/** Ask the store which version is published, then have the browser fetch it. Records what it found for Settings. */
async function checkForUpdate() {
  const current = chrome.runtime.getManifest().version;
  const record = (result, latest = null, detail = '') => chrome.storage.local.set({ [UPDATE_CHECK_KEY]: { at: new Date().toISOString(), result, latest, current, detail } });
  // Copies loaded from a folder have no update_url: the store has nothing to say about them.
  if (!chrome.runtime.getManifest().update_url) return record('not_store');
  let latest = null;
  try {
    const prod = (navigator.userAgent.match(/Chrome\/([0-9.]+)/) || [])[1] || '140.0';
    const res = await fetch(LATEST_VERSION_ENDPOINT + '?id=' + chrome.runtime.id + '&prodversion=' + encodeURIComponent(prod), { cache: 'no-store' });
    const data = await res.json().catch(() => null);
    if (!res.ok || !data?.ok) throw new Error(data?.error || 'The update check answered ' + res.status + '.');
    latest = data.version || null;
    if (!latest) await record('unknown', null, 'The store did not report a version for this extension.');
    else if (versionNewer(latest, current)) { await notePending(latest); await record('update_available', latest); }
    else await record('up_to_date', latest);
  } catch (error) {
    await record('error', null, error.message || String(error));
  }
  // Have the browser download it now rather than on its own schedule; a refusal here is harmless.
  if ((!latest || versionNewer(latest, current)) && typeof chrome.runtime.requestUpdateCheck === 'function') {
    try {
      const result = await chrome.runtime.requestUpdateCheck();
      const status = result?.status || result;
      if (status === 'update_available' && result?.version) await notePending(result.version);
    } catch { /* throttled or offline */ }
  }
}

async function panelsOpen() {
  try { return (await chrome.runtime.getContexts({ contextTypes: ['SIDE_PANEL', 'TAB', 'POPUP'] })).length > 0; }
  catch { return true; }
}

async function applyUpdateWhenIdle() {
  try {
    const status = await updateStatus();
    if (!status.ready || busyMessages || await panelsOpen()) return;
    chrome.runtime.reload();
  } catch { /* try again on the next quiet moment */ }
}

chrome.runtime.onUpdateAvailable.addListener(async (details) => {
  await chrome.storage.local.set({ [UPDATE_KEY]: { version: details.version, ready: true, checkedAt: new Date().toISOString() } });
  applyUpdateWhenIdle();
});
// The panel holds a port open; when the last one closes, a downloaded update goes in.
chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'side-panel') return;
  port.onDisconnect.addListener(() => setTimeout(applyUpdateWhenIdle, 1000));
});
applyUpdateWhenIdle();
