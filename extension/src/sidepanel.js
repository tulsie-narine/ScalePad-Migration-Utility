const $ = (id) => document.getElementById(id);
const LAST_VIEW_KEY = 'sidePanelLastView';
const SOURCES = window.MIGRATION_SOURCES || [];
const UTILITIES = window.SCALEPAD_UTILITIES || [];
const STATUS_LABELS = window.STATUS_LABELS || {};
const PRODUCTS = window.SCALEPAD_PRODUCTS || [];
const productById = (id) => PRODUCTS.find((p) => p.id === id) || null;
const utilityAccent = (utility) => utility.accent || productById(utility.product)?.accent || '#7E8081';

const state = {
  view: 'home',
  sourceId: null,
  tab: null,
  data: { workspaceId: null, context: null, events: [], notes: [] },
  access: {},
  permissionSnapshot: null,
  config: {},
  conn: { status: 'unknown', users: [], error: null }, // unknown | none | checking | ok | bad
  propel: { list: null, details: {}, selected: new Set(), open: new Set(['Production Questionnaires']), existing: new Map(), results: {}, loading: false, creating: false, error: null, tab: 'questionnaires' },
  propelProjects: { list: null, selected: new Set(), open: new Set(), existing: new Map(), results: {}, loading: false, creating: false, error: null },
};

let toastTimer = null;
let refreshInFlight = false;

// ---------- helpers ----------

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value == null || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key === 'text') el.textContent = value;
    else if (key.startsWith('on')) el.addEventListener(key.slice(2).toLowerCase(), value);
    else if (key === 'dataset') Object.assign(el.dataset, value);
    else el.setAttribute(key, value === true ? '' : value);
  }
  for (const child of children.flat()) {
    if (child == null || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return el;
}

function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', '#i-' + name);
  svg.appendChild(use);
  return svg;
}

function send(message) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(message, (response) => {
      if (chrome.runtime.lastError) {
        window.ScalePadDiagnostics?.record({ eventType: 'unexpected_error', severity: 'error', stepName: message?.type || 'extension_message', message: chrome.runtime.lastError.message });
        return resolve({ ok: false, error: chrome.runtime.lastError.message });
      }
      resolve(response || { ok: false, error: 'No response from the extension.' });
    });
  });
}

async function activeTab() {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  return tabs[0] || null;
}

function formatTime(value) {
  const date = new Date(value || '');
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

function formatDate(value) {
  const date = new Date(value || '');
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

function shorten(value, length) {
  const text = String(value || '').replace(/\s+/g, ' ').trim();
  return text.length > length ? text.slice(0, length - 1).trim() + '…' : text;
}

// ---------- guides (content in guides.js) ----------

const GUIDE_PROGRESS_KEY = 'guideProgress';
function guideProgress() { try { return JSON.parse(localStorage.getItem(GUIDE_PROGRESS_KEY) || '{}'); } catch { return {}; } }
function setGuideStep(id, i, done) {
  const all = guideProgress(); const set = new Set(all[id] || []);
  done ? set.add(i) : set.delete(i);
  all[id] = [...set];
  try { localStorage.setItem(GUIDE_PROGRESS_KEY, JSON.stringify(all)); } catch { /* private window */ }
}

async function copyText(text) {
  try { await navigator.clipboard.writeText(text); showToast('Copied “' + shorten(text, 40) + '”'); } catch { showToast('Copy failed. Select the text instead.'); }
}

function guidePath(path) {
  return h('div', { class: 'g-path', 'aria-label': 'Where: ' + path.join(' › ') },
    ...path.flatMap((p, i) => [i ? h('span', { class: 'g-sep', 'aria-hidden': 'true', text: '›' }) : '', h('span', { class: 'g-crumb', text: p })]));
}

// Only text the user types (marked 'copy') gets a copy button; settings to pick are shown plain.
function guideValues(values) {
  return h('dl', { class: 'g-values' }, ...values.flatMap(([label, value, copy]) => [
    h('dt', { text: label }),
    h('dd', {}, copy === 'copy'
      ? h('button', { class: 'g-copy', type: 'button', title: 'Copy', onclick: () => copyText(value) }, h('span', { text: value }), icon('copy'))
      : h('span', { class: 'g-val', text: value })),
  ]));
}

function guideMapping(m) {
  return h('div', { class: 'g-block' }, h('h3', { text: m.title }),
    h('table', { class: 'g-map' }, h('tbody', {}, ...m.rows.map(([a, b]) => h('tr', {}, h('th', { scope: 'row', text: a }), h('td', {}, h('span', { class: 'g-arrow', 'aria-hidden': 'true', text: '→' }), b))))));
}

function guideNote(kind, text) {
  return h('div', { class: 'g-note g-note-' + kind }, icon(kind === 'warn' ? 'alert' : 'bulb'), h('p', { text: text }));
}

function guideImage(img) {
  const src = chrome.runtime.getURL('guides/' + img.src);
  return h('button', { class: 'g-shot', type: 'button', title: 'Enlarge', onclick: () => openLightbox(src, img.alt) }, h('img', { src, alt: img.alt || '', loading: 'lazy' }));
}

function openLightbox(src, alt) {
  const close = () => box.remove();
  const box = h('div', { class: 'g-lightbox', role: 'dialog', 'aria-label': alt || 'Screenshot', onclick: close }, h('img', { src, alt: alt || '' }));
  box.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
  document.body.appendChild(box);
}

function guideStep(id, step, i, done, open, onToggle) {
  const body = h('div', { class: 'g-step-body' },
    step.path ? guidePath(step.path) : '',
    step.body ? h('p', { text: step.body }) : '',
    step.values ? guideValues(step.values) : '',
    step.img ? guideImage(step.img) : '',
    step.tip ? guideNote('tip', step.tip) : '',
    step.warn ? guideNote('warn', step.warn) : '',
    h('button', { class: 'g-done' + (done ? ' is-done' : ''), type: 'button', onclick: () => onToggle(i, !done) }, icon('check'), done ? 'Done · undo' : 'Mark done'));
  const head = h('button', { class: 'g-step-head', type: 'button', 'aria-expanded': String(open) },
    h('span', { class: 'g-num' + (done ? ' is-done' : '') }, done ? icon('check') : String(i + 1)),
    h('span', { class: 'g-step-title', text: step.t }),
    icon('chevron'));
  const item = h('li', { class: 'g-step' + (open ? ' is-open' : '') + (done ? ' is-done' : '') }, head, body);
  head.addEventListener('click', () => {
    const nowOpen = !item.classList.contains('is-open');
    // One step open at a time keeps a guide short.
    if (nowOpen) item.parentElement?.querySelectorAll('.g-step.is-open').forEach((o) => { o.classList.remove('is-open'); o.querySelector('.g-step-head')?.setAttribute('aria-expanded', 'false'); });
    item.classList.toggle('is-open', nowOpen);
    head.setAttribute('aria-expanded', String(nowOpen));
  });
  return item;
}

function guideExtras(g) {
  return [
    g.mapping ? guideMapping(g.mapping) : '',
    g.expect?.length ? h('div', { class: 'g-block' }, h('h3', { text: 'What to expect' }), h('ul', { class: 'g-list' }, ...g.expect.map((x) => h('li', { text: x })))) : '',
    ...(g.warn || []).map((w) => guideNote('warn', w)),
    g.trouble?.length ? h('div', { class: 'g-block' }, h('h3', { text: 'If something’s off' }),
      ...g.trouble.map(([q, a]) => h('details', { class: 'g-faq' }, h('summary', {}, icon('chevron'), h('span', { text: q })), h('p', { text: a })))) : '',
  ];
}

/** The steps of one guide; re-renders itself when a step is ticked. */
function guideBody(id) {
  const g = GUIDES[id];
  const wrap = h('div', { class: 'g-body' });
  const draw = (openIdx) => {
    const done = new Set(guideProgress()[id] || []);
    const first = g.steps ? g.steps.findIndex((_, i) => !done.has(i)) : -1;
    const open = openIdx ?? first;
    const onToggle = (i, val) => {
      setGuideStep(id, i, val);
      const next = val ? g.steps.findIndex((_, j) => j > i && !(guideProgress()[id] || []).includes(j)) : i;
      draw(next);
      wrap.dispatchEvent(new CustomEvent('guideprogress', { bubbles: true }));
    };
    wrap.replaceChildren(
      g.intro ? h('p', { class: 'g-intro', text: g.intro }) : '',
      g.steps ? h('ol', { class: 'g-steps' }, ...g.steps.map((s, i) => guideStep(id, s, i, done.has(i), i === open, onToggle))) : '',
      ...guideExtras(g));
  };
  draw();
  return wrap;
}

function guideMeta(g) {
  return [g.where, g.steps ? g.steps.length + ' steps' : '', g.minutes ? '~' + g.minutes + ' min' : ''].filter(Boolean).join(' · ');
}

function guideProgressPill(id) {
  const g = GUIDES[id];
  if (!g.steps) return '';
  const n = (guideProgress()[id] || []).filter((i) => i < g.steps.length).length;
  return h('span', { class: 'g-pill' + (n === g.steps.length ? ' is-complete' : ''), text: n === g.steps.length ? 'Done' : n + ' / ' + g.steps.length });
}

function guideDone(id) {
  const g = GUIDES[id];
  return !!g.steps && (guideProgress()[id] || []).filter((i) => i < g.steps.length).length >= g.steps.length;
}

/** The guide's marker: a start pin, a green pin with a tick when done, an info pin for articles. */
function guidePin(id) {
  const g = GUIDES[id];
  const kind = !g.steps ? 'info' : guideDone(id) ? 'done' : 'start';
  return h('span', { class: 'g-pin g-pin-' + kind, 'aria-hidden': 'true' }, icon('pin-' + kind));
}

const GUIDE_OPEN_KEY = 'guideOpen';
function guideOpenPref(id) { try { return JSON.parse(localStorage.getItem(GUIDE_OPEN_KEY) || '{}')[id]; } catch { return undefined; } }
function setGuideOpenPref(id, open) {
  try { const all = JSON.parse(localStorage.getItem(GUIDE_OPEN_KEY) || '{}'); all[id] = open; localStorage.setItem(GUIDE_OPEN_KEY, JSON.stringify(all)); } catch { /* private window */ }
}

/**
 * A collapsible guide card. Inline cards (remember) keep the open/closed state the user last chose;
 * every guide starts minimized. collapsed forces the starting state.
 */
function guideCard(id, { collapsed, remember = false } = {}) {
  const g = GUIDES[id];
  if (!g) return '';
  const pref = remember ? guideOpenPref(id) : undefined;
  const card = h('details', { class: 'card guide' });
  card.open = collapsed != null ? !collapsed : pref === true;
  const pillSlot = h('span', {}, guideProgressPill(id));
  const pinSlot = h('span', { class: 'g-pin-slot' }, guidePin(id));
  card.append(
    h('summary', { class: 'g-head' },
      pinSlot,
      h('span', { class: 'g-titles' }, h('span', { class: 'g-title', text: g.title }), h('span', { class: 'g-meta', text: guideMeta(g) })),
      pillSlot, icon('chevron')),
    guideBody(id));
  card.addEventListener('guideprogress', () => { pillSlot.replaceChildren(guideProgressPill(id)); pinSlot.replaceChildren(guidePin(id)); });
  if (remember) card.addEventListener('toggle', () => setGuideOpenPref(id, card.open));
  return card;
}

/** The guide that sits at the top of a tool, if it has one. */
function inlineGuide(topic) {
  // Lifecycle Insights shows the guide for the mode in use (Migrate is the default).
  const id = topic === 'lifecycleinsights' && (typeof lcirState !== 'function' || (lcirState().mode || 'migrate') === 'migrate') ? 'lci-migrate' : GUIDE_INLINE[topic];
  return id ? guideCard(id, { remember: true }) : '';
}

function helpButton(topic) {
  if (!GUIDE_TOPICS[topic]) return '';
  return h('button', { class: 'help-btn', type: 'button', title: 'Help and setup guides', 'aria-label': 'Help and setup guides', onclick: () => openHelp(topic) }, icon('help'));
}

/** Slide-over Help drawer: every guide for a tool, searchable. */
function openHelp(topic) {
  document.querySelector('.help-drawer')?.remove();
  const t = GUIDE_TOPICS[topic];
  const list = h('div', { class: 'help-list' });
  const search = h('input', { class: 'input', type: 'search', placeholder: 'Search these guides', 'aria-label': 'Search guides' });
  const text = (id) => { const g = GUIDES[id]; return JSON.stringify(g).toLowerCase(); };
  const draw = () => {
    const q = search.value.trim().toLowerCase();
    const groups = t.groups.map(([name, ids]) => [name, ids.filter((id) => GUIDES[id] && (!q || text(id).includes(q)))]).filter(([, ids]) => ids.length);
    list.replaceChildren(...(groups.length ? groups.flatMap(([name, ids]) => [
      h('h3', { class: 'help-group', text: name }),
      ...ids.map((id) => guideCard(id, { collapsed: !q })),
    ]) : [h('p', { class: 'muted', text: 'Nothing matches “' + search.value + '”.' })]));
  };
  search.addEventListener('input', draw);
  const close = () => { drawer.classList.remove('is-open'); setTimeout(() => drawer.remove(), 180); };
  const drawer = h('div', { class: 'help-drawer', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Help: ' + t.title },
    h('div', { class: 'help-scrim', onclick: close }),
    h('aside', { class: 'help-panel' },
      h('header', { class: 'help-head' },
        h('div', {}, h('span', { class: 'eyebrow', text: 'Help' }), h('h2', { text: t.title })),
        h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Close help', onclick: close }, icon('close'))),
      h('div', { class: 'help-search' }, search),
      h('div', { class: 'help-report-cta' },
        h('button', { class: 'btn btn-secondary btn-block', type: 'button', onclick: () => { close(); setTimeout(() => openReportProblem(), 190); } }, icon('alert'), 'Report a problem')),
      list));
  drawer.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
  document.body.appendChild(drawer);
  draw();
  requestAnimationFrame(() => { drawer.classList.add('is-open'); search.focus(); });
}

function showToast(message) {
  const toast = $('toast');
  toast.textContent = message;
  toast.classList.add('is-visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('is-visible'), 3000);
}

// ---------- diagnostics and support report ----------

function permissionContains(origins) {
  return new Promise((resolve) => {
    if (!origins?.length || !chrome.permissions?.contains) return resolve(false);
    try {
      chrome.permissions.contains({ origins }, (granted) => resolve(!chrome.runtime.lastError && !!granted));
    } catch (_error) { resolve(false); }
  });
}

function permissionsGetAll() {
  return new Promise((resolve) => {
    if (!chrome.permissions?.getAll) return resolve({ permissions: [], origins: [] });
    try {
      chrome.permissions.getAll((result) => {
        const error = chrome.runtime.lastError;
        resolve(error ? { permissions: [], origins: [], error: error.message } : result || { permissions: [], origins: [] });
      });
    } catch (error) { resolve({ permissions: [], origins: [], error: error.message || String(error) }); }
  });
}

async function refreshDiagnosticPermissions() {
  const manifest = chrome.runtime.getManifest();
  const all = await permissionsGetAll();
  const activeSource = detectedSource();
  let activeTabHostname = null;
  try { activeTabHostname = new URL(state.tab?.url || '').hostname || null; } catch (_error) { /* restricted tab */ }
  const sourceAccess = await Promise.all(SOURCES.map(async (source) => {
    const planned = source.status === 'planned';
    const origins = await Promise.all((source.origins || []).map(async (origin) => ({
      origin,
      required: (manifest.host_permissions || []).includes(origin),
      optional: (manifest.optional_host_permissions || []).includes(origin),
      granted: planned ? false : await permissionContains([origin]),
    })));
    const allOriginsGranted = origins.length > 0 && origins.every((origin) => origin.granted);
    const granted = planned ? false : (source.alwaysGranted ? true : allOriginsGranted || !!state.access[source.id]);
    return {
      sourceId: source.id,
      sourceName: source.name,
      status: source.status,
      sourceBuilt: !planned,
      destinationProduct: source.destination || productById(source.product)?.name || source.product || null,
      permissionMode: source.alwaysGranted ? 'required' : 'optional',
      permissionStatus: planned ? 'not_built' : granted ? 'allowed' : 'missing',
      granted,
      stateAccess: !!state.access[source.id],
      activeTabMatches: activeSource?.id === source.id,
      origins,
      missingOrigins: origins.filter((origin) => !origin.granted).map((origin) => origin.origin),
    };
  }));
  state.permissionSnapshot = {
    capturedAt: new Date().toISOString(),
    activeTabHostname,
    activeTabSourceId: activeSource?.id || null,
    extensionPermissions: all.permissions || [],
    requiredHostPermissions: manifest.host_permissions || [],
    optionalHostPermissions: manifest.optional_host_permissions || [],
    grantedHostPermissions: all.origins || [],
    sourceAccess,
    ...(all.error ? { permissionCheckError: all.error } : {}),
  };
  return state.permissionSnapshot;
}

const DIAG_NOTE_LIMIT = 2000;
const DIAG_NOTE_BYTES = 520000;
const DIAG_NOTE_CHARS = 800;

function diagnosticNoteSnapshot() {
  const all = Array.isArray(state.issues) ? state.issues : [];
  const bySeverity = {};
  const byArea = {};
  for (const issue of all) {
    const severity = issue.severity || 'warning';
    const area = issue.area || 'unknown';
    bySeverity[severity] = (bySeverity[severity] || 0) + 1;
    byArea[area] = (byArea[area] || 0) + 1;
  }
  // Every record keeps a line in the summary, even when its notes don't all fit.
  const records = new Map();
  for (const issue of all) {
    const name = issue.item || '(none)';
    const r = records.get(name) || { recordName: name, errors: 0, warnings: 0 };
    if (issue.severity === 'error') r.errors += 1; else r.warnings += 1;
    records.set(name, r);
  }
  const byRecord = [...records.values()];
  // Keep notes within a size budget: errors first, then warnings, then the rest, newest first
  // within each, then put back in the order they happened. Runs go in alphabetical order, so
  // keeping only the newest notes used to drop the first clients.
  const rank = (i) => (i.severity === 'error' ? 0 : i.severity === 'warning' ? 1 : 2);
  const order = all.map((issue, index) => ({ issue, index })).sort((x, y) => rank(x.issue) - rank(y.issue) || y.index - x.index);
  const keep = new Set();
  let bytes = 0;
  for (const { issue, index } of order) {
    if (keep.size >= DIAG_NOTE_LIMIT) break;
    const size = 160 + Math.min(String(issue.detail || '').length, DIAG_NOTE_CHARS) + String(issue.item || '').length + JSON.stringify(issue.where || null).length;
    if (bytes + size > DIAG_NOTE_BYTES) continue;
    bytes += size;
    keep.add(index);
  }
  const picked = all.filter((_issue, index) => keep.has(index));
  return {
    migrationNotes: picked.map((issue) => ({
      area: issue.area || null,
      recordName: issue.item || null,
      severity: issue.severity || 'warning',
      detail: String(issue.detail || '').slice(0, DIAG_NOTE_CHARS),
      createdAt: issue.at || null,
      navigation: issue.where || null,
    })),
    issueSummary: { total: all.length, included: picked.length, omitted: all.length - picked.length, bySeverity, byArea, byRecord },
    activityLog: (state.data?.events || []).slice(-30).map((event) => ({
      label: event.label || null,
      detail: event.detail || '',
      icon: event.icon || null,
      createdAt: event.createdAt || null,
    })),
    workspaceNotes: (state.data?.notes || []).slice(-30).map((note) => ({
      text: note.text || '',
      createdAt: note.createdAt || null,
    })),
  };
}

function diagnosticContext(extra = {}) {
  const job = currentJob?.();
  const progress = job?.read?.() || {};
  const source = state.sourceId ? sourceById(state.sourceId) : detectedSource();
  const activeSource = detectedSource();
  const notes = diagnosticNoteSnapshot();
  let host = '';
  try { host = new URL(state.tab?.url || '').hostname; } catch (_error) { /* restricted tab */ }
  const workflow = extra.workflow || {
    id: job?.id || state.utilityId || state.sourceId || state.view || 'workspace',
    name: job?.title || (state.utilityId && utilityById(state.utilityId)?.name) || source?.name || currentScreenName(),
  };
  return {
    workflow,
    sourceProduct: source?.name || null,
    destinationProduct: source?.product ? productById(source.product)?.name || source.product : null,
    activeTabHostname: host || null,
    activeTabSourceId: activeSource?.id || null,
    activeTabMatchesSource: !!activeSource,
    sourcePageDetected: source?.id || null,
    sourcePageAccessStatus: source ? (state.access[source.id] ? 'granted' : 'missing') : 'unknown',
    currentPermissionState: state.access || {},
    permissionSnapshot: state.permissionSnapshot || null,
    sourceAccess: state.permissionSnapshot?.sourceAccess || [],
    runProgress: {
      running: !!progress.running,
      done: progress.done ?? 0,
      total: progress.total ?? 0,
      status: progress.status || null,
      tone: progress.tone || null,
      failed: progress.failed ?? progress.failedCount ?? null,
      skipped: progress.skipped ?? progress.skippedCount ?? null,
      warnings: progress.warnings ?? progress.warningCount ?? null,
    },
    totalRecords: progress.total || 0,
    completedRecords: progress.done || 0,
    failedRecords: progress.failed ?? progress.failedCount ?? 0,
    skippedRecords: progress.skipped ?? progress.skippedCount ?? 0,
    retryCount: progress.retries ?? progress.retryCount ?? 0,
    finalRunStatus: progress.running ? 'running' : progress.tone === 'failed' ? 'failed' : progress.tone === 'warn' ? 'partial' : progress.status ? 'completed' : 'unknown',
    runStart: job?.started ? new Date(job.started).toISOString() : null,
    runEnd: job?.finished ? new Date(job.finished).toISOString() : null,
    migrationNotes: notes.migrationNotes,
    issueSummary: notes.issueSummary,
    activityLog: notes.activityLog,
    workspaceNotes: notes.workspaceNotes,
    scalePadConnection: {
      status: state.conn.status,
      apiConfigured: !!state.config?.apiKey,
      defaultAssignedUserConfigured: !!state.config?.evaluateUserId,
    },
    sanitizedErrorDetails: [
      ...(extra.error ? [String(extra.error)] : []),
      ...(state.lcir?.lastLoadError ? ['Load clients (' + state.lcir.lastLoadError.source + '): ' + state.lcir.lastLoadError.message] : []),
    ],
    ...extra,
  };
}

function buildDiagnosticReport(draft, extra = {}) {
  return window.ScalePadDiagnostics.buildReport({
    reporter: draft.reporter,
    userComment: draft.comment,
    whatTryingToDo: draft.trying,
    includeDiagnostics: draft.includeDiagnostics,
    includeIdentifiableRecordNames: draft.includeNames,
    context: diagnosticContext(extra),
  });
}

function reportSummary(report) {
  const count = (value) => String(Number(value || 0));
  const size = new TextEncoder().encode(JSON.stringify(report)).length;
  const access = (report.sourceAccess || []).filter((entry) => entry.sourceBuilt);
  const allowed = access.filter((entry) => entry.granted).length;
  const cells = [
    ['Reported by', report.reporter || '—'],
    ['Workflow', report.workflow?.name || 'ScalePad Migration Utility'],
    ['Source', report.sourceProduct || '—'],
    ['Destination', report.destinationProduct || '—'],
    ['Run status', report.finalRunStatus || '—'],
    ['Completed', count(report.completedRecords)],
    ['Failed', count(report.failedRecords)],
    ['Skipped', count(report.skippedRecords)],
    ['Migration notes', count(report.issueSummary?.total ?? report.migrationNotes?.length)],
    ['Source access', access.length ? allowed + '/' + access.length + ' allowed' : '—'],
    ['Extension', report.extensionVersion || '—'],
  ];
  return h('div', { class: 'card report-summary' },
    h('div', { class: 'report-summary-grid' }, ...cells.map(([label, value]) => h('div', { class: 'report-summary-cell' }, h('span', { class: 'muted small', text: label }), h('strong', { text: value })))),
    h('p', { class: 'field-help report-size', text: 'Report size · ' + window.ScalePadDiagnostics.formatBytes(size) }));
}

function reportHeader(title, close) {
  return h('header', { class: 'help-head' },
    h('div', {}, h('span', { class: 'eyebrow', text: 'Support' }), h('h2', { text: title })),
    h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Close report', onclick: close }, icon('close')));
}

// Who is reporting: asked once, then remembered in this browser profile for every later report.
const REPORTER_KEY = 'reportReporter';
function loadReporter() { return chrome.storage.local.get(REPORTER_KEY).then((r) => String(r?.[REPORTER_KEY] || '')).catch(() => ''); }
function saveReporter(value) { return chrome.storage.local.set({ [REPORTER_KEY]: String(value || '').trim() }).catch(() => {}); }
/** Both a name and an email address: an email alone or a name alone does not say who sent the report. */
function reporterProblem(value) {
  const text = String(value || '').trim();
  if (!text) return 'Enter your name and email address.';
  const email = text.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
  const name = text.replace(email ? email[0] : '', ' ').replace(/[<>(),;:|"'\-]+/g, ' ').trim();
  if (!email) return 'Add your email address too.';
  if ((name.match(/[\p{L}]/gu) || []).length < 2) return 'Add your name too.';
  return '';
}

function openReportProblem(context = {}) {
  document.querySelector('.help-drawer')?.remove();
  const drawer = h('div', { class: 'help-drawer report-drawer', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Report a problem' });
  const close = () => { drawer.classList.remove('is-open'); setTimeout(() => drawer.remove(), 180); };
  const draft = {
    reporter: '',
    comment: '',
    trying: context.whatTryingToDo || diagnosticContext(context).workflow?.name || 'Use the ScalePad Migration Utility',
    includeDiagnostics: true,
    includeNames: false,
  };
  const REPORTER_HELP = 'Required, so support knows who sent it and can reply. Remembered in this browser for next time.';
  const reporterHelp = h('p', { id: 'reportReporterHelp', class: 'field-help', text: REPORTER_HELP });
  let reporterTouched = false;
  const reporter = h('input', { id: 'reportReporter', class: 'input', type: 'text', required: true, autocomplete: 'email', placeholder: 'Jane Smith, jane@example.com', 'aria-required': 'true', 'aria-describedby': 'reportReporterHelp' });
  const comment = h('textarea', { class: 'input', rows: '5', required: true, placeholder: 'Tell us what you expected and what happened instead.', 'aria-label': 'What happened?' });
  const trying = h('input', { class: 'input', type: 'text', value: draft.trying, 'aria-label': 'What were you trying to do?' });
  const diagnosticBox = h('input', { type: 'checkbox', checked: true });
  const namesBox = h('input', { type: 'checkbox' });
  const preview = h('div', { class: 'report-preview' });
  const errorSlot = h('div', { class: 'report-error' });
  const sendButton = h('button', { class: 'btn btn-primary', type: 'button', disabled: true }, icon('external'), 'Send report');
  const update = () => {
    draft.reporter = reporter.value.trim();
    draft.comment = comment.value;
    draft.trying = trying.value;
    draft.includeDiagnostics = diagnosticBox.checked;
    draft.includeNames = namesBox.checked;
    const report = buildDiagnosticReport(draft, context);
    preview.replaceChildren(reportSummary(report));
    const problem = reporterProblem(draft.reporter);
    reporterHelp.textContent = problem && reporterTouched ? problem : REPORTER_HELP;
    reporterHelp.classList.toggle('is-error', !!problem && reporterTouched);
    reporter.setAttribute('aria-invalid', String(!!problem && reporterTouched));
    sendButton.disabled = !draft.comment.trim() || !!problem;
    return report;
  };
  let saveTimer = null;
  reporter.addEventListener('input', () => { update(); clearTimeout(saveTimer); saveTimer = setTimeout(() => saveReporter(reporter.value), 400); });
  reporter.addEventListener('change', () => { reporterTouched = true; update(); saveReporter(reporter.value); });
  reporter.addEventListener('blur', () => { if (reporter.value.trim()) { reporterTouched = true; update(); } });
  comment.addEventListener('input', update);
  trying.addEventListener('input', update);
  diagnosticBox.addEventListener('change', update);
  namesBox.addEventListener('change', update);
  const downloadButton = h('button', { class: 'btn btn-secondary', type: 'button', onclick: () => { window.ScalePadDiagnostics.download(update()); showToast('Diagnostic file downloaded.'); } }, icon('doc'), 'Download diagnostic file');
  sendButton.addEventListener('click', async () => {
    update();
    if (reporterProblem(draft.reporter)) { reporterTouched = true; update(); reporter.focus(); return; }
    if (!draft.comment.trim()) { comment.focus(); return; }
    await saveReporter(draft.reporter);
    sendButton.disabled = true;
    sendButton.replaceChildren(icon('external'), 'Sending…');
    errorSlot.replaceChildren();
    try {
      await refreshDiagnosticPermissions().catch(() => null);
      const report = update();
      await window.ScalePadDiagnostics.savePending(report);
      const response = await send({ type: 'SUBMIT_DIAGNOSTIC_REPORT', report });
      if (!response.ok || !response.data?.ok) throw new Error(response.error || response.data?.error || 'The report could not be sent.');
      await window.ScalePadDiagnostics.clearPending();
      const sentReport = { ...report, reportId: response.data.reportId, createdAt: response.data.createdAt };
      const copy = h('button', { class: 'btn btn-secondary', type: 'button', onclick: () => copyText(sentReport.reportId) }, icon('copy'), 'Copy report ID');
      const download = h('button', { class: 'btn btn-secondary', type: 'button', onclick: () => { window.ScalePadDiagnostics.download(sentReport); showToast('Diagnostic file downloaded.'); } }, icon('doc'), 'Download a copy');
      const panel = drawer.querySelector('.report-panel');
      panel.replaceChildren(reportHeader('Report sent', close), h('div', { class: 'report-body' },
        h('div', { class: 'callout callout-success' }, icon('check'), h('div', {}, h('strong', { text: 'Report sent' }), h('p', { class: 'small', text: 'Your diagnostic report was delivered to support.' }))),
        h('div', { class: 'card report-id-card' }, h('span', { class: 'muted small', text: 'Report ID' }), h('strong', { text: sentReport.reportId }), h('span', { class: 'muted small', text: formatDate(sentReport.createdAt) })),
        h('div', { class: 'btn-row report-actions' }, copy, download),
        h('button', { class: 'btn btn-primary btn-block', type: 'button', onclick: close }, 'Close')));
    } catch (error) {
      sendButton.disabled = false;
      sendButton.replaceChildren(icon('external'), 'Try again');
      errorSlot.replaceChildren(h('div', { class: 'callout callout-danger' }, icon('alert'), h('div', {}, h('strong', { text: 'Report not sent' }), h('p', { class: 'small', text: (error.message || 'The report could not be delivered.') + ' Your local diagnostic file is still available.' }))));
    }
  });
  const panel = h('aside', { class: 'help-panel report-panel' },
    reportHeader('Report a problem', close),
    h('div', { class: 'report-body' },
      h('p', { class: 'muted', text: 'Send a short explanation with a sanitized snapshot of the current workflow.' }),
      h('label', { class: 'field-label', for: 'reportReporter' }, 'Name and email address ', h('span', { class: 'req', 'aria-hidden': 'true', text: '*' })), reporter,
      reporterHelp,
      h('label', { class: 'field-label', text: 'What happened?' }), comment,
      h('label', { class: 'field-label', text: 'What were you trying to do?' }), trying,
      h('label', { class: 'check-row report-check' }, diagnosticBox, h('span', {}, h('strong', { text: 'Include diagnostic details' }), h('small', { class: 'field-help', text: 'Technical run information is included. Secrets, tokens, cookies, and passwords are always removed.' }))),
      h('label', { class: 'check-row report-check' }, namesBox, h('span', {}, h('strong', { text: 'Include identifiable record names' }), h('small', { class: 'field-help', text: 'May include customer names and record labels to help reproduce the issue.' }))),
      h('h3', { class: 'report-section-title', text: 'Review' }), preview, errorSlot,
      h('div', { class: 'btn-row report-actions' }, downloadButton, sendButton),
      h('button', { class: 'btn btn-ghost btn-block', type: 'button', onclick: close }, 'Cancel')));
  drawer.append(h('div', { class: 'help-scrim', onclick: close }), panel);
  document.body.appendChild(drawer);
  update();
  // A saved value from before both were required is shown with what it still needs.
  loadReporter().then((saved) => { if (saved && !reporter.value) { reporter.value = saved; reporterTouched = true; update(); } });
  refreshDiagnosticPermissions().then(() => update()).catch(() => {});
  window.ScalePadDiagnostics.pending().then((pending) => {
    if (!pending || draft.comment) return;
    comment.value = pending.userComment || '';
    trying.value = pending.whatTryingToDo || draft.trying;
    diagnosticBox.checked = pending.diagnosticEvents?.length > 0;
    namesBox.checked = !!pending.includeIdentifiableRecordNames;
    update();
  });
  drawer.addEventListener('keydown', (event) => { if (event.key === 'Escape') close(); });
  requestAnimationFrame(() => { drawer.classList.add('is-open'); (reporterProblem(reporter.value) ? reporter : comment).focus(); });
  loadReporter().then((saved) => { if (saved && !reporterProblem(saved) && document.activeElement === reporter) comment.focus(); });
}

// ---------- shell: one bottom bar for every mini app ----------
// A screen describes its actions with setActionBar({ info, sub, actions: [{ label, kind, disabled, onClick, title }] });
// the shell draws them. Long-running work registers a job (startJob) so its status and Details stay
// in the bar wherever the operator goes, and a second start of the same job is refused.

const shell = { bar: null, jobs: new Map(), tick: null, progress: {} };

function setActionBar(spec) {
  shell.bar = spec && (spec.actions?.length || spec.info) ? spec : null;
  renderShellBar();
}
function clearActionBar() { setActionBar(null); }
/** Back-compat name: every app now passes a spec. */
function mountActionBar(spec) { setActionBar(spec); }

function barButton(a) {
  return h('button', {
    class: 'btn ' + ({ primary: 'btn-primary', secondary: 'btn-secondary', danger: 'btn-danger' }[a.kind || 'primary'] || 'btn-primary'),
    type: 'button', disabled: !!a.disabled, title: a.title || null, 'aria-label': a.ariaLabel || null,
    onclick: a.onClick,
  }, a.icon ? icon(a.icon) : '', a.label);
}

/** The job to show: the latest running one, else the latest finished one nobody has dismissed. */
function currentJob() {
  const jobs = [...shell.jobs.values()];
  return jobs.filter((j) => j.read().running).sort((a, b) => b.started - a.started)[0]
    || jobs.filter((j) => !j.dismissed).sort((a, b) => (b.finished || 0) - (a.finished || 0))[0] || null;
}

function renderShellBar() {
  if (!$('shellBar')) return;
  renderBarRow();
  renderJobStrip();
}

/** The app's own actions. Drawn only when a screen sets them, so a running job's ticks never replace a button mid-click. */
function renderBarRow() {
  const row = $('barRow');
  const spec = shell.bar;
  if (spec) {
    const info = spec.info ? h('div', { class: 'bar-info' }, typeof spec.info === 'string' ? h('span', { text: spec.info }) : spec.info, spec.sub ? h('small', { text: spec.sub }) : '') : '';
    row.className = 'bar-row' + (spec.info ? '' : ' is-full');
    row.replaceChildren(info, h('div', { class: 'bar-actions' }, ...(spec.actions || []).map(barButton)));
    row.hidden = false;
  } else row.hidden = true;
  syncBarHeight();
}

/** The job strip. Its buttons are rebuilt only when the job, or whether they show, changes; text and progress update in place. */
function renderJobStrip() {
  const strip = $('jobStrip');
  const job = currentJob();
  if (job) {
    const p = job.read();
    if (!p.running && !job.finished) {
      job.finished = Date.now();
      const status = p.tone === 'failed' ? 'failed' : p.tone === 'warn' ? 'partial' : 'completed';
      if (job.diag !== false) window.ScalePadDiagnostics?.finish(status, {
        message: p.status || 'Workflow ' + status + '.',
        counters: { total: p.total || 0, completed: p.done || 0 },
      });
    }
    const rawPct = p.total ? Math.round((Math.min(p.done, p.total) / p.total) * 100) : (p.running ? 5 : 100);
    const pct = p.running ? Math.max(5, Math.min(rawPct, 99)) : rawPct; // a running job always shows movement and never reads as finished
    const onDetails = !!job.isOpen?.();
    const key = job.id + '|' + job.started + '|' + onDetails + '|' + !!p.running;
    if (strip.dataset.key !== key) {
      strip.dataset.key = key;
      strip.replaceChildren(
        h('strong', { text: job.title }),
        h('small', { 'aria-live': 'polite' }),
        h('div', { class: 'job-actions' },
          onDetails ? '' : h('button', { class: 'btn btn-secondary btn-sm', type: 'button', onclick: () => job.openDetails() }, 'Details'),
          !p.running && (p.tone === 'failed' || p.tone === 'warn') ? h('button', { class: 'btn btn-secondary btn-sm', type: 'button', onclick: () => openReportProblem({ workflow: { id: job.id, name: job.title }, error: p.status || 'The workflow needs attention.' }) }, 'Report a problem') : '',
          p.running ? '' : h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Dismiss ' + job.title + ' status', 'data-tip': 'Dismiss', onclick: () => { job.dismissed = true; renderJobStrip(); } }, icon('close'))),
        h('div', { class: 'progress', role: 'progressbar', 'aria-label': job.title + ' progress', 'aria-valuemin': '0', 'aria-valuemax': '100' }, h('span', {})));
    }
    strip.className = 'job-strip' + (p.tone === 'failed' ? ' is-failed' : p.tone === 'warn' ? ' is-warn' : '');
    const status = p.status || (p.running ? 'Working…' : 'Finished');
    const small = strip.querySelector('small');
    if (small.textContent !== status) small.textContent = status;
    const bar = strip.querySelector('.progress');
    bar.setAttribute('aria-valuenow', String(pct));
    bar.firstChild.style.width = pct + '%';
    strip.hidden = false;
  } else { strip.hidden = true; delete strip.dataset.key; }
  syncBarHeight();
  // Keep the strip live while anything runs, without each app re-rendering the bar.
  const anyRunning = [...shell.jobs.values()].some((j) => j.read().running);
  if (anyRunning && !shell.tick) shell.tick = setInterval(renderJobStrip, 500);
  if (!anyRunning && shell.tick) { clearInterval(shell.tick); shell.tick = null; }
}

function syncBarHeight() {
  const bar = $('shellBar');
  bar.hidden = $('jobStrip').hidden && $('barRow').hidden;
  document.documentElement.style.setProperty('--bar-h', bar.hidden ? '0px' : bar.offsetHeight + 'px');
}

/**
 * Register a long-running job. `read()` returns { running, done, total, status, tone } from the app's
 * own state; `openDetails()` navigates to its results; `isOpen()` says whether those are on screen.
 * Returns false, and starts nothing, if the same job is already running.
 */
function startJob(id, { title, read, openDetails, isOpen, diag = true }) {
  const existing = shell.jobs.get(id);
  if (existing && existing.read().running) { showToast(title + ' is already running.'); return false; }
  if (diag) window.ScalePadDiagnostics?.start({ workflowId: id, workflowName: title, runTrigger: 'user' });
  delete shell.progress[id];
  shell.jobs.set(id, { id, title, read, openDetails, isOpen, diag, started: Date.now(), finished: 0, dismissed: false });
  renderShellBar();
  return true;
}
function jobRunning(id) { return !!shell.jobs.get(id)?.read().running; }

/** Progress a background worker reports for a job: { text, done, total } (see emitProgress in background.js). */
function jobProgress(id) { return shell.progress[id] || null; }

/**
 * A short job for loading or reading something, shown on the same bar as a run: a title, a live status line,
 * a progress bar, and on failure a Report a problem button. Loads clear themselves a moment after they succeed.
 *   const load = startLoad('tenant-load', { title: 'Loading tenants', total: 4 });
 *   load.progress(1, 'Reading account setup…');   // steps finished so far, and what is happening now
 *   load.finish('208 clients loaded');            // or load.warn(text) / load.fail(text)
 * Returns an inert handle when the same load is already running, so callers need no guard.
 */
function startLoad(id, { title, total = 1 } = {}) {
  const inert = { active: false, progress() {}, detail() {}, finish() {}, warn() {}, fail() {} };
  const existing = shell.jobs.get(id);
  if (existing && existing.read().running) return inert;
  const L = { done: 0, label: 'Starting…', running: true, tone: '', final: '' };
  const ok = startJob(id, {
    title, diag: false,
    read: () => ({ running: L.running, done: L.running ? L.done : total, total, status: L.running ? L.label : L.final, tone: L.tone }),
    openDetails: () => {}, isOpen: () => true,
  });
  if (!ok) return inert;
  const job = shell.jobs.get(id);
  const end = (tone, message, eventType) => {
    if (!L.running) return;
    L.running = false; L.tone = tone; L.final = message;
    window.ScalePadDiagnostics?.record({ eventType, severity: tone === 'failed' ? 'error' : tone === 'warn' ? 'warning' : 'info', stepName: title, message });
    renderJobStrip();
    if (!tone) setTimeout(() => { if (shell.jobs.get(id) === job) { job.dismissed = true; renderJobStrip(); } }, 2500);
  };
  return {
    active: true,
    progress(done, label) { L.done = Math.min(Math.max(done, 0), total); if (label) L.label = label; renderJobStrip(); },
    detail(label) { if (label) L.label = label; renderJobStrip(); },
    finish(message) { end('', message || title + ' · done', 'load_completed'); },
    warn(message) { end('warn', message, 'load_warning'); },
    fail(message) { end('failed', message, 'load_failed'); },
  };
}

/** One request to the background worker, shown on the shared bar from start to finish. */
async function sendTracked(id, title, label, message, doneText) {
  const load = startLoad(id, { title });
  load.progress(0, label);
  const res = await send(message);
  if (res.ok) load.finish(doneText || title + ' · done');
  else load.fail(title + ' failed · ' + (res.error || 'Unknown error'));
  return res;
}

function openUtilityById(id) {
  const utility = utilityById(id);
  if (!utility) return;
  state.utilityId = id;
  setView('utility');
}

// ---------- catalogue: one list of tools, opened the same way from everywhere ----------
// Welcome, All apps, product pages, task pages, shortcuts and search all read catalogEntries()
// and call entry.open(), so a tool behaves the same whichever way you reach it.

const TASKS = window.CATALOG_TASKS || [];
const taskById = (id) => TASKS.find((t) => t.id === id) || null;
const SHORTCUT_LIMIT = 6;

function catalogEntries() {
  const sources = orderedSources().map((s) => ({
    key: 'source:' + s.id, kind: 'source', id: s.id, item: s, name: s.name, short: s.name,
    product: s.product, task: s.task || 'migrate', status: s.status,
    open: () => openSource(s.id),
  }));
  const utilities = UTILITIES.map((u) => ({
    key: 'utility:' + u.id, kind: 'utility', id: u.id, item: u, name: u.name, short: u.shortName || u.name,
    product: u.product, task: u.task || 'client-tools', status: u.status,
    open: () => selectUtility(u),
  }));
  for (const e of [...sources, ...utilities]) {
    const p = productById(e.product);
    e.productName = p?.name || '';
    e.words = [e.name, e.short, e.item.tagline, e.item.description, e.productName, taskById(e.task)?.name, taskById(e.task)?.start].join(' ').toLowerCase();
  }
  return [...sources, ...utilities];
}
const catalogEntry = (key) => catalogEntries().find((e) => e.key === key) || null;
/** Personalization ("Make it yours") hides tools from lists; search and shortcuts still reach them. */
function entryVisible(e) {
  return e.kind === 'source' ? visibleSources([e.item]).length > 0 : visibleUtilities([e.item]).length > 0;
}
function matchesQuery(words, q) {
  return q.split(/\s+/).filter(Boolean).every((term) => words.includes(term));
}

// ----- marks: official product icons, vendor logos for sources, line icons for actions -----

function productMark(product) {
  if (product?.icon) return h('span', { class: 'app-logo prod-mark' + (product.iconPlate ? ' is-plate' : '') }, h('img', { src: product.icon, alt: '' }));
  // No approved icon in the repository: a plain neutral tile, never a made-up logo.
  return h('span', { class: 'app-logo prod-mark is-plain', text: (product?.name || '?').slice(0, 1) });
}
function sourceMark(source) {
  const logo = h('span', { class: 'app-logo src-mark' });
  if (source.logoBg) logo.style.background = source.logoBg;
  const img = h('img', { src: source.logo, alt: '' });
  img.addEventListener('error', () => { img.remove(); logo.style.background = ''; logo.textContent = source.fallback; logo.classList.add('is-plain'); });
  logo.appendChild(img);
  return logo;
}
function lineMark(name) { return h('span', { class: 'app-logo line-mark' }, icon(name)); }
function productTag(productId) {
  const p = productById(productId);
  if (!p) return '';
  return h('span', { class: 'prod-tag' }, p.icon ? h('img', { src: p.icon, alt: '', class: p.iconPlate ? 'is-plate' : null }) : '', p.name);
}

// ----- rows -----

function appRow({ iconEl, title, sub, subTone, chip, onClick, label, cls }) {
  return h('button', { class: 'nav-row' + (chip ? ' has-chip' : '') + (cls ? ' ' + cls : ''), type: 'button', onclick: onClick, 'aria-label': label || null },
    iconEl, h('span', { class: 'nav-text' }, typeof title === 'string' ? h('strong', { text: title }) : title, sub ? (typeof sub === 'string' ? h('small', { class: subTone || null, text: sub }) : sub) : ''),
    chip || '', icon('chevron'));
}
const runningChip = (id) => jobRunning(id) ? h('span', { class: 'chip chip-info', text: 'Running' }) : '';
function entryChip(e) {
  return runningChip(e.id) || (e.status !== 'ready' ? statusChip(e.status) : '');
}
/** "Vanta → ControlMap": the source and where it goes. */
function pairTitle(from, to) {
  if (!to) return h('strong', { text: from });
  // The arrow and destination stay together, so a narrow panel wraps before "→ ScalePad CS", never inside it.
  return h('strong', { class: 'pair' }, from, ' ', h('span', { class: 'pair-to' }, h('span', { class: 'pair-arrow', 'aria-hidden': 'true' }, '→ '), h('span', { class: 'sr-only', text: 'to ' }), to));
}

/**
 * One row for a catalogue entry. `context` says what the screen already tells the reader:
 * 'product' (the product is the page), 'tenant' (the task is the page), or none (say both).
 */
function entryRow(e, context) {
  const detected = e.kind === 'source' && detectedSource()?.id === e.id;
  if (e.kind === 'source') {
    return appRow({
      iconEl: sourceMark(e.item),
      title: context === 'product' ? e.name : pairTitle(e.name, e.productName),
      sub: detected ? 'Open in this tab' : '', subTone: detected ? 'is-accent' : null,
      chip: entryChip(e), onClick: e.open,
    });
  }
  if (context === 'tenant') {
    return appRow({ iconEl: productMark(productById(e.product)), title: e.productName, sub: e.short, chip: entryChip(e), onClick: e.open });
  }
  return appRow({
    iconEl: lineMark(e.item.icon),
    title: context === 'product' ? e.short : e.name,
    sub: context === 'product' ? '' : h('small', {}, productTag(e.product)),
    chip: entryChip(e), onClick: e.open,
  });
}

// ----- shortcuts (Welcome) -----

/** Saved shortcuts; else the tools picked in "Make it yours", in the saved source order; else recently opened. */
function shortcutKeys() {
  const all = catalogEntries();
  const known = new Set(all.map((e) => e.key));
  const saved = state.prefs?.shortcuts;
  if (Array.isArray(saved)) return saved.filter((k) => known.has(k));
  const exp = experience();
  if (exp?.done && !exp.all) {
    const picked = all.filter((e) => (e.kind === 'source' ? exp.sources : exp.utilities)?.includes(e.id)).map((e) => e.key);
    if (picked.length) return picked.slice(0, SHORTCUT_LIMIT);
  }
  return (state.prefs?.recent || []).filter((k) => known.has(k)).slice(0, SHORTCUT_LIMIT);
}
async function setShortcuts(keys) {
  state.prefs = { ...(state.prefs || {}), shortcuts: keys };
  await savePrefs();
  if (state.view === 'home') renderHome();
  if (state.view === 'apps') renderApps();
}
/** Remember what was opened, for suggested shortcuts. */
function noteRecent(key) {
  const recent = [key, ...(state.prefs?.recent || []).filter((k) => k !== key)].slice(0, 12);
  state.prefs = { ...(state.prefs || {}), recent };
  savePrefs();
}

// ----- Apps navigation: full-panel drill-downs with a back stack -----
// Screens: all · product:<id> · task:<id> · sources · shortcuts. Each screen keeps its own search and
// scroll, so Back lands where you were. A stack that starts with '@home' returns to Welcome.

function appsState() {
  if (!state.apps) state.apps = { screen: 'all', stack: [], q: {}, reorder: false };
  return state.apps;
}
function appsShow(screen, stack) {
  const a = appsState();
  if (state.view === 'apps' && shell.screenKey) state.viewScroll[shell.screenKey] = $('main').scrollTop;
  a.screen = screen;
  a.stack = stack;
  if (state.view !== 'apps') { setView('apps'); return; }
  clearActionBar();
  renderApps();
  shell.screenKey = scrollKey();
  $('main').scrollTop = state.viewScroll[shell.screenKey] || 0;
  try { chrome.storage.session?.set({ [LAST_VIEW_KEY]: { view: 'apps', sourceId: state.sourceId } }); } catch (_e) { /* optional */ }
}
/** Open an Apps screen afresh: from the header (All apps) or from Welcome (Back returns there). */
function appsOpen(screen = 'all', { fromHome = false } = {}) {
  state.viewScroll = state.viewScroll || {};
  delete state.viewScroll['apps:' + screen];
  appsShow(screen, fromHome ? ['@home'] : []);
  focusScreenHeading();
}
function appsGo(screen) {
  const a = appsState();
  delete state.viewScroll['apps:' + screen];
  appsShow(screen, [...a.stack, a.screen]);
  focusScreenHeading();
}
function appsBack() {
  const a = appsState();
  const prev = a.stack[a.stack.length - 1];
  if (!prev || prev === '@home') { if (prev) { a.stack = []; a.screen = 'all'; } setView('home'); return; }
  appsShow(prev, a.stack.slice(0, -1));
}
function focusScreenHeading() {
  setTimeout(() => document.querySelector('.view.is-visible h1')?.focus({ preventScroll: true }), 0);
}
function appsScreenTitle(screen) {
  if (!screen || screen === '@home') return 'Welcome';
  if (screen === 'all') return 'All apps';
  if (screen === 'sources') return 'Source platforms';
  if (screen === 'shortcuts') return 'Edit shortcuts';
  if (screen.startsWith('product:')) return productById(screen.slice(8))?.name || 'Product';
  if (screen.startsWith('task:')) return taskById(screen.slice(5))?.start || 'Task';
  return 'Apps';
}

function appsSearch(screen, placeholder) {
  const a = appsState();
  return searchBox(a.q[screen] || '', placeholder, (v) => { a.q[screen] = v; renderApps(); }, 'apps-' + screen);
}
function screenHead(title, sub, { mark } = {}) {
  const a = appsState();
  const back = a.stack.length
    ? h('button', { class: 'back-link', type: 'button', onclick: appsBack }, icon('back'), appsScreenTitle(a.stack[a.stack.length - 1]))
    : '';
  return h('div', { class: 'screen-head' + (mark ? ' has-mark' : '') }, back,
    h('div', { class: 'screen-head-row' }, mark || '',
      h('div', {}, h('h1', { id: 'appsHeading', tabindex: '-1', text: title }), sub ? h('p', { class: 'screen-sub', text: sub }) : '')));
}
const listSection = (title, rows, extra) => rows.length
  ? [h('div', { class: 'list-head' }, h('h2', { text: title }), extra || ''), h('div', { class: 'nav-list is-compact' }, ...rows)]
  : [];

function renderApps() {
  const a = appsState();
  const screen = a.screen;
  let blocks;
  if (screen.startsWith('product:')) blocks = renderAppsProduct(screen.slice(8));
  else if (screen === 'task:tenant' || screen === 'task:client-tools') blocks = renderAppsTask(screen.slice(5));
  else if (screen === 'task:migrate' || screen === 'sources') blocks = renderAppsSources(screen);
  else if (screen === 'shortcuts') blocks = renderAppsShortcuts();
  else blocks = renderAppsAll();
  $('appsBtn')?.classList.toggle('is-active', state.view === 'apps' && a.stack[0] !== '@home');
  $('appsBody').replaceChildren(...blocks.filter(Boolean));
}
/** Old name kept for callers (personalize). */
function renderUtilities() { if (state.view === 'apps') renderApps(); }

function issueCount() { return (state.issues || []).filter((i) => i.severity !== 'info').length; }

function renderAppsAll() {
  const q = (appsState().q.all || '').trim().toLowerCase();
  const blocks = [screenHead('All apps'), appsSearch('all', 'Search by tool, source or task')];
  if (q) {
    // The whole catalogue, whatever "Make it yours" hides.
    const rows = [];
    for (const p of PRODUCTS) if (catalogEntries().some((e) => e.product === p.id) && matchesQuery((p.name + ' ' + p.tagline).toLowerCase(), q)) {
      rows.push(appRow({ iconEl: productMark(p), title: p.name, sub: p.tagline, onClick: () => appsGo('product:' + p.id) }));
    }
    for (const t of TASKS) if (matchesQuery((t.name + ' ' + t.start).toLowerCase(), q)) {
      rows.push(appRow({ iconEl: lineMark(t.icon), title: t.start, sub: t.startSub, onClick: () => appsGo('task:' + t.id) }));
    }
    for (const e of catalogEntries()) if (matchesQuery(e.words, q)) rows.push(entryRow(e));
    const general = [
      ['migration issues review errors', () => appRow({ iconEl: lineMark('issues'), title: 'Migration issues', sub: issueCount() ? issueCount() + ' need attention' : 'Nothing to review', subTone: issueCount() ? 'is-warn' : null, onClick: () => setView('issues') })],
      ['settings connection api key user', () => appRow({ iconEl: lineMark('gear'), title: 'Settings', sub: isConnected() ? 'Connected to ScalePad CS' : 'Connect ScalePad CS', subTone: isConnected() ? null : 'is-warn', onClick: () => openSettings() })],
    ];
    for (const [words, row] of general) if (matchesQuery(words, q)) rows.push(row());
    blocks.push(rows.length
      ? h('p', { class: 'result-count', 'aria-live': 'polite', text: rows.length + (rows.length === 1 ? ' result' : ' results') })
      : h('p', { class: 'list-empty', 'aria-live': 'polite', text: 'Nothing matches “' + appsState().q.all.trim() + '”.' }));
    if (rows.length) blocks.push(h('div', { class: 'nav-list is-compact' }, ...rows));
    return blocks;
  }
  const products = PRODUCTS.filter((p) => catalogEntries().some((e) => e.product === p.id));
  blocks.push(...listSection('Products', products.map((p) => appRow({ iconEl: productMark(p), title: p.name, sub: p.tagline, onClick: () => appsGo('product:' + p.id) }))));
  blocks.push(h('button', { class: 'text-link', type: 'button', onclick: () => appsGo('sources') }, icon('layers'), 'Browse by source platform', icon('chevron')));
  const n = issueCount();
  blocks.push(...listSection('General', [
    appRow({ iconEl: lineMark('issues'), title: 'Migration issues', sub: n ? n + ' need attention' : 'Nothing to review', subTone: n ? 'is-warn' : null, onClick: () => setView('issues') }),
  ]));
  const conn = state.conn.status;
  blocks.push(h('div', { class: 'apps-foot' },
    h('span', { class: 'conn' + (conn === 'ok' ? ' ok' : conn === 'bad' || conn === 'none' ? ' bad' : '') }, h('span', { class: 'conn-dot' }),
      { unknown: 'Checking connection…', checking: 'Checking connection…', none: 'ScalePad CS not connected', ok: 'Connected to ScalePad CS', bad: 'Connection failed' }[conn]),
    h('span', { text: 'v' + chrome.runtime.getManifest().version })));
  return blocks;
}

function renderAppsProduct(productId) {
  const p = productById(productId);
  if (!p) return renderAppsAll();
  const mine = catalogEntries().filter((e) => e.product === productId);
  const shown = mine.filter(entryVisible);
  const blocks = [screenHead(p.name, p.tagline, { mark: productMark(p) })];
  for (const t of TASKS) {
    blocks.push(...listSection(t.name, shown.filter((e) => e.task === t.id).map((e) => entryRow(e, 'product'))));
  }
  if (!shown.length) blocks.push(h('p', { class: 'list-empty', text: 'You hid this product’s tools.' }));
  blocks.push(experienceToggle(shown.length, mine.length, renderApps));
  return blocks;
}

function renderAppsTask(taskId) {
  const t = taskById(taskId);
  const all = catalogEntries().filter((e) => e.task === taskId);
  const shown = all.filter(entryVisible);
  const blocks = [screenHead(t.start, t.startSub)];
  if (taskId === 'tenant') {
    blocks.push(h('div', { class: 'nav-list is-compact', role: 'group', 'aria-label': 'Choose a product' }, ...shown.map((e) => entryRow(e, 'tenant'))));
  } else {
    // Grouped by product, so the destination reads once per group and beside each tool.
    blocks.push(h('div', { class: 'nav-list is-compact' }, ...shown.map((e) => entryRow(e))));
  }
  if (!shown.length) blocks.push(h('p', { class: 'list-empty', text: 'You hid these tools.' }));
  blocks.push(experienceToggle(shown.length, all.length, renderApps));
  return blocks;
}

/** Migrate from another platform / Browse by source platform: a searchable list, destination on each row. */
function renderAppsSources(screen) {
  const a = appsState();
  const q = (a.q[screen] || '').trim().toLowerCase();
  const all = catalogEntries().filter((e) => e.kind === 'source');
  const reordering = a.reorder && !q;
  const shown = reordering ? all : all.filter((e) => q ? matchesQuery(e.words, q) : entryVisible(e));
  const blocks = [screenHead(screen === 'sources' ? 'Source platforms' : 'Migrate from another platform',
    screen === 'sources' ? 'Every platform you can migrate from, and where its data goes.' : 'Pick where your data is coming from.')];
  blocks.push(appsSearch(screen, 'Search sources or destinations'));
  const head = h('div', { class: 'list-head' }, h('h2', { text: reordering ? 'Reorder sources' : q ? shown.length + (shown.length === 1 ? ' source' : ' sources') : 'Sources' }),
    q ? '' : h('span', { class: 'reorder-actions' },
      reordering && state.prefs?.sourceOrder?.length ? h('button', { class: 'link-btn', type: 'button', onclick: () => setSourceOrder([]) }, 'Reset') : '',
      h('button', { class: 'link-btn', type: 'button', 'aria-pressed': String(reordering), onclick: () => { a.reorder = !reordering; renderApps(); } }, reordering ? 'Done' : 'Reorder')));
  blocks.push(head);
  if (reordering) {
    blocks.push(h('div', { class: 'nav-list is-compact' }, ...shown.map((e, i) => h('div', { class: 'nav-row is-static has-chip' },
      sourceMark(e.item), h('span', { class: 'nav-text' }, pairTitle(e.name, e.productName)),
      h('span', { class: 'reorder-btns' },
        h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Move ' + e.name + ' up', disabled: i === 0, dataset: { move: e.id, dir: 'up' }, onclick: () => moveSource(e.id, -1) }, '↑'),
        h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Move ' + e.name + ' down', disabled: i === shown.length - 1, dataset: { move: e.id, dir: 'down' }, onclick: () => moveSource(e.id, 1) }, '↓')),
      ''))));
    blocks.push(h('p', { class: 'field-help', text: 'The order is saved in this browser and included in backups.' }));
    return blocks;
  }
  blocks.push(shown.length ? h('div', { class: 'nav-list is-compact' }, ...shown.map((e) => entryRow(e)))
    : h('p', { class: 'list-empty', text: 'No source matches “' + (a.q[screen] || '').trim() + '”.' }));
  if (!q) blocks.push(experienceToggle(shown.length, all.length, renderApps));
  return blocks;
}

function renderAppsShortcuts() {
  const keys = shortcutKeys();
  const pinned = keys.map(catalogEntry).filter(Boolean);
  const save = (next) => setShortcuts(next);
  const blocks = [screenHead('Edit shortcuts', 'Pick up to ' + SHORTCUT_LIMIT + ' tools for Welcome. They show in this order.')];
  blocks.push(h('div', { class: 'list-head' }, h('h2', { text: 'On Welcome' }), h('span', { text: pinned.length + ' of ' + SHORTCUT_LIMIT })));
  blocks.push(pinned.length
    ? h('div', { class: 'nav-list is-compact' }, ...pinned.map((e, i) => h('div', { class: 'nav-row is-static has-chip' },
      e.kind === 'source' ? sourceMark(e.item) : lineMark(e.item.icon),
      h('span', { class: 'nav-text' }, h('strong', { text: e.name })),
      h('span', { class: 'reorder-btns' },
        h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Move ' + e.name + ' up', disabled: i === 0, dataset: { sc: e.key, dir: 'up' }, onclick: () => { const k = [...keys]; k.splice(i - 1, 0, k.splice(i, 1)[0]); save(k).then(() => document.querySelector('[data-sc="' + e.key + '"][data-dir="up"]')?.focus()); } }, '↑'),
        h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Move ' + e.name + ' down', disabled: i === pinned.length - 1, dataset: { sc: e.key, dir: 'down' }, onclick: () => { const k = [...keys]; k.splice(i + 1, 0, k.splice(i, 1)[0]); save(k).then(() => document.querySelector('[data-sc="' + e.key + '"][data-dir="down"]')?.focus()); } }, '↓'),
        h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Remove ' + e.name + ' from shortcuts', 'data-tip': 'Remove', onclick: () => save(keys.filter((k) => k !== e.key)) }, icon('close'))),
      ''))) : h('p', { class: 'list-empty', text: 'No shortcuts yet. Add tools below.' }));
  const rest = catalogEntries().filter((e) => !keys.includes(e.key));
  const full = keys.length >= SHORTCUT_LIMIT;
  blocks.push(...listSection('Add a shortcut', rest.map((e) => h('div', { class: 'nav-row is-static has-chip' },
    e.kind === 'source' ? sourceMark(e.item) : lineMark(e.item.icon),
    h('span', { class: 'nav-text' }, h('strong', { text: e.name }), h('small', {}, productTag(e.product))),
    h('button', { class: 'btn btn-secondary btn-sm', type: 'button', disabled: full, 'aria-label': 'Add ' + e.name + ' to shortcuts', onclick: () => save([...keys, e.key]) }, 'Add'),
    ''))));
  if (Array.isArray(state.prefs?.shortcuts)) {
    blocks.push(h('button', { class: 'link-btn reset-link', type: 'button', onclick: async () => { const { shortcuts, ...rest2 } = state.prefs; state.prefs = rest2; await savePrefs(); renderApps(); } }, 'Reset to suggested shortcuts'));
  }
  return blocks;
}

// ---------- Settings, from anywhere ----------

/** Open Settings and remember where you were, so its Back link returns there with filters and scroll intact. */
function openSettings({ focus } = {}) {
  if (state.view !== 'settings') state.settingsBack = { view: state.view, sourceId: state.sourceId, utilityId: state.utilityId, title: currentScreenName() };
  setView('settings');
  if (focus) setTimeout(() => { const el = $(focus); if (el && !el.disabled) el.focus(); else document.querySelector('#settingsView h1')?.focus(); }, 0);
}
function currentScreenName() {
  if (state.view === 'home') return 'Welcome';
  if (state.view === 'apps') return appsScreenTitle(appsState().screen);
  if (state.view === 'issues') return 'Migration issues';
  if (state.view === 'source') return sourceById(state.sourceId)?.name || 'Back';
  if (state.view === 'utility') {
    const u = utilityById(state.utilityId);
    return u?.id === 'tenant-migration' && state.tenant?.screen && state.tenant.screen !== 'main' ? tenantScreenTitle(state.tenant.screen) : (u?.name || 'Back');
  }
  return 'Back';
}
function renderSettingsBack() {
  const back = state.settingsBack;
  const slot = $('settingsBack');
  if (!slot) return;
  slot.replaceChildren(back && back.view !== 'settings'
    ? h('button', { class: 'back-link', type: 'button', onclick: () => { state.settingsBack = null; if (back.utilityId) state.utilityId = back.utilityId; setView(back.view, { sourceId: back.sourceId }); } }, icon('back'), back.title)
    : '');
}

// ---------- Welcome: Migration workspace ----------

function renderHome() {
  const status = state.conn.status;
  const checking = status === 'checking' || status === 'unknown';
  const connLine = h('div', { class: 'conn-line' },
    h('span', { class: 'conn' + (status === 'ok' ? ' ok' : status === 'bad' || status === 'none' ? ' bad' : '') }, h('span', { class: 'conn-dot' }),
      checking ? 'Checking connection…' : status === 'ok' ? 'Connected to ScalePad CS' : status === 'bad' ? 'ScalePad CS connection failed' : 'ScalePad CS not connected'),
    !checking && status !== 'ok'
      ? h('button', { class: 'btn btn-primary btn-sm', type: 'button', onclick: () => openSettings({ focus: 'apiKeyInput' }) }, 'Connect ScalePad CS')
      : status === 'ok' && !state.config.evaluateUserId
        ? h('button', { class: 'link-btn', type: 'button', onclick: () => openSettings({ focus: 'evaluatorSelect' }) }, 'Choose a default user')
        : '');

  const blocks = [
    h('div', { class: 'home-head' }, h('h1', { id: 'homeHeading', tabindex: '-1', text: 'Migration workspace' }), connLine),
    ...listSection('Start a task', TASKS.map((t) => appRow({ iconEl: lineMark(t.icon), title: t.start, sub: t.startSub, onClick: () => appsOpen('task:' + t.id, { fromHome: true }) }))),
  ];

  const shortcuts = shortcutKeys().map(catalogEntry).filter(Boolean);
  const edit = h('button', { class: 'link-btn', type: 'button', 'aria-label': 'Edit shortcuts', onclick: () => appsOpen('shortcuts', { fromHome: true }) }, 'Edit');
  if (shortcuts.length) blocks.push(...listSection('Your shortcuts', shortcuts.map((e) => entryRow(e)), edit));
  else blocks.push(h('div', { class: 'list-head' }, h('h2', { text: 'Your shortcuts' }), edit),
    h('p', { class: 'hint-card', text: 'Tools you open often show here. Choose Edit to pick your own.' }));

  const n = issueCount();
  if (n) {
    blocks.push(h('div', { class: 'nav-list is-compact home-issues' }, appRow({
      iconEl: lineMark('issues'), title: 'Migration issues', sub: n + (n === 1 ? ' needs' : ' need') + ' attention', subTone: 'is-warn',
      chip: h('span', { class: 'chip chip-warn', text: String(n > 99 ? '99+' : n) }), onClick: () => setView('issues'),
    })));
  }
  $('homeBody').replaceChildren(...blocks);
}

function helpTopic() {
  if (state.view === 'utility' && GUIDE_TOPICS[state.utilityId]) return state.utilityId;
  if (state.view === 'source' && GUIDE_TOPICS[state.sourceId]) return state.sourceId;
  return 'settings';
}

function sourceById(id) {
  return SOURCES.find((source) => source.id === id) || null;
}

function detectedSource() {
  const url = state.tab?.url || '';
  return SOURCES.find((source) => source.match && source.match.test(url)) || null;
}

function statusChip(status) {
  const cls = status === 'ready' ? 'chip-success' : status === 'building' ? 'chip-warn' : 'chip-neutral';
  return h('span', { class: 'chip ' + cls, text: STATUS_LABELS[status] || status });
}

function makeLogo(source, size = '') {
  const logo = h('span', { class: 'logo' + (size ? ' ' + size : '') });
  if (source.logoBg) logo.style.background = source.logoBg;
  const img = h('img', { src: source.logo, alt: '' });
  img.addEventListener('error', () => {
    img.remove();
    logo.style.background = '';
    logo.textContent = source.fallback;
  });
  logo.appendChild(img);
  return logo;
}

function isConnected() {
  return state.conn.status === 'ok';
}

// ---------- navigation ----------

/** Which screen the scroll position belongs to, so returning to an app lands where you left it. */
function scrollKey() {
  if (state.view === 'utility') return 'utility:' + state.utilityId + (state.utilityId === 'tenant-migration' && state.tenant ? ':' + state.tenant.screen : '');
  if (state.view === 'source') return 'source:' + state.sourceId;
  if (state.view === 'apps') return 'apps:' + appsState().screen;
  return state.view;
}

function setView(view, { sourceId } = {}) {
  if (view === 'utilities') view = 'apps'; // the Apps switcher replaced the utilities list
  state.viewScroll = state.viewScroll || {};
  // Save under the key of what was on screen (the utility id may already have changed).
  let leaving = shell.screenKey;
  if (leaving?.startsWith('utility:tenant-migration') && state.tenant) leaving = 'utility:tenant-migration:' + state.tenant.screen;
  if (leaving) state.viewScroll[leaving] = $('main').scrollTop;
  state.view = view;
  const ctx = document.querySelector('.context-bar');
  // Active-tab detection belongs to the workflows that read the tab, so Welcome stays clean.
  if (ctx) ctx.hidden = view !== 'source';
  $('appsBtn')?.classList.toggle('is-active', view === 'apps');
  if (view === 'source') state.sourceId = sourceId || state.sourceId;
  for (const section of document.querySelectorAll('.view')) {
    section.classList.toggle('is-visible', section.id === view + 'View');
  }
  for (const button of document.querySelectorAll('.rail-btn[data-go]')) {
    const active = button.dataset.go === view;
    button.classList.toggle('is-active', active);
    if (active) button.setAttribute('aria-current', 'page'); else button.removeAttribute('aria-current');
  }
  for (const button of document.querySelectorAll('.rail-source')) {
    const active = view === 'source' && button.dataset.source === state.sourceId;
    button.classList.toggle('is-active', active);
    if (active) button.setAttribute('aria-current', 'page'); else button.removeAttribute('aria-current');
  }
  clearActionBar();
  $('main').scrollTop = 0;
  if (view === 'home') renderHome();
  if (view === 'source') renderSource();
  if (view === 'apps') renderApps();
  if (view === 'utility') renderUtility();
  if (view === 'issues') renderIssues();
  if (view === 'settings') { renderSettings(); renderSettingsBack(); }
  shell.screenKey = scrollKey();
  $('main').scrollTop = state.viewScroll[shell.screenKey] || 0;
  try { chrome.storage.session?.set({ [LAST_VIEW_KEY]: { view, sourceId: state.sourceId } }); } catch (_e) { /* optional */ }
}

// ---------- rail + header ----------

function renderRail() {
  // No rail any more: sources and utilities live in the Apps switcher.
  if (state.view === 'apps') renderApps();
}

function renderContextBar() {
  const context = state.data.context;
  const title = context?.title || state.tab?.title || 'No active page';
  let host = context?.host || '';
  if (!host) { try { host = new URL(state.tab?.url || '').hostname; } catch (_e) { host = ''; } }
  $('pageTitle').textContent = shorten(title, 80);
  $('pageHost').textContent = host || '—';
  const source = detectedSource();
  const logo = $('ctxLogo');
  const badge = $('ctxBadge');
  logo.replaceChildren();
  if (source) {
    const img = h('img', { src: source.logo, alt: '' });
    if (source.logoBg) logo.style.background = source.logoBg;
    img.addEventListener('error', () => { img.remove(); logo.style.background = ''; logo.textContent = source.fallback; });
    logo.appendChild(img);
    badge.className = 'chip chip-success';
    badge.textContent = source.name;
  } else {
    logo.style.background = '';
    logo.appendChild(icon('globe'));
    badge.className = 'chip chip-neutral';
    badge.textContent = 'Not a source';
  }
}

function renderFooter() {
  // Connection and version now show at the foot of the Apps switcher.
  if (state.view === 'apps') renderApps();
}


// ----- source order (a per-browser preference, included in backups) -----

const PREFS_KEY = 'uiPrefs';

async function loadPrefs() {
  try { state.prefs = (await chrome.storage.local.get(PREFS_KEY))[PREFS_KEY] || {}; } catch (_e) { state.prefs = {}; }
}
async function savePrefs() {
  try { await chrome.storage.local.set({ [PREFS_KEY]: state.prefs }); } catch (_e) { /* best effort */ }
}

/** Sources in the user's saved order; sources added since the order was saved keep their default place. */
function orderedSources() {
  const saved = state.prefs?.sourceOrder || [];
  if (!saved.length) return SOURCES;
  const rank = new Map(saved.map((id, i) => [id, i]));
  const defaultRank = new Map(SOURCES.map((s, i) => [s.id, i]));
  return [...SOURCES].sort((a, b) => {
    const ra = rank.has(a.id) ? rank.get(a.id) : saved.length + defaultRank.get(a.id);
    const rb = rank.has(b.id) ? rank.get(b.id) : saved.length + defaultRank.get(b.id);
    return ra - rb;
  });
}

async function setSourceOrder(ids) {
  state.prefs = { ...(state.prefs || {}), sourceOrder: ids };
  await savePrefs();
  renderRail();
  renderSourceCards(detectedSource());
}

function moveSource(id, delta) {
  const ids = orderedSources().map((s) => s.id);
  const from = ids.indexOf(id);
  const to = from + delta;
  if (from < 0 || to < 0 || to >= ids.length) return;
  ids.splice(to, 0, ids.splice(from, 1)[0]);
  setSourceOrder(ids).then(() => document.querySelector('[data-move="' + id + '"][data-dir="' + (delta < 0 ? 'up' : 'down') + '"]')?.focus());
}

function renderSourceCards(detected) {
  if (!$('sourceCards')) { if (state.view === 'apps') renderApps(); return; } // source lists now live in Apps
  const reordering = !!state.reordering;
  const all = orderedSources();
  // Reordering always shows every source; otherwise only the ones the user picked (if any).
  const list = reordering ? all : visibleSources(all);

  // Header action: Reorder / Done, plus Reset while reordering.
  const head = document.querySelector('#sourcesHeading')?.parentElement;
  if (head) {
    head.querySelector('.reorder-actions')?.remove();
    head.appendChild(h('span', { class: 'reorder-actions' },
      reordering && state.prefs?.sourceOrder?.length
        ? h('button', { class: 'link-btn', type: 'button', onclick: async () => { state.prefs = { ...state.prefs, sourceOrder: [] }; await savePrefs(); renderRail(); renderSourceCards(detected); } }, 'Reset')
        : '',
      h('button', { class: 'link-btn', type: 'button', 'aria-pressed': String(reordering), onclick: () => { state.reordering = !reordering; renderSourceCards(detected); } }, reordering ? 'Done' : 'Reorder')));
  }

  if (!reordering) {
    const toggle = experienceToggle(list.length, all.length, () => renderSourceCards(detectedSource()));
    if (!list.length) {
      $('sourceCards').replaceChildren(h('p', { class: 'muted small exp-empty', text: 'You didn’t pick any migrations.' }), toggle);
      return;
    }
    $('sourceCards').replaceChildren(...list.map((source) => h('button', {
      class: 'source-card' + (detected?.id === source.id ? ' is-detected' : ''),
      type: 'button',
      onclick: () => openSource(source.id),
    },
    makeLogo(source),
    h('span', {}, h('strong', { text: source.name }), h('small', { text: source.tagline })),
    detected?.id === source.id ? h('span', { class: 'chip chip-success', text: 'Detected' }) : statusChip(source.status),
    )), toggle);
    return;
  }

  // Reorder mode: drag a card, or use the arrow buttons (keyboard friendly).
  $('sourceCards').replaceChildren(
    h('p', { class: 'muted small', style: 'margin:0 2px 6px', text: 'Drag a source, or use the arrows. The order is saved in this browser and included in backups.' }),
    ...list.map((source, i) => {
      const card = h('div', { class: 'source-card is-reordering', draggable: 'true', dataset: { id: source.id } },
        makeLogo(source),
        h('span', {}, h('strong', { text: source.name }), h('small', { text: source.tagline })),
        h('span', { class: 'reorder-btns' },
          h('button', { class: 'btn btn-secondary btn-sm', type: 'button', 'aria-label': 'Move ' + source.name + ' up', disabled: i === 0, dataset: { move: source.id, dir: 'up' }, onclick: () => moveSource(source.id, -1) }, '↑'),
          h('button', { class: 'btn btn-secondary btn-sm', type: 'button', 'aria-label': 'Move ' + source.name + ' down', disabled: i === list.length - 1, dataset: { move: source.id, dir: 'down' }, onclick: () => moveSource(source.id, 1) }, '↓')));
      card.addEventListener('dragstart', (e) => { state.dragSource = source.id; card.classList.add('is-dragging'); e.dataTransfer.effectAllowed = 'move'; });
      card.addEventListener('dragend', () => { state.dragSource = null; card.classList.remove('is-dragging'); });
      card.addEventListener('dragover', (e) => { if (state.dragSource && state.dragSource !== source.id) { e.preventDefault(); card.classList.add('is-drop-target'); } });
      card.addEventListener('dragleave', () => card.classList.remove('is-drop-target'));
      card.addEventListener('drop', (e) => {
        e.preventDefault();
        card.classList.remove('is-drop-target');
        const dragged = state.dragSource;
        if (!dragged || dragged === source.id) return;
        const ids = orderedSources().map((s) => s.id).filter((x) => x !== dragged);
        const at = ids.indexOf(source.id);
        // Dropping on the lower half of a card puts it after that card.
        const after = e.offsetY > card.offsetHeight / 2;
        ids.splice(after ? at + 1 : at, 0, dragged);
        setSourceOrder(ids);
      });
      return card;
    }));
}

function utilityIcon(utility) {
  const accent = utilityAccent(utility);
  const el = h('span', { class: 'util-icon' }, icon(utility.icon));
  el.style.background = accent + '1A';
  el.style.color = accent;
  return el;
}

// ---------- utilities ----------

// ---------- Outcome classification ----------
// Three tiers so a good run reads as a good run:
//  auto   = handled automatically, nothing to do (not counted as an issue)
//  review = copied, but worth a look
//  failed = a record or field did not get into ScalePad CS
const OUTCOME_RULES = [
  ['review', 'Text blocked by ScalePad’s API firewall was left out', /API firewall blocked/i],
  ['auto', 'Restored after being deleted in ScalePad CS', /created again/i],
  ['auto', 'Dates moved to the earliest quarter ScalePad CS allows', /earlier than ScalePad CS allows/i],
  ['auto', 'Default owner used (no matching ScalePad CS user)', /no matching ScalePad user|default user from Settings/i],
  ['auto', 'Script lines left out (full text stays in Propel)', /script line|firewall/i],
  ['auto', 'Text shortened to fit (full text stays in Propel)', /shortened|2,?500/i],
  ['auto', 'Billing cycle converted to monthly or yearly', /converted (from|to)/i],
  ['auto', 'Templates created along the way', /^Created (assessment|initiative) template/i],
  ['auto', 'No completed audits in the selected date range', /No (completed )?audits in the selected/i],
  ['auto', 'Left open because the audit is still in progress in Propel', /left open/i],
  ['review', 'Created without their template', /without their template|template .*(not found|no longer exist)/i],
  ['review', 'Answers without a matching template question', /no matching template question/i],
  ['review', 'Old assessments you may want to delete', /template was deleted, so a new assessment/i],
  ['review', 'Audits skipped (no template could be created)', /Audits skipped/i],
  ['failed', 'Fields that could not be set', /^Could not set|HTTP \d{3}|-> [45]\d\d/i],
  ['failed', 'Could not read from Propel', /^Propel (roadmap|audits)|session needs refreshing/i],
  ['failed', 'Not migrated', /failed|could not|error/i],
];

function classifyNote(text) {
  const t = String(text || '');
  const [subject, ...rest] = t.includes(' — ') ? t.split(' — ') : ['', t];
  const detail = rest.length ? rest.join(' — ') : t;
  const rule = OUTCOME_RULES.find(([, , re]) => re.test(detail) || re.test(t));
  return { tier: rule ? rule[0] : 'review', group: rule ? rule[1] : 'Other notes', subject: subject.trim(), detail };
}

/** { failed: [{group, entries}], review: [...], auto: [...] } with repeats folded into one group. */
function groupNotes(messages) {
  const out = { failed: new Map(), review: new Map(), auto: new Map() };
  for (const m of messages) {
    const c = classifyNote(m);
    const bucket = out[c.tier];
    if (!bucket.has(c.group)) bucket.set(c.group, []);
    bucket.get(c.group).push(c);
  }
  const list = (map) => [...map].map(([group, entries]) => ({ group, entries }));
  return { failed: list(out.failed), review: list(out.review), auto: list(out.auto) };
}

const noteCount = (groups) => groups.reduce((n, g) => n + g.entries.length, 0);

/** One readable line per group for the issues centre. */
function groupLine(g) {
  const names = [...new Set(g.entries.map((e) => e.subject || e.detail))].filter(Boolean);
  const shown = names.slice(0, 6).join(', ');
  return g.group + ' (' + g.entries.length + ')' + (shown ? ': ' + shown + (names.length > 6 ? ', and ' + (names.length - 6) + ' more' : '') : '');
}

// ---------- Migration issues centre ----------
// One persistent list of everything that didn't copy across cleanly. Each run replaces the
// issues for the items it touched, so a successful retry clears them automatically.

const ISSUES_KEY = 'migrationIssues';
const ISSUE_AREAS = {
  'propel-questionnaires': { label: 'Propel · Questionnaires', where: { view: 'source', sourceId: 'propel', propelTab: 'questionnaires', step: 'templates' } },
  'propel-projects': { label: 'Propel · Project templates', where: { view: 'source', sourceId: 'propel', propelTab: 'projects', step: 'templates' } },
  'propel-clients': { label: 'Propel · Client data', where: { view: 'source', sourceId: 'propel', step: 'clients' } },
  'myitprocess-questionnaires': { label: 'MyITProcess · Review templates', where: { view: 'source', sourceId: 'myitprocess', step: 'templates' } },
  'myitprocess-clients': { label: 'MyITProcess · Client data', where: { view: 'source', sourceId: 'myitprocess', step: 'clients' } },
  'strategyoverview-questionnaires': { label: 'Strategy Overview · Templates', where: { view: 'source', sourceId: 'strategyoverview', step: 'templates' } },
  'strategyoverview-clients': { label: 'Strategy Overview · Client data', where: { view: 'source', sourceId: 'strategyoverview', step: 'clients' } },
  controlmap: { label: 'ControlMap workstream sync', where: { view: 'utility', utilityId: 'controlmap-sync' } },
  tenant: { label: 'ScalePad CS tenant migration', where: { view: 'utility', utilityId: 'tenant-migration' } }, // qualified: ControlMap has one too
  cleanup: { label: 'Client clean up', where: { view: 'utility', utilityId: 'client-cleanup' } },
  vanta: { label: 'Vanta → ControlMap', where: { view: 'source', sourceId: 'vanta' } },
  drata: { label: 'Drata → ControlMap', where: { view: 'source', sourceId: 'drata' } },
};
const ISSUE_PLAIN = [
  [/^Not created:.*(firewall|403)/i, 'ScalePad CS refused some of this item’s text, so it was not created. Update the extension (newer versions leave the blocked line out) and create it again.'],
  [/^Not (created|deleted):/i, 'This item did not copy across. See the detail below, then try again.'],
  [/firewall|script line/i, 'The ScalePad CS API refused some text (usually a PowerShell snippet). That line was left out; the full text is still in Propel.'],
  [/not in a state that allows|template was deleted/i, 'This assessment can no longer be changed in ScalePad CS. The next run creates a fresh one.'],
  [/HTTP 40[34]|-> 40[34]/i, 'ScalePad CS would not let this record be changed. It may have been deleted or locked; the next run recreates it if it is gone.'],
  [/session needs refreshing/i, 'The Propel login expired during the run. Open Propel, click anywhere, then retry.'],
  [/2,?500|shortened|truncat/i, 'Text was longer than ScalePad CS allows, so it was shortened. The full text is still in Propel.'],
  [/template.*not (found|exist)|no longer exist/i, 'The item was created without its template, because the template could not be found.'],
  [/no matching (scalepad )?user|default user/i, 'No ScalePad CS user matched this person, so the default user from Settings was used.'],
  [/no matching template question|unmatched/i, 'Some answers had no matching question in the template. They are listed in the assessment\'s internal notes.'],
  [/in use|409/i, 'ScalePad CS refused because the item is still in use.'],
  [/-> 5\d\d|timed out|network/i, 'ScalePad CS had a temporary problem. Retrying usually fixes this.'],
];

function issueExplain(detail) {
  const hit = ISSUE_PLAIN.find(([re]) => re.test(detail || ''));
  return hit ? hit[1] : null;
}

async function loadIssues() {
  try {
    const { [ISSUES_KEY]: list } = await chrome.storage.local.get(ISSUES_KEY);
    state.issues = Array.isArray(list) ? list : [];
  } catch (_e) { state.issues = []; }
  renderIssuesBadge();
}

async function saveIssues() {
  state.issues = (state.issues || []).slice(-3000);
  try { await chrome.storage.local.set({ [ISSUES_KEY]: state.issues }); } catch (_e) { /* best effort */ }
  renderIssuesBadge();
  if (state.view === 'issues') renderIssues();
}

/**
 * Replace the issues for one item in one area.
 * entries: [{ severity: 'error'|'warning', detail }]; an empty list marks the item clean.
 */
function setItemIssues(area, item, entries, where) {
  state.issues = (state.issues || []).filter((i) => !(i.area === area && i.item === item));
  const at = new Date().toISOString();
  for (const e of entries || []) {
    if (!e?.detail) continue;
    state.issues.push({ id: area + '|' + item + '|' + state.issues.length + '|' + at, area, item, severity: e.severity || 'warning', detail: String(e.detail), at, where: where || null });
  }
}

/** Small icon for a list row: amber = warnings, red = failed. Opens the issues centre. */
function issueIconFor(area, item) {
  const all = (state.issues || []).filter((i) => i.area === area && i.item === item);
  if (!all.length) return '';
  const list = all.filter((i) => i.severity !== 'info');
  if (!list.length) {
    return h('button', { class: 'row-issue is-info', type: 'button', 'aria-label': all.length + ' automatic adjustment(s) for ' + item, 'data-tip': all.length + ' handled automatically — view details',
      onclick: (e) => { e.preventDefault(); e.stopPropagation(); setView('issues'); } }, icon('check'), h('span', { text: String(all.length) }));
  }
  const errors = list.filter((i) => i.severity === 'error').length;
  const label = errors ? errors + ' failed' + (list.length > errors ? ', ' + (list.length - errors) + ' warning' + (list.length - errors === 1 ? '' : 's') : '')
    : list.length + ' warning' + (list.length === 1 ? '' : 's');
  return h('button', {
    class: 'row-issue' + (errors ? ' is-error' : ''), type: 'button',
    'aria-label': label + ' for ' + item + '. View in Migration issues.', 'data-tip': label + ' — view in Migration issues',
    onclick: (e) => { e.preventDefault(); e.stopPropagation(); state.issuesFilter = 'all'; setView('issues'); },
  }, icon('alert'), h('span', { text: String(list.length) }));
}

function renderIssuesBadge() {
  const badge = $('issuesBadge');
  if (!badge) return;
  const list = (state.issues || []).filter((i) => i.severity !== 'info');
  const errors = list.filter((i) => i.severity === 'error').length;
  badge.hidden = !list.length;
  badge.textContent = list.length > 99 ? '99+' : String(list.length);
  badge.classList.toggle('is-error', errors > 0);
  const label = list.length + ' migration issue' + (list.length === 1 ? '' : 's') + ' to review';
  badge.setAttribute('aria-label', label);
  badge.setAttribute('data-tip', label);
  if (state.view === 'home' && $('homeBody')) renderHome();
}

function goToIssue(area, where) {
  const w = { ...(ISSUE_AREAS[area]?.where || {}), ...(where || {}) };
  if (w.view === 'utility') { state.utilityId = w.utilityId; setView('utility'); return; }
  if (w.view === 'source') {
    useEngine(w.sourceId);
    if (w.propelTab) state.propel.tab = w.propelTab;
    if (w.step) {
      const open = propelStepsOpen();
      open[w.step] = true;
      if (w.step === 'templates') open.clients = open.clients ?? true;
      try { localStorage.setItem(PROPEL_STEPS_KEY, JSON.stringify(open)); } catch (_e) { /* optional */ }
    }
    setView('source', { sourceId: w.sourceId });
    return;
  }
  setView('home');
}

function formatWhen(iso) {
  const d = new Date(iso);
  const mins = Math.round((Date.now() - d.getTime()) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return mins + ' min ago';
  if (mins < 1440) return Math.round(mins / 60) + ' h ago';
  return formatDate(iso);
}

function renderIssues() {
  const body = $('issuesBody');
  const all = state.issues || [];
  const list = all.filter((i) => i.severity !== 'info');
  const autoItems = all.filter((i) => i.severity === 'info');
  const filter = state.issuesFilter || 'all';
  const errors = list.filter((i) => i.severity === 'error').length;
  const warnings = list.length - errors;
  clearActionBar();
  const autoSection = autoItems.length ? h('details', { class: 'note-group tier-auto issues-auto' },
    h('summary', {}, h('span', { text: 'Handled automatically' }), h('span', { class: 'note-count', text: String(autoItems.length) })),
    h('p', { class: 'muted small', text: 'Nothing to do here: the tool adjusted these so they could be copied. Kept for your records.' }),
    ...[...new Set(autoItems.map((i) => i.area))].map((area) => h('div', { class: 'auto-group' },
      h('strong', { text: ISSUE_AREAS[area]?.label || area }),
      ...autoItems.filter((i) => i.area === area).map((i) => h('p', { text: i.item + ' — ' + i.detail }))))) : '';
  if (!list.length) {
    body.replaceChildren(h('div', { class: 'card issues-empty' },
      h('span', { class: 'state-icon ok' }, icon('check')),
      h('h2', { class: 'card-title', text: 'Nothing needs attention' }),
      h('p', { class: 'muted', text: autoItems.length ? 'Everything copied across. A few items were adjusted automatically; details are below.' : 'Warnings and failures from migrations and utilities appear here.' })), autoSection);
    return;
  }
  const shown = list.filter((i) => filter === 'all' || i.severity === filter);
  const groups = new Map();
  for (const i of shown.slice().reverse()) {
    if (!groups.has(i.area)) groups.set(i.area, new Map());
    const items = groups.get(i.area);
    if (!items.has(i.item)) items.set(i.item, []);
    items.get(i.item).push(i);
  }
  body.replaceChildren(
    h('div', { class: 'issues-summary' },
      h('span', { class: 'chip chip-danger', text: errors + ' failed' }),
      h('span', { class: 'chip chip-warn', text: warnings + ' worth a look' }),
      h('button', { class: 'link-btn', type: 'button', onclick: async () => { if (confirm('Clear all issues? This only clears this list; nothing in ScalePad CS changes.')) { state.issues = []; await saveIssues(); } } }, 'Clear all')),
    h('div', { class: 'seg seg-3', role: 'tablist', 'aria-label': 'Filter issues' },
      ...[['all', 'All · ' + list.length], ['error', 'Failed · ' + errors], ['warning', 'Worth a look · ' + warnings]].map(([id, label]) => h('button', {
        class: 'seg-btn' + (filter === id ? ' is-active' : ''), type: 'button', role: 'tab', 'aria-selected': String(filter === id),
        onclick: () => { state.issuesFilter = id; renderIssues(); },
      }, label))),
    ...[...groups].map(([area, items]) => h('section', { class: 'issue-group' },
      h('div', { class: 'issue-group-head' },
        h('h2', { text: ISSUE_AREAS[area]?.label || area }),
        h('button', { class: 'btn btn-secondary btn-sm', type: 'button', onclick: () => goToIssue(area) }, 'Go to', icon('chevron'))),
      ...[...items].map(([item, list]) => {
        const entries = list.slice().sort((a, b) => (a.severity === 'error' ? 0 : 1) - (b.severity === 'error' ? 0 : 1));
        const sev = entries.some((e) => e.severity === 'error') ? 'error' : 'warning';
        return h('article', { class: 'issue-card is-' + sev },
          h('div', { class: 'issue-top' },
            h('span', { class: 'issue-sev', 'aria-label': sev === 'error' ? 'Failed' : 'Warning' }, icon('alert')),
            h('strong', { text: item }),
            h('time', { text: formatWhen(entries[0].at), datetime: entries[0].at })),
          h('ul', { class: 'issue-lines' }, ...entries.map((e) => {
            const plain = /^[A-Z][^:]+ \(\d+\)/.test(e.detail) ? null : issueExplain(e.detail);
            return h('li', {}, plain ? h('span', { class: 'issue-plain', text: plain }) : '', h('span', { class: 'issue-detail', text: e.detail }));
          })),
          h('div', { class: 'issue-actions' },
            h('button', { class: 'link-btn', type: 'button', onclick: () => goToIssue(area, entries[0].where) }, 'Open in migration'),
            h('button', { class: 'link-btn', type: 'button', onclick: () => openReportProblem({ workflow: { id: area, name: ISSUE_AREAS[area]?.label || area }, error: entries.map((entry) => entry.detail).join(' | ') }) }, 'Report a problem'),
            h('button', { class: 'link-btn muted-link', type: 'button', onclick: async () => { setItemIssues(area, item, []); await saveIssues(); } }, 'Dismiss')));
      }))),
    autoSection);
}

// ---------- utility detail views ----------

function utilityById(id) {
  return UTILITIES.find((u) => u.id === id) || null;
}

async function selectUtility(utility) {
  if (utility.status !== 'ready') {
    showToast(utility.name + ' is coming soon.');
    return;
  }
  state.utilityId = utility.id;
  setView('utility');
  noteRecent('utility:' + utility.id);
  await recordEvent('Opened utility', utility.name);
}

function renderUtility() {
  const utility = utilityById(state.utilityId);
  if (!utility) return setView('apps');
  if (utility.id === 'tenant-migration' && isConnected()) {
    $('utilityDetail').replaceChildren(...renderTenantMigration());
    return;
  }
  const product = productById(utility.product);
  const head = [
    h('nav', { class: 'crumbs', 'aria-label': 'Breadcrumb' },
      h('button', { class: 'crumb-link', type: 'button', onclick: () => setView('apps') }, 'Apps'),
      product ? h('span', { class: 'crumb-sep', text: '/' }) : '', product ? h('span', { text: product.name }) : ''),
    h('h1', { class: 'screen-title', id: 'utilityTitle', text: utility.name }),
    h('p', { class: 'screen-sub', text: utility.description }),
  ];
  const body = isConnected() ? (UTILITY_RENDERERS[utility.id] || (() => ''))() : connectCallout();
  $('utilityDetail').replaceChildren(...head, isConnected() ? inlineGuide(utility.id) : '', body);
  if (!isConnected()) clearActionBar();
}

const UTILITY_RENDERERS = {
  'client-cleanup': renderCleanup,
  'controlmap-sync': renderControlMapSync,
  'tenant-migration': renderTenantMigration,
  'template-responses': renderTemplateResponses,
  'controlmap-tenant': renderControlMapTenant,
  'psa-send-to-am': renderPsaSendToAm,
  'report-studio': renderReportStudio,
};

// ----- Send to Account Manager (PSA ticket → ScalePad CS task) -----
// Sets up, in the customer's PSA, a ticket button that hands a ticket to the client's account team
// as a ScalePad CS task. Halo runs inside Halo; Autotask and ConnectWise relay through a Cloudflare Worker.

const PSA_OPTIONS = [
  { id: 'halo', name: 'Halo PSA', badge: 'HA', logo: '../icons/halo-psa-logo.png', status: 'ready', how: 'Runs entirely inside Halo: a ticket button, an integration and a runbook.' },
  { id: 'autotask', name: 'Autotask PSA', badge: 'AT', logo: '../icons/autotask-logo.png', status: 'ready', how: 'Ticket fields and a webhook, relayed to ScalePad by a small Cloudflare Worker.' },
  { id: 'connectwise', name: 'ConnectWise PSA', badge: 'CW', logo: '../icons/connectwise-psa-logo.png', status: 'ready', how: 'Ticket custom fields and a callback, relayed to ScalePad by a small Cloudflare Worker.' },
];

function psaState() {
  if (!state.psaAm) {
    state.psaAm = { psa: null, status: null, loading: false, busy: false, error: null, url: '', clientId: '', scan: null, roles: null, types: null, workflows: null, plan: null, result: null, removed: null };
  }
  return state.psaAm;
}
const rerenderPsa = () => { if (state.view === 'utility' && state.utilityId === 'psa-send-to-am') renderUtility(); };

async function psaHaloInit() {
  const p = psaState();
  if (p.status || p.loading) return;
  p.loading = true;
  const res = await send({ type: 'HALO_SETUP_STATUS' });
  p.loading = false;
  p.status = res.ok ? res.data : { connected: false };
  rerenderPsa();
  if (p.status.connected) psaHaloScan();
}

async function psaHaloConnect() {
  const p = psaState();
  const url = ($('psaHaloUrl')?.value || '').trim();
  const clientId = ($('psaHaloId')?.value || '').trim();
  const clientSecret = ($('psaHaloSecret')?.value || '').trim();
  if (!url || !clientId || !clientSecret) { p.error = 'Fill in the Halo address, client ID and client secret.'; return rerenderPsa(); }
  let host;
  try { host = new URL(/^https?:\/\//i.test(url) ? url : 'https://' + url).hostname; } catch (_e) { p.error = 'That Halo address is not valid.'; return rerenderPsa(); }
  if (!/\.halopsa\.com$/i.test(host)) { p.error = 'Use your Halo cloud address, for example https://yourcompany.halopsa.com.'; return rerenderPsa(); }
  const granted = await chrome.permissions.request({ origins: ['https://' + host + '/*'] }).catch(() => false);
  if (!granted) { p.error = 'Chrome access to ' + host + ' is needed to set up Halo.'; return rerenderPsa(); }
  p.busy = true; p.error = null; p.url = url; p.clientId = clientId; rerenderPsa();
  const res = await sendTracked('halo-connect', 'Connecting Halo', 'Checking the Halo connection…', { type: 'HALO_SETUP_CONNECT', payload: { url, clientId, clientSecret } });
  p.busy = false;
  if (!res.ok) { p.error = res.error; return rerenderPsa(); }
  p.status = res.data;
  await recordEvent('Connected Halo for Send to Account Manager', res.data.base);
  rerenderPsa();
  psaHaloScan();
}

async function psaHaloScan() {
  const p = psaState();
  p.busy = true; p.error = null; p.plan = null; p.phase = 'Reading Halo and ScalePad CS…'; rerenderPsa();
  const res = await sendTracked('halo-scan', 'Reading Halo', 'Reading Halo and ScalePad CS…', { type: 'HALO_SETUP_SCAN' });
  p.busy = false; p.phase = '';
  if (!res.ok) { p.error = res.error; return rerenderPsa(); }
  const s = res.data;
  p.scan = s;
  // Defaults: every ScalePad CS role; ticket types that already carry the field (or Incident); their workflows.
  p.roles = new Set(s.existing.field?.values?.length ? s.roles.filter((r) => s.existing.field.values.includes(r)).concat(s.roles.filter((r) => !s.existing.field.values.includes(r))) : s.roles);
  const preset = s.ticketTypes.filter((t) => t.hasField);
  p.types = new Set((preset.length ? preset : s.ticketTypes.filter((t) => /^incident$/i.test(t.name))).map((t) => t.id));
  p.workflows = new Set(s.ticketTypes.filter((t) => p.types.has(t.id) && t.workflowId).map((t) => t.workflowId));
  rerenderPsa();
}

async function psaHaloRun(dryRun) {
  const p = psaState();
  const payload = { ticketTypeIds: [...p.types], workflowIds: [...p.workflows], roles: [...p.roles], dryRun };
  if (!dryRun && !confirm('Set up the Send to Account Manager button in ' + p.scan.base + '?\n\nThis changes Halo configuration: a ticket field, ' + payload.ticketTypeIds.length + ' ticket type(s), a ticket action, ' + payload.workflowIds.length + ' workflow(s), a custom integration and a runbook. Ticket types and workflows are saved first, and Uninstall removes what this creates.')) return;
  p.busy = true; p.error = null; p.phase = dryRun ? 'Working out the changes…' : 'Setting up Halo…'; rerenderPsa();
  const res = await sendTracked('halo-run', 'Setting up Halo', 'Working out and applying the Halo changes…', { type: 'HALO_SETUP_RUN', payload });
  p.busy = false; p.phase = '';
  if (!res.ok) { p.error = res.error; return rerenderPsa(); }
  if (dryRun) p.plan = res.data; else {
    p.result = res.data; p.plan = null;
    await recordEvent('Set up Send to Account Manager in Halo', p.scan.base);
    await psaHaloScan();
  }
  rerenderPsa();
}

async function psaHaloUninstall() {
  const p = psaState();
  if (!confirm('Remove the Send to Account Manager setup this utility created in ' + p.scan.base + '?\n\nThe trigger, runbook, integration, button and role field it created are deleted, and the field and button are taken off the ticket types and workflows it changed. Tasks already created in ScalePad CS stay.')) return;
  p.busy = true; p.error = null; p.phase = 'Removing…'; rerenderPsa();
  const res = await sendTracked('halo-uninstall', 'Removing the Halo setup', 'Removing what the setup created in Halo…', { type: 'HALO_SETUP_UNINSTALL' });
  p.busy = false; p.phase = '';
  if (!res.ok) { p.error = res.error; return rerenderPsa(); }
  p.removed = res.data; p.result = null;
  await psaHaloScan();
}

// --- Autotask: three ticket fields + a Cloudflare Worker that registers its own webhook ---

function atState() {
  if (!state.psaAt) state.psaAt = { status: null, loading: false, busy: false, error: null, form: { webUrl: 'https://ww2.autotask.net', worker: 'scalepad-cs-autotask' }, scan: null, roles: null, plan: null, result: null, health: null, removed: null, phase: '' };
  return state.psaAt;
}

async function atInit() {
  const a = atState();
  if (a.status || a.loading) return;
  a.loading = true;
  const res = await send({ type: 'AT_SETUP_STATUS' });
  a.loading = false;
  a.status = res.ok ? res.data : { connected: false };
  rerenderPsa();
  if (a.status.connected) atScanRun();
}

async function atConnectRun() {
  const a = atState();
  const v = (id) => ($(id)?.value || '').trim();
  const payload = { username: v('atUser'), secret: v('atSecret'), integrationCode: v('atCode'), webUrl: v('atWeb') || 'https://ww2.autotask.net', cfAccount: v('cfAccount'), cfToken: v('cfToken'), worker: v('cfWorker') || 'scalepad-cs-autotask' };
  a.form = { ...a.form, username: payload.username, integrationCode: payload.integrationCode, webUrl: payload.webUrl, cfAccount: payload.cfAccount, worker: payload.worker };
  const granted = await chrome.permissions.request({ origins: ['https://*.autotask.net/*', 'https://api.cloudflare.com/*', 'https://*.workers.dev/*'] }).catch(() => false);
  if (!granted) { a.error = 'Chrome access to Autotask, Cloudflare and workers.dev is needed.'; return rerenderPsa(); }
  a.busy = true; a.error = null; a.phase = 'Checking Autotask and Cloudflare…'; rerenderPsa();
  const res = await sendTracked('at-connect', 'Connecting Autotask', 'Checking Autotask and Cloudflare…', { type: 'AT_SETUP_CONNECT', payload });
  a.busy = false; a.phase = '';
  if (!res.ok) { a.error = res.error; return rerenderPsa(); }
  a.status = res.data;
  await recordEvent('Connected Autotask for Send to Account Manager', res.data.zone);
  rerenderPsa();
  atScanRun();
}

async function atScanRun() {
  const a = atState();
  a.busy = true; a.error = null; a.plan = null; a.phase = 'Reading Autotask, Cloudflare and ScalePad CS…'; rerenderPsa();
  const res = await sendTracked('at-scan', 'Reading Autotask', 'Reading Autotask, Cloudflare and ScalePad CS…', { type: 'AT_SETUP_SCAN' });
  a.busy = false; a.phase = '';
  if (!res.ok) { a.error = res.error; return rerenderPsa(); }
  a.scan = res.data;
  a.roles = new Set(res.data.roles);
  rerenderPsa();
}

async function atRun(dryRun) {
  const a = atState();
  if (!dryRun && !confirm('Set up Send to Account Manager for Autotask?\n\nThis creates up to three ticket fields in Autotask (Autotask cannot delete fields later, only switch them off), deploys the Worker "' + (a.form.worker || 'scalepad-cs-autotask') + '" to your Cloudflare account, and registers a ticket webhook.')) return;
  a.busy = true; a.error = null; a.phase = dryRun ? 'Working out the changes…' : 'Setting up… deploying the Worker can take a minute.'; rerenderPsa();
  const res = await sendTracked('at-run', 'Setting up Autotask', 'Applying the changes. Deploying the Worker can take a minute…', { type: 'AT_SETUP_RUN', payload: { roles: [...a.roles], dryRun } });
  a.busy = false; a.phase = '';
  if (!res.ok) { a.error = res.error; return rerenderPsa(); }
  if (dryRun) a.plan = res.data; else { a.result = res.data; a.plan = null; await recordEvent('Set up Send to Account Manager in Autotask', res.data.workerUrl); await atScanRun(); }
  rerenderPsa();
}

async function atHealthRun() {
  const a = atState();
  a.busy = true; a.error = null; a.phase = 'Checking the Worker…'; rerenderPsa();
  const res = await sendTracked('at-health', 'Checking the Worker', 'Checking the Worker…', { type: 'AT_SETUP_HEALTH' });
  a.busy = false; a.phase = '';
  if (!res.ok) a.error = res.error; else a.health = res.data;
  rerenderPsa();
}

async function atUninstallRun() {
  const a = atState();
  if (!confirm('Remove the Autotask setup this utility created?\n\nThe ticket webhook and the Cloudflare Worker are deleted. Autotask cannot delete ticket fields, so the fields it created are switched off instead. Tasks already in ScalePad CS stay.')) return;
  a.busy = true; a.error = null; a.phase = 'Removing…'; rerenderPsa();
  const res = await sendTracked('at-uninstall', 'Removing the Autotask setup', 'Removing what the setup created…', { type: 'AT_SETUP_UNINSTALL' });
  a.busy = false; a.phase = '';
  if (!res.ok) { a.error = res.error; return rerenderPsa(); }
  a.removed = res.data; a.result = null;
  atScanRun();
}

function renderPsaAutotask() {
  const a = atState();
  if (!a.status) queueMicrotask(atInit);
  const connected = !!a.status?.connected;
  const input = (id, label, type, value, placeholder, help) => h('div', { class: 'field' },
    h('label', { class: 'field-label', for: id, text: label }),
    h('input', { id, class: 'input', type, autocomplete: 'off', spellcheck: 'false', value: value || '', placeholder: placeholder || '' }),
    help ? h('span', { class: 'field-help', text: help }) : '');

  const before = guideCard('at-before', { remember: true });

  const connectCard = h('section', { class: 'card' },
    h('h2', { class: 'card-title', text: connected ? 'Autotask and Cloudflare connected' : 'Connect Autotask and Cloudflare' }),
    connected
      ? h('div', {}, h('p', { class: 'muted', text: 'Worker: ' + (a.scan?.workerUrl || a.status.workerUrl || a.status.worker) + ' · kept for this browser session only.' }),
        h('div', { class: 'btn-row' },
          h('button', { class: 'btn btn-secondary btn-sm', type: 'button', disabled: a.busy, onclick: atScanRun }, 'Check again'),
          h('button', { class: 'link-btn', type: 'button', onclick: async () => { await send({ type: 'AT_SETUP_DISCONNECT' }); state.psaAt = null; rerenderPsa(); } }, 'Disconnect')))
      : h('div', {},
        input('atUser', 'Autotask API username (key)', 'text', a.form.username),
        input('atSecret', 'Autotask API secret', 'password'),
        input('atCode', 'API tracking identifier', 'text', a.form.integrationCode, '', 'The Tracking Identifier, not the integration name.'),
        input('atWeb', 'Autotask web address', 'url', a.form.webUrl, 'https://ww2.autotask.net', 'Used for the link back to each ticket.'),
        input('cfAccount', 'Cloudflare account ID', 'text', a.form.cfAccount),
        input('cfToken', 'Cloudflare API token', 'password', '', '', 'Kept in memory for this browser session only.'),
        input('cfWorker', 'Worker name', 'text', a.form.worker, 'scalepad-cs-autotask'),
        h('button', { class: 'btn btn-primary btn-block', type: 'button', disabled: a.busy, onclick: atConnectRun }, a.busy ? 'Connecting…' : 'Connect')));

  const s = a.scan;
  const readiness = connected && s ? h('section', { class: 'card' },
    h('h2', { class: 'card-title', text: 'Readiness' }),
    h('p', { class: 'muted small', text: 'Each task is created on the ScalePad CS client with the same name as the ticket’s Autotask company (exact match, then ignoring capitals).' }),
    h('p', {}, h('strong', { text: s.pairing.paired + ' of ' + s.pairing.companies }), ' active Autotask companies match a ScalePad CS client.'),
    s.pairing.unpaired.length ? h('details', { class: 'q-weights' }, h('summary', {}, s.pairing.unpaired.length + ' with no ScalePad CS client of that name'), h('p', { class: 'muted small', text: s.pairing.unpaired.slice(0, 60).join(' · ') })) : '',
    h('p', { class: 'muted small', style: 'margin-top:8px', text: 'Already there: ' + ([s.existing.udfs.role && 'role field', s.existing.udfs.note && 'note field', s.existing.udfs.send && 'trigger field', s.existing.worker && 'Worker'].filter(Boolean).join(', ') || 'nothing yet') + '.' }),
    h('div', { class: 'field' }, h('span', { class: 'field-label', text: 'Roles in the dropdown' }),
      h('div', { class: 'type-grid' }, ...s.roles.map((r) => {
        const box = h('input', { type: 'checkbox' });
        box.checked = a.roles.has(r);
        box.addEventListener('change', () => { box.checked ? a.roles.add(r) : a.roles.delete(r); a.plan = null; });
        return h('label', { class: 'toggle-chip' }, box, r);
      })),
      h('span', { class: 'field-help', text: 'Your ScalePad CS account-team roles. Values already in an existing dropdown are kept.' })),
    h('div', { class: 'btn-row' },
      h('button', { class: 'btn btn-secondary', type: 'button', disabled: a.busy || !a.roles.size, onclick: () => atRun(true) }, 'Preview'),
      h('button', { class: 'btn btn-primary', type: 'button', disabled: a.busy || !a.plan, onclick: () => atRun(false) }, 'Set up'),
      s.existing.installedByUtility ? h('button', { class: 'btn btn-secondary', type: 'button', disabled: a.busy, onclick: atHealthRun }, 'Health check') : '',
      s.existing.installedByUtility ? h('button', { class: 'btn btn-secondary', type: 'button', disabled: a.busy, onclick: atUninstallRun }, 'Uninstall') : '')) : '';

  const box = (title, data) => h('div', { class: 'callout callout-info', style: 'display:block' }, icon('check'), h('div', {}, h('strong', { text: title }),
    h('ul', { class: 'run-warnings' }, ...data.plan.map((x) => h('li', { text: x.step + ': ' + x.what }))),
    ...(data.notes || []).map((n) => h('p', { class: 'muted small', text: n }))));
  const flag = (v) => (v === true ? '✓' : v === false ? '✗' : String(v));
  const healthBox = (hd) => hd ? h('div', { class: 'callout callout-info', style: 'display:block' }, h('strong', { text: 'Worker health' }),
    h('p', { class: 'muted small', text: 'Secrets loaded: ' + flag(Object.values(hd.secrets || {}).every(Boolean)) + ' · Autotask: ' + flag(hd.autotaskOk) + ' · ScalePad: ' + flag(hd.scalepadOk) + (hd.match !== undefined ? ' · Client match: ' + (hd.match ? hd.match.label : 'none') : '') })) : '';

  const after = a.result ? guideCard('at-finish', { remember: true }) : '';

  return h('div', {},
    before, connectCard, readiness,
    a.plan ? box('Preview: nothing has been changed yet', a.plan) : '',
    a.result ? box('Set up complete', a.result) : '',
    a.result ? healthBox(a.result.health) : '',
    a.result?.setup ? h('p', { class: 'muted small', text: 'Webhook ' + (a.result.setup.webhookId || '?') + (a.result.setup.created ? ' created' : ' reused') + ' · trigger subscribed: ' + flag(a.result.setup.udfSubscribed) + ' · active: ' + flag(a.result.setup.active) }) : '',
    healthBox(a.health),
    after,
    a.removed ? h('div', { class: 'callout callout-info', style: 'display:block' }, h('strong', { text: 'Removed' }), h('ul', { class: 'run-warnings' }, ...a.removed.done.map((d) => h('li', { text: d })), ...a.removed.errors.map((e) => h('li', { text: e })))) : '',
    a.busy && a.phase ? h('p', { class: 'muted small', 'aria-live': 'polite', text: a.phase }) : '',
    a.error ? h('div', { class: 'callout callout-warn' }, icon('alert'), h('div', { text: a.error })) : '');
}

// --- ConnectWise: three ticket custom fields + a Cloudflare Worker that registers its own callback ---

function cwState() {
  if (!state.psaCw) state.psaCw = { status: null, loading: false, busy: false, error: null, form: { site: 'na.myconnectwise.net', worker: 'scalepad-cs-connectwise' }, scan: null, roles: null, plan: null, result: null, health: null, removed: null, phase: '' };
  return state.psaCw;
}

async function cwInit() {
  const w = cwState();
  if (w.status || w.loading) return;
  w.loading = true;
  const res = await send({ type: 'CW_SETUP_STATUS' });
  w.loading = false;
  w.status = res.ok ? res.data : { connected: false };
  rerenderPsa();
  if (w.status.connected) cwScanRun();
}

async function cwConnectRun() {
  const w = cwState();
  const v = (id) => ($(id)?.value || '').trim();
  const payload = { site: v('cwSite') || 'na.myconnectwise.net', companyId: v('cwCompany'), publicKey: v('cwPublic'), privateKey: v('cwPrivate'), clientId: v('cwClientId'), cfAccount: v('cwCfAccount'), cfToken: v('cwCfToken'), worker: v('cwWorker') || 'scalepad-cs-connectwise' };
  w.form = { ...w.form, site: payload.site, companyId: payload.companyId, publicKey: payload.publicKey, clientId: payload.clientId, cfAccount: payload.cfAccount, worker: payload.worker };
  const granted = await chrome.permissions.request({ origins: ['https://*.myconnectwise.net/*', 'https://*.connectwisedev.com/*', 'https://api.cloudflare.com/*', 'https://*.workers.dev/*'] }).catch(() => false);
  if (!granted) { w.error = 'Chrome access to ConnectWise, Cloudflare and workers.dev is needed.'; return rerenderPsa(); }
  w.busy = true; w.error = null; w.phase = 'Checking ConnectWise and Cloudflare…'; rerenderPsa();
  const res = await sendTracked('cw-connect', 'Connecting ConnectWise', 'Checking ConnectWise and Cloudflare…', { type: 'CW_SETUP_CONNECT', payload });
  w.busy = false; w.phase = '';
  if (!res.ok) { w.error = res.error; return rerenderPsa(); }
  w.status = res.data;
  await recordEvent('Connected ConnectWise for Send to Account Manager', res.data.site);
  rerenderPsa();
  cwScanRun();
}

async function cwScanRun() {
  const w = cwState();
  w.busy = true; w.error = null; w.plan = null; w.phase = 'Reading ConnectWise, Cloudflare and ScalePad CS…'; rerenderPsa();
  const res = await sendTracked('cw-scan', 'Reading ConnectWise', 'Reading ConnectWise, Cloudflare and ScalePad CS…', { type: 'CW_SETUP_SCAN' });
  w.busy = false; w.phase = '';
  if (!res.ok) { w.error = res.error; return rerenderPsa(); }
  w.scan = res.data;
  w.roles = new Set(res.data.roles);
  rerenderPsa();
}

async function cwRun(dryRun) {
  const w = cwState();
  if (!dryRun && !confirm('Set up Send to Account Manager for ConnectWise?\n\nThis deploys the Worker "' + (w.form.worker || 'scalepad-cs-connectwise') + '" to your Cloudflare account, and registers a ticket callback.')) return;
  w.busy = true; w.error = null; w.phase = dryRun ? 'Working out the changes…' : 'Setting up… deploying the Worker can take a minute.'; rerenderPsa();
  const res = await sendTracked('cw-run', 'Setting up ConnectWise', 'Applying the changes. Deploying the Worker can take a minute…', { type: 'CW_SETUP_RUN', payload: { roles: [...w.roles], dryRun } });
  w.busy = false; w.phase = '';
  if (!res.ok) { w.error = res.error; return rerenderPsa(); }
  if (dryRun) w.plan = res.data; else { w.result = res.data; w.plan = null; await recordEvent('Set up Send to Account Manager in ConnectWise', res.data.workerUrl); await cwScanRun(); }
  rerenderPsa();
}

async function cwHealthRun() {
  const w = cwState();
  w.busy = true; w.error = null; w.phase = 'Checking the Worker…'; rerenderPsa();
  const res = await sendTracked('cw-health', 'Checking the Worker', 'Checking the Worker…', { type: 'CW_SETUP_HEALTH' });
  w.busy = false; w.phase = '';
  if (!res.ok) w.error = res.error; else w.health = res.data;
  rerenderPsa();
}

async function cwUninstallRun() {
  const w = cwState();
  if (!confirm('Remove the ConnectWise setup this utility created?\n\nThe Cloudflare Worker is deleted and the ticket callback is deleted (or switched off, if the API member may not delete callbacks). The three ticket fields stay; delete them in Setup Tables › Custom Fields if you no longer want them. Tasks already in ScalePad CS stay.')) return;
  w.busy = true; w.error = null; w.phase = 'Removing…'; rerenderPsa();
  const res = await sendTracked('cw-uninstall', 'Removing the ConnectWise setup', 'Removing what the setup created…', { type: 'CW_SETUP_UNINSTALL' });
  w.busy = false; w.phase = '';
  if (!res.ok) { w.error = res.error; return rerenderPsa(); }
  w.removed = res.data; w.result = null;
  cwScanRun();
}

function renderPsaConnectWise() {
  const w = cwState();
  if (!w.status) queueMicrotask(cwInit);
  const connected = !!w.status?.connected;
  const input = (id, label, type, value, placeholder, help) => h('div', { class: 'field' },
    h('label', { class: 'field-label', for: id, text: label }),
    h('input', { id, class: 'input', type, autocomplete: 'off', spellcheck: 'false', value: value || '', placeholder: placeholder || '' }),
    help ? h('span', { class: 'field-help', text: help }) : '');

  const before = guideCard('cw-before', { remember: true });

  const connectCard = h('section', { class: 'card' },
    h('h2', { class: 'card-title', text: connected ? 'ConnectWise and Cloudflare connected' : 'Connect ConnectWise and Cloudflare' }),
    connected
      ? h('div', {}, h('p', { class: 'muted', text: (w.status.site ? w.status.site + ' · ' : '') + 'Worker: ' + (w.scan?.workerUrl || w.status.workerUrl || w.status.worker) + ' · kept for this browser session only.' }),
        h('div', { class: 'btn-row' },
          h('button', { class: 'btn btn-secondary btn-sm', type: 'button', disabled: w.busy, onclick: cwScanRun }, 'Check again'),
          h('button', { class: 'link-btn', type: 'button', onclick: async () => { await send({ type: 'CW_SETUP_DISCONNECT' }); state.psaCw = null; rerenderPsa(); } }, 'Disconnect')))
      : h('div', {},
        input('cwSite', 'ConnectWise site', 'text', w.form.site, 'na.myconnectwise.net', 'The address you sign in to: na, eu, au or za.myconnectwise.net.'),
        input('cwCompany', 'Company ID', 'text', w.form.companyId, '', 'The company you type when you sign in to ConnectWise.'),
        input('cwPublic', 'API member public key', 'text', w.form.publicKey),
        input('cwPrivate', 'API member private key', 'password'),
        input('cwClientId', 'Developer Client ID', 'text', w.form.clientId, '', 'The GUID from developer.connectwise.com.'),
        input('cwCfAccount', 'Cloudflare account ID', 'text', w.form.cfAccount),
        input('cwCfToken', 'Cloudflare API token', 'password', '', '', 'Kept in memory for this browser session only.'),
        input('cwWorker', 'Worker name', 'text', w.form.worker, 'scalepad-cs-connectwise'),
        h('button', { class: 'btn btn-primary btn-block', type: 'button', disabled: w.busy, onclick: cwConnectRun }, w.busy ? 'Connecting…' : 'Connect')));

  const s = w.scan;
  const f = s?.existing?.fields || {};
  const readiness = connected && s ? h('section', { class: 'card' },
    h('h2', { class: 'card-title', text: 'Readiness' }),
    h('p', { class: 'muted small', text: 'Each task is created on the ScalePad CS client with the same name as the ticket’s ConnectWise company (exact match, then ignoring capitals).' }),
    h('p', {}, h('strong', { text: s.pairing.paired + ' of ' + s.pairing.companies }), ' ConnectWise companies match a ScalePad CS client.'),
    s.pairing.unpaired.length ? h('details', { class: 'q-weights' }, h('summary', {}, s.pairing.unpaired.length + ' with no ScalePad CS client of that name'), h('p', { class: 'muted small', text: s.pairing.unpaired.slice(0, 60).join(' · ') })) : '',
    h('p', { class: 'muted small', style: 'margin-top:8px', text: 'Already there: ' + ([f.role && 'role field', f.note && 'note field', f.send && 'Send checkbox', s.existing.worker && 'Worker'].filter(Boolean).join(', ') || 'nothing yet') + '.' }),
    !(f.role && f.note && f.send) ? h('div', { class: 'callout callout-warn' }, icon('alert'), h('div', { text: 'ConnectWise’s API can’t add fields to the Service Ticket screen. Create the missing fields by hand (see the guide below), save a ticket on a board that shows them, then click Check again.' })) : '',
    h('div', { class: 'field' }, h('span', { class: 'field-label', text: 'Roles in the dropdown' }),
      h('div', { class: 'type-grid' }, ...s.roles.map((r) => {
        const box = h('input', { type: 'checkbox' });
        box.checked = w.roles.has(r);
        box.addEventListener('change', () => { box.checked ? w.roles.add(r) : w.roles.delete(r); w.plan = null; });
        return h('label', { class: 'toggle-chip' }, box, r);
      })),
      h('span', { class: 'field-help', text: 'Your ScalePad CS account-team roles. Values already in an existing dropdown are kept.' })),
    h('div', { class: 'btn-row' },
      h('button', { class: 'btn btn-secondary', type: 'button', disabled: w.busy || !w.roles.size, onclick: () => cwRun(true) }, 'Preview'),
      h('button', { class: 'btn btn-primary', type: 'button', disabled: w.busy || !w.plan, onclick: () => cwRun(false) }, 'Set up'),
      s.existing.installedByUtility ? h('button', { class: 'btn btn-secondary', type: 'button', disabled: w.busy, onclick: cwHealthRun }, 'Health check') : '',
      s.existing.installedByUtility ? h('button', { class: 'btn btn-secondary', type: 'button', disabled: w.busy, onclick: cwUninstallRun }, 'Uninstall') : '')) : '';

  const box = (title, data) => h('div', { class: 'callout callout-info', style: 'display:block' }, icon('check'), h('div', {}, h('strong', { text: title }),
    h('ul', { class: 'run-warnings' }, ...data.plan.map((x) => h('li', { text: x.step + ': ' + x.what }))),
    ...(data.notes || []).map((n) => h('p', { class: 'muted small', text: n }))));
  const flag = (v) => (v === true ? '✓' : v === false ? '✗' : String(v));
  const healthBox = (hd) => hd ? h('div', { class: 'callout callout-info', style: 'display:block' }, h('strong', { text: 'Worker health' }),
    h('p', { class: 'muted small', text: 'Secrets loaded: ' + flag(Object.values(hd.secrets || {}).every(Boolean)) + ' · ConnectWise: ' + flag(hd.connectwiseOk) + ' · ScalePad: ' + flag(hd.scalepadOk) + (hd.match !== undefined ? ' · Client match: ' + (hd.match ? hd.match.label : 'none') : '') })) : '';

  const needFields = (s && !(f.role && f.note && f.send)) || w.result?.manual?.length;
  const fieldsGuide = connected && needFields ? guideCard('cw-fields', { remember: true }) : '';
  const after = w.result ? guideCard('cw-finish', { remember: true }) : '';

  return h('div', {},
    before, connectCard, readiness, fieldsGuide,
    w.plan ? box('Preview: nothing has been changed yet', w.plan) : '',
    w.result ? box('Set up complete', w.result) : '',
    w.result ? healthBox(w.result.health) : '',
    w.result?.setup ? h('p', { class: 'muted small', text: 'Callback ' + (w.result.setup.callbackId || '?') + (w.result.setup.created ? ' created' : ' reused') + (w.result.setup.reactivated ? ' and switched back on' : '') }) : '',
    healthBox(w.health),
    after,
    w.removed ? h('div', { class: 'callout callout-info', style: 'display:block' }, h('strong', { text: 'Removed' }), h('ul', { class: 'run-warnings' }, ...w.removed.done.map((d) => h('li', { text: d })), ...w.removed.errors.map((e) => h('li', { text: e })))) : '',
    w.busy && w.phase ? h('p', { class: 'muted small', 'aria-live': 'polite', text: w.phase }) : '',
    w.error ? h('div', { class: 'callout callout-warn' }, icon('alert'), h('div', { text: w.error })) : '');
}

function renderPsaSendToAm() {
  const p = psaState();
  const picker = h('section', { class: 'card' },
    h('h2', { class: 'card-title', text: 'Which PSA?' }),
    h('p', { class: 'muted', text: 'A technician clicks a button on a ticket, writes a note and picks a role. The ticket becomes a ScalePad CS task on the matching client, assigned to the person in that role on the client’s account team.' }),
    h('div', { class: 'client-list', style: 'margin-top:10px' }, ...PSA_OPTIONS.map((o) => h('button', {
      class: 'source-card' + (p.psa === o.id ? ' is-detected' : ''), type: 'button', disabled: o.status !== 'ready',
      onclick: () => { p.psa = o.id; rerenderPsa(); },
    }, makeLogo({ logo: o.logo, fallback: o.badge }),
    h('span', {}, h('strong', { text: o.name }), h('small', { text: o.how })),
    statusChip(o.status)))));
  if (p.psa === 'autotask') return h('div', {}, picker, renderPsaAutotask());
  if (p.psa === 'connectwise') return h('div', {}, picker, renderPsaConnectWise());
  if (p.psa !== 'halo') return h('div', {}, picker);
  if (!p.status) queueMicrotask(psaHaloInit);
  const connected = !!p.status?.connected;

  const connectCard = h('section', { class: 'card' },
    h('h2', { class: 'card-title', text: connected ? 'Halo connected' : 'Connect Halo' }),
    connected
      ? h('div', {}, h('p', { class: 'muted', text: p.status.base + ' · connection kept for this browser session only.' }),
        h('div', { class: 'btn-row' },
          h('button', { class: 'btn btn-secondary btn-sm', type: 'button', disabled: p.busy, onclick: psaHaloScan }, 'Check again'),
          h('button', { class: 'link-btn', type: 'button', onclick: async () => { await send({ type: 'HALO_SETUP_DISCONNECT' }); state.psaAm = null; rerenderPsa(); } }, 'Disconnect')))
      : h('div', {},
        h('div', { class: 'field' }, h('label', { class: 'field-label', for: 'psaHaloUrl', text: 'Halo address' }),
          h('input', { id: 'psaHaloUrl', class: 'input', type: 'url', placeholder: 'https://yourcompany.halopsa.com', value: p.url })),
        h('div', { class: 'field' }, h('label', { class: 'field-label', for: 'psaHaloId', text: 'Client ID' }),
          h('input', { id: 'psaHaloId', class: 'input', type: 'text', autocomplete: 'off', spellcheck: 'false', value: p.clientId })),
        h('div', { class: 'field' }, h('label', { class: 'field-label', for: 'psaHaloSecret', text: 'Client secret' }),
          h('input', { id: 'psaHaloSecret', class: 'input', type: 'password', autocomplete: 'off', spellcheck: 'false' }),
          h('span', { class: 'field-help', text: 'Kept in memory for this browser session only. The ScalePad API key in Settings is what Halo will use to create tasks, so it must belong to the ScalePad account that holds these clients.' })),
        h('button', { class: 'btn btn-primary btn-block', type: 'button', disabled: p.busy, onclick: psaHaloConnect }, p.busy ? 'Connecting…' : 'Connect Halo')));

  const s = p.scan;
  const chips = (items, set, label, onToggle) => h('div', { class: 'type-grid' }, ...items.map((it) => {
    const box = h('input', { type: 'checkbox' });
    box.checked = set.has(it.value);
    box.addEventListener('change', () => { box.checked ? set.add(it.value) : set.delete(it.value); p.plan = null; if (onToggle) onToggle(it, box.checked); rerenderPsa(); });
    return h('label', { class: 'toggle-chip', title: it.title || '' }, box, it.label);
  }));
  const readiness = connected && s ? h('section', { class: 'card' },
    h('h2', { class: 'card-title', text: 'Readiness' }),
    h('p', { class: 'muted small', text: 'Each task is created on the ScalePad CS client whose name matches the ticket’s Halo client exactly. This check uses the same lookup the button will.' }),
    h('p', {}, h('strong', { text: s.pairing.paired + ' of ' + (s.pairing.paired + s.pairing.nearMiss.length + s.pairing.unpaired.length) }), ' active Halo clients match a ScalePad CS client.'),
    s.pairing.nearMiss.length ? h('div', { class: 'callout callout-warn', style: 'display:block' }, h('strong', { text: 'Differ only in capitals or spacing (won’t pair until renamed): ' }),
      s.pairing.nearMiss.slice(0, 12).map((x) => x.halo + ' ↔ ' + x.scalepad).join(' · ')) : '',
    s.pairing.unpaired.length ? h('details', { class: 'q-weights' }, h('summary', {}, s.pairing.unpaired.length + ' Halo client(s) with no ScalePad CS client of that name'),
      h('p', { class: 'muted small', text: s.pairing.unpaired.join(' · ') })) : '',
    h('p', { class: 'muted small', style: 'margin-top:8px', text: 'Already in Halo: ' + [
      s.existing.field ? 'role field' : null, s.existing.action ? 'button' : null, s.existing.integration ? 'ScalePad API integration' : null, s.existing.runbook ? 'runbook' : null,
    ].filter(Boolean).join(', ') + (s.existing.field || s.existing.action || s.existing.integration || s.existing.runbook ? '. These are reused, not duplicated.' : 'nothing yet.') }),
    h('div', { class: 'field' }, h('span', { class: 'field-label', text: 'Roles in the dropdown' }),
      chips(s.roles.map((r) => ({ value: r, label: r })), p.roles),
      h('span', { class: 'field-help', text: 'Your ScalePad CS account-team roles, spelled exactly as ScalePad has them, so the runbook can find the person in each role.' })),
    h('div', { class: 'field' }, h('span', { class: 'field-label', text: 'Ticket types that get the button' }),
      chips(s.ticketTypes.map((t) => ({ value: t.id, label: t.name + (t.hasField ? ' ✓' : '') })), p.types, null, (it, on) => {
        const t = s.ticketTypes.find((x) => x.id === it.value);
        if (on && t?.workflowId) p.workflows.add(t.workflowId);
      }),
      h('span', { class: 'field-help', text: 'The role field is added to each of these. ✓ means it is already there.' })),
    h('div', { class: 'field' }, h('span', { class: 'field-label', text: 'Workflows that allow the button' }),
      chips(s.workflows.map((w) => ({ value: w.id, label: w.name })), p.workflows),
      h('span', { class: 'field-help', text: 'Picked from the ticket types above. The button is allowed on each workflow’s start step.' })),
    h('div', { class: 'btn-row' },
      h('button', { class: 'btn btn-secondary', type: 'button', disabled: p.busy || !p.types.size || !p.roles.size, onclick: () => psaHaloRun(true) }, 'Preview'),
      h('button', { class: 'btn btn-primary', type: 'button', disabled: p.busy || !p.plan, onclick: () => psaHaloRun(false) }, 'Set up'),
      s.existing.installedByUtility ? h('button', { class: 'btn btn-secondary', type: 'button', disabled: p.busy, onclick: psaHaloUninstall }, 'Uninstall') : '')) : '';

  const planBox = (title, data) => h('div', { class: 'callout callout-info', style: 'display:block' }, icon('check'),
    h('div', {}, h('strong', { text: title }),
      h('ul', { class: 'run-warnings' }, ...data.plan.map((x) => h('li', { text: x.step + ': ' + x.what }))),
      ...(data.notes || []).map((n) => h('p', { class: 'muted small', text: n }))));

  const testCard = p.result ? guideCard('halo-test', { remember: true }) : '';

  return h('div', {},
    picker,
    connected ? '' : guideCard('halo-connect', { remember: true }),
    connectCard,
    readiness,
    p.plan ? planBox('Preview: nothing has been changed yet', p.plan) : '',
    p.result ? planBox('Set up complete', p.result) : '',
    testCard,
    p.removed ? h('div', { class: 'callout callout-info', style: 'display:block' }, h('strong', { text: 'Removed' }),
      h('ul', { class: 'run-warnings' }, ...p.removed.done.map((d) => h('li', { text: d })), ...p.removed.errors.map((e) => h('li', { text: e })))) : '',
    p.busy && p.phase ? h('p', { class: 'muted small', 'aria-live': 'polite', text: p.phase }) : '',
    p.error ? h('div', { class: 'callout callout-warn' }, icon('alert'), h('div', { text: p.error })) : '');
}

// ----- ControlMap tenant migration -----
// Same two-key shape as the ScalePad CS tenant migration. What differs is that every ControlMap
// object is client-scoped, so the client pairing is the first step rather than an option, and
// that several things a record names — frameworks, users, control sets — cannot be created
// through the API, so the preflight exists to say so before anything is written.

const CMT_OBJECTS = {
  controls: 'Controls',
  policies: 'Policies',
  procedures: 'Procedures',
  governance: 'Governance',
  assessmentAnswers: 'Assessment answers',
};

function cmtState() {
  if (!state.cmTenant) {
    state.cmTenant = {
      keyed: false, clients: null, loading: false, error: null,
      sourceId: '', destId: '', objects: new Set(Object.keys(CMT_OBJECTS)),
      preflight: null, busy: false, phase: '', result: null, dryRun: null,
    };
  }
  return state.cmTenant;
}

const rerenderCmt = () => {
  if (state.view === 'utility' && state.utilityId === 'controlmap-tenant') renderUtility();
};

async function cmtSaveKey() {
  const input = $('cmtKeyInput');
  const apiKey = input?.value.trim();
  const t = cmtState();
  t.busy = true;
  t.error = null;
  rerenderCmt();
  const res = await send({ type: 'TENANT_SET_SOURCE_KEY', apiKey, probe: 'controlmap' });
  t.busy = false;
  if (!res.ok) { t.error = res.error || 'That key was not accepted for ControlMap.'; return rerenderCmt(); }
  t.keyed = true;
  if (res.data?.sameTenant) t.error = 'That is the same key as the destination — source and destination would be the same tenant.';
  t.clients = null;
  rerenderCmt();
  cmtLoadClients();
}

async function cmtLoadClients() {
  const t = cmtState();
  if (t.loading) return;
  t.loading = true;
  t.error = null;
  rerenderCmt();
  const load = startLoad('cmt-load', { title: 'Loading ControlMap clients' });
  load.progress(0, 'Reading clients from both ControlMap tenants…');
  const res = await send({ type: 'CMT_CLIENTS' });
  t.loading = false;
  if (!res.ok) { t.error = res.error; load.fail('Could not read ControlMap clients · ' + res.error); return rerenderCmt(); }
  load.finish((res.data?.source || []).length + ' source and ' + (res.data?.dest || []).length + ' destination clients loaded');
  t.clients = res.data;
  // Offer the obvious pairing, which the user can override.
  if (!t.sourceId && t.clients.source?.length) t.sourceId = t.clients.source[0].id;
  cmtAutoMatch();
  rerenderCmt();
}

function cmtAutoMatch() {
  const t = cmtState();
  const src = (t.clients?.source || []).find((c) => c.id === t.sourceId);
  if (!src || t.destId) return;
  const hit = (t.clients?.dest || []).find((c) => window.Propel.normName(c.name) === window.Propel.normName(src.name));
  if (hit) t.destId = hit.id;
}

async function cmtRunPreflight() {
  const t = cmtState();
  if (!t.sourceId || !t.destId) { t.error = 'Choose a source client and a destination client first.'; return rerenderCmt(); }
  t.busy = true;
  t.error = null;
  t.preflight = null;
  t.result = null;
  rerenderCmt();
  const res = await send({ type: 'CMT_PREFLIGHT', payload: { sourceClientId: t.sourceId, destClientId: t.destId } });
  t.busy = false;
  if (!res.ok) t.error = res.error; else t.preflight = res.data;
  rerenderCmt();
}

async function cmtRun(dryRun) {
  const t = cmtState();
  const src = (t.clients?.source || []).find((c) => c.id === t.sourceId);
  const dst = (t.clients?.dest || []).find((c) => c.id === t.destId);
  if (!src || !dst || !t.objects.size) return;
  if (!dryRun && !confirm('Copy ' + [...t.objects].map((k) => CMT_OBJECTS[k]).join(', ') + '\n\nfrom "' + src.name + '" into "' + dst.name + '"?\n\nThis creates records in the destination ControlMap tenant.')) return;
  if (!startJob('controlmap-tenant', {
    title: dryRun ? 'ControlMap dry run' : 'ControlMap tenant migration',
    read: () => {
      const pr = jobProgress('controlmap-tenant');
      return { running: !!t.busy, done: t.busy ? (pr?.done || 0) : 1, total: t.busy ? (pr?.total || 1) : 1,
        status: t.busy ? src.name + ' → ' + dst.name + ' · ' + (pr?.text || t.phase || 'working') : t.error ? 'Failed · ' + t.error : 'Finished · ' + src.name + ' → ' + dst.name,
        tone: t.error ? 'failed' : '' };
    },
    openDetails: () => openUtilityById('controlmap-tenant'),
    isOpen: () => state.view === 'utility' && state.utilityId === 'controlmap-tenant',
  })) return;
  t.busy = true;
  t.error = null;
  t.phase = 'starting…';
  if (dryRun) t.dryRun = null; else t.result = null;
  rerenderCmt();
  const res = await send({ type: 'CMT_MIGRATE_CLIENT', payload: {
    source: { id: src.id, name: src.name }, dest: { id: dst.id, name: dst.name },
    objects: [...t.objects], dryRun: !!dryRun,
  } });
  t.busy = false;
  t.phase = '';
  if (!res.ok) { t.error = res.error; return rerenderCmt(); }
  if (dryRun) t.dryRun = res.data; else { t.result = res.data; await recordEvent('ControlMap tenant migration', src.name + ' → ' + dst.name); }
  rerenderCmt();
}

function cmtCountsBlock(title, data) {
  const rows = Object.entries(data.counts || {});
  return h('div', { class: 'callout callout-info', style: 'display:block' }, icon('check'),
    h('div', {},
      h('strong', { text: title }),
      rows.length
        ? h('div', { class: 'client-list', style: 'margin-top:6px' }, ...rows.map(([k, c]) => h('div', { class: 'review-item' },
          h('span', { class: 'review-main' }, h('strong', { text: CMT_OBJECTS[k] || k }),
            h('small', { text: c.created + ' created · ' + c.updated + ' updated · ' + c.skipped + ' skipped · ' + c.failed + ' failed' })))))
        : h('p', { class: 'muted small', text: 'Nothing matched the selected types.' }),
      ...(data.notes || []).map((n) => h('p', { class: 'muted small', text: n })),
      ...(data.errors || []).slice(0, 10).map((e) => h('p', { class: 'muted small', text: e })),
      (data.errors || []).length > 10 ? h('p', { class: 'muted small', text: '…and ' + (data.errors.length - 10) + ' more.' }) : ''));
}

function renderControlMapTenant() {
  const t = cmtState();
  const clientSelect = (which, value) => {
    const select = h('select', { class: 'input', 'aria-label': which === 'source' ? 'Source client' : 'Destination client' });
    select.appendChild(h('option', { value: '', text: 'Select a client…' }));
    for (const c of t.clients?.[which] || []) select.appendChild(h('option', { value: c.id, text: c.name }));
    select.value = value || '';
    select.addEventListener('change', () => {
      if (which === 'source') { t.sourceId = select.value; t.destId = ''; cmtAutoMatch(); } else t.destId = select.value;
      t.preflight = null; t.dryRun = null; t.result = null;
      rerenderCmt();
    });
    return select;
  };

  const keyInput = h('input', { id: 'cmtKeyInput', class: 'input', type: 'password', autocomplete: 'off', spellcheck: 'false', placeholder: 'Source tenant ControlMap API key' });

  return h('div', {},
    h('section', { class: 'card' },
      h('h2', { class: 'card-title', text: 'Source tenant' }),
      h('p', { class: 'muted', text: 'Paste the API key for the tenant you are copying from. It is kept for this browser session only. The destination is the tenant whose key is saved in Settings.' }),
      h('div', { class: 'field', style: 'margin-top:10px' }, keyInput),
      h('div', { class: 'btn-row' },
        h('button', { class: 'btn btn-primary', type: 'button', disabled: t.busy, onclick: cmtSaveKey }, t.busy ? 'Checking…' : 'Save & Test'),
        t.keyed ? h('button', { class: 'btn btn-secondary', type: 'button', disabled: t.busy, onclick: () => { t.clients = null; cmtLoadClients(); } }, 'Reload clients') : '')),

    t.clients ? h('section', { class: 'card' },
      h('h2', { class: 'card-title', text: 'Client pair' }),
      h('p', { class: 'muted', text: 'Every ControlMap record belongs to a client, so a run copies one client into one client.' }),
      h('div', { class: 'field', style: 'margin-top:10px' }, h('label', { class: 'field-label', text: 'From (source tenant)' }), clientSelect('source', t.sourceId)),
      h('div', { class: 'field' }, h('label', { class: 'field-label', text: 'Into (destination tenant)' }), clientSelect('dest', t.destId)),
      h('div', { style: 'margin-top:10px' }, ...Object.entries(CMT_OBJECTS).map(([key, label]) => {
        const box = h('input', { type: 'checkbox', disabled: t.busy });
        box.checked = t.objects.has(key);
        box.addEventListener('change', () => { box.checked ? t.objects.add(key) : t.objects.delete(key); rerenderCmt(); });
        return h('label', { class: 'toggle-chip' }, box, label);
      })),
      h('div', { class: 'btn-row' },
        h('button', { class: 'btn btn-secondary', type: 'button', disabled: t.busy || !t.sourceId || !t.destId, onclick: cmtRunPreflight }, t.busy ? 'Working…' : 'Check readiness'),
        h('button', { class: 'btn btn-secondary', type: 'button', disabled: t.busy || !t.preflight, onclick: () => cmtRun(true) }, 'Dry run'),
        h('button', { class: 'btn btn-primary', type: 'button', disabled: t.busy || !t.dryRun, onclick: () => cmtRun(false) }, 'Migrate'))) : '',

    t.preflight ? h('div', { class: 'callout callout-info', style: 'display:block' }, icon('alert'),
      h('div', {},
        h('strong', { text: 'In the source client' }),
        h('p', { class: 'muted small', text: Object.entries(t.preflight.counts).map(([k, n]) => n + ' ' + (CMT_OBJECTS[k] || k).toLowerCase()).join(' · ') }),
        t.preflight.missing.frameworks.length ? h('p', { class: 'muted small', text: 'Frameworks missing in the destination: ' + t.preflight.missing.frameworks.join(', ') }) : '',
        t.preflight.missing.controlSets.length ? h('p', { class: 'muted small', text: 'Control sets missing in the destination: ' + t.preflight.missing.controlSets.join(', ') }) : '',
        t.preflight.missing.controlFamilies.length ? h('p', { class: 'muted small', text: 'Control families missing in the destination: ' + t.preflight.missing.controlFamilies.join(', ') }) : '',
        ...(t.preflight.notes || []).map((n) => h('p', { class: 'muted small', text: n })))) : '',

    t.dryRun ? cmtCountsBlock('Dry run — nothing was written', t.dryRun) : '',
    t.result ? cmtCountsBlock('Migration complete', t.result) : '',
    t.busy && t.phase ? h('p', { class: 'muted small', text: t.phase }) : '',
    t.error ? h('div', { class: 'callout callout-warn' }, icon('alert'), h('div', { text: t.error })) : '');
}

// ----- Executive Report Studio (deliverable → branded Word report) -----
// Reads one ScalePad CS deliverable (sections, components and their last snapshot) and writes a
// short, plain-language .docx for a non-technical reader (report-editorial.js), with the meeting's agenda,
// a recap of the previous meeting and the decisions needed. Nothing is written to ScalePad CS.
// The brand kit is saved locally so the operator sets it up once.

const REPORT_BRAND_KEY = 'reportBrandKit';
const REPORT_FONTS = ['Calibri', 'Aptos', 'Arial', 'Segoe UI', 'Helvetica', 'Georgia', 'Cambria', 'Garamond', 'Verdana', 'Trebuchet MS', 'Century Gothic', 'Tahoma'];
const REPORT_BRAND_DEFAULT = {
  company: '', preparedBy: '', logo: null, primary: '#0A1C2B', accent: '#489D7E', headFont: 'Georgia', bodyFont: 'Calibri',
  headerText: '', footerText: '', confidentiality: 'Confidential: prepared for the named client only.', closing: '',
};

function reportState() {
  if (!state.report) {
    state.report = {
      brand: null, clients: null, clientsLoading: false, search: '', clientId: '', clientName: '',
      deliverables: null, delivLoading: false, deliverableId: '', deliverable: null, delivBusy: false, sections: new Set(),
      options: { page: navigator.language && /^en-US/i.test(navigator.language) ? 'letter' : 'a4', execSummary: true, appendix: false, kicker: '', date: '' },
      meetings: null, meetingsLoading: false, thisId: '', prevId: '', meetingBusy: false,
      meeting: { when: '', attendees: '', agenda: '', previousTitle: '', previousWhen: '', recap: '', actions: [], next: '' },
      busy: false, error: null, done: null,
    };
  }
  return state.report;
}
const rerenderReport = () => { if (state.view === 'utility' && state.utilityId === 'report-studio') { const y = $('main').scrollTop; renderUtility(); $('main').scrollTop = y; } };

async function reportLoadBrand() {
  const r = reportState();
  const got = await chrome.storage.local.get(REPORT_BRAND_KEY);
  r.brand = { ...REPORT_BRAND_DEFAULT, ...(got[REPORT_BRAND_KEY] || {}) };
  rerenderReport();
}
let reportSaveTimer = null;
function reportSaveBrand() {
  clearTimeout(reportSaveTimer);
  reportSaveTimer = setTimeout(() => chrome.storage.local.set({ [REPORT_BRAND_KEY]: reportState().brand }), 300);
}

async function reportLoadClients() {
  const r = reportState();
  r.clientsLoading = true;
  rerenderReport();
  const res = await send({ type: 'LIST_LMX_CLIENTS' });
  r.clientsLoading = false;
  if (res.ok) r.clients = (res.data || []).map((x) => ({ id: x.id, name: x.label || x.name || x.id })).sort((a, b) => a.name.localeCompare(b.name));
  else r.error = res.error || 'Could not load clients.';
  rerenderReport();
}

async function reportPickClient(id) {
  const r = reportState();
  r.clientId = id;
  r.clientName = (r.clients || []).find((c) => c.id === id)?.name || '';
  r.deliverables = null; r.deliverableId = ''; r.deliverable = null; r.done = null; r.error = null;
  r.meetings = null; r.thisId = ''; r.prevId = '';
  r.meeting = { when: '', attendees: '', agenda: '', previousTitle: '', previousWhen: '', recap: '', actions: [], next: '' };
  if (!id) return rerenderReport();
  reportLoadMeetings(id);
  r.delivLoading = true;
  rerenderReport();
  const res = await send({ type: 'REPORT_DELIVERABLES', payload: { clientId: id } });
  r.delivLoading = false;
  if (res.ok) r.deliverables = res.data;
  else r.error = res.error;
  rerenderReport();
}

async function reportPickDeliverable(id) {
  const r = reportState();
  r.deliverableId = id; r.deliverable = null; r.done = null; r.error = null;
  if (!id) return rerenderReport();
  r.delivBusy = true;
  rerenderReport();
  const res = await send({ type: 'REPORT_DELIVERABLE', payload: { id } });
  r.delivBusy = false;
  if (res.ok) {
    r.deliverable = res.data;
    r.sections = new Set((res.data.sections || []).map((s) => s.id));
  } else r.error = res.error;
  rerenderReport();
}

// ProseMirror → one line per paragraph or list item (proseText flattens to a single line).
function reportProseLines(json) {
  let doc = json;
  if (typeof json === 'string') { const t = json.trim(); if (!t.startsWith('{')) return t ? t.split(/\r?\n/) : []; try { doc = JSON.parse(t); } catch { return []; } }
  const lines = [];
  const text = (n) => (n.type === 'text' ? n.text || '' : n.type === 'hardBreak' ? ' ' : (n.content || []).map(text).join(''));
  const walk = (n) => {
    if (!n) return;
    if (/^(paragraph|heading)$/.test(n.type)) { const t = text(n).replace(/\s+/g, ' ').trim(); if (t) lines.push(t); return; }
    (n.content || []).forEach(walk);
  };
  walk(doc);
  return lines;
}
const reportWhen = (iso) => (iso ? new Date(iso).toLocaleString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : '');
const reportDay = (iso, utc) => (iso ? new Date(iso).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', ...(utc ? { timeZone: 'UTC' } : {}) }) : '');

async function reportLoadMeetings(clientId) {
  const r = reportState();
  r.meetingsLoading = true;
  const res = await send({ type: 'REPORT_MEETINGS', payload: { clientId } });
  if (r.clientId !== clientId) return;
  r.meetingsLoading = false;
  r.meetings = res.ok ? res.data : [];
  // This meeting: the next one coming up, else the latest. Previous: the latest completed one before it.
  const now = Date.now();
  const timed = r.meetings.filter((m) => m.starts_at);
  const upcoming = timed.filter((m) => Date.parse(m.starts_at) >= now - 12 * 36e5).sort((a, z) => a.starts_at.localeCompare(z.starts_at))[0];
  const cur = upcoming || timed[0] || null;
  const prev = timed.filter((m) => m.id !== cur?.id && m.is_complete && (!cur || m.starts_at < cur.starts_at))[0] || null;
  await Promise.all([reportPickMeeting('this', cur?.id || ''), reportPickMeeting('prev', prev?.id || '')]);
}

async function reportPickMeeting(which, id) {
  const r = reportState();
  const m = r.meeting;
  if (which === 'this') { r.thisId = id; if (!id) { m.when = ''; m.agenda = ''; m.attendees = ''; } }
  else { r.prevId = id; if (!id) { m.previousTitle = ''; m.previousWhen = ''; m.recap = ''; m.actions = []; } }
  if (!id) return rerenderReport();
  r.meetingBusy = true;
  rerenderReport();
  const res = await send({ type: 'REPORT_MEETING_DETAIL', payload: { id } });
  r.meetingBusy = false;
  if (!res.ok) { r.error = 'Could not read that meeting: ' + (res.error || 'unknown error'); return rerenderReport(); }
  const x = res.data;
  if (which === 'this' && r.thisId === id) {
    m.when = reportWhen(x.starts_at);
    m.agenda = (x.agenda ? String(x.agenda).split(/\r?\n/) : reportProseLines(x.agenda_json)).map((l) => l.trim()).filter(Boolean).join('\n');
    m.attendees = x.attendees.length ? 'With ' + x.attendees.slice(0, 8).join(', ') : '';
  }
  if (which === 'prev' && r.prevId === id) {
    m.previousTitle = x.title; m.previousWhen = reportDay(x.starts_at);
    m.recap = x.notes.flatMap((n) => reportProseLines(n.description_json)).join('\n');
    m.actions = x.tasks.map((t) => ({ title: t.title, done: t.done, who: t.who, due: t.due_at ? 'due ' + reportDay(t.due_at, true) : '' }));
  }
  rerenderReport();
}

function reportReadLogo(file) {
  const r = reportState();
  if (!file) return;
  if (file.size > 8 * 1024 * 1024) { r.error = 'That logo is over 8 MB. Use a smaller PNG, JPG or SVG.'; return rerenderReport(); }
  const url = URL.createObjectURL(file);
  const img = new Image();
  img.onload = () => {
    // Re-encode as PNG (SVG and WebP included) at a print-friendly size; Word needs pixels it can embed.
    const w0 = img.naturalWidth || 600; const h0 = img.naturalHeight || 200;
    const scale = Math.min(1, 1400 / w0, 700 / h0) || 1;
    const svgBoost = /svg/i.test(file.type) ? Math.min(3, 1400 / w0) : 1;
    const s = Math.max(scale, Math.min(svgBoost, 3));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(w0 * s)); c.height = Math.max(1, Math.round(h0 * s));
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    URL.revokeObjectURL(url);
    r.brand.logo = { dataUrl: c.toDataURL('image/png'), width: c.width, height: c.height, name: file.name };
    reportSaveBrand();
    rerenderReport();
  };
  img.onerror = () => { URL.revokeObjectURL(url); r.error = 'That file could not be read as an image.'; rerenderReport(); };
  img.src = url;
}

function reportFileName(r) {
  const clean = (s) => String(s || '').replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim();
  return (clean(r.clientName || r.deliverable?.client?.name) + ' - ' + clean(r.deliverable?.name || 'Report')).slice(0, 150) + '.docx';
}

async function reportGenerate() {
  const r = reportState();
  if (!r.deliverable || !r.sections.size) return;
  r.busy = true; r.error = null; r.done = null;
  rerenderReport();
  const load = startLoad('report-studio', { title: 'Creating the Word report' });
  load.progress(0, 'Laying out ' + r.sections.size + ' section(s)…');
  await new Promise((res) => setTimeout(res, 30));
  try {
    const b = r.brand;
    let logo = null;
    if (b.logo?.dataUrl) {
      const bin = atob(b.logo.dataUrl.split(',')[1]);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      logo = { bytes, ...window.ReportDocx.imageSize(bytes) };
    }
    const m = r.meeting;
    const out = window.ReportEditorial.build({
      deliverable: r.deliverable,
      brand: {
        company: b.company.trim(), preparedBy: b.preparedBy.trim() || b.company.trim(), logo,
        colors: { primary: b.primary, accent: b.accent }, fonts: { head: b.headFont, body: b.bodyFont },
        headerText: b.headerText.trim(), footerText: b.footerText.trim(), confidentiality: b.confidentiality.trim(), closing: b.closing.trim(),
      },
      options: {
        page: r.options.page, execSummary: r.options.execSummary, appendix: r.options.appendix,
        kicker: r.options.kicker.trim() || undefined, date: r.options.date.trim() || undefined,
        sectionIds: (r.deliverable.sections || []).filter((s) => r.sections.has(s.id)).map((s) => s.id),
      },
      meeting: { when: m.when.trim(), attendees: m.attendees.trim(), agenda: m.agenda, previousTitle: m.previousTitle.trim(), previousWhen: m.previousWhen.trim(), recap: m.recap, actions: m.actions, next: '' },
    });
    const name = reportFileName(r);
    const a = h('a', { href: URL.createObjectURL(new Blob([out.bytes], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' })), download: name });
    document.body.appendChild(a); a.click(); a.remove();
    r.done = { name, size: out.bytes.length, sections: out.sections, warnings: out.warnings };
    load.finish('Word report ready · ' + name);
    await recordEvent('Created a Word report', (r.deliverable.name || '') + ' → ' + (r.clientName || ''));
    showToast('Downloaded ' + name);
  } catch (e) {
    r.error = 'Could not create the report: ' + (e?.message || e);
    load.fail(r.error);
  }
  r.busy = false;
  rerenderReport();
}

function reportMeetingCard(r) {
  const m = r.meeting;
  const meetSel = (which, label) => {
    const sel = h('select', { class: 'input', 'aria-label': label, disabled: r.meetingsLoading });
    sel.appendChild(h('option', { value: '', text: r.meetingsLoading ? 'Loading meetings…' : (r.meetings || []).length ? 'None' : 'No meetings for this client' }));
    for (const x of r.meetings || []) sel.appendChild(h('option', { value: x.id, text: x.title + (x.starts_at ? ' · ' + new Date(x.starts_at).toLocaleDateString() : '') + (x.is_complete ? ' · done' : '') }));
    sel.value = which === 'this' ? r.thisId : r.prevId;
    sel.addEventListener('change', () => reportPickMeeting(which, sel.value));
    return h('div', { class: 'field' }, h('label', { class: 'field-label', text: label }), sel);
  };
  // What the meeting pages will be filled with; the text itself is edited in Word.
  const n = (k) => String(m[k] || '').split(/\n/).filter((x) => x.trim()).length;
  const found = [
    r.thisId ? (n('agenda') ? n('agenda') + ' agenda item' + (n('agenda') === 1 ? '' : 's') : 'the standard agenda') : '',
    r.prevId ? (n('recap') ? 'a recap from the previous meeting’s note' : 'a recap to fill in') : '',
    m.actions.length ? m.actions.length + ' action' + (m.actions.length === 1 ? '' : 's') + ' from last time' : '',
  ].filter(Boolean);
  return h('section', { class: 'card' },
    h('h2', { class: 'card-title', text: 'Meeting' }),
    h('p', { class: 'muted small', text: 'The agenda, recap, actions from last time, decisions and next steps come from these meetings and the deliverable. Anything missing is left as a placeholder to fill in. Edit the wording in Word.' }),
    h('div', { style: 'display:grid;grid-template-columns:1fr 1fr;gap:0 10px' }, meetSel('this', 'This meeting'), meetSel('prev', 'Previous meeting')),
    r.meetingBusy ? h('p', { class: 'muted small', text: 'Reading the meeting…' }) : found.length ? h('p', { class: 'muted small', text: 'The report will include ' + found.join(', ') + '.' }) : '');
}

function renderReportStudio() {
  const r = reportState();
  if (!r.brand) { queueMicrotask(reportLoadBrand); return h('p', { class: 'muted', text: 'Loading…' }); }
  if (!r.clients && !r.clientsLoading && !r.error) queueMicrotask(reportLoadClients);
  const b = r.brand;

  const text = (label, key, placeholder, help) => {
    const input = h('input', { class: 'input', type: 'text', value: b[key] || '', placeholder: placeholder || '', 'aria-label': label });
    input.addEventListener('input', () => { b[key] = input.value; reportSaveBrand(); });
    input.addEventListener('change', rerenderReport);
    return h('div', { class: 'field' }, h('label', { class: 'field-label', text: label }), input, help ? h('span', { class: 'field-help', text: help }) : '');
  };
  const color = (label, key) => {
    const pick = h('input', { type: 'color', value: /^#[0-9a-f]{6}$/i.test(b[key]) ? b[key] : '#000000', 'aria-label': label, style: 'width:42px;height:34px;padding:0;border:1px solid var(--line-strong);border-radius:6px;background:none;cursor:pointer' });
    const hexIn = h('input', { class: 'input', type: 'text', value: b[key], 'aria-label': label + ' hex', style: 'flex:1;font-family:ui-monospace,monospace' });
    pick.addEventListener('input', () => { b[key] = pick.value.toUpperCase(); hexIn.value = b[key]; reportSaveBrand(); });
    pick.addEventListener('change', rerenderReport);
    hexIn.addEventListener('change', () => { const v = hexIn.value.trim().replace(/^#?/, '#'); if (/^#[0-9a-f]{6}$/i.test(v)) { b[key] = v.toUpperCase(); reportSaveBrand(); } rerenderReport(); });
    return h('div', { class: 'field' }, h('label', { class: 'field-label', text: label }), h('div', { style: 'display:flex;gap:8px;align-items:center' }, pick, hexIn));
  };
  const font = (label, key) => {
    const sel = h('select', { class: 'input', 'aria-label': label });
    for (const f of REPORT_FONTS) sel.appendChild(h('option', { value: f, text: f }));
    sel.value = b[key];
    sel.addEventListener('change', () => { b[key] = sel.value; reportSaveBrand(); rerenderReport(); });
    return h('div', { class: 'field' }, h('label', { class: 'field-label', text: label }), sel);
  };

  const logoInput = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/svg+xml,image/webp', style: 'display:none' });
  logoInput.addEventListener('change', () => reportReadLogo(logoInput.files[0]));

  // A small cover preview, so colours and fonts can be judged before creating the file.
  const onDark = (hexv) => { const m = /^#?([0-9a-f]{6})$/i.exec(hexv || ''); if (!m) return '#fff'; const n = parseInt(m[1], 16); const l = (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255; return l > 0.6 ? '#1F2937' : '#FFFFFF'; };
  const preview = h('div', { style: `border:1px solid var(--line-strong);border-radius:8px;overflow:hidden;background:#fff;margin-top:6px;font-family:'${b.bodyFont}',sans-serif` },
    h('div', { style: 'padding:10px 12px;min-height:30px;display:flex;align-items:center' },
      b.logo?.dataUrl ? h('img', { src: b.logo.dataUrl, alt: 'Logo', style: 'max-height:30px;max-width:150px' }) : h('strong', { text: b.company || 'Your company', style: `color:${b.primary};font-family:'${b.headFont}',sans-serif` })),
    h('div', { style: `background:${b.primary};color:${onDark(b.primary)};padding:16px 14px 12px` },
      h('div', { text: (r.options.kicker || 'Business review').toUpperCase(), style: 'font-size:9px;letter-spacing:.12em;font-weight:700;opacity:.75' }),
      h('div', { text: r.deliverable?.name || 'Quarterly Business Review', style: `font-family:'${b.headFont}',sans-serif;font-weight:700;font-size:18px;line-height:1.15;margin-top:6px` }),
      h('div', { text: r.clientName || 'Client name', style: 'font-size:12px;opacity:.9;margin-top:2px' })),
    h('div', { style: `height:5px;background:${b.accent}` }),
    h('div', { style: 'padding:8px 12px;display:flex;gap:8px' },
      ...['Total assets', 'Supported users', 'Open initiatives'].map((t, i) => h('div', { style: `flex:1;background:#F4F6F8;border-left:3px solid ${i === 1 ? b.accent : b.primary};padding:5px 7px` },
        h('div', { text: ['180', '35', '14'][i], style: `font-weight:700;font-size:13px;color:${b.primary};font-family:'${b.headFont}',sans-serif` }),
        h('div', { text: t.toUpperCase(), style: 'font-size:7px;color:#6B7280;font-weight:700;letter-spacing:.05em' })))));

  // Client and deliverable pickers
  const q = r.search.trim().toLowerCase();
  const clients = (r.clients || []).filter((c) => !q || c.name.toLowerCase().includes(q));
  const search = h('input', { class: 'input', type: 'search', value: r.search, placeholder: 'Search clients…', 'aria-label': 'Search clients' });
  search.addEventListener('input', () => { r.search = search.value; clearTimeout(search._t); search._t = setTimeout(() => { rerenderReport(); const el = document.querySelector('input[aria-label="Search clients"]'); if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } }, 200); });
  const clientSel = h('select', { class: 'input', 'aria-label': 'Client' });
  clientSel.appendChild(h('option', { value: '', text: r.clientsLoading ? 'Loading clients…' : (clients.length + ' client' + (clients.length === 1 ? '' : 's') + (q ? ' match' : '') + ' · select one…') }));
  for (const c of clients.slice(0, 500)) clientSel.appendChild(h('option', { value: c.id, text: c.name }));
  if (r.clientId && !clients.some((c) => c.id === r.clientId)) clientSel.appendChild(h('option', { value: r.clientId, text: r.clientName }));
  clientSel.value = r.clientId;
  clientSel.addEventListener('change', () => reportPickClient(clientSel.value));

  const delivSel = h('select', { class: 'input', 'aria-label': 'Deliverable', disabled: !r.clientId || r.delivLoading });
  delivSel.appendChild(h('option', { value: '', text: r.delivLoading ? 'Loading deliverables…' : !r.clientId ? 'Choose a client first' : (r.deliverables || []).length ? 'Select a deliverable…' : 'This client has no deliverables' }));
  for (const d of r.deliverables || []) delivSel.appendChild(h('option', { value: d.id, text: d.name + ' · ' + (d.status || '') + (d.updated_at ? ' · ' + new Date(d.updated_at).toLocaleDateString() : '') }));
  delivSel.value = r.deliverableId;
  delivSel.addEventListener('change', () => reportPickDeliverable(delivSel.value));

  const secs = (r.deliverable?.sections || []).slice().sort((a, b2) => (a.display_order ?? 0) - (b2.display_order ?? 0));
  const stale = secs.flatMap((s) => s.components || []).filter((c) => c.snapshot_status && c.snapshot_status !== 'Succeeded');
  const lastSnap = secs.flatMap((s) => s.components || []).map((c) => c.last_snapshot_at).filter(Boolean).sort().pop();

  const opt = (label, key, help) => {
    const box = h('input', { type: 'checkbox' });
    box.checked = !!r.options[key];
    box.addEventListener('change', () => { r.options[key] = box.checked; });
    return h('label', { class: 'toggle-chip', title: help || '' }, box, label);
  };
  const pageSel = h('select', { class: 'input', 'aria-label': 'Page size' });
  pageSel.appendChild(h('option', { value: 'letter', text: 'US Letter' }));
  pageSel.appendChild(h('option', { value: 'a4', text: 'A4' }));
  pageSel.value = r.options.page;
  pageSel.addEventListener('change', () => { r.options.page = pageSel.value; });
  const optText = (label, key, placeholder) => {
    const input = h('input', { class: 'input', type: 'text', value: r.options[key], placeholder, 'aria-label': label });
    input.addEventListener('input', () => { r.options[key] = input.value; });
    return h('div', { class: 'field' }, h('label', { class: 'field-label', text: label }), input);
  };

  setActionBar({
    info: r.deliverable ? r.sections.size + ' of ' + secs.length + ' sections' : 'Choose a deliverable',
    sub: r.deliverable ? reportFileName(r) : '',
    actions: [{ label: r.busy ? 'Creating…' : 'Create Word report', kind: 'primary', disabled: r.busy || !r.deliverable || !r.sections.size, onClick: reportGenerate }],
  });

  return h('div', {},
    h('section', { class: 'card' },
      h('h2', { class: 'card-title', text: 'Brand kit' }),
      h('p', { class: 'muted small', text: 'Saved on this computer and used for every report. The logo appears on the cover and in the page header.' }),
      h('div', { class: 'field' }, h('span', { class: 'field-label', text: 'Logo' }),
        h('div', { class: 'btn-row', style: 'margin-top:0' },
          h('button', { class: 'btn btn-secondary', type: 'button', onclick: () => logoInput.click() }, b.logo ? 'Replace logo' : 'Upload logo'),
          b.logo ? h('button', { class: 'link-btn', type: 'button', onclick: () => { b.logo = null; reportSaveBrand(); rerenderReport(); } }, 'Remove') : ''),
        h('span', { class: 'field-help', text: b.logo ? (b.logo.name || 'Logo') + ' · ' + b.logo.width + '×' + b.logo.height + ' px' : 'PNG, JPG or SVG. A wide logo on a transparent background prints best.' }), logoInput),
      text('Company name', 'company', 'Northwind IT Partners', 'Shown on the cover as “Prepared by” and in the footer.'),
      h('div', { style: 'display:grid;grid-template-columns:1fr 1fr;gap:0 10px' }, color('Primary colour', 'primary'), color('Accent colour', 'accent'), font('Heading font', 'headFont'), font('Body font', 'bodyFont')),
      h('span', { class: 'field-help', text: 'Pick fonts installed wherever the report is opened and printed. Georgia headings with Calibri text give the magazine look and are safe everywhere.' }),
      preview,
      h('details', { class: 'q-weights', style: 'margin-top:10px' }, h('summary', {}, 'Header, footer and closing'),
        text('Header text', 'headerText', 'Client · report name', 'Right side of every page header. Leave blank for the client and report name.'),
        text('Footer text', 'footerText', 'Company · date', 'Left side of every page footer; page numbers sit on the right.'),
        text('Confidentiality line', 'confidentiality', 'Confidential: prepared for the named client only.'),
        text('Closing note', 'closing', 'Questions about anything in this report? We are here to help.', 'A short “Next steps” paragraph at the end. Leave blank for the standard one.'),
        text('Prepared by (if not the company name)', 'preparedBy', 'e.g. Jane Smith, vCIO'))),

    h('section', { class: 'card' },
      h('h2', { class: 'card-title', text: 'Choose a deliverable' }),
      h('div', { class: 'field' }, h('label', { class: 'field-label', text: 'Client' }), search, h('div', { style: 'margin-top:6px' }, clientSel)),
      h('div', { class: 'field' }, h('label', { class: 'field-label', text: 'Deliverable' }), delivSel),
      r.delivBusy ? h('p', { class: 'muted small', text: 'Reading the deliverable…' }) : '',
      r.deliverable ? h('div', {},
        h('p', { class: 'muted small', text: (r.deliverable.status || '') + ' · ' + secs.length + ' sections · ' + secs.reduce((n, s) => n + (s.components || []).length, 0) + ' components' + (lastSnap ? ' · data from ' + new Date(lastSnap).toLocaleString() : '') }),
        stale.length ? h('div', { class: 'callout callout-warn' }, icon('alert'), h('div', { text: stale.length + ' component(s) did not refresh last time (' + stale.slice(0, 4).map((c) => c.component_name).join(', ') + (stale.length > 4 ? '…' : '') + '). Refresh the deliverable in ScalePad CS for current figures; they are noted in the report.' })) : '',
        h('div', { class: 'field' }, h('span', { class: 'field-label', text: 'Sections to include' }),
          h('div', { class: 'btn-row', style: 'margin:0 0 6px' },
            h('button', { class: 'link-btn', type: 'button', onclick: () => { r.sections = new Set(secs.map((s) => s.id)); rerenderReport(); } }, 'All'),
            h('button', { class: 'link-btn', type: 'button', onclick: () => { r.sections = new Set(); rerenderReport(); } }, 'None')),
          h('div', { class: 'type-grid' }, ...secs.map((s) => {
            const box = h('input', { type: 'checkbox' });
            box.checked = r.sections.has(s.id);
            box.addEventListener('change', () => { box.checked ? r.sections.add(s.id) : r.sections.delete(s.id); rerenderReport(); });
            return h('label', { class: 'toggle-chip' }, box, s.name);
          })))) : ''),

    r.deliverable ? h('section', { class: 'card' },
      h('h2', { class: 'card-title', text: 'Report options' }),
      h('div', { style: 'display:grid;grid-template-columns:1fr 1fr;gap:0 10px' },
        h('div', { class: 'field' }, h('label', { class: 'field-label', text: 'Page size' }), pageSel),
        optText('Date on the cover', 'date', new Date().toLocaleDateString('en-US', { month: 'long', year: 'numeric' }))),
      optText('Cover label', 'kicker', 'Business review'),
      h('div', { class: 'type-grid' },
        opt('At a glance page', 'execSummary', 'A one-page scorecard of every chapter, with the decisions needed'),
        opt('Appendix with full detail', 'appendix', 'The full tables and charts after the chapters, for a technical reader')),
      h('p', { class: 'muted small', style: 'margin-top:8px', text: 'Each section becomes a one or two page chapter in plain language: the key numbers, what they mean, and only the top items. Charts are native Word charts you can restyle in Word.' })) : '',

    r.deliverable ? reportMeetingCard(r) : '',

    r.done ? h('div', { class: 'callout callout-info', style: 'display:block' }, icon('check'),
      h('div', {}, h('strong', { text: 'Downloaded ' + r.done.name }),
        h('p', { class: 'muted small', text: r.done.sections + ' section(s) · ' + Math.round(r.done.size / 1024) + ' KB. Open it in Word, review, then print or save as PDF for the client.' }),
        r.done.warnings.length ? h('p', { class: 'muted small', text: 'Notes: ' + r.done.warnings.join(' · ') }) : '')) : '',
    r.error ? h('div', { class: 'callout callout-warn' }, icon('alert'), h('div', { text: r.error })) : '');
}

// ----- Template response types -----
// Adds one response (criterion) to every question of an assessment template that lacks it.
// The payload is the template's own GET echoed back with ids intact, so nothing else moves
// and the answers already recorded against each criterion stay attached.

function templateResponseState() {
  if (!state.tplResponses) {
    state.tplResponses = {
      list: null, loading: false, templateId: '', template: null,
      label: '', choices: null, description: '', publicComment: '', internalComment: '',
      preview: null, busy: false, error: null, done: null, backedUp: false,
    };
  }
  return state.tplResponses;
}

const rerenderTemplateResponses = () => {
  if (state.view === 'utility' && state.utilityId === 'template-responses') renderUtility();
};

function currentResponseLabels(template) {
  // label -> { options, wordings }: a label can appear more than once per question with different wording.
  const counts = new Map();
  for (const category of template?.categories || []) {
    for (const question of category.questions || []) {
      for (const criterion of question.criteria || []) {
        const entry = counts.get(criterion.label_enum) || { options: 0, wordings: new Set() };
        entry.options++;
        entry.wordings.add(String(criterion.description || '').trim().toLowerCase());
        counts.set(criterion.label_enum, entry);
      }
    }
  }
  return [...counts.entries()].map(([name, e]) => [name, e.options, e.wordings.size]).sort((a, b) => b[1] - a[1]);
}

async function loadTemplateResponseTemplate(id) {
  const t = templateResponseState();
  t.templateId = id;
  t.template = null;
  t.preview = null;
  t.done = null;
  t.backedUp = false;
  t.error = null;
  if (!id) return rerenderTemplateResponses();
  t.busy = true;
  rerenderTemplateResponses();
  const res = await send({ type: 'TEMPLATE_GET', payload: { templateId: id } });
  t.busy = false;
  if (!res.ok) t.error = res.error;
  else { t.template = res.data.template; t.choices = res.data.choices; t.label = ''; }
  rerenderTemplateResponses();
}

function downloadTemplateBackup() {
  const t = templateResponseState();
  if (!t.template) return;
  const a = h('a', {
    href: URL.createObjectURL(new Blob([JSON.stringify(t.template, null, 2)], { type: 'application/json' })),
    download: 'assessment-template-' + t.templateId + '-' + new Date().toISOString().slice(0, 10) + '.json',
  });
  document.body.appendChild(a);
  a.click();
  a.remove();
  t.backedUp = true;
  rerenderTemplateResponses();
}

async function previewTemplateResponse() {
  const t = templateResponseState();
  if (!t.label.trim()) { t.error = 'Choose a response to add.'; return rerenderTemplateResponses(); }
  t.busy = true;
  t.error = null;
  t.done = null;
  rerenderTemplateResponses();
  const res = await send({ type: 'TEMPLATE_ADD_RESPONSE', payload: {
    templateId: t.templateId, labelEnum: t.label.trim(), description: t.description.trim(),
    defaultPublicComment: t.publicComment.trim(), defaultInternalComment: t.internalComment.trim(), apply: false,
  } });
  t.busy = false;
  if (!res.ok) t.error = res.error; else t.preview = res.data.stats;
  rerenderTemplateResponses();
}

async function applyTemplateResponse() {
  const t = templateResponseState();
  if (!t.preview?.added) return;
  if (!confirm('Add the response "' + t.label.trim() + '" to ' + t.preview.added + ' question(s) in "' + (t.template?.title || '') + '"?\n\n'
    + 'Existing questions, criteria and their ids are kept, so answers already recorded stay attached. This writes to ScalePad CS.')) return;
  t.busy = true;
  t.error = null;
  rerenderTemplateResponses();
  const load = startLoad('template-response', { title: 'Adding template response' });
  load.progress(0, 'Adding "' + t.label.trim() + '" to ' + t.preview.added + ' question(s)…');
  const res = await send({ type: 'TEMPLATE_ADD_RESPONSE', payload: {
    templateId: t.templateId, labelEnum: t.label.trim(), description: t.description.trim(),
    defaultPublicComment: t.publicComment.trim(), defaultInternalComment: t.internalComment.trim(), apply: true,
  } });
  t.busy = false;
  if (!res.ok) { t.error = res.error; load.fail('Could not add the response · ' + res.error); return rerenderTemplateResponses(); }
  load.finish('Response added to ' + res.data.stats.added + ' question(s)');
  t.done = res.data.stats;
  t.preview = null;
  await recordEvent('Added a template response type', t.label.trim() + ' → ' + (t.template?.title || ''));
  showToast('Added "' + t.label.trim() + '" to ' + res.data.stats.added + ' question' + (res.data.stats.added === 1 ? '' : 's') + '.');
  await loadTemplateResponseTemplate(t.templateId);
}

/**
 * ScalePad's response labels are a closed vocabulary per label type, so this is a choice, not
 * free text. A question can carry the same label more than once (two Acceptable Risk options
 * with different wording), so labels already in the template stay selectable and are marked.
 */
function labelPicker(t) {
  const options = t.choices?.options || [];
  const select = h('select', { class: 'input', 'aria-label': 'Response to add' });
  select.appendChild(h('option', { value: '', text: options.length ? 'Select a response…' : 'No responses available' }));
  for (const option of options) {
    select.appendChild(h('option', {
      value: option.labelEnum,
      text: option.display + (option.alreadyUsed ? ' — in use, adds another option' : ''),
    }));
  }
  select.value = t.label;
  select.addEventListener('change', () => { t.label = select.value; t.preview = null; rerenderTemplateResponses(); });
  const picked = options.find((o) => o.labelEnum === t.label);
  return h('div', { class: 'field' },
    h('label', { class: 'field-label', text: 'Response to add' }), select,
    h('span', { class: 'field-help', text: !options.length
      ? 'Could not read the available responses from ScalePad.'
      : picked?.alreadyUsed
        ? 'This template already uses ' + picked.display + '. Give this one a different description and it’s added as an extra option next to the existing one.'
        : 'ScalePad defines these for the ' + (t.choices.labelTypes.join(', ') || 'default') + ' label set. A label already in use can be added again with different wording.' }));
}

function renderTemplateResponses() {
  const t = templateResponseState();
  if (!t.list && !t.loading) {
    t.loading = true;
    queueMicrotask(async () => {
      const res = await send({ type: 'LIST_TEMPLATE_TITLES' });
      t.loading = false;
      t.list = res.ok ? res.data : [];
      if (!res.ok) t.error = res.error;
      rerenderTemplateResponses();
    });
  }

  const select = h('select', { class: 'input', 'aria-label': 'Assessment template' });
  select.appendChild(h('option', { value: '', text: t.loading ? 'Loading templates…' : 'Select a template…' }));
  for (const tpl of t.list || []) select.appendChild(h('option', { value: tpl.id, text: tpl.title }));
  select.value = t.templateId;
  select.addEventListener('change', () => loadTemplateResponseTemplate(select.value));

  const field = (label, key, placeholder, help) => {
    const input = h('input', { class: 'input', type: 'text', value: t[key], placeholder, 'aria-label': label });
    input.addEventListener('input', () => { t[key] = input.value; });
    return h('div', { class: 'field' }, h('label', { class: 'field-label', text: label }), input,
      help ? h('span', { class: 'field-help', text: help }) : '');
  };

  const labels = t.template ? currentResponseLabels(t.template) : [];
  const questionCount = (t.template?.categories || []).reduce((n, c) => n + (c.questions || []).length, 0);

  return h('div', {},
    h('section', { class: 'card' },
      h('h2', { class: 'card-title', text: 'Choose a template' }),
      h('p', { class: 'muted', text: 'The response is added to every question that does not already have that exact response (same label and description), so different wording adds an extra option. Questions, categories, criteria and their ids are kept exactly as they are, so remediation tips, scoring instructions, default comments, weights, scope and tags survive, and answers already recorded stay attached to their response.' }),
      h('div', { class: 'field', style: 'margin-top:10px' }, select),
      t.template ? h('div', { style: 'margin-top:10px' },
        h('p', { class: 'muted small', text: (t.template.categories || []).length + ' categories · ' + questionCount + ' questions' }),
        h('p', { class: 'muted small', text: 'Response options in use: ' + (labels.length ? labels.map(([name, n, wordings]) => name + ' (' + n + (wordings > 1 ? ', ' + wordings + ' wordings' : '') + ')').join(', ') : 'none') }),
        h('button', { class: 'link-btn', type: 'button', onclick: downloadTemplateBackup },
          t.backedUp ? 'Backup downloaded — download again' : 'Download a backup of this template first')) : ''),

    t.template ? h('section', { class: 'card' },
      h('h2', { class: 'card-title', text: 'New response type' }),
      labelPicker(t),
      field('Description', 'description', 'Needs attention', 'Shown with the response on every question.'),
      field('Default public comment', 'publicComment', 'Optional', 'Inserted into the client-facing comment when this response is chosen.'),
      field('Default internal comment', 'internalComment', 'Optional', 'Internal equivalent, never shown to the client.'),
      h('div', { class: 'btn-row' },
        h('button', { class: 'btn btn-secondary', type: 'button', disabled: t.busy, onclick: previewTemplateResponse }, t.busy ? 'Working…' : 'Preview'),
        h('button', { class: 'btn btn-primary', type: 'button', disabled: t.busy || !t.preview?.added, onclick: applyTemplateResponse }, 'Add response type'))) : '',

    t.preview ? h('div', { class: 'callout callout-info', style: 'display:block' }, icon('alert'),
      h('div', {},
        h('strong', { text: 'Would add "' + t.label.trim() + '" to ' + t.preview.added + ' of ' + t.preview.questions + ' questions' }),
        t.preview.addedAlongside ? h('p', { class: 'muted small', text: t.preview.addedAlongside + ' of these already have a "' + t.label.trim() + '" option with different wording; this one is added next to it.' }) : '',
        h('p', { class: 'muted small', text: t.preview.alreadyPresent + ' question(s) already have this exact response (same label and description) and are left alone. Label types in this template: ' + (t.preview.labelTypes.join(', ') || 'none') + '.' }),
        t.backedUp ? '' : h('p', { class: 'muted small', text: 'No backup downloaded yet.' }))) : '',

    t.done ? h('div', { class: 'callout callout-info', style: 'display:block' }, icon('check'),
      h('div', {}, h('strong', { text: 'Added to ' + t.done.added + ' question' + (t.done.added === 1 ? '' : 's') }),
        h('p', { class: 'muted small', text: 'Check one question in ScalePad CS, then confirm an older assessment still shows its original answers.' }))) : '',

    t.error ? h('div', { class: 'callout callout-warn' }, icon('alert'), h('div', { text: t.error })) : '');
}

// ----- Tenant migration (v1) -----

const TENANT_OBJECTS = {
  initiatives: 'Initiatives', goals: 'Goals', notes: 'Notes', assessments: 'Assessments',
  meetings: 'Meetings', tasks: 'Tasks', agreements: 'Agreements', deliverables: 'Deliverables',
  extras: 'Initiative tags, files, hardware & links', clientTags: 'Client tags', clientTeam: 'Client team',
};
// Account-wide setup, copied once per run (cross-tenant only) and matched by name.
const TENANT_ACCOUNT = {
  tags: 'Tags', statuses: 'Initiative statuses', outcomes: 'Goal outcomes', meetingTypes: 'Meeting types',
  meetingTemplates: 'Meeting templates', taskTemplates: 'Task templates', initiativeTemplates: 'Initiative templates',
  goalTemplates: 'Goal templates', roadmapTemplates: 'Roadmap templates', agreementTemplates: 'Agreement templates',
  deliverableTemplates: 'Deliverable templates',
};

function tenantState() {
  if (!state.tenant) {
    state.tenant = {
      status: null, clients: null, loading: false, error: null, search: '', limit: 40,
      mapping: {}, skipSyncedAgreements: true, selected: new Set(), objects: new Set(Object.keys(TENANT_OBJECTS)), account: new Set(Object.keys(TENANT_ACCOUNT)), ownerId: state.config?.evaluateUserId || null,
      users: null, usersLoading: false, usersError: null, usersAll: false,
      run: { running: false, items: [], done: 0, phase: '' },
      screen: 'main', stack: [], scroll: {}, names: { source: null, dest: null }, ownersTab: 'unmatched', ownerSearch: '', destSearch: '', pendingSelect: null,
    };
  }
  return state.tenant;
}
function rerenderTenant() {
  if (state.view !== 'utility' || state.utilityId !== 'tenant-migration') return;
  const y = $('main').scrollTop;
  renderUtility();
  $('main').scrollTop = y;
}

async function loadTenantStatus() {
  const t = tenantState();
  t.loading = true;
  rerenderTenant();
  const res = await send({ type: 'TENANT_STATUS' });
  t.status = res.ok ? res.data : { hasSourceKey: false };
  t.loading = false;
  if (t.status.hasSourceKey) await loadTenantClients();
  else rerenderTenant();
}

async function loadTenantClients() {
  const t = tenantState();
  const same = !!t.status?.sameTenant;
  const load = startLoad('tenant-load', { title: 'Loading tenants', total: same ? 2 : 4 });
  load.progress(0, 'Reading clients from both tenants…');
  t.loading = true;
  t.error = null;
  rerenderTenant();
  const res = await send({ type: 'TENANT_CLIENTS' });
  t.loading = false;
  if (res.ok) t.clients = res.data;
  else t.error = res.error;
  rerenderTenant();
  if (!res.ok) { load.fail('Could not read the clients · ' + res.error); return; }
  const n = (res.data?.source || []).length;
  let done = 1;
  const step = (label) => () => load.progress(++done, label);
  load.progress(1, n + ' clients found · reading account setup…');
  const parts = [send({ type: 'TENANT_ACCOUNTS' }).then((r) => { if (r.ok) { t.names = r.data; rerenderTenant(); } }).then(step('Account setup read'))];
  if (!same) {
    parts.push(loadTenantTemplates().then(step('Assessment templates read')));
    parts.push(loadTenantUserMatch().then(step('Owners matched')));
  }
  await Promise.all(parts.map((p) => p.catch(() => {})));
  load.finish(n + ' clients loaded from both tenants');
}

async function loadTenantUserMatch() {
  const t = tenantState();
  t.usersLoading = true;
  t.usersError = null;
  rerenderTenant();
  const res = await send({ type: 'TENANT_USER_MATCH' });
  t.usersLoading = false;
  if (res.ok) t.users = res.data;
  else t.usersError = res.error;
  rerenderTenant();
}

function tenantUserMap() {
  const t = tenantState();
  const map = { byId: {}, byEmail: {} };
  for (const r of t.users?.rows || []) {
    if (!r.destId) continue;
    map.byId[r.sourceId] = r.destId;
    if (r.sourceEmail) map.byEmail[r.sourceEmail] = r.destId;
  }
  return map;
}

async function connectTenantSource() {
  const t = tenantState();
  const input = document.getElementById('tenantSourceKey');
  const key = input?.value.trim();
  if (!key) return showToast('Paste the source tenant API key.');
  t.loading = true;
  t.error = null;
  rerenderTenant();
  const res = await send({ type: 'TENANT_SET_SOURCE_KEY', apiKey: key });
  t.loading = false;
  if (!res.ok) { t.error = 'Source key rejected: ' + res.error; rerenderTenant(); return; }
  t.status = { hasSourceKey: true, sameTenant: res.data.sameTenant };
  t.screen = 'main'; t.stack = [];
  await loadTenantClients();
}

function tenantTarget(src) {
  const t = tenantState();
  if (src.id in t.mapping) return t.mapping[src.id] ? t.clients.dest.find((d) => d.id === t.mapping[src.id]) || null : null;
  if (t.status?.sameTenant) return null; // cloning inside one tenant: always pick the destination explicitly
  const n = window.Propel.normName(src.name);
  const hits = t.clients.dest.filter((d) => window.Propel.normName(d.name) === n);
  return hits.length === 1 ? hits[0] : null;
}

// ----- Tenant migration screens -----
// Main screen: direction, settings rows and the client list. Settings, assessment templates, owner
// matching, destination mapping, review and results open as full-panel drill-downs; each one keeps
// its parent's selection, search and scroll so the operator returns to where they were.

const TENANT_SCREEN_TITLES = { main: 'Tenant migration', settings: 'Migration settings', templates: 'Assessment templates', owners: 'Owner matching', review: 'Review migration', results: 'Migration results' };
const tenantScreenTitle = (screen) => TENANT_SCREEN_TITLES[screen] || (screen.startsWith('owner:') ? 'Owner' : screen.startsWith('dest:') ? 'Destination' : 'Tenant migration');

/** Open a drill-down, remembering where the current screen was scrolled. */
function tenantGo(screen) {
  const t = tenantState();
  t.scroll[t.screen] = $('main').scrollTop;
  if (screen !== t.screen) t.stack.push(t.screen);
  t.screen = screen;
  rerenderTenant();
  $('main').scrollTop = t.scroll[screen] && !screen.includes(':') ? t.scroll[screen] : 0;
}
/** Back to the screen this one was opened from, restoring its scroll position. */
function tenantBack() {
  const t = tenantState();
  t.scroll[t.screen] = $('main').scrollTop;
  t.screen = t.stack.pop() || 'main';
  rerenderTenant();
  $('main').scrollTop = t.scroll[t.screen] || 0;
}

const tenantFallbackName = () => {
  const t = tenantState();
  const u = (state.conn.users || []).find((x) => x.user_id === t.ownerId);
  return u ? ((u.first_name || '') + ' ' + (u.last_name || '')).trim() || u.email : null;
};
const tenantUnmatched = () => (tenantState().users?.rows || []).filter((r) => !r.destId);
const tenantNeedsOwner = () => ['assessments', 'initiatives', 'tasks'].some((k) => tenantState().objects.has(k));
const tenantTplPicked = () => { const tp = tenantTplState(); return (tp.list || []).filter((x) => tp.selected.has(x.id) && tenantTplSelectable(x, tp)); };
const tenantPickedClients = () => { const t = tenantState(); return t.clients.source.filter((c) => t.selected.has(c.id) && tenantTarget(c)); };

function tenantDirection() {
  const t = tenantState();
  const long = Math.max((t.names.source || '').length, (t.names.dest || '').length) > 30;
  return h('div', { class: 'direction' + (long ? ' is-long' : ''), role: 'group', 'aria-label': 'Copy direction' },
    h('div', {}, h('strong', { text: t.names.source || 'Source tenant', title: t.names.source || '' }), h('small', { text: 'Source' })),
    icon('arrow-right'),
    h('div', {}, h('strong', { title: t.names.dest || '', text: t.status.sameTenant ? (t.names.dest || 'This tenant') + ' (same tenant)' : t.names.dest || 'Destination tenant' }), h('small', { text: 'Destination' })));
}

function tenantHead(screen) {
  if (screen === 'main') {
    return [h('nav', { class: 'crumbs', 'aria-label': 'Breadcrumb' },
      h('button', { class: 'crumb-link', type: 'button', onclick: () => setView('apps') }, 'Apps'),
      h('span', { class: 'crumb-sep', text: '/' }), h('span', { text: 'ScalePad CS' })),
    h('h1', { class: 'screen-title', id: 'utilityTitle', text: 'Tenant migration' })];
  }
  const t = tenantState();
  const parent = t.stack[t.stack.length - 1] || 'main';
  return [h('button', { class: 'back-link', type: 'button', onclick: tenantBack }, icon('back'), tenantScreenTitle(parent)),
    h('h1', { class: 'screen-title', id: 'utilityTitle', text: screen.startsWith('owner:') ? (t.users?.rows.find((r) => 'owner:' + r.sourceId === screen)?.sourceName || 'Owner')
      : screen.startsWith('dest:') ? 'Destination' : tenantScreenTitle(screen) })];
}

function searchBox(value, placeholder, onInput, key) {
  const input = h('input', { class: 'input', type: 'search', placeholder, 'aria-label': placeholder, value, dataset: { search: key } });
  input.addEventListener('input', () => {
    onInput(input.value);
    const el = document.querySelector('[data-search="' + key + '"]');
    if (el) { el.focus(); el.setSelectionRange(el.value.length, el.value.length); }
  });
  return h('div', { class: 'search-field' }, icon('search'), input);
}

function navRow({ iconName, title, sub, subTone, value, onClick, label }) {
  return h('button', { class: 'nav-row' + (iconName ? '' : ' no-icon') + (value != null ? ' has-value' : ''), type: 'button', onclick: onClick, 'aria-label': label || null },
    iconName ? icon(iconName) : '',
    h('span', { class: 'nav-text' }, h('strong', { text: title }), sub ? h('small', { class: subTone || null, text: sub }) : ''),
    value != null ? h('span', { class: 'nav-value', text: String(value) }) : '',
    icon('chevron'));
}

function renderTenantMigration() {
  const t = tenantState();
  const head = tenantHead(t.screen === 'main' || !t.clients ? 'main' : t.screen);
  if (!t.status) { if (!t.loading) queueMicrotask(loadTenantStatus); clearActionBar(); return [...head, h('p', { class: 'muted', text: 'Loading…' })]; }
  if (!t.status.hasSourceKey) {
    setActionBar({ actions: [{ label: t.loading ? 'Checking…' : 'Connect source', disabled: t.loading, onClick: connectTenantSource }] });
    return [...head, h('section', { class: 'card' },
      h('h2', { class: 'card-title', text: 'Connect the source tenant' }),
      h('p', { class: 'muted', text: 'Data is copied FROM the tenant this key belongs to, INTO the tenant connected in Settings. The key is kept in memory only and cleared when the browser closes.' }),
      h('div', { class: 'field' }, h('label', { class: 'field-label', for: 'tenantSourceKey', text: 'Source tenant API key' }),
        h('input', { id: 'tenantSourceKey', class: 'input', type: 'password', autocomplete: 'off', placeholder: 'Paste the source ScalePad API key', onkeydown: (e) => { if (e.key === 'Enter') connectTenantSource(); } })),
      t.error ? h('div', { class: 'callout callout-warn' }, icon('alert'), h('div', { text: t.error })) : '')];
  }
  if (!t.clients) {
    clearActionBar();
    return [...head, h('p', { class: 'muted', text: t.loading ? 'Loading clients from both tenants…' : '' }),
      t.error ? h('div', { class: 'callout callout-warn' }, icon('alert'), h('div', { text: t.error })) : ''];
  }
  const screen = t.screen;
  const body = screen === 'settings' ? renderTenantSettings()
    : screen === 'templates' ? renderTenantTemplatesScreen()
    : screen === 'owners' ? renderTenantOwners()
    : screen.startsWith('owner:') ? renderTenantOwnerPick(screen.slice(6))
    : screen.startsWith('dest:') ? renderTenantDestPick(screen.slice(5))
    : screen === 'review' ? renderTenantReview()
    : screen === 'results' ? renderTenantResults()
    : renderTenantMain();
  return [...tenantHead(screen), ...body];
}

function renderTenantMain() {
  const t = tenantState();
  const cross = !t.status.sameTenant;
  const tp = tenantTplState();
  const q = window.Propel.normName(t.search);
  const searched = t.clients.source.filter((c) => !q || window.Propel.normName(c.name).includes(q) || window.Propel.normName(tenantTarget(c)?.name || '').includes(q));
  const matchedAll = t.clients.source.filter((c) => tenantTarget(c)).length;
  const filter = t.clientFilter || 'all';
  const rows = searched.filter((c) => filter === 'all' || (filter === 'matched') === !!tenantTarget(c));
  const unmatched = tenantUnmatched().length;
  const ownerSub = t.usersLoading ? 'Comparing users…' : t.usersError ? 'Could not compare users' : !t.users ? '' : unmatched ? unmatched + ' using fallback' : 'All owners matched';
  const settings = h('div', { class: 'nav-list' },
    navRow({ iconName: 'gear', title: 'Migration settings', sub: (cross ? t.account.size + ' setup type' + (t.account.size === 1 ? '' : 's') + ' · ' : '') + t.objects.size + ' data type' + (t.objects.size === 1 ? '' : 's'), onClick: () => tenantGo('settings') }),
    cross ? navRow({ iconName: 'layers', title: 'Assessment templates', sub: tp.loading ? 'Loading…' : tp.error ? 'Could not load templates' : tp.list ? tenantTplPicked().length + ' of ' + tp.list.length + ' selected' : 'Copy templates with this run', subTone: tp.error ? 'is-warn' : null, onClick: () => { tenantGo('templates'); if (!tp.list && !tp.loading) loadTenantTemplates(); } }) : '',
    cross ? navRow({ iconName: 'users', title: 'Owner matching', sub: ownerSub, subTone: unmatched || t.usersError ? 'is-warn' : null, onClick: () => tenantGo('owners') }) : '');

  const shown = rows.slice(0, t.limit);
  const selectable = rows.filter((c) => tenantTarget(c));
  const allShownOn = selectable.length && selectable.every((c) => t.selected.has(c.id));
  const clientSeg = h('div', { class: 'seg seg-3 seg-accent', role: 'tablist', 'aria-label': 'Show clients' },
    ...[['all', 'All', t.clients.source.length], ['matched', 'Matched', matchedAll], ['unmatched', 'Unmatched', t.clients.source.length - matchedAll]].map(([id, label, n]) => h('button', {
      class: 'seg-btn' + (filter === id ? ' is-active' : ''), type: 'button', role: 'tab', 'aria-selected': String(filter === id),
      onclick: () => { t.clientFilter = id; t.limit = 40; rerenderTenant(); } }, label, h('b', { text: String(n) }))));
  const list = h('div', { class: 'pick-list' },
    ...shown.map(renderTenantClientRow),
    !rows.length ? h('p', { class: 'list-empty', text: t.search ? 'No client matches “' + t.search + '”.' : filter === 'matched' ? 'No client has a destination yet.' : filter === 'unmatched' ? 'Every client has a destination.' : 'The source tenant has no clients.' }) : '',
    rows.length > t.limit ? h('button', { class: 'list-more', type: 'button', onclick: () => { t.limit += 40; rerenderTenant(); } }, 'Show more (' + (rows.length - t.limit) + ' left)') : '');

  const running = jobRunning('tenant-migration');
  const picked = tenantPickedClients().length;
  const tplN = cross ? tenantTplPicked().length : 0;
  setActionBar(running ? null : {
    info: t.selected.size + ' selected',
    actions: [{ label: 'Review migration', disabled: !picked && !tplN, title: picked || tplN ? '' : 'Select at least one client with a destination', onClick: () => tenantGo('review') }],
  });
  return [tenantDirection(), settings,
    h('div', { class: 'list-head' }, h('h2', { text: 'Clients' }),
      h('span', {}, t.selected.size + ' selected', selectable.length ? ' · ' : '',
        selectable.length ? h('button', { class: 'link-btn', type: 'button', title: 'Selects clients that have a destination' + (q || filter !== 'all' ? ', in this list' : ''), onclick: () => {
          for (const c of selectable) allShownOn ? t.selected.delete(c.id) : t.selected.add(c.id);
          rerenderTenant();
        } }, allShownOn ? 'Clear' : 'Select matched') : '')),
    clientSeg,
    rows.length ? h('div', { class: 'list-head', style: 'margin-top:6px' },
      h('span', { class: 'field-help', text: 'Set desired action for the ' + rows.length + ' client' + (rows.length === 1 ? '' : 's') + ' shown:' }),
      h('span', {},
        h('button', { class: 'link-btn', type: 'button', title: 'Mark every listed client “Don’t migrate”', onclick: () => {
          for (const c of rows) { t.mapping[c.id] = ''; t.selected.delete(c.id); }
          showToast(rows.length + ' client' + (rows.length === 1 ? '' : 's') + ' set to Don’t migrate.'); rerenderTenant();
        } }, 'Don’t migrate'), ' · ',
        h('button', { class: 'link-btn', type: 'button', title: 'Remove manual choices and go back to name matching', onclick: () => {
          for (const c of rows) delete t.mapping[c.id];
          showToast('Back to name matching for ' + rows.length + ' client' + (rows.length === 1 ? '' : 's') + '.'); rerenderTenant();
        } }, 'Match by name'))) : '',
    searchBox(t.search, 'Search clients', (v) => { t.search = v; t.limit = 40; rerenderTenant(); }, 'tenant-clients'),
    list,
    h('button', { class: 'link-btn', type: 'button', style: 'margin-top:14px', onclick: async () => {
      if (running) return showToast('Wait for the running migration to finish.');
      await send({ type: 'TENANT_SET_SOURCE_KEY', apiKey: '' }); state.tenant = null; rerenderTenant();
    } }, 'Disconnect source tenant')];
}

function renderTenantClientRow(src) {
  const t = tenantState();
  const target = tenantTarget(src);
  const box = h('input', { type: 'checkbox', 'aria-label': 'Select ' + src.name });
  box.checked = t.selected.has(src.id) && !!target;
  box.addEventListener('change', () => {
    if (box.checked && !target) { t.pendingSelect = src.id; tenantGo('dest:' + src.id); return; } // pick where it goes first
    box.checked ? t.selected.add(src.id) : t.selected.delete(src.id);
    rerenderTenant();
  });
  const done = t.run.items.find((i) => i.src?.id === src.id);
  return h('div', { class: 'pick-row' },
    h('label', { class: 'pick-check' }, box),
    h('button', { class: 'pick-main', type: 'button', 'aria-label': src.name + ': destination ' + (target ? target.name : 'not chosen') + '. Change destination', onclick: () => tenantGo('dest:' + src.id) },
      target
        ? h('span', {}, h('strong', { class: 'pair' }, h('span', { text: src.name }), h('span', { class: 'pair-arrow', 'aria-hidden': 'true', text: ' → ' }), h('span', { text: target.name })),
          h('small', { text: (src.id in t.mapping ? 'Set by you' : 'Matched by name') + (done && !t.run.running ? ' · ' + done.status : '') }))
        : h('span', {}, h('strong', { text: src.name }),
          h('small', { class: t.mapping[src.id] === '' ? null : 'is-warn', text: t.mapping[src.id] === '' ? 'Not migrated' : 'Choose destination' })),
      icon('chevron')));
}

function renderTenantSettings() {
  const t = tenantState();
  const cross = !t.status.sameTenant;
  const chips = (defs, set) => h('div', { class: 'chip-grid' }, ...Object.entries(defs).map(([k, label]) => {
    const box = h('input', { type: 'checkbox' });
    box.checked = set.has(k);
    box.addEventListener('change', () => { box.checked ? set.add(k) : set.delete(k); rerenderTenant(); });
    return h('label', { class: 'toggle-chip' }, box, label);
  }));
  const allToggle = (defs, set) => h('button', { class: 'link-btn', type: 'button', onclick: () => { const on = Object.keys(defs).every((k) => set.has(k)); for (const k of Object.keys(defs)) on ? set.delete(k) : set.add(k); rerenderTenant(); } },
    Object.keys(defs).every((k) => set.has(k)) ? 'Clear all' : 'Select all');
  setActionBar({ actions: [{ label: 'Done', onClick: tenantBack }] });
  return [
    cross ? h('section', { class: 'settings-group' },
      h('div', { class: 'list-head', style: 'margin-top:0' }, h('h2', { text: 'Account setup' }), allToggle(TENANT_ACCOUNT, t.account)),
      chips(TENANT_ACCOUNT, t.account),
      h('p', { class: 'field-help', text: 'Copied once per run. Items that already exist in the destination with the same name are reused, never duplicated. Built-in ScalePad templates are matched, not copied.' })) : '',
    h('section', { class: 'settings-group' },
      h('div', { class: 'list-head', style: 'margin-top:0' }, h('h2', { text: 'Client data' }), allToggle(TENANT_OBJECTS, t.objects)),
      chips(TENANT_OBJECTS, t.objects),
      (() => {
        const box = h('input', { type: 'checkbox' });
        box.checked = t.skipSyncedAgreements !== false;
        box.addEventListener('change', () => { t.skipSyncedAgreements = box.checked; rerenderTenant(); });
        return h('label', { class: 'toggle-chip', style: 'margin-top:8px' }, box, 'Skip PSA-synced agreements (migrate manual ones only)');
      })(),
      (() => {
        const box = h('input', { type: 'checkbox' });
        box.checked = !!t.reapplyAnswers;
        box.addEventListener('change', () => { t.reapplyAnswers = box.checked; if (box.checked) t.objects.add('assessments'); rerenderTenant(); });
        return h('label', { class: 'toggle-chip', style: 'margin-top:8px' }, box, 'Re-apply assessment answers to assessments already copied');
      })(),
      t.reapplyAnswers ? h('p', { class: 'field-help', text: 'Runs with Assessments. Answers are matched to the response with the same text. Use this to correct copies made before version 1.27.2. Answers changed by hand in the destination are overwritten, and completed assessments are reopened, updated and completed again.' }) : '',
      h('p', { class: 'field-help', text: 'Synced agreements already arrive through the destination’s own PSA integration, so copying them would create duplicates. Manually entered agreements are still migrated. Contacts, hardware and tickets also come from the destination’s integrations. Deliverables are rebuilt from their template.' })),
    cross ? h('section', { class: 'settings-group' }, h('h2', { text: 'Owners' }),
      navRow({ iconName: 'users', title: 'Owner matching', sub: 'Fallback owner: ' + (tenantFallbackName() || 'not chosen'), subTone: tenantFallbackName() ? null : 'is-warn', onClick: () => tenantGo('owners') }))
      : h('section', { class: 'settings-group' }, h('h2', { text: 'Default assigned user' }), tenantFallbackSelect(),
        h('p', { class: 'field-help', text: 'Owners, assignees and evaluators are kept as-is; this user is used only when a record has none.' })),
  ];
}

function tenantFallbackSelect() {
  const t = tenantState();
  const sel = h('select', { class: 'input', 'aria-label': 'Fallback owner' });
  sel.appendChild(h('option', { value: '', text: 'Choose a destination user…' }));
  for (const u of state.conn.users || []) sel.appendChild(h('option', { value: u.user_id, text: ((u.first_name || '') + ' ' + (u.last_name || '')).trim() || u.email }));
  sel.value = t.ownerId || '';
  sel.addEventListener('change', () => { t.ownerId = sel.value || null; rerenderTenant(); });
  return sel;
}

function renderTenantOwners() {
  const t = tenantState();
  setActionBar({ actions: [{ label: 'Done', onClick: tenantBack }] });
  if (t.usersLoading) return [h('p', { class: 'muted', text: 'Comparing users in both tenants…' })];
  if (t.usersError || !t.users) {
    return [h('div', { class: 'notice' }, icon('alert'), h('span', { text: t.usersError || 'Users have not been compared yet.' })),
      h('button', { class: 'btn btn-secondary', type: 'button', onclick: loadTenantUserMatch }, 'Compare users')];
  }
  const rows = t.users.rows;
  const unmatched = rows.filter((r) => !r.destId);
  const q = (t.ownerSearch || '').trim().toLowerCase();
  const matched = rows.filter((r) => r.destId);
  const tab = t.ownersTab === 'unmatched' && !unmatched.length ? 'all' : t.ownersTab || 'unmatched';
  const list = (tab === 'all' ? rows : tab === 'matched' ? matched : unmatched).filter((r) => !q || (r.sourceName + ' ' + (r.sourceEmail || '')).toLowerCase().includes(q));
  const destName = (id) => t.users.destUsers.find((u) => u.id === id)?.name || 'Destination user';
  const seg = h('div', { class: 'seg seg-3 seg-accent', role: 'tablist' },
    ...[['unmatched', 'Unmatched', unmatched.length], ['matched', 'Matched', matched.length], ['all', 'All', rows.length]].map(([id, label, n]) => h('button', {
      class: 'seg-btn' + (tab === id ? ' is-active' : ''), type: 'button', role: 'tab', 'aria-selected': String(tab === id),
      onclick: () => { t.ownersTab = id; rerenderTenant(); } }, label, h('b', { text: String(n) }))));
  return [
    unmatched.length
      ? h('div', { class: 'notice' }, icon('alert'), h('span', { text: unmatched.length + ' owner' + (unmatched.length === 1 ? '' : 's') + ' will use the fallback.' }))
      : h('div', { class: 'notice is-info' }, icon('check'), h('span', { text: 'Every source owner has a destination user.' })),
    h('div', { class: 'field-block' }, h('label', { class: 'field-label', text: 'Fallback owner' }), tenantFallbackSelect(),
      h('span', { class: 'field-help', text: 'Used for any owner, assignee, creator or evaluator without a match.' })),
    seg,
    searchBox(t.ownerSearch || '', 'Search owners', (v) => { t.ownerSearch = v; rerenderTenant(); }, 'tenant-owners'),
    h('div', { class: 'pick-list' }, ...list.map((r) => h('div', { class: 'pick-row is-plain' },
      h('span', { class: 'pick-icon' }, icon('user')),
      h('button', { class: 'pick-main', type: 'button', onclick: () => tenantGo('owner:' + r.sourceId), 'aria-label': r.sourceName + ': ' + (r.destId ? 'matched to ' + destName(r.destId) : 'uses fallback') + '. Change' },
        h('span', {}, h('strong', { text: r.sourceName }), r.sourceEmail ? h('small', { text: r.sourceEmail }) : '',
          h('small', { class: r.destId ? (r.matchedBy === 'name' ? 'is-warn' : null) : 'is-accent',
            text: r.destId ? '→ ' + destName(r.destId) + (r.matchedBy === 'name' ? ' · matched by name, check' : r.matchedBy === 'manual' ? ' · set by you' : '') : 'Use fallback' })),
        icon('chevron')))),
      !list.length ? h('p', { class: 'list-empty', text: q ? 'No owner matches “' + t.ownerSearch + '”.' : 'Nothing here.' }) : ''),
    h('button', { class: 'link-btn', type: 'button', style: 'margin-top:12px', onclick: loadTenantUserMatch }, 'Compare users again'),
  ];
}

function renderTenantOwnerPick(sourceId) {
  const t = tenantState();
  const r = t.users?.rows.find((x) => x.sourceId === sourceId);
  if (!r) { queueMicrotask(tenantBack); return []; }
  const q = (t.ownerPickSearch || '').trim().toLowerCase();
  const users = t.users.destUsers.filter((u) => !q || (u.name + ' ' + (u.email || '')).toLowerCase().includes(q));
  const choose = (id) => { r.destId = id; r.matchedBy = id ? 'manual' : 'none'; t.ownerPickSearch = ''; tenantBack(); };
  const row = (id, title, sub) => h('div', { class: 'pick-row is-plain' + ((r.destId || null) === id ? ' is-chosen' : '') },
    h('span', { class: 'pick-icon' }, h('span', { class: 'pick-radio' })),
    h('button', { class: 'pick-main', type: 'button', 'aria-pressed': String((r.destId || null) === id), onclick: () => choose(id) },
      h('span', {}, h('strong', { text: title }), sub ? h('small', { text: sub }) : ''), ''));
  setActionBar({ actions: [{ label: 'Cancel', kind: 'secondary', onClick: () => { t.ownerPickSearch = ''; tenantBack(); } }] });
  return [
    h('p', { class: 'screen-sub', text: (r.sourceEmail || 'No email') + ' · in ' + (t.names.source || 'the source tenant') }),
    searchBox(t.ownerPickSearch || '', 'Search destination users', (v) => { t.ownerPickSearch = v; rerenderTenant(); }, 'tenant-owner-pick'),
    h('div', { class: 'pick-list' },
      q ? '' : row(null, 'Use fallback', tenantFallbackName() || 'Choose a fallback owner in Owner matching'),
      ...users.slice(0, 200).map((u) => row(u.id, u.name, u.email)),
      !users.length ? h('p', { class: 'list-empty', text: 'No destination user matches.' }) : ''),
  ];
}

function renderTenantDestPick(srcId) {
  const t = tenantState();
  const src = t.clients.source.find((c) => c.id === srcId);
  if (!src) { queueMicrotask(tenantBack); return []; }
  const current = tenantTarget(src);
  const q = window.Propel.normName(t.destSearch || '');
  const dests = t.clients.dest.filter((d) => !q || window.Propel.normName(d.name).includes(q));
  const limit = t.destLimit || 60;
  const choose = (destId) => {
    t.mapping[src.id] = destId || '';
    if (destId && (t.pendingSelect === src.id || t.selected.has(src.id))) t.selected.add(src.id);
    if (!destId) t.selected.delete(src.id);
    t.pendingSelect = null; t.destSearch = ''; t.destLimit = 60;
    tenantBack();
  };
  const row = (id, title, sub, extra = '') => h('div', { class: 'pick-row is-plain' + extra + ((current?.id || null) === id ? ' is-chosen' : '') },
    h('span', { class: 'pick-icon' }, h('span', { class: 'pick-radio' })),
    h('button', { class: 'pick-main', type: 'button', 'aria-pressed': String((current?.id || null) === id), onclick: () => choose(id) },
      h('span', {}, h('strong', { text: title }), sub ? h('small', { text: sub }) : ''), ''));
  setActionBar({ actions: [{ label: 'Cancel', kind: 'secondary', onClick: () => { t.pendingSelect = null; t.destSearch = ''; tenantBack(); } }] });
  return [
    h('p', { class: 'screen-sub', text: 'Where ' + src.name + ' is copied to in ' + (t.names.dest || 'the destination tenant').replace(/\.$/, '') + '.' }),
    searchBox(t.destSearch || '', 'Search destination clients', (v) => { t.destSearch = v; t.destLimit = 60; rerenderTenant(); }, 'tenant-dest'),
    h('div', { class: 'pick-list' },
      q ? '' : row(null, 'Don’t migrate', 'Leave this client out', ' is-skip'),
      ...dests.slice(0, limit).map((d) => row(d.id, d.name, current?.id === d.id && !(src.id in t.mapping) ? 'Matched by name' : '')),
      !dests.length ? h('p', { class: 'list-empty', text: 'No destination client matches.' }) : '',
      dests.length > limit ? h('button', { class: 'list-more', type: 'button', onclick: () => { t.destLimit = limit + 60; rerenderTenant(); } }, 'Show more (' + (dests.length - limit) + ' left)') : ''),
  ];
}

function renderTenantTemplatesScreen() {
  const tp = tenantTplState();
  const picked = tenantTplPicked().length;
  setActionBar({ info: picked + ' selected', actions: [{ label: 'Done', onClick: tenantBack }] });
  const intro = h('p', { class: 'screen-sub', text: 'Selected templates are copied with the migration, question tags included (matched by tag name; missing tags are created). Templates are matched by title.' });
  if (!tp.list) {
    if (!tp.loading && !tp.error) queueMicrotask(loadTenantTemplates);
    return [intro, tp.error ? h('div', { class: 'notice' }, icon('alert'), h('span', { text: tp.error })) : h('p', { class: 'muted', text: 'Reading templates from both tenants…' }),
      tp.error ? h('button', { class: 'btn btn-secondary', type: 'button', onclick: loadTenantTemplates }, 'Try again') : ''];
  }
  const modeSel = h('select', { class: 'input', 'aria-label': 'When the destination already has a template with the same title', disabled: jobRunning('tenant-migration') },
    h('option', { value: 'skip', text: 'Skip templates the destination already has' }),
    h('option', { value: 'update', text: 'Update them to match the source' }));
  modeSel.value = tp.mode;
  modeSel.addEventListener('change', () => { tp.mode = modeSel.value; rerenderTenant(); });
  const q = (tp.search || '').trim().toLowerCase();
  const rows = tp.list.filter((x) => !q || x.title.toLowerCase().includes(q));
  const selectable = rows.filter((x) => tenantTplSelectable(x, tp));
  const allOn = selectable.length && selectable.every((x) => tp.selected.has(x.id));
  const backups = Object.values(tp.results).filter((r) => r.backup).length;
  const row = (x) => {
    const r = tp.results[x.id];
    const locked = !tenantTplSelectable(x, tp) || jobRunning('tenant-migration');
    const box = h('input', { type: 'checkbox', 'aria-label': 'Copy ' + x.title, disabled: locked });
    box.checked = tp.selected.has(x.id) && !locked;
    box.addEventListener('change', () => { box.checked ? tp.selected.add(x.id) : tp.selected.delete(x.id); rerenderTenant(); });
    const status = r?.status === 'failed' ? ['Failed: ' + r.error, 'is-warn']
      : r?.status ? [r.status[0].toUpperCase() + r.status.slice(1) + (r.questions != null ? ' · ' + r.questions + ' questions, ' + r.tagged + ' tagged' : '') + (r.kept?.length ? ' · kept ' + r.kept.length + ' destination-only' : ''), 'is-accent']
      : x.builtIn ? ['Built-in ScalePad template', null]
      : x.destId ? ['In destination' + (tp.mode === 'update' ? ' · will be updated' : ' · skipped'), null] : ['New', null];
    return h('div', { class: 'pick-row' },
      h('label', { class: 'pick-check' }, box),
      h('label', { class: 'pick-main', style: 'cursor:pointer', onclick: (e) => { if (e.target === e.currentTarget || e.target.closest('span')) { if (!locked) { box.checked = !box.checked; box.dispatchEvent(new Event('change')); } } } },
        h('span', {}, h('strong', { text: x.title }), h('small', { class: status[1], text: status[0], title: (r?.warnings || []).join('\n') || null })), ''));
  };
  return [intro,
    h('div', { class: 'field-block' }, h('label', { class: 'field-label', text: 'Already in the destination' }), modeSel,
      tp.mode === 'update' ? h('span', { class: 'field-help', text: 'Categories, questions and responses are matched by title and updated in place, so answers on existing assessments stay attached. Anything only the destination has is kept, not deleted.' }) : ''),
    h('div', { class: 'list-head' }, h('h2', { text: 'Templates' }),
      h('span', {}, picked + ' of ' + tp.list.length, selectable.length ? ' · ' : '',
        selectable.length ? h('button', { class: 'link-btn', type: 'button', onclick: () => { for (const x of selectable) allOn ? tp.selected.delete(x.id) : tp.selected.add(x.id); rerenderTenant(); } }, allOn ? 'Clear' : 'Select all') : '')),
    searchBox(tp.search || '', 'Search templates', (v) => { tp.search = v; rerenderTenant(); }, 'tenant-templates'),
    h('div', { class: 'pick-list' }, ...rows.map(row), !rows.length ? h('p', { class: 'list-empty', text: tp.list.length ? 'No template matches.' : 'The source tenant has no assessment templates.' }) : ''),
    backups ? h('button', { class: 'link-btn', type: 'button', style: 'margin-top:12px', onclick: downloadTenantTemplateBackups },
      'Download the ' + backups + ' destination template' + (backups === 1 ? '' : 's') + ' as they were before the update') : ''];
}

function tenantBlockers() {
  const t = tenantState();
  const out = [];
  if (tenantPickedClients().length && !t.objects.size) out.push(['Choose at least one data type to copy.', 'settings']);
  if (tenantPickedClients().length && tenantNeedsOwner() && !t.ownerId) out.push(['Choose a fallback owner for records without a matching user.', t.status.sameTenant ? 'settings' : 'owners']);
  return out;
}

function renderTenantReview() {
  const t = tenantState();
  const cross = !t.status.sameTenant;
  const picked = tenantPickedClients();
  const tplN = cross ? tenantTplPicked().length : 0;
  const unmatched = cross ? tenantUnmatched().length : 0;
  const blockers = tenantBlockers();
  const running = jobRunning('tenant-migration');
  const label = picked.length ? 'Migrate ' + picked.length + ' client' + (picked.length === 1 ? '' : 's') : 'Copy ' + tplN + ' template' + (tplN === 1 ? '' : 's');
  setActionBar({ actions: [
    { label: 'Back', kind: 'secondary', onClick: tenantBack },
    { label: running ? 'Migration running' : label, disabled: running || blockers.length > 0 || (!picked.length && !tplN), onClick: runTenantMigration },
  ] });
  return [tenantDirection(),
    ...blockers.map(([text, go]) => h('button', { class: 'notice is-button', type: 'button', onclick: () => tenantGo(go) }, icon('alert'), h('span', { text }))),
    h('div', { class: 'list-head', style: 'margin-top:4px' }, h('h2', { text: 'Selected clients (' + picked.length + ')' })),
    h('div', { class: 'pick-list' }, ...picked.map((c) => h('div', { class: 'pick-row is-plain' },
      h('span', { class: 'pick-icon' }, icon('building')),
      h('button', { class: 'pick-main', type: 'button', onclick: () => tenantGo('dest:' + c.id), 'aria-label': c.name + ' to ' + tenantTarget(c).name + '. Change destination' },
        h('span', {}, h('strong', { text: c.name }), h('small', { text: tenantTarget(c).name })), icon('chevron')))),
      !picked.length ? h('p', { class: 'list-empty', text: 'No clients: only assessment templates are copied.' }) : ''),
    h('div', { class: 'nav-list', style: 'margin-top:16px' },
      cross ? navRow({ iconName: 'gear', title: 'Account setup', value: t.account.size + ' type' + (t.account.size === 1 ? '' : 's'), onClick: () => tenantGo('settings') }) : '',
      navRow({ iconName: 'layers', title: 'Client data', value: t.objects.size + ' type' + (t.objects.size === 1 ? '' : 's'), onClick: () => tenantGo('settings') }),
      cross ? navRow({ iconName: 'doc', title: 'Assessment templates', value: tplN + (tplN && tenantTplState().mode === 'update' ? ' (update)' : ''), onClick: () => tenantGo('templates') }) : ''),
    unmatched && t.ownerId ? h('button', { class: 'notice is-button', type: 'button', style: 'margin-top:16px', onclick: () => tenantGo('owners') }, icon('alert'),
      h('span', { text: unmatched + ' source owner' + (unmatched === 1 ? '' : 's') + ' use ' + tenantFallbackName() + ' as fallback.' })) : '',
    h('p', { class: 'field-help', style: 'margin-top:12px', text: 'This creates records in ScalePad CS. Anything copied before is skipped, so a re-run only fills gaps.' })];
}

const TENANT_NO_ANSWER = 'the background worker stopped before answering';

const FEATURE_NAMES = { FeatureGoal: 'Goals', FeatureScorecardRoadmap: 'Roadmaps', FeatureAssessment: 'Assessments', FeatureMeeting: 'Meetings', FeatureAgreement: 'Agreements', FeatureDeliverable: 'Deliverables', FeatureTask: 'Tasks' };

/**
 * A plain-language version of a migration note. The raw text stays available (tooltip and Copy details)
 * for support; this is what the operator reads.
 */
function tenantFriendly(raw) {
  const out = tenantFriendlyText(raw);
  return out.charAt(0).toUpperCase() + out.slice(1);
}

function tenantFriendlyText(raw) {
  const text = String(raw || '').trim();
  if (!text) return 'Something stopped this step without an error message. Run the migration again: anything already copied is skipped.';
  const m = text.match(/^(.*?):?\s*LMX API (GET|POST|PUT|PATCH|DELETE) (\S+) -> (\d{3}):\s*(.*)$/s);
  const what = m ? m[1].trim() : (text.match(/^([^:]{1,80}):\s/) || [])[1] || '';
  const lead = what ? what + ': ' : '';
  if (/message port closed|No response from the extension|background worker stopped/i.test(text)) {
    return lead + 'the copy was interrupted (Chrome restarted the extension’s background worker). Run the migration again: anything already copied is skipped.';
  }
  if (!m) {
    if (/is not a function|Cannot read propert|is not iterable/i.test(text)) return (what || 'This record') + ': the utility couldn’t read this record from ScalePad (a bug in the utility). Use Copy details and send it to the utility’s maintainer.';
    return text;
  }
  const [, , , , code, detailRaw] = m;
  const detail = detailRaw.replace(/\s*Please ensure that the request follows the API specification in the documentation\.?/i, '').trim();
  const feature = detail.match(/Permissions missing: (Feature\w+)/);
  if (feature) return lead + 'not copied — the ScalePad licence doesn’t include ' + (FEATURE_NAMES[feature[1]] || feature[1].replace(/^Feature/, '')) + ' for this client. Assign a licence that does, then run again.';
  if (/firewall/i.test(detail)) return lead + 'ScalePad’s API firewall blocked some of the text. Edit that text in the source (it looks like code to the firewall), then run again.';
  if (/BillingCostSubunits must equal/i.test(detail)) return lead + 'the billing total must equal the per-seat cost × the number of seats. Fix the agreement’s billing in the source, then run again.';
  if (/outlook_/i.test(detail)) return lead + 'only the meeting’s owner can change its Outlook settings. Run again: the utility now leaves them to the owner.';
  if (/Invalid configuration for component '([^']+)'/.test(detail)) return lead + 'the “' + detail.match(/component '([^']+)'/)[1] + '” section’s settings don’t fit the destination (it points at something only the source has). Run again, or add that section by hand.';
  if (code === '401') return lead + 'the API key was refused. Check that the key is still valid.';
  if (code === '403') return lead + 'ScalePad refused this (no permission). ' + detail;
  if (code === '404') return lead + 'ScalePad couldn’t find it (it may have been deleted).';
  if (code === '409') return lead + 'it already exists in the destination.';
  if (code === '429') return lead + 'ScalePad asked the utility to slow down. Run again in a few minutes.';
  if (/^5/.test(code)) return lead + 'ScalePad had a server error (' + code + '). Run again; if it keeps happening, use Copy details and report it to ScalePad.';
  return lead + 'ScalePad rejected it: ' + (detail.replace(/\.$/, '') || 'no reason given') + '.';
}

async function runTenantMigration() {
  const t = tenantState();
  const cross = !t.status?.sameTenant;
  const items = tenantPickedClients().map((src) => ({ src, dst: tenantTarget(src), status: 'queued', counts: {}, warnings: [], errors: [] }));
  const tpl = cross ? tenantTplPicked() : [];
  if (!items.length && !tpl.length) return;
  const account = cross ? [...t.account] : [];
  const tp = tenantTplState();
  // Account setup runs first (even with nothing selected) so client records can map tags, statuses, meeting types and templates.
  const setup = cross && (items.length || account.length) ? { src: { name: 'Account setup' }, dst: { name: t.names.dest || 'destination tenant' }, status: 'queued', counts: {}, warnings: [], errors: [], account: true } : null;
  const tplItem = tpl.length ? { src: { name: 'Assessment templates' }, dst: { name: tpl.length + ' selected' }, status: 'queued', counts: {}, warnings: [], errors: [], templates: true } : null;
  const run = { running: true, items: [tplItem, setup, ...items].filter(Boolean), done: 0, phase: '', subphase: '', current: null, startedAt: Date.now() };
  const clientTotal = items.length;
  if (!startJob('tenant-migration', {
    title: 'Tenant migration',
    read: () => {
      const failed = run.items.filter((i) => i.status === 'failed').length;
      const warn = run.items.filter((i) => i.status === 'partial' || i.status === 'warning').length;
      if (!run.running) {
        return { running: false, done: run.items.length, total: run.items.length, tone: failed ? 'failed' : warn ? 'warn' : '',
          status: 'Finished · ' + (clientTotal ? (clientTotal - run.items.filter((i) => !i.account && !i.templates && i.status === 'failed').length) + ' of ' + clientTotal + ' clients copied' : 'templates copied') + (failed ? ' · ' + failed + ' failed' : warn ? ' · ' + warn + ' to check' : '') };
      }
      const cur = run.current;
      const where = !cur ? 'Starting' : cur.account ? 'Account setup' : cur.templates ? 'Assessment templates' : 'Client ' + (items.indexOf(cur) + 1) + ' of ' + clientTotal;
      return { running: true, done: run.done, total: run.items.length, status: where + (run.subphase ? ' · ' + run.subphase : '') };
    },
    openDetails: () => { const tt = tenantState(); if (tt.screen !== 'results') { tt.stack = ['main']; tt.screen = 'results'; } openUtilityById('tenant-migration'); },
    isOpen: () => state.view === 'utility' && state.utilityId === 'tenant-migration' && tenantState().screen === 'results',
  })) return;
  t.run = run;
  t.stack = ['main'];
  t.screen = 'results';
  rerenderTenant();
  $('main').scrollTop = 0;
  const finish = async (item, area) => {
    item.raw = [...item.errors, ...item.warnings];
    item.errors = item.errors.map(tenantFriendly);
    item.status = item.errors.length ? (Object.values(item.counts).some((c) => c.created) ? 'partial' : 'failed') : item.warnings.length ? 'warning' : 'done';
    setItemIssues('tenant', area, [...item.errors.map((e) => ({ severity: 'error', detail: e })), ...item.warnings.map((w) => ({ severity: 'warning', detail: w }))]);
    await saveIssues();
    run.done++;
    rerenderTenant();
  };
  if (tplItem) {
    tplItem.status = 'running'; run.current = tplItem;
    const counts = { created: 0, skipped: 0, failed: 0 };
    tplItem.counts['assessment templates'] = counts;
    for (const x of tpl) {
      run.subphase = x.title;
      tp.results[x.id] = { status: 'running' };
      rerenderTenant();
      const res = await send({ type: 'TENANT_TEMPLATE_COPY', payload: { templateId: x.id, mode: tp.mode } });
      if (!res.ok) { tp.results[x.id] = { status: 'failed', error: res.error }; counts.failed++; tplItem.errors.push('Template "' + x.title + '": ' + res.error); continue; }
      tp.results[x.id] = { status: res.data.action, ...res.data };
      if (res.data.templateId) x.destId = res.data.templateId;
      tp.selected.delete(x.id);
      counts[res.data.action === 'skipped' ? 'skipped' : 'created']++;
      tplItem.warnings.push(...(res.data.warnings || []).map((w) => x.title + ': ' + w));
    }
    run.subphase = '';
    await finish(tplItem, 'Assessment templates');
  }
  if (setup) {
    setup.status = 'running'; run.current = setup; run.subphase = account.length ? 'Copying' : 'Matching';
    rerenderTenant();
    const res = await send({ type: 'TENANT_ACCOUNT_SETUP', payload: { types: account, userMap: tenantUserMap() } });
    if (res.ok) Object.assign(setup, res.data); else setup.errors.push(res.error || TENANT_NO_ANSWER);
    await finish(setup, 'Account setup');
  }
  for (const item of items) {
    item.status = 'running'; run.current = item; run.subphase = 'Starting';
    rerenderTenant();
    // One request per data type: Chrome stops any single background request after 5 minutes, which a large client can need.
    const parts = Object.keys(TENANT_OBJECTS).filter((o) => t.objects.has(o));
    if (t.objects.has('goals') && t.objects.has('initiatives')) parts.push('linkGoals');
    for (const part of parts) {
      const res = await send({ type: 'TENANT_MIGRATE_CLIENT', payload: {
        src: item.src, dst: item.dst, objects: { [part]: true }, primaryUserId: t.ownerId, userMap: tenantUserMap(), options: { skipSyncedAgreements: t.skipSyncedAgreements !== false, reapplyAnswers: !!t.reapplyAnswers },
      } });
      if (res.ok) {
        for (const [k, c] of Object.entries(res.data.counts || {})) {
          const into = item.counts[k] = item.counts[k] || { created: 0, skipped: 0, failed: 0 };
          for (const f of ['created', 'skipped', 'failed']) into[f] += c[f] || 0;
        }
        item.warnings.push(...(res.data.warnings || []));
        item.errors.push(...(res.data.errors || []));
      } else item.errors.push((TENANT_OBJECTS[part] || 'Goal links') + ': ' + (res.error || TENANT_NO_ANSWER));
    }
    run.subphase = '';
    await finish(item, item.src.name + ' → ' + item.dst.name);
  }
  run.running = false;
  run.current = null;
  for (const item of items) if (item.status !== 'failed') t.selected.delete(item.src.id); // failed clients stay picked for a retry
  rerenderTenant();
  renderShellBar();
  await recordEvent('Tenant migration', items.length + ' client(s) copied');
  showToast('Tenant migration finished.');
}

function renderTenantResults() {
  const t = tenantState();
  const run = t.run;
  if (!run.items.length) { queueMicrotask(() => { t.screen = 'main'; t.stack = []; rerenderTenant(); }); return []; }
  const tone = { queued: 'chip-neutral', running: 'chip-info', done: 'chip-success', warning: 'chip-warn', partial: 'chip-warn', failed: 'chip-danger' };
  const label = { queued: 'Queued', running: 'Running', done: 'Done', warning: 'Check', partial: 'Partial', failed: 'Failed' };
  const failedClients = run.items.filter((i) => !i.account && !i.templates && i.status === 'failed').length;
  setActionBar(run.running ? null : { actions: [
    failedClients ? { label: 'Retry ' + failedClients + ' failed', kind: 'secondary', onClick: () => { t.screen = 'review'; t.stack = ['main']; rerenderTenant(); } } : null,
    { label: 'New migration', onClick: () => { t.run = { running: false, items: [], done: 0, phase: '' }; t.screen = 'main'; t.stack = []; const j = shell.jobs.get('tenant-migration'); if (j) j.dismissed = true; rerenderTenant(); renderShellBar(); } },
  ].filter(Boolean) });
  const counts = (i) => Object.entries(i.counts).map(([k, c]) => c.created + ' ' + k + (c.skipped ? ' (+' + c.skipped + ' already)' : '') + (c.failed ? ', ' + c.failed + ' failed' : '')).join(' · ');
  return [tenantDirection(),
    h('p', { class: 'screen-sub', style: 'margin:0 0 12px', 'aria-live': 'polite', text: run.running ? 'Running · ' + run.done + ' of ' + run.items.length + ' steps done. You can open other apps; the run keeps going.' : 'Finished · ' + run.done + ' of ' + run.items.length + ' steps.' }),
    h('div', { class: 'run-list', style: 'max-height:none; overflow:visible' }, ...run.items.map((i) => h('div', { class: 'run-item' },
      h('span', { class: 'review-main' }, h('strong', { text: i.account || i.templates ? i.src.name : i.src.name + ' → ' + i.dst.name, style: 'white-space:normal' }),
        h('small', { text: i.status === 'running' && run.subphase ? run.subphase + '…' : counts(i) || (i.status === 'queued' ? 'Queued' : '') })),
      h('span', { class: 'chip ' + tone[i.status], text: label[i.status] }),
      (i.errors.length || i.warnings.length) ? h('details', { class: 'q-weights' }, h('summary', {}, (i.errors.length + i.warnings.length) + ' note(s)'),
        h('ul', { class: 'run-warnings' }, ...i.errors.map((e) => h('li', { text: e })), ...i.warnings.slice(0, 40).map((w) => h('li', { class: 'is-info', text: w }))),
        i.raw?.length ? h('button', { class: 'link-btn', type: 'button', style: 'margin-top:6px', onclick: async () => { await navigator.clipboard.writeText(i.src.name + (i.account || i.templates ? '' : ' → ' + i.dst.name) + '\n' + i.raw.map((x) => '- ' + x).join('\n')); showToast('Details copied.'); } }, 'Copy details') : '') : ''))),
    h('p', { class: 'field-help', style: 'margin-top:12px', text: 'Problems are also listed under Apps › Migration issues.' })];
}

function tenantTplState() {
  const t = tenantState();
  if (!t.tpl) t.tpl = { list: null, loading: false, error: null, selected: new Set(), mode: 'skip', results: {}, search: '' };
  return t.tpl;
}

async function loadTenantTemplates() {
  const tp = tenantTplState();
  if (tp.loading) return;
  tp.loading = true; tp.error = null;
  rerenderTenant();
  const res = await send({ type: 'TENANT_TEMPLATE_LIST' });
  tp.loading = false;
  if (res.ok) tp.list = res.data; else tp.error = res.error;
  rerenderTenant();
}

const tenantTplSelectable = (x, tp) => !x.builtIn && tp.results[x.id]?.status !== 'running' && !(x.destId && tp.mode === 'skip');

function downloadTenantTemplateBackups() {
  const tp = tenantTplState();
  const backups = Object.values(tp.results).filter((r) => r.backup).map((r) => r.backup);
  if (!backups.length) return;
  const a = h('a', { href: URL.createObjectURL(new Blob([JSON.stringify(backups, null, 2)], { type: 'application/json' })),
    download: 'destination-assessment-templates-before-update-' + new Date().toISOString().slice(0, 10) + '.json' });
  document.body.appendChild(a); a.click(); a.remove();
}

// ----- ControlMap workstream sync -----

function cmState() {
  if (!state.cm) {
    state.cm = {
      portfolio: null, spClients: null, loading: false, error: null, search: '',
      clientId: null, items: null, itemsLoading: false, tab: 'risks', selected: new Set(),
      horizon: 6, mapping: {}, preview: null, running: false, result: null,
    };
  }
  return state.cm;
}
function rerenderCm() {
  if (state.view === 'utility' && state.utilityId === 'controlmap-sync') renderUtility();
}

async function loadCmPortfolio() {
  const s = cmState();
  s.loading = true;
  s.error = null;
  rerenderCm();
  const load = startLoad('cm-load', { title: 'Loading ControlMap clients', total: 2 });
  load.progress(0, 'Reading ControlMap clients and ScalePad CS clients…');
  let loaded = 0;
  const tick = (label) => (r) => { load.progress(++loaded, label); return r; };
  const [p, sp] = await Promise.all([send({ type: 'CM_PORTFOLIO' }).then(tick('ControlMap clients read')), send({ type: 'LIST_SP_CLIENTS' }).then(tick('ScalePad CS clients read'))]);
  s.loading = false;
  if (!p.ok) { s.error = p.error || 'Could not load ControlMap clients.'; load.fail('Could not load ControlMap clients · ' + s.error); }
  else load.finish(p.data.length + ' ControlMap clients loaded');
  if (!p.ok) { /* error shown above */ }
  else {
    s.portfolio = p.data.sort((a, b) => b.severe - a.severe || b.high - a.high || a.name.localeCompare(b.name));
    s.spClients = sp.ok ? sp.data : [];
  }
  rerenderCm();
}

/** ControlMap client → ScalePad CS client: same id, then name, then a manual pick. */
function cmTarget(client) {
  const s = cmState();
  if (s.mapping[client.id]) return { ...s.mapping[client.id], method: 'manual' };
  const byId = s.spClients.find((c) => c.id === client.id);
  if (byId) return { id: byId.id, name: byId.name, method: 'id' };
  const n = window.Propel.normName(client.name);
  const byName = s.spClients.filter((c) => window.Propel.normName(c.name) === n);
  return byName.length === 1 ? { id: byName[0].id, name: byName[0].name, method: 'name' } : null;
}

function renderControlMapSync() {
  const s = cmState();
  if (!s.portfolio) {
    if (!s.loading && !s.error) queueMicrotask(loadCmPortfolio);
    clearActionBar();
    return h('div', {},
      s.loading ? h('p', { class: 'muted', text: 'Loading ControlMap clients…' }) : '',
      s.error ? h('div', { class: 'callout callout-warn' }, icon('alert'), h('div', { text: s.error })) : '');
  }
  return s.clientId ? renderCmClient() : renderCmPortfolio();
}

function renderCmPortfolio() {
  const s = cmState();
  clearActionBar();
  const q = window.Propel.normName(s.search);
  const rows = s.portfolio.filter((c) => !q || window.Propel.normName(c.name).includes(q));
  const totals = s.portfolio.reduce((t, c) => ({ severe: t.severe + c.severe, high: t.high + c.high, withSevere: t.withSevere + (c.severe ? 1 : 0) }), { severe: 0, high: 0, withSevere: 0 });
  const search = h('input', { class: 'input', type: 'search', placeholder: 'Search ControlMap clients…', 'aria-label': 'Search ControlMap clients', value: s.search });
  search.addEventListener('input', () => { s.search = search.value; rerenderCm(); const a = document.querySelector('.cm-search input'); if (a) { a.focus(); a.setSelectionRange(a.value.length, a.value.length); } });
  return h('div', {},
    h('div', { class: 'stat-row' },
      h('div', { class: 'stat' }, h('strong', { text: String(s.portfolio.length) }), h('small', { text: 'clients' })),
      h('div', { class: 'stat' }, h('strong', { text: String(totals.withSevere) }), h('small', { text: 'with severe risk' })),
      h('div', { class: 'stat' }, h('strong', { text: String(totals.severe + totals.high) }), h('small', { text: 'severe + high' }))),
    h('div', { class: 'cm-search client-search' }, search),
    h('div', { class: 'client-list' }, ...rows.map((c) => h('button', { class: 'review-item cm-client', type: 'button', onclick: () => openCmClient(c.id) },
      h('span', { class: 'review-main' }, h('strong', { text: c.name }),
        h('small', { text: [c.compliance != null ? 'Compliance ' + c.compliance + '%' : null, c.actionItemsPct != null ? 'Action items ' + Math.round(c.actionItemsPct) + '% done' : null].filter(Boolean).join(' · ') || ' ' })),
      h('span', { class: 'cm-risk' },
        c.severe ? h('span', { class: 'chip chip-danger', text: c.severe + ' severe' }) : '',
        c.high ? h('span', { class: 'chip chip-warn', text: c.high + ' high' }) : '',
        !c.severe && !c.high ? h('span', { class: 'chip chip-neutral', text: c.riskLevel || 'No risks' }) : '')))));
}

async function openCmClient(id) {
  const s = cmState();
  s.clientId = id;
  s.items = null;
  s.selected = new Set();
  s.preview = null;
  s.result = null;
  s.itemsLoading = true;
  rerenderCm();
  const res = await send({ type: 'CM_CLIENT_ITEMS', clientId: id });
  s.itemsLoading = false;
  s.items = res.ok ? res.data : { risks: [], actionItems: [], error: res.error };
  rerenderCm();
}

function cmItemRow(item, type) {
  const s = cmState();
  const box = h('input', { type: 'checkbox', 'aria-label': 'Select ' + (item.code || item.id) });
  box.checked = s.selected.has(item.id);
  box.addEventListener('change', () => { box.checked ? s.selected.add(item.id) : s.selected.delete(item.id); s.preview = null; s.result = null; rerenderCm(); });
  const label = type === 'risks' ? item.current_risk_label : item.priority;
  const tone = /severe|critical/i.test(label) ? 'chip-danger' : /high/i.test(label) ? 'chip-warn' : 'chip-neutral';
  return h('label', { class: 'review-item cm-item' + (box.checked ? ' is-selected' : '') },
    box,
    h('span', { class: 'review-main' },
      h('strong', { text: (item.code ? item.code + ' · ' : '') + (item.weakness_name || item.name || 'Untitled') }),
      h('small', { text: [item.status, type === 'risks' ? item.risk_category : item.responsible_department, item.planned_completion_date ? 'Due ' + String(item.planned_completion_date).slice(0, 10) : null].filter(Boolean).join(' · ') })),
    label ? h('span', { class: 'chip ' + tone, text: label }) : '');
}

function renderCmClient() {
  const s = cmState();
  const client = s.portfolio.find((c) => c.id === s.clientId);
  const target = cmTarget(client);
  const back = h('button', { class: 'link-btn', type: 'button', onclick: () => { s.clientId = null; rerenderCm(); } }, '← All ControlMap clients');
  if (!s.items) { clearActionBar(); return h('div', {}, back, h('p', { class: 'muted', text: 'Loading risks and action items…' })); }

  const list = s.tab === 'risks' ? s.items.risks : s.items.actionItems;
  const picker = h('select', { class: 'input', 'aria-label': 'ScalePad CS client for ' + client.name });
  picker.appendChild(h('option', { value: '', text: target ? 'Matched: ' + target.name : 'Choose a ScalePad CS client…' }));
  for (const c of s.spClients) picker.appendChild(h('option', { value: c.id, text: c.name }));
  picker.addEventListener('change', () => {
    const c = s.spClients.find((x) => x.id === picker.value);
    if (c) s.mapping[client.id] = { id: c.id, name: c.name };
    s.preview = null;
    rerenderCm();
  });
  const horizon = h('select', { class: 'input range-select', 'aria-label': 'Default horizon' });
  for (const m of [3, 6, 12]) horizon.appendChild(h('option', { value: String(m), text: m + ' months' }));
  horizon.value = String(s.horizon);
  horizon.addEventListener('change', () => { s.horizon = Number(horizon.value); s.preview = null; rerenderCm(); });

  const allOn = list.length && list.every((i) => s.selected.has(i.id));
  mountCmBar(target);
  return h('div', {},
    back,
    h('h2', { class: 'card-title', style: 'margin:10px 0 8px', text: client.name }),
    h('section', { class: 'card' },
      h('div', { class: 'field', style: 'margin-top:0' }, h('span', { class: 'field-label', text: 'Sync into ScalePad CS client' }), picker,
        h('span', { class: 'field-help', text: target ? 'Matched by ' + ({ id: 'client ID', name: 'name', manual: 'you' }[target.method]) + '.' : 'No automatic match — choose the client.' })),
      h('div', { class: 'client-range' }, h('span', { class: 'field-help', text: 'Schedule items without dates' }), horizon)),
    h('div', { class: 'seg', role: 'tablist', style: 'margin-top:14px' },
      ...[['risks', 'Risks', s.items.risks.length], ['action_items', 'Action items', s.items.actionItems.length]].map(([id, label, n]) => h('button', {
        class: 'seg-btn' + (s.tab === id ? ' is-active' : ''), type: 'button', role: 'tab', 'aria-selected': String(s.tab === id),
        onclick: () => { s.tab = id; s.selected = new Set(); s.preview = null; s.result = null; rerenderCm(); },
      }, label + ' · ' + n))),
    s.items.error ? h('div', { class: 'callout callout-warn' }, icon('alert'), h('div', {},
      h('div', { text: s.items.error }),
      h('button', { class: 'link-btn', type: 'button', style: 'margin-top:4px', onclick: () => openCmClient(s.clientId) }, 'Try again'))) : '',
    list.length ? h('div', { class: 'review-toolbar', style: 'margin-top:0' },
      h('span', { class: 'muted small', text: s.selected.size + ' of ' + list.length + ' selected' }),
      h('button', { class: 'link-btn', type: 'button', onclick: () => { s.selected = allOn ? new Set() : new Set(list.map((i) => i.id)); s.preview = null; rerenderCm(); } }, allOn ? 'Clear' : 'Select all')) : '',
    s.preview ? cmSummaryCard('Preview (no changes made)', s.preview) : '',
    s.result ? cmSummaryCard('Sync finished', s.result) : '',
    list.length ? h('div', { class: 'client-list' }, ...list.map((i) => cmItemRow(i, s.tab))) : h('p', { class: 'empty', text: 'Nothing here.' }));
}

function cmSummaryCard(title, r) {
  return h('section', { class: 'card', style: 'margin-bottom:12px' },
    h('h2', { class: 'card-title', text: title }),
    h('p', { class: 'muted', text: r.created + ' to create · ' + r.updated + ' to update · ' + r.unchanged + ' unchanged' + (r.skipped ? ' · ' + r.skipped + ' skipped (Not Applicable)' : '') }),
    r.errors?.length ? h('ul', { class: 'run-warnings' }, ...r.errors.slice(0, 20).map((e) => h('li', { text: e }))) : '');
}

function mountCmBar(target) {
  const s = cmState();
  const count = s.selected.size;
  const ready = count && target && !s.running;
  const action = !s.preview
    ? { label: s.running ? 'Checking…' : 'Preview sync', kind: 'secondary', disabled: !ready, onClick: () => runCmSync(true) }
    : { label: s.running ? 'Syncing…' : 'Sync ' + count + ' to ScalePad CS', disabled: !ready, onClick: () => runCmSync(false) };
  setActionBar({ info: count + ' selected', actions: [action] });
}

async function runCmSync(dryRun) {
  const s = cmState();
  const client = s.portfolio.find((c) => c.id === s.clientId);
  const target = cmTarget(client);
  const list = s.tab === 'risks' ? s.items.risks : s.items.actionItems;
  if (!startJob('controlmap-sync', {
    title: dryRun ? 'Workstream sync preview' : 'Workstream sync',
    read: () => {
      const pr = jobProgress('controlmap-sync');
      return { running: !!s.running, done: s.running ? (pr?.done || 0) : 1, total: s.running ? (pr?.total || 1) : 1,
        status: s.running ? client.name + ' → ' + target.name + (pr?.text ? ' · ' + pr.text : '') : 'Finished · ' + client.name };
    },
    openDetails: () => openUtilityById('controlmap-sync'),
    isOpen: () => state.view === 'utility' && state.utilityId === 'controlmap-sync',
  })) return;
  s.running = true;
  rerenderCm();
  const res = await send({ type: 'CM_SYNC', payload: {
    cmClientId: client.id, lmClient: { id: target.id, name: target.name }, sourceType: s.tab,
    items: list.filter((i) => s.selected.has(i.id)), horizonMonths: s.horizon, dryRun,
  } });
  s.running = false;
  const summary = res.ok ? res.data : { created: 0, updated: 0, unchanged: 0, skipped: 0, errors: [res.error] };
  if (dryRun) s.preview = summary;
  else {
    s.result = summary;
    s.preview = null;
    setItemIssues('controlmap', client.name + ' · ' + (s.tab === 'risks' ? 'Risks' : 'Action items'), (summary.errors || []).map((e) => ({ severity: 'error', detail: e })));
    await saveIssues();
    await recordEvent('ControlMap sync', client.name + ': ' + summary.created + ' created, ' + summary.updated + ' updated');
    showToast('ControlMap sync finished.');
  }
  rerenderCm();
}

// ----- Client Clean Up -----
// ----- Client Clean Up: Templates & tags mode -----

const ACCOUNT_TYPES = {
  'assessment-templates': 'Assessment', 'initiative-templates': 'Initiative', 'roadmap-templates': 'Roadmap',
  'goal-templates': 'Goal', 'task-templates': 'Task', 'deliverable-templates': 'Deliverable',
  'agreement-templates': 'Agreement', tags: 'Tags',
};

function tplState() {
  const c = cleanupState();
  if (!c.tpl) c.tpl = { types: new Set(['assessment-templates', 'initiative-templates']), items: null, loading: false, error: null, search: '', selected: new Set(), confirm: { ack: false, typed: '' }, stage: 'select', results: null, running: false };
  return c.tpl;
}

async function loadAccountItems() {
  const t = tplState();
  t.loading = true;
  t.error = null;
  t.items = null;
  t.selected = new Set();
  rerenderCleanup();
  const res = await send({ type: 'CLEANUP_LIST_ACCOUNT_ITEMS', types: [...t.types] });
  t.loading = false;
  if (res.ok) t.items = res.data.sort((a, b) => a.label.localeCompare(b.label) || a.name.localeCompare(b.name));
  else t.error = res.error;
  rerenderCleanup();
}

const tplKey = (i) => i.type + ':' + i.id;

function renderTemplateCleanup() {
  const t = tplState();
  if (t.stage === 'done') return renderTemplateResults();
  const typeChips = h('div', { class: 'type-grid' }, ...Object.entries(ACCOUNT_TYPES).map(([type, label]) => {
    const box = h('input', { type: 'checkbox', disabled: t.stage === 'confirm' });
    box.checked = t.types.has(type);
    box.addEventListener('change', () => { box.checked ? t.types.add(type) : t.types.delete(type); t.items = null; rerenderCleanup(); });
    return h('label', { class: 'toggle-chip' }, box, label);
  }));
  const parts = [
    h('section', { class: 'card' },
      h('h2', { class: 'card-title', text: 'Types' }),
      h('p', { class: 'muted small', text: 'Only your account\'s own templates are listed. ScalePad-provided templates are never shown or deleted.' }),
      typeChips,
      !t.items ? h('button', { class: 'btn btn-secondary btn-block', type: 'button', disabled: !t.types.size || t.loading, onclick: loadAccountItems }, icon('scan'), t.loading ? 'Loading…' : 'Load Items') : ''),
    t.error ? h('div', { class: 'callout callout-warn' }, icon('alert'), h('div', { text: t.error })) : '',
  ];
  if (t.items) {
    const q = window.Propel.normName(t.search);
    const shown = t.items.filter((i) => !q || window.Propel.normName(i.name).includes(q));
    const allOn = shown.length && shown.every((i) => t.selected.has(tplKey(i)));
    const search = h('input', { class: 'input', type: 'search', placeholder: 'Search by name…', 'aria-label': 'Search templates and tags', value: t.search });
    search.addEventListener('input', () => { t.search = search.value; rerenderCleanup(); const a = document.querySelector('.tpl-search input'); if (a) { a.focus(); a.setSelectionRange(a.value.length, a.value.length); } });
    parts.push(
      h('div', { class: 'review-toolbar' },
        h('h2', { text: t.items.length + ' items' }),
        h('button', { class: 'link-btn', type: 'button', disabled: t.stage === 'confirm', onclick: () => { for (const i of shown) allOn ? t.selected.delete(tplKey(i)) : t.selected.add(tplKey(i)); rerenderCleanup(); } }, allOn ? 'Clear shown' : 'Select all shown')),
      h('div', { class: 'tpl-search client-search' }, search),
      h('div', { class: 'client-list' }, ...shown.map((i) => {
        const box = h('input', { type: 'checkbox', 'aria-label': 'Select ' + i.name, disabled: t.stage === 'confirm' });
        box.checked = t.selected.has(tplKey(i));
        box.addEventListener('change', () => { box.checked ? t.selected.add(tplKey(i)) : t.selected.delete(tplKey(i)); rerenderCleanup(); });
        return h('label', { class: 'review-item cm-item' + (box.checked ? ' is-selected' : '') }, box,
          h('span', { class: 'review-main' }, h('strong', { text: i.name }), i.detail ? h('small', { text: i.detail }) : ''),
          h('span', { class: 'chip chip-neutral', text: i.label }));
      })));
  }
  if (t.stage === 'confirm') {
    const ack = h('input', { type: 'checkbox' });
    ack.checked = t.confirm.ack;
    ack.addEventListener('change', () => { t.confirm.ack = ack.checked; mountTemplateBar(); });
    const typed = h('input', { class: 'input', type: 'text', placeholder: 'Type DELETE', 'aria-label': 'Type DELETE to confirm', value: t.confirm.typed, autocomplete: 'off' });
    typed.addEventListener('input', () => { t.confirm.typed = typed.value; mountTemplateBar(); });
    parts.unshift(h('section', { class: 'card', style: 'margin-bottom:12px' },
      h('h2', { class: 'card-title', text: 'Confirm deletion of ' + t.selected.size + ' item(s)' }),
      h('p', { class: 'muted small', text: 'Templates already used by assessments or initiatives may be refused by ScalePad; those are reported, not forced.' }),
      h('label', { class: 'confirm-row' }, ack, 'I understand these templates and tags will be permanently deleted from this account.'),
      h('div', { class: 'field' }, h('label', { class: 'field-label', text: 'Type DELETE to confirm' }), typed),
      h('button', { class: 'link-btn', type: 'button', style: 'margin-top:8px', onclick: () => { t.stage = 'select'; rerenderCleanup(); } }, 'Back to selection')));
  }
  mountTemplateBar();
  return h('div', {}, ...parts);
}

function mountTemplateBar() {
  const t = tplState();
  let action;
  if (t.stage === 'confirm') {
    const ready = t.confirm.ack && t.confirm.typed.trim() === 'DELETE' && !t.running;
    action = { label: t.running ? 'Deleting…' : 'Delete permanently', kind: 'danger', disabled: !ready, onClick: runTemplateCleanup };
  } else {
    action = { label: 'Review ' + (t.selected.size || '') + ' selected', disabled: !t.selected.size, onClick: () => { t.stage = 'confirm'; t.confirm = { ack: false, typed: '' }; rerenderCleanup(); } };
  }
  setActionBar({ info: t.selected.size + ' selected', actions: [action] });
}

async function runTemplateCleanup() {
  const t = tplState();
  const items = t.items.filter((i) => t.selected.has(tplKey(i)));
  t.running = true;
  mountTemplateBar();
  const load = startLoad('template-cleanup', { title: 'Template clean up' });
  load.progress(0, 'Deleting ' + items.length + ' item' + (items.length === 1 ? '' : 's') + '…');
  const res = await send({ type: 'CLEANUP_DELETE_ACCOUNT_ITEMS', items });
  t.running = false;
  if (!res.ok) load.fail('Clean up failed · ' + res.error);
  else if (res.data.some((r) => !r.ok)) load.warn(res.data.filter((r) => r.ok).length + ' of ' + items.length + ' deleted · some were refused');
  else load.finish(items.length + ' item' + (items.length === 1 ? '' : 's') + ' deleted');
  t.results = res.ok ? res.data : items.map((i) => ({ ...i, ok: false, detail: res.error }));
  t.stage = 'done';
  for (const r of t.results) setItemIssues('cleanup', r.label + ': ' + r.name, r.ok ? [] : [{ severity: 'error', detail: 'Not deleted: ' + r.detail }]);
  await saveIssues();
  const ok = t.results.filter((r) => r.ok).length;
  await recordEvent('Template clean up', ok + ' of ' + items.length + ' deleted');
  showToast(ok + ' of ' + items.length + ' deleted.');
  rerenderCleanup();
}

function renderTemplateResults() {
  const t = tplState();
  const ok = t.results.filter((r) => r.ok).length;
  setActionBar({ info: 'Finished', actions: [{ label: 'Done', onClick: () => { t.stage = 'select'; t.results = null; loadAccountItems(); } }] });
  return h('section', { class: 'run-panel' },
    h('div', { class: 'review-toolbar', style: 'margin-top:0' }, h('h2', { text: 'Clean up finished' }), h('span', { class: 'muted small', text: ok + ' deleted · ' + (t.results.length - ok) + ' refused' })),
    h('div', { class: 'run-list' }, ...t.results.map((r) => h('div', { class: 'run-item' },
      h('span', { class: 'review-main' }, h('strong', { text: r.name }), h('small', { text: r.label + (r.ok ? '' : ' — ' + r.detail) })),
      h('span', { class: 'chip ' + (r.ok ? 'chip-success' : 'chip-danger'), text: r.ok ? 'Deleted' : 'Refused' })))));
}


const CLEANUP_TYPE_LABELS = {
  'action-items': 'Action items', notes: 'Notes', assessments: 'Assessments', deliverables: 'Deliverables',
  meetings: 'Meetings', contracts: 'Contracts', goals: 'Goals', initiatives: 'Initiatives',
};
const CLEANUP_PAGE = 40;

function cleanupState() {
  if (!state.cleanup) {
    state.cleanup = {
      clients: null, loading: false, error: null, search: '', limit: CLEANUP_PAGE,
      selected: new Set(), types: new Set(Object.keys(CLEANUP_TYPE_LABELS)),
      preview: null, previewing: false, confirm: { ack: false, typed: '' },
      run: { running: false, paused: false, items: [], done: 0, phase: '' },
    };
  }
  return state.cleanup;
}

function rerenderCleanup() {
  if (state.view === 'utility' && state.utilityId === 'client-cleanup') renderUtility();
}

async function loadCleanupClients() {
  const c = cleanupState();
  c.loading = true;
  c.error = null;
  rerenderCleanup();
  const load = startLoad('cleanup-load', { title: 'Loading ScalePad CS clients' });
  load.progress(0, 'Reading clients from ScalePad CS…');
  const res = await send({ type: 'LIST_LMX_CLIENTS' });
  c.loading = false;
  if (res.ok) c.clients = (res.data || []).map((x) => ({ id: x.id, name: x.label || x.name || x.id })).sort((a, b) => a.name.localeCompare(b.name));
  else c.error = res.error || 'Could not load clients.';
  if (res.ok) load.finish((res.data || []).length + ' clients loaded'); else load.fail('Could not load clients · ' + c.error);
  rerenderCleanup();
}

function renderCleanup() {
  const c = cleanupState();
  if (!c.clients) {
    if (!c.loading && !c.error) queueMicrotask(loadCleanupClients);
    clearActionBar();
    return h('div', {},
      c.loading ? h('p', { class: 'muted', text: 'Loading ScalePad CS clients…' }) : '',
      c.error ? h('div', { class: 'callout callout-warn' }, icon('alert'), h('div', { text: c.error })) : '');
  }
  const run = c.run;
  const busy = run.running || c.tpl?.running;
  const mode = c.mode || 'clients';
  const modes = h('div', { class: 'seg', role: 'tablist', 'aria-label': 'Clean up mode' },
    ...[['clients', 'Client data'], ['templates', 'Templates & tags']].map(([id, label]) => h('button', {
      class: 'seg-btn' + (mode === id ? ' is-active' : ''), type: 'button', role: 'tab', 'aria-selected': String(mode === id), disabled: busy,
      onclick: () => { c.mode = id; rerenderCleanup(); },
    }, label)));
  const banner = h('div', { class: 'callout callout-danger', style: 'margin:0 0 14px' }, icon('alert'),
    h('div', {}, h('strong', { text: 'Permanent deletion. ' }), 'Items removed here cannot be restored.'));
  if (mode === 'templates') return h('div', {}, modes, banner, renderTemplateCleanup());
  const stage = run.running || run.items.length ? 'run' : c.preview ? 'confirm' : 'select';
  const out = h('div', {}, modes, banner,
    stage === 'run' ? renderCleanupRun() : stage === 'confirm' ? renderCleanupConfirm() : renderCleanupSelect());
  mountCleanupBar(stage);
  return out;
}

function renderCleanupSelect() {
  const c = cleanupState();
  const q = window.Propel.normName(c.search);
  const rows = c.clients.filter((x) => !q || window.Propel.normName(x.name).includes(q));
  const search = h('input', { class: 'input', type: 'search', placeholder: 'Search clients…', 'aria-label': 'Search clients', value: c.search });
  search.addEventListener('input', () => {
    c.search = search.value;
    c.limit = CLEANUP_PAGE;
    rerenderCleanup();
    const again = document.querySelector('.cleanup-search input');
    if (again) { again.focus(); again.setSelectionRange(again.value.length, again.value.length); }
  });
  return h('div', {},
    h('section', { class: 'card' },
      h('h2', { class: 'card-title', text: 'Record types' }),
      h('div', { class: 'type-grid' }, ...Object.entries(CLEANUP_TYPE_LABELS).map(([type, label]) => {
        const box = h('input', { type: 'checkbox' });
        box.checked = c.types.has(type);
        box.addEventListener('change', () => { box.checked ? c.types.add(type) : c.types.delete(type); rerenderCleanup(); });
        return h('label', { class: 'toggle-chip' }, box, label);
      }))),
    h('div', { class: 'review-toolbar' },
      h('h2', { text: 'Clients' }),
      h('span', { class: 'muted small', text: c.selected.size + ' selected of ' + c.clients.length }),
      // Applies to every client the search matches (all of them with no search), not just the rows on screen.
      rows.length ? (() => {
        const allOn = rows.every((x) => c.selected.has(x.id));
        return h('button', { class: 'link-btn', type: 'button', onclick: () => { for (const x of rows) allOn ? c.selected.delete(x.id) : c.selected.add(x.id); rerenderCleanup(); } },
          allOn ? (q ? 'Clear matching' : 'Clear all') : (q ? 'Select all ' + rows.length + ' matching' : 'Select all ' + rows.length));
      })() : ''),
    h('div', { class: 'cleanup-search client-search' }, search),
    // Same pick-list rows as the tenant migration client picker, so both read as one app.
    h('div', { class: 'pick-list' }, ...rows.slice(0, c.limit).map((client) => {
      const box = h('input', { type: 'checkbox', 'aria-label': 'Select ' + client.name });
      box.checked = c.selected.has(client.id);
      box.addEventListener('change', () => { box.checked ? c.selected.add(client.id) : c.selected.delete(client.id); rerenderCleanup(); });
      return h('label', { class: 'pick-row is-plain' },
        h('span', { class: 'pick-check' }, box),
        h('span', { class: 'pick-main' }, h('span', {}, h('strong', { text: client.name }))));
    })),
    rows.length > c.limit ? h('button', { class: 'btn btn-ghost btn-block', type: 'button', onclick: () => { c.limit += CLEANUP_PAGE; rerenderCleanup(); } },
      'Show ' + Math.min(CLEANUP_PAGE, rows.length - c.limit) + ' more of ' + (rows.length - c.limit)) : '');
}

async function previewCleanup() {
  const c = cleanupState();
  c.previewing = true;
  c.preview = null;
  rerenderCleanup();
  const preview = [];
  for (const id of c.selected) {
    const client = c.clients.find((x) => x.id === id);
    const res = await send({ type: 'CLEANUP_PREVIEW', payload: { clientId: id, types: [...c.types] } });
    preview.push({ id, name: client?.name || id, counts: res.ok ? res.data : {}, error: res.ok ? null : res.error });
  }
  c.previewing = false;
  c.preview = preview;
  c.confirm = { ack: false, typed: '' };
  rerenderCleanup();
}

function previewTotal(entry) {
  return Object.values(entry.counts).reduce((n, v) => n + (typeof v === 'number' ? v : 0), 0);
}

function renderCleanupConfirm() {
  const c = cleanupState();
  const grand = c.preview.reduce((n, e) => n + previewTotal(e), 0);
  const ack = h('input', { type: 'checkbox' });
  ack.checked = c.confirm.ack;
  ack.addEventListener('change', () => { c.confirm.ack = ack.checked; mountCleanupBar('confirm'); });
  const typed = h('input', { class: 'input', type: 'text', placeholder: 'Type DELETE', 'aria-label': 'Type DELETE to confirm', value: c.confirm.typed, autocomplete: 'off' });
  typed.addEventListener('input', () => { c.confirm.typed = typed.value; mountCleanupBar('confirm'); });
  return h('div', {},
    h('div', { class: 'review-toolbar', style: 'margin-top:0' },
      h('h2', { text: 'Preview' }),
      h('button', { class: 'link-btn', type: 'button', onclick: () => { c.preview = null; rerenderCleanup(); } }, 'Back to selection')),
    h('div', { class: 'client-list' }, ...c.preview.map((e) => h('div', { class: 'review-item' },
      h('div', { class: 'client-top' }, h('span', { class: 'review-main' }, h('strong', { text: e.name })), h('span', { class: 'chip ' + (previewTotal(e) ? 'chip-danger' : 'chip-neutral'), text: previewTotal(e) + ' records' })),
      e.error ? h('p', { class: 'q-error', text: e.error }) : h('p', { class: 'muted small', text: Object.entries(e.counts)
        .map(([t, v]) => CLEANUP_TYPE_LABELS[t] + ' ' + (typeof v === 'number' ? v : 'error')).join(' · ') })))),
    h('section', { class: 'card', style: 'margin-top:14px' },
      h('h2', { class: 'card-title', text: 'Confirm deletion of ' + grand + ' records' }),
      h('p', { class: 'muted small', text: c.preview.length + (c.preview.length === 1 ? ' client' : ' clients') + ' · ' + [...c.types].map((t) => CLEANUP_TYPE_LABELS[t]).join(', ') }),
      h('label', { class: 'confirm-row' }, ack, 'I understand these records will be permanently deleted from ScalePad CS.'),
      h('div', { class: 'field' }, h('label', { class: 'field-label', text: 'Type DELETE to confirm' }), typed)));
}

function renderCleanupRun() {
  const run = cleanupState().run;
  const pct = run.items.length ? Math.round((run.done / run.items.length) * 100) : 0;
  const totals = run.items.reduce((t, i) => { for (const r of Object.values(i.results)) { t.deleted += r.deleted || 0; t.failed += (r.failures || []).length; } return t; }, { deleted: 0, failed: 0 });
  return h('section', { class: 'run-panel' },
    h('div', { class: 'review-toolbar', style: 'margin-top:0' },
      h('h2', { text: run.running ? (run.paused ? 'Paused' : 'Deleting…') : 'Clean up finished' }),
      h('span', { class: 'muted small', text: totals.deleted + ' deleted · ' + totals.failed + ' failed' })),
    run.running ? h('p', { class: 'muted small', 'aria-live': 'polite', text: run.paused ? 'Paused after the current record type.' : run.phase }) : '',
    h('div', { class: 'run-list' }, ...run.items.map((i) => h('div', { class: 'run-item' },
      h('span', { class: 'review-main' }, h('strong', { text: i.name }),
        h('small', { text: Object.entries(i.results).map(([t, r]) => CLEANUP_TYPE_LABELS[t] + ' ' + (r.error ? 'failed' : r.deleted + '/' + r.total)).join(' · ') || 'Queued' })),
      h('span', { class: 'chip ' + ({ queued: 'chip-neutral', running: 'chip-info', done: 'chip-success', partial: 'chip-warn', failed: 'chip-danger' }[i.status]), text: i.status[0].toUpperCase() + i.status.slice(1) })))));
}

function mountCleanupBar(stage) {
  const c = cleanupState();
  const run = c.run;
  if (stage === 'select') {
    setActionBar({ info: c.selected.size + ' clients · ' + c.types.size + ' types',
      actions: [{ label: c.previewing ? 'Counting…' : 'Preview counts', disabled: !c.selected.size || !c.types.size || c.previewing, onClick: previewCleanup }] });
  } else if (stage === 'confirm') {
    const ready = c.confirm.ack && c.confirm.typed.trim() === 'DELETE' && c.preview.some((e) => previewTotal(e) > 0);
    setActionBar({ info: c.preview.reduce((n, e) => n + previewTotal(e), 0) + ' records',
      actions: [{ label: 'Delete permanently', kind: 'danger', disabled: !ready || jobRunning('client-cleanup'), onClick: runCleanup }] });
  } else if (run.running) {
    setActionBar({ info: run.done + ' / ' + run.items.length + ' clients done',
      actions: [{ label: run.paused ? 'Resume' : 'Pause', kind: 'secondary', onClick: () => { run.paused = !run.paused; rerenderCleanup(); } }] });
  } else {
    setActionBar({ info: 'Finished', actions: [
      { label: 'Export CSV', kind: 'secondary', onClick: exportCleanupCsv },
      { label: 'New clean up', onClick: () => { run.items = []; c.preview = null; c.selected.clear(); rerenderCleanup(); } }] });
  }
}

async function runCleanup() {
  const c = cleanupState();
  const run = c.run;
  if (!startJob('client-cleanup', {
    title: 'Client clean up',
    read: () => ({ running: run.running, done: run.running && jobProgress('client-cleanup') ? jobProgress('client-cleanup').done : run.done,
      total: run.running && jobProgress('client-cleanup') ? jobProgress('client-cleanup').total : run.items.length,
      status: run.running ? (run.paused ? 'Paused · ' : '') + 'Client ' + Math.min(run.done + 1, run.items.length) + ' of ' + run.items.length + ' · ' + (run.phase || '').replace(/…$/, '') + (jobProgress('client-cleanup')?.text ? ' · ' + jobProgress('client-cleanup').text : '')
        : 'Finished · ' + run.items.filter((i) => i.status === 'done').length + ' of ' + run.items.length + ' clients cleaned',
      tone: run.items.some((i) => i.status === 'failed') ? 'failed' : run.items.some((i) => i.status === 'partial') ? 'warn' : '' }),
    openDetails: () => openUtilityById('client-cleanup'),
    isOpen: () => state.view === 'utility' && state.utilityId === 'client-cleanup',
  })) return;
  const types = Object.keys(CLEANUP_TYPE_LABELS).filter((t) => c.types.has(t)); // children-first order
  run.items = c.preview.filter((e) => previewTotal(e) > 0).map((e) => ({ id: e.id, name: e.name, status: 'queued', results: {} }));
  run.done = 0;
  run.running = true;
  run.paused = false;
  // Total records to delete (selected types only), so the bar moves with every record.
  const grand = c.preview.filter((e) => previewTotal(e) > 0).reduce((n, e) => n + types.reduce((m, t) => m + (typeof e.counts[t] === 'number' ? e.counts[t] : 0), 0), 0);
  const doneRecords = () => run.items.reduce((n, i) => n + Object.values(i.results).reduce((m, r) => m + (r.total || 0), 0), 0);
  delete shell.progress['client-cleanup'];
  rerenderCleanup();
  for (const item of run.items) {
    item.status = 'running';
    for (const type of types) {
      while (run.paused) await new Promise((r) => setTimeout(r, 400));
      run.phase = item.name + ': deleting ' + CLEANUP_TYPE_LABELS[type].toLowerCase() + '…';
      rerenderCleanup();
      const res = await send({ type: 'CLEANUP_DELETE_TYPE', payload: { clientId: item.id, type, jobId: 'client-cleanup', base: doneRecords(), grand, label: CLEANUP_TYPE_LABELS[type] } });
      item.results[type] = res.ok ? res.data : { total: 0, deleted: 0, failures: [], error: res.error };
    }
    const results = Object.values(item.results);
    const failed = results.some((r) => r.error || r.failures?.length);
    const deletedAny = results.some((r) => r.deleted);
    item.status = !failed ? 'done' : deletedAny ? 'partial' : 'failed';
    setItemIssues('cleanup', item.name, Object.entries(item.results).flatMap(([type, r]) => (r.error
      ? [{ severity: 'error', detail: CLEANUP_TYPE_LABELS[type] + ': ' + r.error }]
      : (r.failures || []).map((f) => ({ severity: 'error', detail: CLEANUP_TYPE_LABELS[type] + ' record ' + f.id + ' not deleted: ' + f.detail })))));
    await saveIssues();
    run.done++;
    rerenderCleanup();
  }
  run.running = false;
  run.phase = '';
  rerenderCleanup();
  const deleted = run.items.reduce((n, i) => n + Object.values(i.results).reduce((m, r) => m + (r.deleted || 0), 0), 0);
  await recordEvent('Client clean up', deleted + ' records deleted across ' + run.items.length + ' client(s)');
  showToast('Clean up finished: ' + deleted + ' records deleted.');
}

function exportCleanupCsv() {
  const rows = [['client', 'record_type', 'total', 'deleted', 'failed_record_id', 'detail']];
  for (const i of cleanupState().run.items) {
    for (const [type, r] of Object.entries(i.results)) {
      if (r.failures?.length) for (const f of r.failures) rows.push([i.name, type, r.total, r.deleted, f.id, f.detail]);
      else rows.push([i.name, type, r.total, r.deleted, '', r.error || '']);
    }
  }
  const csv = rows.map((row) => row.map((v) => '"' + String(v ?? '').replace(/"/g, '""') + '"').join(',')).join('\n');
  const a = h('a', { href: URL.createObjectURL(new Blob([csv], { type: 'text/csv' })), download: 'client-cleanup-' + new Date().toISOString().slice(0, 10) + '.csv' });
  document.body.appendChild(a);
  a.click();
  a.remove();
}

// ---------- settings ----------

function renderSettings() {
  const body = $('settingsBody');
  const hasKey = !!state.config.apiKey;
  const status = state.conn.status;
  const ok = status === 'ok';

  // API connection card
  const keyInput = h('input', {
    id: 'apiKeyInput', class: 'input', type: 'password', autocomplete: 'off', spellcheck: 'false',
    placeholder: hasKey ? '•••••••••••••••• (saved)' : 'Paste your ScalePad API key',
  });
  const toggle = h('button', {
    class: 'icon-btn', type: 'button', 'aria-label': 'Show or hide API key', 'data-tip': 'Show / hide',
    onclick: () => { keyInput.type = keyInput.type === 'password' ? 'text' : 'password'; },
  }, icon('eye'));
  const stateText = {
    ok: ['Connected', 'API key verified · ' + state.conn.users.length + ' active user(s) found'],
    bad: ['Connection failed', state.conn.error || 'The saved key was rejected.'],
    none: ['Not connected', 'Add an API key to enable migrations.'],
    checking: ['Checking…', 'Verifying the saved API key.'],
    unknown: ['Checking…', 'Verifying the saved API key.'],
  }[status];

  const apiCard = h('section', { class: 'card', 'aria-labelledby': 'apiCardTitle' },
    h('div', { class: 'status-row' },
      h('span', { class: 'state-icon ' + (ok ? 'ok' : (status === 'bad' || status === 'none') ? 'bad' : '') }, icon(ok ? 'check' : 'key')),
      h('div', {}, h('strong', { id: 'apiCardTitle', text: 'ScalePad CS API · ' + stateText[0] }), h('small', { text: stateText[1] })),
    ),
    h('div', { class: 'field' },
      h('label', { class: 'field-label', for: 'apiKeyInput', text: hasKey ? 'Replace API key' : 'API key' }),
      h('div', { class: 'input-group' }, keyInput, toggle),
      h('span', { class: 'field-help', text: 'Stored locally in this browser profile. Requests go to api.scalepad.com only.' }),
    ),
    h('div', { class: 'btn-row' },
      h('button', { class: 'btn btn-primary', type: 'button', onclick: saveApiKey }, ok && !hasKey ? 'Save' : 'Save & Test'),
      hasKey ? h('button', { class: 'btn btn-secondary', type: 'button', onclick: () => verifyConnection(true) }, 'Test') : '',
    ),
    hasKey ? h('button', { class: 'btn btn-danger-ghost btn-block', type: 'button', onclick: removeApiKey }, 'Remove API Key') : '',
  );

  // defaults
  const evaluator = h('select', { id: 'evaluatorSelect', class: 'input', disabled: !ok });
  fillEvaluatorSelect(evaluator);
  evaluator.addEventListener('change', async () => {
    state.config.evaluateUserId = evaluator.value;
    await send({ type: 'SET_EVALUATE_USER', evaluateUserId: evaluator.value });
    showToast('Default assigned user saved.');
    renderRail();
  });
  const defaultsCard = h('section', { class: 'card', 'aria-labelledby': 'defaultsTitle' },
    h('h2', { id: 'defaultsTitle', class: 'card-title', text: 'Migration defaults' }),
    h('p', { class: 'muted', text: 'Each migrated item keeps its owner: the person who owns, created or evaluated it in the source is matched to a ScalePad user: by full name for page migrations, by email then name for tenant migrations.' }),
    h('div', { class: 'field' },
      h('label', { class: 'field-label', for: 'evaluatorSelect', text: 'Default assigned user' }),
      evaluator,
      h('span', { class: 'field-help', text: ok ? 'Used only when the source person can’t be matched to a ScalePad user, for owners, assignees and assessment evaluators.' : 'Connect the API to load users.' }),
    ),
  );

  // source access
  const accessCard = h('section', { class: 'card', 'aria-labelledby': 'accessTitle' },
    h('h2', { id: 'accessTitle', class: 'card-title', text: 'Source page access' }),
    h('p', { class: 'muted', text: 'The utility reads pages on these sites only after you allow it.' }),
    // Only sources that are actually built: nothing else should be able to ask for a host.
    h('div', { style: 'margin-top:8px' }, ...SOURCES.filter((source) => source.status !== 'planned').map((source) => {
      const granted = !!state.access[source.id];
      return h('div', { class: 'access-row' },
        makeLogo(source),
        h('span', {}, h('strong', { text: source.name }), h('small', { text: source.origins[0].replace('https://', '').replace('/*', '') })),
        granted
          ? h('span', { class: 'chip chip-success', text: 'Allowed' })
          : h('button', { class: 'btn btn-secondary btn-sm', type: 'button', onclick: () => requestAccess(source) }, 'Allow'),
      );
    })),
  );

  // backup: settings + every migration record (the ledgers that stop a second run duplicating the first)
  const ledgerCard = h('section', { class: 'card', 'aria-labelledby': 'ledgerTitle' },
    h('h2', { id: 'ledgerTitle', class: 'card-title', text: 'Backup' }),
    h('p', { class: 'muted', text: 'Your settings and everything this browser has already migrated, in one file. Import it on another computer or Chrome profile to pick up where you left off without creating anything twice.' }),
    h('ul', { class: 'muted small', style: 'padding-left:18px;margin:8px 0 0' },
      h('li', { text: 'Settings: default assigned user, source order, saved client matches.' }),
      h('li', { text: 'Migration records: ' + Object.values(BACKUP_LABELS).join(', ') + '.' }),
      h('li', { text: 'Not included: API keys, Vanta and Drata credentials, and other secrets.' })),
    h('div', { class: 'picker-actions', style: 'margin-top:10px' },
      h('button', { class: 'btn btn-secondary btn-sm', type: 'button', onclick: exportLedger }, 'Export backup'),
      h('button', { class: 'btn btn-secondary btn-sm', type: 'button', onclick: importLedger }, 'Import backup')),
    h('span', { class: 'field-help', style: 'margin-top:8px', text: 'Importing merges records (entries already in this browser win) and asks before applying settings. Files from the older “Export record” still import.' }),
  );

  body.replaceChildren(inlineGuide('settings'), apiCard, defaultsCard, experienceCard(), accessCard, ledgerCard, updatesCard());
  const settingsHead = document.querySelector('#settingsView .page-head');
  if (settingsHead && !settingsHead.querySelector('.help-btn')) { settingsHead.classList.add('has-help'); settingsHead.appendChild(helpButton('settings')); }
}

const BACKUP_LABELS = {
  propelMigrationLedger: 'Propel, MyITProcess and Strategy Overview',
  controlmapTenantLedger: 'ControlMap tenant migration',
  tenantMigrationLedger: 'ScalePad CS tenant migration',
  controlmapSyncItems: 'ControlMap workstream sync',
  vantaMigrationLedger: 'Vanta → ControlMap',
  drataMigrationLedger: 'Drata → ControlMap',
};

async function exportLedger() {
  const res = await send({ type: 'EXPORT_BACKUP' });
  if (!res.ok) { showToast('Could not read the settings and records.'); return; }
  const a = h('a', {
    href: URL.createObjectURL(new Blob([JSON.stringify(res.data, null, 2)], { type: 'application/json' })),
    download: 'scalepad-migration-utility-backup-' + new Date().toISOString().slice(0, 10) + '.json',
  });
  document.body.appendChild(a);
  a.click();
  a.remove();
  const entries = Object.values(res.data.summary || {}).reduce((n, x) => n + x, 0);
  showToast('Exported your settings and ' + entries + ' migration record entr' + (entries === 1 ? 'y' : 'ies') + '. No API keys are included.');
}

function importLedger() {
  const picker = h('input', { type: 'file', accept: 'application/json,.json', style: 'display:none' });
  picker.addEventListener('change', async () => {
    const file = picker.files?.[0];
    picker.remove();
    if (!file) return;
    let parsed;
    try { parsed = JSON.parse(await file.text()); } catch (_e) { showToast('That file is not valid JSON.'); return; }
    const s = parsed?.settings || {};
    const parts = [
      s.evaluateUserId ? 'default assigned user' : null,
      s.uiPrefs?.sourceOrder?.length ? 'source order' : null,
      s.uiPrefs?.experience?.done && !s.uiPrefs.experience.all ? 'your picked tools' : null,
      Object.keys(s).some((k) => k.startsWith('propelClientMap')) ? 'saved client matches' : null,
    ].filter(Boolean);
    const applySettings = parts.length
      ? confirm('Migration records in this file will be merged into this browser’s records.\n\nAlso apply its settings (' + parts.join(', ') + ')?\n\nOK applies them; Cancel imports the records only.')
      : false;
    const res = await send({ type: 'IMPORT_BACKUP', payload: { file: parsed, applySettings } });
    if (!res.ok) { showToast(res.error || 'Could not import that file.'); return; }
    const added = Object.values(res.data.added || {}).reduce((n, x) => n + x, 0);
    if (res.data.settingsApplied.length) {
      await loadPrefs();
      const cfg = await send({ type: 'GET_CONFIG' });
      if (cfg.ok) state.config = cfg.data || state.config;
      renderRail();
      if (state.view === 'settings') renderSettings(); else renderHome();
    }
    showToast('Added ' + added + ' new record entr' + (added === 1 ? 'y' : 'ies') + (res.data.settingsApplied.length ? ' and applied the settings.' : '.'));
  });
  document.body.appendChild(picker);
  picker.click();
}

function fillEvaluatorSelect(select) {
  select.replaceChildren();
  if (!state.conn.users.length) {
    select.appendChild(h('option', { value: '', text: isConnected() ? 'No active users found' : 'Not connected' }));
    return;
  }
  select.appendChild(h('option', { value: '', text: 'Select a user…' }));
  for (const user of state.conn.users) {
    const name = ((user.first_name || '') + ' ' + (user.last_name || '')).trim();
    select.appendChild(h('option', { value: user.user_id, text: name + ' (' + user.email + ')' }));
  }
  select.value = state.config.evaluateUserId || '';
}

async function saveApiKey() {
  const input = $('apiKeyInput');
  const apiKey = input?.value.trim();
  if (!apiKey) {
    showToast('Paste an API key first.');
    input?.focus();
    return;
  }
  await send({ type: 'SET_API_KEY', apiKey });
  state.config.apiKey = apiKey;
  await verifyConnection(true);
  if (isConnected()) await recordEvent('Connected ScalePad CS', 'API key verified');
}

async function removeApiKey() {
  if (!confirm('Remove the saved ScalePad CS API key from this browser?')) return;
  await send({ type: 'SET_API_KEY', apiKey: null });
  state.config.apiKey = null;
  state.conn = { status: 'none', users: [], error: null };
  showToast('API key removed.');
  refreshChrome();
}

async function verifyConnection(announce = false) {
  if (!state.config.apiKey) {
    state.conn = { status: 'none', users: [], error: null };
    refreshChrome();
    return;
  }
  state.conn.status = 'checking';
  refreshChrome();
  const response = await send({ type: 'RECENT_EVALUATORS' });
  if (response.ok) {
    state.conn = { status: 'ok', users: response.data || [], error: null };
    if (announce) showToast('Connected to ScalePad CS.');
  } else {
    state.conn = { status: 'bad', users: [], error: response.error };
    if (announce) showToast('Connection failed: ' + (response.error || 'unknown error'));
  }
  refreshChrome();
}

function refreshChrome() {
  renderRail();
  renderFooter();
  if (state.view === 'settings') renderSettings();
  if (state.view === 'home') renderHome();
  if (state.view === 'source') renderSource();
  setRailActive();
}

function setRailActive() {
  for (const button of document.querySelectorAll('.rail-source')) {
    button.classList.toggle('is-active', state.view === 'source' && button.dataset.source === state.sourceId);
  }
}

// ---------- state + context ----------

async function loadState() {
  state.tab = await activeTab();
  const response = await send({ type: 'GET_SIDE_PANEL_STATE', tabId: state.tab?.id });
  if (response.ok && response.data) state.data = response.data;
  renderContextBar();
}

async function refreshContext({ silent = false } = {}) {
  if (refreshInFlight) return;
  state.tab = await activeTab();
  if (!state.tab?.id) {
    renderContextBar();
    if (!silent) showToast('No active tab is available.');
    return;
  }
  refreshInFlight = true;
  $('refreshContextBtn').disabled = true;
  const response = await send({ type: 'GET_SIDE_PANEL_CONTEXT', tabId: state.tab.id });
  refreshInFlight = false;
  $('refreshContextBtn').disabled = false;
  if (response.ok) state.data = response.data;
  renderContextBar();
  if (state.view === 'home') renderHome();
  if (!silent) showToast(response.ok ? 'Page refreshed.' : (response.error || 'This page cannot be read.'));
}

async function recordEvent(label, detail) {
  window.ScalePadDiagnostics?.record({ eventType: 'user_action', stepName: label, message: detail || '' });
  const response = await send({ type: 'RECORD_SIDE_PANEL_EVENT', tabId: state.tab?.id, event: { label, detail } });
  if (response.ok) {
    state.data = response.data;
  }
}

async function loadAccess() {
  const snapshot = await refreshDiagnosticPermissions();
  for (const source of SOURCES) {
    const detail = snapshot.sourceAccess.find((entry) => entry.sourceId === source.id);
    // A source that isn't built has no host permission to request yet.
    state.access[source.id] = !!detail?.granted;
  }
}

async function requestAccess(source) {
  const granted = await new Promise((resolve) => {
    if (!chrome.permissions?.request) return resolve(false);
    chrome.permissions.request({ origins: source.origins }, (result) => resolve(!chrome.runtime.lastError && !!result));
  });
  if (!granted) {
    window.ScalePadDiagnostics?.record({ eventType: 'permission_request_denied', severity: 'warning', stepName: 'request_access', message: 'Page access was not granted for ' + source.name + '.', metadata: { source: source.id } });
    showToast('Page access was not granted for ' + source.name + '.');
    return false;
  }
  state.access[source.id] = true;
  await refreshDiagnosticPermissions();
  window.ScalePadDiagnostics?.record({ eventType: 'permission_request_granted', stepName: 'request_access', message: source.name + ' page access allowed.', metadata: { source: source.id } });
  showToast(source.name + ' page access allowed.');
  if (state.view === 'settings') renderSettings();
  if (state.view === 'source') renderSource();
  return true;
}

async function openSourceInActiveTab(source) {
  state.tab = await activeTab();
  if (!state.tab?.id) {
    showToast('No active tab is available.');
    return;
  }
  await chrome.tabs.update(state.tab.id, { url: source.startUrl });
  await recordEvent('Opened ' + source.name, source.startUrl);
}

// ---------- source detail ----------

async function openSource(sourceId) {
  const source = sourceById(sourceId);
  if (!source) return;
  setView('source', { sourceId });
  noteRecent('source:' + source.id);
  await recordEvent('Opened source', source.name);
  if (ENGINES[source.id]) { useEngine(source.id); await loadPropelList(); }
}

function renderSource() {
  const source = sourceById(state.sourceId);
  if (!source) return setView('home');
  if (ENGINES[source.id]) { useEngine(source.id); renderPropel(source); }
  else if (GRC_SOURCES[source.id]) renderGrcSource(source);
  else if (source.id === 'lifecycleinsights') renderLciReport(source);
  else if (source.id === 'connectwisecpq') renderCpqSource(source);
  else renderGenericSource(source);
}

// ----- GRC → ControlMap (Vanta, Drata) -----
// API-to-API migrations into one ControlMap client. Each source supplies its connect form and a
// few words; the flow is shared: connect → choose → check readiness → dry run → migrate. The run
// goes one record type at a time so the panel can show progress, and every type is recorded in a
// ledger so a re-run only fills gaps.

const GRC_OBJECTS = {
  controls: 'Controls',
  policies: 'Policies',
  evidence: 'Evidence & files',
  risks: 'Risks',
  vendors: 'Vendors',
};
const GRC_ORDER = ['controls', 'policies', 'evidence', 'risks', 'vendors'];

const GRC_SOURCES = {
  vanta: {
    msg: 'VANTA',
    regions: [['us', 'US, EU or AU (api.vanta.com)', 'https://api.vanta.com/*'], ['gov', 'Vanta for Government (api.vanta-gov.com)', 'https://api.vanta-gov.com/*']],
    fields: [['clientId', 'Client ID', 'text'], ['clientSecret', 'Client secret', 'password']],
    secretHelp: 'Kept in memory for this browser session only, never saved to disk. Vanta allows one active login per application, so don’t reuse an app another tool depends on.',
    connectedText: (s) => (s.frameworks ?? '?') + ' framework(s) available. The connection lasts for this browser session only.',
    library: ['Include Vanta’s standard controls', 'Off: only your custom controls. On: also the Vanta library controls in the chosen frameworks. Controls that already exist in ControlMap with the same code or name are matched, not duplicated.', true],
    status: ['Estimate control status from Vanta results', 'Vanta’s API has no control status. When on, a control whose tests and documents are all OK is set to Implemented, partly OK to Partially Implemented. Off: status is left for you to set.', false],
    statusPhase: 'Setting estimated control status…',
    rate: 'Vanta allows about 50 requests a minute, so a large account takes a few minutes.',
    untested: 'Built from Vanta’s API documentation and not yet run against a live Vanta account. Use Dry run first and check the results in ControlMap.',
  },
  drata: {
    msg: 'DRATA',
    regions: [['na', 'North America (public-api.drata.com)', 'https://public-api.drata.com/*'], ['eu', 'Europe (public-api.eu.drata.com)', 'https://public-api.eu.drata.com/*'], ['apac', 'Asia Pacific (public-api.apac.drata.com)', 'https://public-api.apac.drata.com/*']],
    fields: [['apiKey', 'API key', 'password']],
    secretHelp: 'Kept in memory for this browser session only, never saved to disk.',
    connectedText: (s) => (s.workspaces ?? '?') + ' workspace(s) available. The connection lasts for this browser session only.',
    // Evidence and policy files download from Drata's signed storage links.
    extraOrigins: ['https://*.amazonaws.com/*'],
    workspaces: true,
    library: ['Include controls outside the chosen frameworks', 'Off: only controls linked to the chosen frameworks. On: every active control in the workspace. Controls that already exist in ControlMap with the same code or name are matched, not duplicated.', false],
    status: ['Set control status from Drata readiness', 'Drata marks each control ready or not. Ready becomes Implemented; some passing tests or valid evidence becomes Partially Implemented; otherwise Not Implemented.', true],
    statusPhase: 'Setting control status from Drata…',
    rate: 'Drata allows about 500 requests a minute.',
    untested: 'Built from Drata’s API documentation and not yet run against a live Drata account. Use Dry run first and check the results in ControlMap.',
  },
};

function grcState(id) {
  state.grc = state.grc || {};
  if (!state.grc[id]) {
    const cfg = GRC_SOURCES[id];
    state.grc[id] = {
      status: null, frameworks: null, workspaces: null, workspaceId: '', cmClients: null, loading: false, busy: false, error: null,
      region: cfg.regions[0][0], form: {}, cmClientId: '', frameworkIds: new Set(), objects: new Set(GRC_ORDER),
      includeLibrary: cfg.library[2], deriveStatus: cfg.status[2], controlSet: '', controlFamily: '', lookups: null,
      preflight: null, dryRun: null, result: null, phase: '',
    };
  }
  return state.grc[id];
}
const rerenderGrc = (id) => { if (state.view === 'source' && state.sourceId === id) renderSource(); };
const grcSend = (id, type, payload) => send({ type: GRC_SOURCES[id].msg + '_' + type, ...(payload ? { payload } : {}) });

async function grcInit(id) {
  const g = grcState(id);
  if (g.status || g.loading) return;
  g.loading = true;
  const res = await grcSend(id, 'STATUS');
  g.loading = false;
  g.status = res.ok ? res.data : { connected: false };
  if (g.status.connected) await grcLoadBasics(id);
  rerenderGrc(id);
}

async function grcConnect(id) {
  const cfg = GRC_SOURCES[id];
  const g = grcState(id);
  const values = Object.fromEntries(cfg.fields.map(([key]) => [key, ($('grc-' + id + '-' + key)?.value || '').trim()]));
  if (cfg.fields.some(([key]) => !values[key])) { g.error = 'Fill in ' + cfg.fields.map(([, label]) => label.toLowerCase()).join(' and ') + '.'; return rerenderGrc(id); }
  // Host access is requested here, from the click, as Chrome requires.
  const origins = [cfg.regions.find(([r]) => r === g.region)[2], ...(cfg.extraOrigins || [])];
  const granted = await chrome.permissions.request({ origins }).catch(() => false);
  if (!granted) { g.error = 'Chrome access to ' + origins.map((o) => o.replace('/*', '')).join(' and ') + ' is needed.'; return rerenderGrc(id); }
  g.busy = true; g.error = null; rerenderGrc(id);
  const res = await grcSend(id, 'CONNECT', { ...values, region: g.region });
  g.busy = false;
  if (!res.ok) { g.error = res.error; return rerenderGrc(id); }
  g.status = res.data;
  for (const [key, , kind] of cfg.fields) if (kind !== 'password') g.form[key] = values[key];
  await grcLoadBasics(id);
  await recordEvent('Connected ' + sourceById(id).name, '');
  rerenderGrc(id);
}

async function grcDisconnect(id) {
  await grcSend(id, 'DISCONNECT');
  state.grc[id] = null;
  rerenderGrc(id);
}

async function grcLoadBasics(id) {
  const cfg = GRC_SOURCES[id];
  const g = grcState(id);
  if (cfg.workspaces && !g.workspaces) {
    const ws = await grcSend(id, 'WORKSPACES');
    if (ws.ok) { g.workspaces = ws.data; g.workspaceId = g.workspaceId || String((ws.data.find((w) => w.primary) || ws.data[0])?.id || ''); } else g.error = ws.error;
  }
  const [fw, cm] = await Promise.all([grcSend(id, 'FRAMEWORKS', { workspaceId: g.workspaceId }), g.cmClients ? null : grcSend(id, 'CM_CLIENTS')]);
  if (fw.ok) { g.frameworks = fw.data; g.frameworkIds = new Set(fw.data.map((f) => String(f.id))); } else g.error = fw.error;
  if (cm) { if (cm.ok) g.cmClients = cm.data; else g.error = cm.error; }
}

async function grcLoadLookups(id) {
  const g = grcState(id);
  g.lookups = null;
  if (!g.cmClientId) return rerenderGrc(id);
  const res = await grcSend(id, 'CM_LOOKUPS', { cmClientId: g.cmClientId });
  if (res.ok) {
    g.lookups = res.data;
    if (!g.lookups.controlSets.includes(g.controlSet)) g.controlSet = g.lookups.controlSets[0] || '';
    if (!g.lookups.controlFamilies.includes(g.controlFamily)) g.controlFamily = g.lookups.controlFamilies[0] || '';
  } else g.error = res.error;
  rerenderGrc(id);
}

function grcPayload(id, extra = {}) {
  const g = grcState(id);
  return {
    cmClientId: g.cmClientId, workspaceId: g.workspaceId, frameworkIds: [...g.frameworkIds], objects: GRC_ORDER.filter((k) => g.objects.has(k)),
    includeLibrary: g.includeLibrary, deriveStatus: g.deriveStatus, controlSet: g.controlSet, controlFamily: g.controlFamily, ...extra,
  };
}

async function grcPreflight(id) {
  const g = grcState(id);
  g.busy = true; g.error = null; g.preflight = null; g.dryRun = null; g.result = null;
  g.phase = 'Reading ' + sourceById(id).name + ' and ControlMap… ' + GRC_SOURCES[id].rate;
  rerenderGrc(id);
  const res = await grcSend(id, 'PREFLIGHT', grcPayload(id));
  g.busy = false; g.phase = '';
  if (!res.ok) g.error = res.error; else g.preflight = res.data;
  rerenderGrc(id);
}

async function grcRun(id, dryRun) {
  const cfg = GRC_SOURCES[id];
  const g = grcState(id);
  const name = sourceById(id).name;
  const client = (g.cmClients || []).find((c) => c.id === g.cmClientId);
  const types = GRC_ORDER.filter((k) => g.objects.has(k));
  if (!client || !types.length) return;
  if (!dryRun && !confirm('Migrate ' + types.map((k) => GRC_OBJECTS[k].toLowerCase()).join(', ') + ' from ' + name + ' into the ControlMap client "' + client.name + '"?\n\n'
    + 'This creates records in ControlMap. Records already migrated are skipped.')) return;
  g.busy = true; g.error = null;
  const out = { counts: {}, notes: [], errors: [] };
  if (dryRun) g.dryRun = null; else g.result = null;
  const run = async (type, phase) => {
    g.phase = phase;
    rerenderGrc(id);
    const res = await grcSend(id, 'MIGRATE_STEP', grcPayload(id, { type, dryRun: !!dryRun }));
    if (!res.ok) { out.errors.push((GRC_OBJECTS[type] || type) + ': ' + res.error); return; }
    Object.assign(out.counts, res.data.counts);
    out.notes.push(...res.data.notes);
    out.errors.push(...res.data.errors);
  };
  for (const type of types) await run(type, (dryRun ? 'Checking ' : 'Migrating ') + GRC_OBJECTS[type].toLowerCase() + '…');
  if (!dryRun && g.deriveStatus && g.objects.has('controls')) await run('status', cfg.statusPhase);
  g.busy = false; g.phase = '';
  if (dryRun) g.dryRun = out; else {
    g.result = out;
    setItemIssues(id, name + ' → ' + client.name, [...out.errors.map((e) => ({ severity: 'error', detail: e })), ...out.notes.map((n) => ({ severity: 'warning', detail: n }))]);
    await saveIssues();
    await recordEvent(name + ' migration', client.name);
  }
  rerenderGrc(id);
}

function grcCounts(title, data) {
  const rows = Object.entries(data.counts || {});
  const label = (k) => ({ ...GRC_OBJECTS, files: 'Files', status: 'Control status' })[k] || k;
  return h('div', { class: 'callout callout-info', style: 'display:block' }, icon('check'),
    h('div', {},
      h('strong', { text: title }),
      rows.length ? h('div', { class: 'client-list', style: 'margin-top:6px' }, ...rows.map(([k, c]) => h('div', { class: 'review-item' },
        h('span', { class: 'review-main' }, h('strong', { text: label(k) }),
          h('small', { text: c.created + ' created · ' + c.updated + ' matched/updated · ' + c.skipped + ' skipped · ' + c.failed + ' failed' })))))
        : h('p', { class: 'muted small', text: 'Nothing to migrate for the selected types.' }),
      ...[...new Set(data.notes || [])].slice(0, 12).map((n) => h('p', { class: 'muted small', text: n })),
      ...(data.errors || []).slice(0, 10).map((e) => h('p', { class: 'muted small', text: e })),
      (data.errors || []).length > 10 ? h('p', { class: 'muted small', text: '…and ' + (data.errors.length - 10) + ' more. See Results.' }) : ''));
}

function renderGrcSource(source) {
  const id = source.id;
  const cfg = GRC_SOURCES[id];
  const g = grcState(id);
  if (!g.status) queueMicrotask(() => grcInit(id));
  const connected = !!g.status?.connected;
  const stepNames = ['Connect ' + source.name, 'Choose what to migrate', 'Check and preview', 'Migrate to ControlMap'];
  const current = !connected ? 0 : !g.preflight ? 1 : !g.dryRun ? 2 : 3;

  const region = h('select', { class: 'input', 'aria-label': source.name + ' region', disabled: connected || g.busy });
  for (const [value, text] of cfg.regions) region.appendChild(h('option', { value, text }));
  region.value = g.region;
  region.addEventListener('change', () => { g.region = region.value; });

  const connectCard = h('section', { class: 'card' },
    h('h2', { class: 'card-title', text: connected ? source.name + ' connected' : 'Connect ' + source.name }),
    connected
      ? h('div', {},
        h('p', { class: 'muted', text: cfg.connectedText(g.status) }),
        h('button', { class: 'link-btn', type: 'button', onclick: () => grcDisconnect(id) }, 'Disconnect ' + source.name))
      : h('div', {},
        h('div', { class: 'field' }, h('label', { class: 'field-label', text: 'Region' }), region),
        ...cfg.fields.map(([key, label, kind], i) => h('div', { class: 'field' },
          h('label', { class: 'field-label', for: 'grc-' + id + '-' + key, text: label }),
          h('input', { id: 'grc-' + id + '-' + key, class: 'input', type: kind, autocomplete: 'off', spellcheck: 'false', value: kind === 'password' ? '' : g.form[key] || '' }),
          i === cfg.fields.length - 1 ? h('span', { class: 'field-help', text: cfg.secretHelp }) : '')),
        h('button', { class: 'btn btn-primary btn-block', type: 'button', disabled: g.busy || !isConnected(), onclick: () => grcConnect(id) }, g.busy ? 'Connecting…' : 'Connect ' + source.name)));

  const chooseCard = connected ? (() => {
    const reset = () => { g.preflight = null; g.dryRun = null; g.result = null; };
    const client = h('select', { class: 'input', 'aria-label': 'ControlMap client' });
    client.appendChild(h('option', { value: '', text: g.cmClients ? 'Select a ControlMap client…' : 'Loading clients…' }));
    for (const c of g.cmClients || []) client.appendChild(h('option', { value: c.id, text: c.name }));
    client.value = g.cmClientId;
    client.addEventListener('change', () => { g.cmClientId = client.value; reset(); grcLoadLookups(id); });

    let workspace = '';
    if (cfg.workspaces) {
      const ws = h('select', { class: 'input', 'aria-label': source.name + ' workspace' });
      for (const w of g.workspaces || []) ws.appendChild(h('option', { value: String(w.id), text: w.name + (w.primary ? ' (primary)' : '') }));
      ws.value = g.workspaceId;
      ws.addEventListener('change', async () => { g.workspaceId = ws.value; g.frameworks = null; reset(); rerenderGrc(id); await grcLoadBasics(id); rerenderGrc(id); });
      workspace = h('div', { class: 'field' }, h('label', { class: 'field-label', text: source.name + ' workspace' }), ws,
        h('span', { class: 'field-help', text: 'Frameworks, controls and evidence come from this workspace. Policies, risks and vendors are account-wide.' }));
    }

    const pick = (label, key, options) => {
      const s = h('select', { class: 'input', 'aria-label': label });
      if (!options.length) s.appendChild(h('option', { value: '', text: g.lookups ? 'None in this client' : 'Choose a client first' }));
      for (const o of options) s.appendChild(h('option', { value: o, text: o }));
      s.value = g[key];
      s.addEventListener('change', () => { g[key] = s.value; g.dryRun = null; });
      return h('div', { class: 'field' }, h('label', { class: 'field-label', text: label }), s);
    };
    const check = ([label, help], key) => {
      const box = h('input', { type: 'checkbox' });
      box.checked = !!g[key];
      box.addEventListener('change', () => { g[key] = box.checked; reset(); rerenderGrc(id); });
      return h('div', { class: 'field' }, h('label', { class: 'toggle-chip' }, box, label), help ? h('span', { class: 'field-help', text: help }) : '');
    };
    return h('section', { class: 'card' },
      h('h2', { class: 'card-title', text: 'Choose what to migrate' }),
      h('div', { class: 'field' }, h('label', { class: 'field-label', text: 'Into ControlMap client' }), client),
      workspace,
      h('div', { class: 'field' }, h('span', { class: 'field-label', text: source.name + ' frameworks' }),
        g.frameworks
          ? h('div', { class: 'type-grid' }, ...g.frameworks.map((f) => {
            const box = h('input', { type: 'checkbox' });
            box.checked = g.frameworkIds.has(String(f.id));
            box.addEventListener('change', () => { box.checked ? g.frameworkIds.add(String(f.id)) : g.frameworkIds.delete(String(f.id)); reset(); });
            return h('label', { class: 'toggle-chip' }, box, f.name);
          }))
          : h('p', { class: 'muted small', text: 'Loading frameworks…' }),
        h('span', { class: 'field-help', text: 'Controls are linked to the matching ControlMap framework’s requirements. Frameworks must already be enabled on the ControlMap client.' })),
      h('div', { class: 'field' }, h('span', { class: 'field-label', text: 'Records' }),
        h('div', { class: 'type-grid' }, ...Object.entries(GRC_OBJECTS).map(([k, label]) => {
          const box = h('input', { type: 'checkbox' });
          box.checked = g.objects.has(k);
          box.addEventListener('change', () => { box.checked ? g.objects.add(k) : g.objects.delete(k); g.dryRun = null; });
          return h('label', { class: 'toggle-chip' }, box, label);
        }))),
      check(cfg.library, 'includeLibrary'),
      pick('Control set for new controls', 'controlSet', g.lookups?.controlSets || []),
      pick('Control family for new controls', 'controlFamily', g.lookups?.controlFamilies || []),
      check(cfg.status, 'deriveStatus'),
      h('div', { class: 'btn-row' },
        h('button', { class: 'btn btn-secondary', type: 'button', disabled: g.busy || !g.cmClientId, onclick: () => grcPreflight(id) }, g.busy && !g.preflight ? 'Checking…' : 'Check readiness'),
        h('button', { class: 'btn btn-secondary', type: 'button', disabled: g.busy || !g.preflight, onclick: () => grcRun(id, true) }, 'Dry run'),
        h('button', { class: 'btn btn-primary', type: 'button', disabled: g.busy || !g.dryRun, onclick: () => grcRun(id, false) }, 'Migrate')));
  })() : '';

  const p = g.preflight;
  const preflightBox = p ? h('div', { class: 'callout callout-info', style: 'display:block' }, icon('alert'),
    h('div', {},
      h('strong', { text: 'In ' + source.name }),
      h('p', { class: 'muted small', text: Object.entries(p.counts).map(([k, n]) => n + ' ' + (GRC_OBJECTS[k] || k).toLowerCase()).join(' · ') }),
      ...(p.frameworks || []).map((f) => h('p', { class: 'muted small', text: f.name + ': ' + (f.cmName ? 'matched to ' + f.cmName + ' · ' + f.requirementsMatched + ' of ' + f.requirements + ' requirements matched' : 'not enabled on this ControlMap client, so controls are created without framework links') })),
      p.controls ? h('p', { class: 'muted small', text: 'Controls: ' + p.controls.match + ' already in ControlMap (matched) · ' + p.controls.create + ' to create' }) : '',
      ...(p.notes || []).map((n) => h('p', { class: 'muted small', text: n })))) : '';

  const notice = h('div', { class: 'callout callout-info' }, icon('alert'), h('div', {}, h('strong', { text: 'In progress. ' }), cfg.untested));

  $('sourceDetail').replaceChildren(
    ...detailHeader(source),
    stepper(stepNames, current),
    isConnected() ? '' : connectCallout(),
    connected ? '' : guideCard(id + '-connect', { remember: true }),
    connectCard,
    chooseCard,
    preflightBox,
    g.dryRun ? grcCounts('Dry run: nothing was written', g.dryRun) : '',
    g.result ? grcCounts('Migration complete', g.result) : '',
    g.busy && g.phase ? h('p', { class: 'muted small', 'aria-live': 'polite', text: g.phase }) : '',
    g.error ? h('div', { class: 'callout callout-warn' }, icon('alert'), h('div', { text: g.error })) : '',
    notice,
  );
}

function detailHeader(source) {
  return [
    h('button', { class: 'back-btn', type: 'button', onclick: () => setView('home') }, icon('back'), 'Home'),
    h('div', { class: 'detail-head' },
      makeLogo(source, 'lg'),
      h('div', { class: 'title' }, h('h1', { id: 'sourceTitle', text: source.name }), h('p', { text: source.tagline })),
      statusChip(source.status),
      helpButton(source.id),
    ),
    inlineGuide(source.id),
  ];
}

function stepper(steps, current) {
  return h('div', { class: 'stepper', role: 'group', 'aria-label': 'Migration progress' },
    h('div', { class: 'stepper-label' },
      h('span', {}, 'Step ' + (current + 1) + ' of ' + steps.length + ': ', h('strong', { text: steps[current] })),
    ),
    h('div', { class: 'stepper-bar', 'aria-hidden': 'true' },
      ...steps.map((_s, i) => h('span', { class: i < current ? 'done' : i === current ? 'current' : '' }))),
  );
}

function connectCallout() {
  return h('div', { class: 'callout callout-warn' }, icon('alert'),
    h('div', {},
      h('strong', { text: 'Connect ScalePad CS first. ' }),
      'Migrations need a verified API key.',
      h('div', {}, h('button', { class: 'btn btn-secondary btn-sm', type: 'button', onclick: () => openSettings() }, 'Open Settings')),
    ));
}

function renderGenericSource(source) {
  const granted = !!state.access[source.id];
  const onSource = detectedSource()?.id === source.id;
  // A source can describe its own workflow (e.g. API-based ones) with plan.steps: [[title, text], …].
  const planSteps = source.plan?.steps || [
    ['Allow page access', 'Lets the utility read ' + source.name + ' pages you open.'],
    ['Open the source page', 'Navigate to the client or roadmap you want to bring over.'],
    ['Scan and review', 'We read the page and show the records we found.'],
    ['Push to ' + (source.destination || 'ScalePad CS'), 'Matched records are written through the ' + (source.destination || 'ScalePad CS') + ' API.'],
  ];
  const steps = source.plan?.steps ? planSteps.map(([title]) => title) : ['Allow page access', 'Open ' + source.name, 'Scan the page', 'Review and push'];
  const current = source.plan?.steps ? 0 : !granted ? 0 : !onSource ? 1 : 2;

  const card = h('section', { class: 'card' },
    h('h2', { class: 'card-title', text: 'How this migration works' }),
    h('p', { class: 'muted', text: source.description }),
    h('ol', { class: 'steps-preview' }, ...planSteps.map(([title, text]) => h('li', {}, h('span', {}, h('strong', { text: title }), text)))),
  );

  const actions = source.status === 'planned'
    ? h('section', { class: 'card' },
      h('h2', { class: 'card-title', text: 'Not built yet' }),
      h('p', { class: 'muted', text: source.plan?.notBuilt || 'This migration is still being built, so the utility does not read ' + source.origins[0].replace('https://', '').replace('/*', '') + ' and does not ask for access to it.' }))
    : h('section', { class: 'card' },
    !granted
      ? h('div', {},
        h('h2', { class: 'card-title', text: 'Allow page access' }),
        h('p', { class: 'muted', text: 'Chrome will ask before the utility can read ' + source.origins[0].replace('https://', '').replace('/*', '') + '.' }),
        h('button', { class: 'btn btn-primary btn-block', type: 'button', onclick: () => requestAccess(source) }, icon('lock'), 'Allow Page Access'))
      : h('div', {},
        h('h2', { class: 'card-title', text: onSource ? source.name + ' is open' : 'Open ' + source.name }),
        h('p', { class: 'muted', text: onSource ? 'Capture the page to keep its context with this workspace.' : 'Open the platform in this tab, then come back here.' }),
        onSource
          ? h('button', { class: 'btn btn-primary btn-block', type: 'button', onclick: () => captureSourcePage(source) }, icon('scan'), 'Scan This Page')
          : h('button', { class: 'btn btn-primary btn-block', type: 'button', onclick: () => openSourceInActiveTab(source) }, icon('external'), 'Open ' + source.name)),
  );

  const notice = source.status !== 'ready'
    ? h('div', { class: 'callout callout-info' }, icon('alert'), h('div', {},
      h('strong', { text: source.status === 'building' ? 'In progress. ' : 'Coming soon. ' }),
      source.status === 'building'
        ? 'Record extraction for ' + source.name + ' is being built. Page access and scanning work today.'
        : 'Migration from ' + source.name + ' is planned. Nothing is read from ' + source.name + ' until it is built.'))
    : '';

  $('sourceDetail').replaceChildren(
    ...detailHeader(source),
    stepper(steps, current),
    isConnected() ? '' : connectCallout(),
    actions,
    card,
    notice,
  );
}

async function captureSourcePage(source) {
  if (!state.access[source.id] && !(await requestAccess(source))) return;
  await refreshContext({ silent: true });
  if (!state.data.context) {
    showToast('No readable page context was returned.');
    return;
  }
  await recordEvent('Scanned ' + source.name + ' page', state.data.context.title || state.data.context.host);
  showToast(source.name + ' page captured.');
}

// ---------- Propel Your MSP ----------

// One migration engine, two sources. Each source supplies an in-page extractor that returns
// records in the same shapes, so Step 1 / Step 2, ledgers, outcomes and issues are shared.
const ENGINES = {
  propel: {
    id: 'propel', name: 'Propel', fullName: 'Propel Your MSP', host: 'app.propelyourmsp.com',
    extract: () => window.Propel.propelPageExtract,
    primaryCategory: 'Production Questionnaires', primaryLabel: 'production questionnaires',
    projectTemplates: true, keySuffix: '',
    company: 'company', companies: 'companies', audit: 'audit', audits: 'audits',
    questionnaires: 'questionnaires', questionnairesTitle: 'Audit questionnaires',
    weightsHint: 'Weights in ScalePad CS are set in proportion to Propel points.',
    matchHint: 'by ConnectWise ID and name', latestLabel: 'Latest per questionnaire',
  },
  myitprocess: {
    id: 'myitprocess', name: 'MyITProcess', fullName: 'MyITProcess', host: 'new.live.myitprocess.com',
    extract: () => window.MyItp.myItpPageExtract,
    primaryCategory: 'Review templates', primaryLabel: 'review templates',
    projectTemplates: false, keySuffix: ':myitprocess',
    company: 'client', companies: 'clients', audit: 'review', audits: 'reviews',
    questionnaires: 'review templates', questionnairesTitle: 'Review templates',
    weightsHint: 'Questions are weighted equally. Answers use the vCIO alignment rating (Aligned, Marginal, Vulnerable, N/A).',
    matchHint: 'by name', latestLabel: 'Latest review',
    adaptProjects: (projects) => window.MyItp.adaptProjects(projects),
  },
  strategyoverview: {
    id: 'strategyoverview', name: 'Strategy Overview', fullName: 'Strategy Overview', host: 'app.us.strategyoverview.com',
    extract: () => window.SoAdapter.soPageExtract, world: 'MAIN',
    primaryCategory: 'Strategy templates', primaryLabel: 'strategy templates',
    projectTemplates: false, keySuffix: ':strategyoverview',
    company: 'company', companies: 'companies', audit: 'report', audits: 'reports',
    questionnaires: 'strategy templates', questionnairesTitle: 'Strategy templates',
    weightsHint: 'Weights follow Strategy Overview health weights. Answers use the grade (Healthy, Warning, Danger, Not applicable).',
    matchHint: 'by name', latestLabel: 'Latest report',
    adaptProjects: (projects) => window.SoAdapter.adaptProjects(projects),
  },
};
const ENGINE_BAG_KEYS = ['propel', 'propelProjects', 'propelClients'];
const PROPEL_PRIMARY_CATEGORY = 'Production Questionnaires';

function eng() { return ENGINES[state.engineId || 'propel']; }
function engKey(base) { return base + eng().keySuffix; }
function engArea(kind) { return eng().id + '-' + kind; }
const cap = (t) => t.charAt(0).toUpperCase() + t.slice(1);

/** Swap the per-source state bags so each source keeps its own lists, picks and matches. */
function useEngine(id) {
  if (!ENGINES[id] || (state.engineId || 'propel') === id) return;
  state.engineBags = state.engineBags || {};
  state.engineBags[state.engineId || 'propel'] = Object.fromEntries(ENGINE_BAG_KEYS.map((k) => [k, state[k]]));
  const saved = state.engineBags[id];
  if (saved) for (const k of ENGINE_BAG_KEYS) state[k] = saved[k];
  else {
    state.propel = { list: null, details: {}, selected: new Set(), open: new Set([ENGINES[id].primaryCategory]), existing: new Map(), results: {}, loading: false, creating: false, error: null, tab: 'questionnaires' };
    state.propelProjects = { list: null, selected: new Set(), open: new Set(), existing: new Map(), results: {}, loading: false, creating: false, error: null };
    state.propelClients = null;
  }
  state.engineId = id;
}

function propelOnSource() {
  return detectedSource()?.id === eng().id;
}

async function runInPropel(args) {
  const first = await runInPropelOnce(args);
  if (first.ok || !/session needs refreshing/i.test(first.error || '')) return first;
  const tabId = state.propelRun?.running ? state.propelRun.tabId : state.tab?.id;
  if (!tabId) return first;
  try {
    await chrome.tabs.reload(tabId);
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 500));
      const t = await chrome.tabs.get(tabId);
      if (t.status === 'complete') break;
    }
    await new Promise((r) => setTimeout(r, 2500)); // let the app renew its session
  } catch (_e) { return first; }
  return runInPropelOnce(args);
}

async function runInPropelOnce(args) {
  // During a migration run, stay pinned to the Propel tab it started on, even if the user switches tabs.
  let tabId = state.propelRun?.running ? state.propelRun.tabId : null;
  if (!tabId) {
    state.tab = await activeTab();
    if (!state.tab?.id || !propelOnSource()) return { ok: false, error: 'Open ' + eng().fullName + ' in this tab first.' };
    tabId = state.tab.id;
  }
  const engine = state.propelRun?.running ? ENGINES[state.propelRun.engineId] || eng() : eng();
  try {
    const [result] = await chrome.scripting.executeScript({
      target: { tabId },
      func: engine.extract(),
      args: [args],
      // Strategy Overview's session token is only reachable from the page's own (MAIN) world.
      ...(engine.world ? { world: engine.world } : {}),
    });
    return result?.result || { ok: false, error: engine.name + ' did not return any data.' };
  } catch (error) {
    return { ok: false, error: error.message || String(error) };
  }
}

function propelCategoryOrder(a, b) {
  const rank = (c) => (c === eng().primaryCategory ? 0 : /^zz|archiv/i.test(c) ? 2 : 1);
  return rank(a) - rank(b) || a.localeCompare(b);
}

async function loadPropelExisting() {
  if (!isConnected()) return;
  const response = await send({ type: 'LIST_TEMPLATE_TITLES' });
  if (response.ok) {
    state.propel.existing = new Map(response.data.map((t) => [t.title.trim().toLowerCase(), t.id]));
  }
}

function propelExistingId(name) {
  return state.propel.existing.get(String(name || '').trim().toLowerCase()) || null;
}

async function loadPropelList() {
  const source = sourceById(eng().id);
  if (!state.access[eng().id] || !propelOnSource()) return;
  state.propel.loading = true;
  state.propel.error = null;
  if (state.view === 'source') renderPropel(source);
  const load = startLoad('propel-load', { title: 'Reading ' + eng().name, total: 2 });
  load.progress(0, 'Reading the list…');
  const [list] = await Promise.all([runInPropel({ mode: 'list' }), loadPropelExisting()]);
  if (!list.ok) {
    load.fail('Could not read ' + eng().name + ' · ' + list.error);
    state.propel.loading = false;
    state.propel.error = list.error;
    if (state.view === 'source' && state.sourceId === eng().id) renderPropel(source);
    return;
  }
  state.propel.list = list.questionnaires;
  // Pre-load details for the primary group so counts and weights show straight away.
  const primary = list.questionnaires.filter((q) => q.category === eng().primaryCategory).map((q) => q.id);
  load.progress(1, list.questionnaires.length + ' items found · reading details…');
  await loadPropelDetails(primary);
  load.finish(list.questionnaires.length + ' items loaded from ' + eng().name);
  state.propel.loading = false;
  if (state.view === 'source' && state.sourceId === eng().id) renderPropel(source);
}

async function loadPropelDetails(ids) {
  const missing = ids.filter((id) => !state.propel.details[id]);
  if (!missing.length) return true;
  const response = await runInPropel({ mode: 'detail', ids: missing });
  if (!response.ok) {
    state.propel.error = response.error;
    return false;
  }
  for (const q of response.questionnaires) state.propel.details[q.id] = q;
  return true;
}

// Collapsible step sections on the Propel screen. Open/closed state is a per-viewer
// convenience, so it lives in localStorage (wrapped: storage can be unavailable).
const PROPEL_STEPS_KEY = 'propelStepsOpen';
function propelStepsOpen() {
  if (!state.propelSteps) {
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(PROPEL_STEPS_KEY) || 'null'); } catch (_e) { saved = null; }
    state.propelSteps = saved && typeof saved === 'object' ? saved : { templates: true, clients: true };
  }
  return state.propelSteps;
}
function togglePropelStep(id) {
  const open = propelStepsOpen();
  open[id] = !open[id];
  try { localStorage.setItem(PROPEL_STEPS_KEY, JSON.stringify(open)); } catch (_e) { /* optional */ }
  renderPropel(sourceById(eng().id));
}

function stepSection({ id, number, title, summary, done, badge, body }) {
  const open = propelStepsOpen()[id] !== false;
  return h('section', { class: 'step-section' + (open ? ' is-open' : '') + (done ? ' is-done' : '') },
    h('button', { class: 'step-head', type: 'button', 'aria-expanded': String(open), onclick: () => togglePropelStep(id) },
      h('span', { class: 'step-num' }, done ? icon('check') : String(number)),
      h('span', { class: 'step-title' }, h('strong', { text: title }), h('small', { text: summary })),
      badge || '',
      icon('chevron')),
    open ? h('div', { class: 'step-body' }, body) : '');
}

function templatesSummary() {
  const p = state.propel;
  const pt = state.propelProjects;
  const parts = [];
  if (p.list) {
    const prod = p.list.filter((q) => q.category === eng().primaryCategory);
    const base = prod.length ? prod : p.list;
    parts.push(base.filter((q) => propelExistingId(q.name)).length + ' of ' + base.length + ' ' + (prod.length ? eng().primaryLabel : eng().questionnaires));
  }
  if (eng().projectTemplates && pt.list) parts.push(pt.list.filter((t) => propelProjectExistingId(t)).length + ' of ' + pt.list.length + ' project templates');
  return parts.length ? parts.join(' · ') + ' in ScalePad CS' : 'Assessment and initiative templates';
}

function templatesDone() {
  const p = state.propel;
  const pt = state.propelProjects;
  const qDone = p.list && p.list.some((q) => propelExistingId(q.name));
  const tDone = !eng().projectTemplates || (pt.list && pt.list.some((t) => propelProjectExistingId(t)));
  return !!(qDone && tDone);
}

function renderPropel(source) {
  const p = state.propel;
  const pt = state.propelProjects;
  const tab = eng().projectTemplates ? (p.tab || 'questionnaires') : 'questionnaires';
  const granted = !!state.access[eng().id];
  const onSource = propelOnSource();
  const active = tab === 'projects' ? pt : p;
  const ready = granted && onSource;

  let body;
  if (!granted) {
    body = [stepper(['Allow page access', 'Open ' + eng().name], 0), h('section', { class: 'card' },
      h('h2', { class: 'card-title', text: 'Allow page access' }),
      h('p', { class: 'muted', text: 'Chrome will ask before the utility can read ' + eng().host + '. Nothing is changed in ' + eng().name + '.' }),
      h('button', { class: 'btn btn-primary btn-block', type: 'button', onclick: async () => { if (await requestAccess(source)) loadPropelList(); } }, icon('lock'), 'Allow Page Access'))];
  } else if (!onSource) {
    body = [stepper(['Allow page access', 'Open ' + eng().name], 1), h('section', { class: 'card' },
      h('h2', { class: 'card-title', text: 'Open ' + eng().fullName }),
      h('p', { class: 'muted', text: 'Sign in to ' + eng().name + ' in this tab. Any ' + eng().name + ' page works; data is read in the background, with no pop-ups.' }),
      h('button', { class: 'btn btn-primary btn-block', type: 'button', onclick: () => openSourceInActiveTab(source) }, icon('external'), 'Open ' + eng().name))];
  } else {
    // Load both lists up front so the Step 1 summary is accurate even when collapsed.
    if (!p.list && !p.loading && !p.error) queueMicrotask(loadPropelList);
    if (eng().projectTemplates && !pt.list && !pt.loading && !pt.error) queueMicrotask(loadProjectTemplates);

    const tabs = h('div', { class: 'seg', role: 'tablist', 'aria-label': 'Template type' },
      ...[['questionnaires', 'Questionnaires'], ['projects', 'Project templates']].map(([id, label]) => h('button', {
        class: 'seg-btn' + (tab === id ? ' is-active' : ''), type: 'button', role: 'tab', 'aria-selected': String(tab === id),
        onclick: () => { p.tab = id; renderPropel(source); },
      }, label)));

    const done = templatesDone();
    body = [
      stepSection({
        id: 'templates', number: 1, title: 'Create templates',
        summary: templatesSummary(), done,
        body: h('div', {},
          eng().projectTemplates ? tabs : '',
          tab === 'projects' && eng().projectTemplates ? renderProjectPicker() : renderPropelPicker(),
          active.error ? h('div', { class: 'callout callout-warn' }, icon('alert'), h('div', { text: active.error })) : ''),
      }),
      stepSection({
        id: 'clients', number: 2, title: 'Migrate client data',
        summary: clientStepSummary(),
        badge: clientState().companies ? '' : h('span', { class: 'chip chip-neutral', text: 'Next up' }),
        body: renderClientDataStep(done),
      }),
    ];
  }

  $('sourceDetail').replaceChildren(
    ...detailHeader(source),
    isConnected() ? '' : connectCallout(),
    ...body,
  );

  const steps = propelStepsOpen();
  // Only one action bar fits, so pick the step the user is actually working in.
  // Step 2 wins whenever a migration is running or clients are picked; otherwise Step 1
  // keeps the bar while it has a selection to act on. An expanded Step 1 can no longer
  // hide the Migrate button while the client list is on screen.
  const clientsBar = ready && steps.clients !== false && !!clientState().companies;
  const templatesBar = ready && steps.templates !== false && !!active.list;
  if (clientsBar && (runState().running || clientState().selected.size || !templatesBar || !active.selected.size)) {
    mountActionBar(clientActionBar());
  } else if (templatesBar) {
    const count = active.selected.size;
    const noun = tab === 'projects' ? 'Initiative Template' : 'Template';
    setActionBar({ info: count + ' selected', actions: [{
      label: active.creating ? 'Creating…' : count ? 'Create ' + count + ' ' + noun.toLowerCase() + (count === 1 ? '' : 's') : 'Create ' + noun.toLowerCase() + 's',
      disabled: !count || !isConnected() || active.creating || active.loading,
      onClick: tab === 'projects' ? createInitiativeTemplates : createPropelTemplates,
    }] });
  } else {
    clearActionBar();
  }
}

// ----- Step 2: Propel companies → ScalePad CS clients -----

const CLIENT_MAP_KEY = 'propelClientMap';
const CLIENT_PAGE = 40;

function clientState() {
  if (!state.propelClients) {
    state.propelClients = {
      companies: null, spClients: null, matches: new Map(), saved: {},
      loading: false, error: null, filter: 'needs', search: '', limit: CLIENT_PAGE,
      selected: new Map(), picking: null,
    };
  }
  return state.propelClients;
}

async function loadPropelClients() {
  const c = clientState();
  if (c.loading || !state.access[eng().id] || !propelOnSource()) return;
  if (!isConnected()) { c.error = 'Connect ScalePad CS in Settings to match clients.'; renderPropel(sourceById(eng().id)); return; }
  c.loading = true;
  c.error = null;
  renderPropel(sourceById(eng().id));
  const [companies, sp, stored] = await Promise.all([
    runInPropel({ mode: 'companies' }),
    send({ type: 'LIST_SP_CLIENTS' }),
    chrome.storage.local.get(engKey(CLIENT_MAP_KEY)),
  ]);
  c.loading = false;
  if (!companies.ok) c.error = companies.error;
  else if (!sp.ok) c.error = sp.error || 'Could not load ScalePad CS clients.';
  else {
    c.companies = companies.companies;
    c.spClients = sp.data;
    c.saved = stored[engKey(CLIENT_MAP_KEY)] || {};
    rematchClients();
    // Start on the most useful filter.
    c.filter = clientCounts().needs ? 'needs' : 'matched';
  }
  renderPropel(sourceById(eng().id));
}

function rematchClients() {
  const c = clientState();
  c.matches = window.Propel.matchCompanies(c.companies, c.spClients, c.saved);
}

/** Companies worth showing: active in Propel or holding completed audits. */
const ROADMAP_COUNT_KEY = 'propelRoadmapCounts';
const DEFAULT_CLIENT_FILTERS = { activeOnly: true, lastAudit: 'any', roadmap: 'any', advisor: '', sort: 'recent', includeIncomplete: false };
const LAST_AUDIT_OPTIONS = [['any', 'Any time'], ['3', 'Last 3 months'], ['6', 'Last 6 months'], ['12', 'Last 12 months'], ['24', 'Last 2 years'], ['stale12', 'Not in 12+ months'], ['never', 'Never audited']];
const ROADMAP_OPTIONS = [['any', 'Any roadmap'], ['has', 'Has roadmap items'], ['empty', 'Roadmap empty']];
const SORT_OPTIONS = [['recent', 'Newest audit'], ['roadmap', 'Most roadmap items'], ['audits', 'Most audits'], ['name', 'Name']];

function clientFilters() {
  const c = clientState();
  if (!c.filters) c.filters = { ...DEFAULT_CLIENT_FILTERS };
  return c.filters;
}

function auditCount(co, f = clientFilters()) {
  return co.completedAudits + (f.includeIncomplete ? co.incompleteAudits || 0 : 0);
}

function lastAuditDate(co, f = clientFilters()) {
  return (f.includeIncomplete ? co.lastAuditActivity : null) || co.latestAudit || null;
}

/** Roadmap item count: scanned count when known, otherwise Propel's upcoming-spend hint (null = unknown). */
function roadmapCount(co) {
  const c = clientState();
  if (c.roadmapCounts && typeof c.roadmapCounts[co.id] === 'number') return c.roadmapCounts[co.id];
  return null;
}

function roadmapKnown(co) {
  const n = roadmapCount(co);
  if (n !== null) return n > 0;
  if (typeof co.roadmapSpend === 'number' && co.roadmapSpend > 0) return true;
  return null; // unknown until scanned
}

function monthsAgo(n) {
  const d = new Date();
  d.setMonth(d.getMonth() - n);
  return d.toISOString();
}

function passesClientFilters(co) {
  const f = clientFilters();
  if (f.activeOnly && !co.active) return false;
  const last = lastAuditDate(co, f);
  if (f.lastAudit === 'never' && last) return false;
  if (f.lastAudit === 'stale12' && (!last || last >= monthsAgo(12))) return false;
  if (/^\d+$/.test(f.lastAudit) && (!last || last < monthsAgo(Number(f.lastAudit)))) return false;
  if (f.roadmap !== 'any') {
    const has = roadmapKnown(co);
    if (f.roadmap === 'has' && has !== true) return false;
    if (f.roadmap === 'empty' && has !== false) return false;
  }
  if (f.advisor && (co.owners?.strategicAdvisor || '') !== f.advisor) return false;
  return true;
}

function relevantCompanies() {
  const c = clientState();
  return (c.companies || []).filter((co) => (co.active || co.completedAudits > 0 || co.incompleteAudits > 0) && passesClientFilters(co));
}

function sortCompanies(list) {
  const f = clientFilters();
  const by = {
    recent: (a, b) => String(lastAuditDate(b, f) || '').localeCompare(String(lastAuditDate(a, f) || '')),
    roadmap: (a, b) => (roadmapCount(b) ?? -1) - (roadmapCount(a) ?? -1),
    audits: (a, b) => auditCount(b, f) - auditCount(a, f),
    name: () => 0,
  }[f.sort] || (() => 0);
  return list.sort((a, b) => by(a, b) || a.name.localeCompare(b.name));
}

async function loadRoadmapCounts() {
  const c = clientState();
  if (c.roadmapCounts) return;
  const stored = (await chrome.storage.local.get(engKey(ROADMAP_COUNT_KEY)))[engKey(ROADMAP_COUNT_KEY)];
  c.roadmapCounts = stored?.counts || {};
  c.roadmapScannedAt = stored?.at || null;
}

async function scanRoadmaps() {
  const c = clientState();
  if (c.scanning) return;
  const f = clientFilters();
  // Scan everything that passes the other filters (the roadmap filter itself is ignored here).
  const saved = f.roadmap;
  f.roadmap = 'any';
  const ids = relevantCompanies().map((co) => co.id);
  f.roadmap = saved;
  c.scanning = { done: 0, total: ids.length };
  const load = startLoad('roadmap-scan', { title: 'Counting roadmap items', total: ids.length || 1 });
  load.progress(0, 'Counting roadmap items · 0 of ' + ids.length + ' clients');
  renderPropel(sourceById(eng().id));
  try {
    for (let i = 0; i < ids.length; i += 30) {
      const batch = ids.slice(i, i + 30);
      const res = await runInPropel({ mode: 'roadmapCounts', companyIds: batch });
      if (!res.ok) throw new Error(res.error);
      Object.assign(c.roadmapCounts, res.counts);
      c.scanning.done = Math.min(ids.length, i + batch.length);
      load.progress(c.scanning.done, 'Counting roadmap items · ' + c.scanning.done + ' of ' + ids.length + ' clients');
      renderPropel(sourceById(eng().id));
    }
    c.roadmapScannedAt = new Date().toISOString();
    await chrome.storage.local.set({ [engKey(ROADMAP_COUNT_KEY)]: { counts: c.roadmapCounts, at: c.roadmapScannedAt } });
    load.finish('Roadmap items counted for ' + ids.length + ' clients');
  } catch (e) {
    load.fail('Roadmap scan stopped · ' + e.message);
    showToast('Roadmap scan stopped: ' + e.message);
  } finally {
    c.scanning = null;
    renderPropel(sourceById(eng().id));
  }
}

function filterSelect(options, value, onChange, label) {
  const select = h('select', { class: 'input filter-select', 'aria-label': label });
  for (const [v, text] of options) select.appendChild(h('option', { value: v, text }));
  select.value = value;
  select.addEventListener('change', () => onChange(select.value));
  return select;
}

function renderClientFilters() {
  const c = clientState();
  const f = clientFilters();
  const rerender = () => { c.limit = CLIENT_PAGE; renderPropel(sourceById(eng().id)); };
  const set = (key) => (v) => { f[key] = v; rerender(); };
  const advisors = [...new Set((c.companies || []).map((co) => co.owners?.strategicAdvisor).filter(Boolean))].sort();
  const active = Object.keys(DEFAULT_CLIENT_FILTERS).filter((k) => k !== 'sort' && k !== 'includeIncomplete' && f[k] !== DEFAULT_CLIENT_FILTERS[k]).length;
  const ready = f.activeOnly && f.lastAudit === '12' && f.roadmap === 'has';

  const activeBox = h('input', { type: 'checkbox' });
  activeBox.checked = f.activeOnly;
  activeBox.addEventListener('change', () => set('activeOnly')(activeBox.checked));
  const incBox = h('input', { type: 'checkbox' });
  incBox.checked = f.includeIncomplete;
  incBox.addEventListener('change', () => {
    f.includeIncomplete = incBox.checked;
    for (const [id, sel] of c.selected) c.selected.set(id, { ...sel, includeIncomplete: incBox.checked });
    rerender();
  });

  const scanned = c.roadmapScannedAt;
  const scanBtn = c.scanning
    ? h('span', { class: 'muted small', text: 'Counting roadmap items… ' + c.scanning.done + ' of ' + c.scanning.total })
    : h('button', { class: 'link-btn', type: 'button', onclick: scanRoadmaps, title: 'Reads each ' + eng().company + '\u2019s ' + eng().name + ' roadmap (about a minute for 900). Results are remembered.' },
      scanned ? 'Recount roadmap items' : 'Count roadmap items');

  return h('details', { class: 'client-filters', open: c.filtersOpen ? '' : null, ontoggle: (e) => { c.filtersOpen = e.target.open; } },
    h('summary', {},
      icon('filter'),
      h('span', { text: 'Filters' }),
      active ? h('span', { class: 'chip chip-neutral', text: active + ' on' }) : '',
      ready ? h('span', { class: 'chip chip-success', text: 'Ready to migrate' }) : ''),
    h('div', { class: 'filter-body' },
      h('div', { class: 'filter-presets' },
        h('button', { class: 'btn btn-secondary btn-sm' + (ready ? ' is-active' : ''), type: 'button',
          title: 'Active clients audited in the last 12 months with something on the roadmap',
          onclick: () => { Object.assign(f, { activeOnly: true, lastAudit: '12', roadmap: 'has' }); rerender(); } }, 'Ready to migrate'),
        h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: () => { Object.assign(f, { ...DEFAULT_CLIENT_FILTERS, includeIncomplete: f.includeIncomplete }); rerender(); } }, 'Reset')),
      h('label', { class: 'check-row' }, activeBox, h('span', { text: 'Active in ' + eng().name + ' only' })),
      h('label', { class: 'check-row' }, incBox, h('span', { text: 'Include incomplete ' + eng().audits }),
        h('span', { class: 'field-help', text: 'In-progress ' + eng().audits + ' come across with the answers so far; their assessments stay open.' })),
      h('div', { class: 'filter-grid' },
        h('label', { class: 'filter-field' }, h('span', { class: 'field-help', text: 'Last ' + eng().audit }), filterSelect(LAST_AUDIT_OPTIONS, f.lastAudit, set('lastAudit'), 'Last audit')),
        h('label', { class: 'filter-field' }, h('span', { class: 'field-help', text: 'Roadmap' }), filterSelect(ROADMAP_OPTIONS, f.roadmap, set('roadmap'), 'Roadmap')),
        advisors.length ? h('label', { class: 'filter-field' }, h('span', { class: 'field-help', text: 'Strategic Advisor' }),
          filterSelect([['', 'Anyone'], ...advisors.map((a) => [a, a])], f.advisor, set('advisor'), 'Strategic Advisor')) : '',
        h('label', { class: 'filter-field' }, h('span', { class: 'field-help', text: 'Sort by' }), filterSelect(SORT_OPTIONS, f.sort, set('sort'), 'Sort by'))),
      h('div', { class: 'filter-scan' }, scanBtn,
        !c.scanning ? h('span', { class: 'muted small', text: scanned
          ? 'Counted ' + new Date(scanned).toLocaleDateString()
          : f.roadmap !== 'any' ? 'Until counted, only clients with upcoming roadmap spend show as having items.' : '' }) : '')));
}

function clientCounts() {
  const c = clientState();
  const counts = { matched: 0, needs: 0, skipped: 0 };
  for (const co of relevantCompanies()) {
    const m = c.matches.get(co.id);
    if (!m) counts.needs++;
    else if (m.method === 'skip') counts.skipped++;
    else counts.matched++;
  }
  return counts;
}

async function saveClientChoice(companyId, choice) {
  const c = clientState();
  if (choice === undefined) delete c.saved[companyId];
  else c.saved[companyId] = choice;
  await chrome.storage.local.set({ [engKey(CLIENT_MAP_KEY)]: c.saved });
  c.picking = null;
  rematchClients();
  if (!choice?.clientId) c.selected.delete(companyId);
  renderPropel(sourceById(eng().id));
}

function renderClientDataStep(templatesReady) {
  const c = clientState();
  if (!c.companies) {
    if (!c.loading && !c.error) queueMicrotask(loadPropelClients);
    return h('div', {},
      h('p', { class: 'muted small', text: 'Reads your ' + eng().name + ' ' + eng().companies + ' and ScalePad CS clients, then matches them ' + eng().matchHint + '. Nothing is written yet.' }),
      c.loading ? h('p', { class: 'muted', text: 'Loading companies and clients…' }) : '',
      c.error ? h('div', { class: 'callout callout-warn' }, icon('alert'), h('div', { text: c.error })) : '',
      !c.loading ? h('button', { class: 'btn btn-secondary btn-block', type: 'button', onclick: () => { c.error = null; loadPropelClients(); } }, icon('scan'), 'Load ' + cap(eng().companies)) : '');
  }

  if (!c.roadmapCounts) { queueMicrotask(async () => { await loadRoadmapCounts(); renderPropel(sourceById(eng().id)); }); }
  const counts = clientCounts();
  const filters = [['needs', 'Needs match', counts.needs], ['matched', 'Matched', counts.matched], ['skipped', 'Skipped', counts.skipped]];
  const q = window.Propel.normName(c.search);
  const rows = relevantCompanies().filter((co) => {
    const m = c.matches.get(co.id);
    const bucket = !m ? 'needs' : m.method === 'skip' ? 'skipped' : 'matched';
    return bucket === c.filter && (!q || window.Propel.normName(co.name).includes(q));
  });
  sortCompanies(rows);
  const totalCompanies = (c.companies || []).length;

  const search = h('input', { class: 'input', type: 'search', placeholder: 'Search ' + eng().name + ' ' + eng().companies + '…', 'aria-label': 'Search ' + eng().name + ' ' + eng().companies, value: c.search });
  search.addEventListener('input', () => {
    c.search = search.value;
    c.limit = CLIENT_PAGE;
    renderPropel(sourceById(eng().id));
    const again = document.querySelector('.client-search input');
    if (again) { again.focus(); again.setSelectionRange(again.value.length, again.value.length); }
  });

  const matchedSelectable = relevantCompanies().filter((co) => c.matches.get(co.id)?.clientId);
  const allSelected = matchedSelectable.length && matchedSelectable.every((co) => c.selected.has(co.id));

  return h('div', {},
    renderRunPanel(),
    renderPreviewPanel(),
    !templatesReady ? h('div', { class: 'callout callout-info', style: 'margin:0 0 12px' }, icon('alert'),
      h('div', { text: 'Create the ' + (eng().projectTemplates ? 'questionnaire and project templates' : eng().questionnaires) + ' in Step 1 before migrating client data.' })) : '',
    h('div', { class: 'seg seg-3', role: 'tablist', 'aria-label': 'Match status' },
      ...filters.map(([id, label, n]) => h('button', {
        class: 'seg-btn' + (c.filter === id ? ' is-active' : ''), type: 'button', role: 'tab', 'aria-selected': String(c.filter === id),
        onclick: () => { c.filter = id; c.limit = CLIENT_PAGE; renderPropel(sourceById(eng().id)); },
      }, label + ' · ' + n))),
    renderClientFilters(),
    h('div', { class: 'client-search' }, search),
    h('p', { class: 'muted small filter-count', text: 'Showing ' + (counts.needs + counts.matched + counts.skipped) + ' of ' + totalCompanies + ' ' + eng().name + ' ' + eng().companies }),
    c.filter === 'matched' && matchedSelectable.length ? h('div', { class: 'review-toolbar', style: 'margin-top:4px' },
      h('span', { class: 'muted small', text: c.selected.size + ' of ' + matchedSelectable.length + ' matched clients selected' }),
      h('button', { class: 'link-btn', type: 'button', onclick: () => {
        if (allSelected) c.selected.clear();
        else for (const co of matchedSelectable) if (!c.selected.has(co.id)) c.selected.set(co.id, newSelection(co));
        renderPropel(sourceById(eng().id));
      } }, allSelected ? 'Clear' : 'Select all')) : '',
    c.filter === 'matched' && matchedSelectable.length ? h('div', { class: 'client-range default-range' },
      h('span', { class: 'field-help', text: 'Default ' + eng().audit + ' range' }),
      auditRangeSelect(c.defaultRange, (v) => {
        c.defaultRange = v;
        for (const [id, sel] of c.selected) if (sel.assessments) c.selected.set(id, { ...sel, auditRange: v });
        renderPropel(sourceById(eng().id));
      }, 'Default audit range for selected clients')) : '',
    rows.length ? h('div', { class: 'client-list' }, ...rows.slice(0, c.limit).map(renderClientRow))
      : h('p', { class: 'empty', text: c.search ? 'No companies match that search.' : 'Nothing here.' }),
    rows.length > c.limit ? h('button', { class: 'btn btn-ghost btn-block', type: 'button', onclick: () => { c.limit += CLIENT_PAGE; renderPropel(sourceById(eng().id)); } },
      'Show ' + Math.min(CLIENT_PAGE, rows.length - c.limit) + ' more of ' + (rows.length - c.limit)) : '',
    h('button', { class: 'link-btn', type: 'button', style: 'margin-top:8px', onclick: () => { c.companies = null; loadPropelClients(); } }, 'Reload ' + eng().name + ' ' + eng().companies + ' and ScalePad CS clients'));
}

function newSelection(co) {
  const c = clientState();
  const f = clientFilters();
  return { assessments: auditCount(co, f) > 0, roadmap: roadmapCount(co) !== 0, auditRange: c.defaultRange || 'latest', includeIncomplete: !!f.includeIncomplete };
}

const AUDIT_RANGES = [['latest', 'Latest per questionnaire'], ['1', 'Last 1 month'], ['3', 'Last 3 months'], ['6', 'Last 6 months'], ['9', 'Last 9 months'], ['12', 'Last 12 months'], ['all', 'All completed audits']];

function auditRangeSelect(value, onChange, label) {
  const select = h('select', { class: 'input range-select', 'aria-label': label });
  for (const [v, text] of AUDIT_RANGES) select.appendChild(h('option', { value: v, text: v === 'latest' ? eng().latestLabel : v === 'all' ? 'All completed ' + eng().audits : text }));
  select.value = value || 'latest';
  select.addEventListener('change', () => onChange(select.value));
  return select;
}

function renderClientRow(co) {
  const c = clientState();
  const m = c.matches.get(co.id);
  const f = clientFilters();
  const last = lastAuditDate(co, f);
  const rc = roadmapCount(co);
  const meta = [
    co.completedAudits ? co.completedAudits + ' completed ' + eng().audit + (co.completedAudits === 1 ? '' : 's') : 'No completed ' + eng().audits,
    co.incompleteAudits ? co.incompleteAudits + ' in progress' : null,
    last ? 'last ' + new Date(last).toLocaleDateString(undefined, { month: 'short', year: 'numeric' }) : null,
    rc !== null ? (rc ? rc + ' roadmap item' + (rc === 1 ? '' : 's') : 'Empty roadmap') : null,
    co.externalId ? 'CW #' + co.externalId : null,
    co.active ? null : 'Not propelled',
  ].filter(Boolean).join(' · ');

  let chip;
  if (!m) chip = h('span', { class: 'chip chip-warn', text: 'Needs match' });
  else if (m.method === 'skip') chip = h('span', { class: 'chip chip-neutral', text: 'Skipped' });
  else chip = h('span', { class: 'chip chip-success', title: 'Matched by ' + ({ psa: 'ConnectWise ID', name: 'name', manual: 'you' }[m.method]), text: { psa: 'CW ID', name: 'Name', manual: 'Manual' }[m.method] });

  const sel = c.selected.get(co.id);
  const toggles = m?.clientId ? h('div', { class: 'client-toggles' },
    ...[['assessments', 'Assessments', auditCount(co) > 0], ['roadmap', 'Roadmap', rc !== 0]].map(([key, label, enabled]) => {
      const box = h('input', { type: 'checkbox', disabled: !enabled });
      box.checked = !!sel?.[key] && enabled;
      box.addEventListener('change', () => {
        const next = { ...(c.selected.get(co.id) || { ...newSelection(co), assessments: false, roadmap: false }), [key]: box.checked };
        if (next.assessments || next.roadmap) c.selected.set(co.id, next); else c.selected.delete(co.id);
        renderPropel(sourceById(eng().id));
      });
      return h('label', { class: 'toggle-chip' + (enabled ? '' : ' is-disabled') }, box, label);
    })) : '';

  const picking = c.picking === co.id || !m;
  return h('div', { class: 'review-item client-row' + (sel ? ' is-selected' : '') },
    h('div', { class: 'client-top' },
      h('span', { class: 'review-main' }, h('strong', { text: co.name }), h('small', { text: meta })),
      chip),
    m?.clientId && c.spClients?.find((x) => x.id === m.clientId)?.license === null
      ? h('div', { class: 'callout callout-warn', style: 'margin:8px 0 0' }, icon('alert'), h('div', { text: 'This ScalePad client has no ScalePad CS or Lifecycle Manager licence, so ScalePad will refuse its initiatives. Assign a licence in ScalePad first, or skip it.' }))
      : '',
    m?.clientId ? h('div', { class: 'client-target' },
      icon('chevron'), h('span', { text: m.clientName }),
      h('button', { class: 'link-btn', type: 'button', onclick: () => { c.picking = c.picking === co.id ? null : co.id; renderPropel(sourceById(eng().id)); } }, c.picking === co.id ? 'Cancel' : 'Change')) : '',
    toggles,
    sel?.assessments ? h('div', { class: 'client-range' }, h('span', { class: 'field-help', text: 'Audits to migrate' }),
      auditRangeSelect(sel.auditRange, (v) => { c.selected.set(co.id, { ...c.selected.get(co.id), auditRange: v }); }, cap(eng().audits) + ' to migrate for ' + co.name)) : '',
    picking ? renderClientPicker(co, m) : '');
}

function renderClientPicker(co, m) {
  const c = clientState();
  const input = h('input', { class: 'input', type: 'search', placeholder: 'Search ScalePad CS clients…', 'aria-label': 'Search ScalePad CS clients for ' + co.name });
  const results = h('div', { class: 'match-results' });
  const show = (term) => {
    const q = window.Propel.normName(term || co.name);
    const scored = c.spClients
      .map((s) => ({ s, n: window.Propel.normName(s.name) }))
      .filter(({ n }) => q && (n.includes(q) || q.includes(n) || n.startsWith(q.slice(0, 4))))
      .slice(0, 6);
    results.replaceChildren(...(scored.length ? scored.map(({ s }) => h('button', {
      class: 'match-result', type: 'button', text: s.name,
      onclick: () => saveClientChoice(co.id, { clientId: s.id, clientName: s.name }),
    })) : [h('span', { class: 'field-help', text: 'No similar clients. Try another search.' })]));
  };
  input.addEventListener('input', () => show(input.value));
  show('');
  return h('div', { class: 'match-tools client-picker' }, input, results,
    h('div', { class: 'picker-actions' },
      m?.method === 'manual' ? h('button', { class: 'link-btn', type: 'button', onclick: () => saveClientChoice(co.id, undefined) }, 'Use automatic match') : '',
      m?.method !== 'skip' ? h('button', { class: 'link-btn', type: 'button', onclick: () => saveClientChoice(co.id, { clientId: null }) }, "Skip — don't migrate") :
        h('button', { class: 'link-btn', type: 'button', onclick: () => saveClientChoice(co.id, undefined) }, 'Un-skip')));
}

function clientStepSummary() {
  const c = clientState();
  if (!c.companies) return 'Map clients, then move assessments and roadmaps';
  const n = clientCounts();
  return n.matched + ' matched · ' + n.needs + ' need a match' + (c.selected.size ? ' · ' + c.selected.size + ' selected' : '');
}

// ----- Step 2 migration queue: one client at a time, roadmap first so findings can link -----

function runState() {
  if (!state.propelRun) state.propelRun = { running: false, paused: false, tabId: null, items: [], phase: '', done: 0 };
  return state.propelRun;
}

function clientActionBar() {
  const c = clientState();
  const run = runState();
  const picks = [...c.selected.values()];
  const assess = picks.filter((p) => p.assessments).length;
  const road = picks.filter((p) => p.roadmap).length;
  const failed = run.items.filter((i) => i.status === 'failed').length;
  let action;
  if (run.running) {
    action = { label: run.paused ? 'Resume' : 'Pause', kind: 'secondary', onClick: () => { run.paused = !run.paused; renderPropel(sourceById(eng().id)); } };
  } else if (!c.selected.size && failed) {
    action = { label: 'Retry ' + failed + ' client' + (failed === 1 ? '' : 's'), disabled: !isConnected(), onClick: retryFailedClients };
  } else {
    action = { label: c.selected.size ? 'Migrate ' + c.selected.size + ' client' + (c.selected.size === 1 ? '' : 's') : 'Migrate clients',
      disabled: !c.selected.size || !isConnected() || jobRunning('source-migration'), onClick: startClientMigration };
  }
  // A rehearsal before the one-way part: same reads, no writes.
  const preview = previewState();
  const dryRun = !run.running && c.selected.size
    ? { label: preview.running ? 'Checking…' : 'Dry run', kind: 'secondary', disabled: !isConnected() || preview.running, onClick: previewClientMigration } : null;
  return {
    info: run.running ? run.done + ' / ' + run.items.length + ' clients done' : c.selected.size + ' clients',
    sub: run.running ? (run.paused ? 'Paused' : run.phase) : c.selected.size ? assess + ' assessments · ' + road + ' roadmaps' : '',
    actions: dryRun ? [dryRun, action] : [action],
  };
}

function renderRunPanel() {
  const run = runState();
  if (!run.items.length) return '';
  if (run.engineId && run.engineId !== eng().id) {
    return h('div', { class: 'callout callout-info', style: 'margin:0 0 12px' }, icon('alert'),
      h('div', { text: 'The last client migration ran from ' + ENGINES[run.engineId].name + (run.running ? ' and is still running' : '') + '. Its results are on the ' + ENGINES[run.engineId].name + ' page.' }));
  }
  const pct = run.items.length ? Math.round((run.done / run.items.length) * 100) : 0;
  const finished = run.items.filter((i) => i.outcome);
  const sum = finished.reduce((t, i) => ({
    ini: t.ini + i.outcome.ini.done, iniTotal: t.iniTotal + i.outcome.ini.total,
    asm: t.asm + i.outcome.asm.done, asmTotal: t.asmTotal + i.outcome.asm.total,
    failed: t.failed + noteCount(i.groups.failed) + (i.outcome.ini.total - i.outcome.ini.done),
    review: t.review + i.groups.review.length, auto: t.auto + noteCount(i.groups.auto),
  }), { ini: 0, iniTotal: 0, asm: 0, asmTotal: 0, failed: 0, review: 0, auto: 0 });

  const summary = !run.running && finished.length ? h('div', { class: 'run-summary' + (sum.failed ? ' has-failed' : '') },
    h('span', { class: 'run-summary-icon' }, icon(sum.failed ? 'alert' : 'check')),
    h('div', {},
      h('strong', { text: sum.failed ? 'Run complete — some items need attention' : 'Run complete' }),
      h('p', { text: finished.length + ' client' + (finished.length === 1 ? '' : 's') + ' · ' + sum.ini + ' of ' + sum.iniTotal + ' initiatives · ' + sum.asm + ' of ' + sum.asmTotal + ' assessments migrated' }),
      h('p', { class: 'run-summary-tiers' },
        h('span', { class: 'tier tier-failed', text: sum.failed + ' failed' }),
        h('span', { class: 'tier tier-review', text: sum.review + ' worth a look' }),
        h('span', { class: 'tier tier-auto', text: sum.auto + ' handled automatically' })))) : '';

  return h('section', { class: 'run-panel' },
    summary,
    run.running ? h('div', {},
      h('div', { class: 'review-toolbar', style: 'margin-top:0' }, h('h2', { text: run.paused ? 'Paused' : 'Migrating…' }), h('span', { class: 'muted small', text: run.done + ' of ' + run.items.length + ' clients' })),
      h('p', { class: 'muted small', 'aria-live': 'polite', text: run.paused ? 'Paused after the current item.' : run.phase })) : '',
    h('div', { class: 'run-list' }, ...run.items.map(renderOutcomeCard)));
}

const OUTCOME_CHIP = {
  queued: ['chip-neutral', 'Queued'], running: ['chip-info', 'Running'],
  done: ['chip-success', 'Done'], review: ['chip-warn', 'Worth a look'], failed: ['chip-danger', 'Needs attention'],
};

function renderOutcomeCard(i) {
  const [chipClass, chipText] = OUTCOME_CHIP[i.status] || OUTCOME_CHIP.queued;
  const o = i.outcome;
  const line = o ? [
    o.ini.total ? o.ini.done + ' of ' + o.ini.total + ' initiatives' : null,
    o.asm.total ? o.asm.done + ' of ' + o.asm.total + ' assessment' + (o.asm.total === 1 ? '' : 's') : null,
    o.linked ? o.linked + ' findings linked' : null,
  ].filter(Boolean).join(' · ') || 'Nothing to migrate' : (i.status === 'running' ? 'Working…' : 'Waiting');
  const g = i.groups || { failed: [], review: [], auto: [] };
  const groupBlock = (tier, groups, open) => groups.map((grp) => h('details', { class: 'note-group tier-' + tier, open: open || undefined },
    h('summary', {}, h('span', { text: grp.group }), h('span', { class: 'note-count', text: String(grp.entries.length) })),
    h('ul', {}, ...grp.entries.slice(0, 60).map((e) => h('li', { text: e.subject ? e.subject + (tier === 'auto' && /created again|earlier than/i.test(e.detail) ? '' : ' — ' + e.detail) : e.detail })),
      grp.entries.length > 60 ? h('li', { class: 'muted', text: '…and ' + (grp.entries.length - 60) + ' more' }) : '')));
  const autoCount = noteCount(g.auto);
  return h('div', { class: 'outcome-card is-' + i.status },
    h('div', { class: 'outcome-head' },
      h('span', { class: 'outcome-icon' }, icon(i.status === 'failed' ? 'alert' : i.status === 'done' || i.status === 'review' ? 'check' : 'dot')),
      h('span', { class: 'review-main' }, h('strong', { text: i.name }), h('small', { text: line })),
      h('span', { class: 'chip ' + chipClass, text: chipText })),
    ...groupBlock('failed', g.failed, true),
    ...groupBlock('review', g.review, false),
    autoCount ? h('details', { class: 'note-group tier-auto' },
      h('summary', {}, h('span', { text: 'Handled automatically' }), h('span', { class: 'note-count', text: String(autoCount) })),
      ...g.auto.map((grp) => h('div', { class: 'auto-group' }, h('strong', { text: grp.group + ' · ' + grp.entries.length }),
        h('p', { text: [...new Set(grp.entries.map((e) => e.subject || e.detail))].slice(0, 12).join(', ') + (grp.entries.length > 12 ? ', …' : '') })))) : '');
}

function previewState() {
  if (!state.propelPreview) state.propelPreview = { running: false, rows: [], done: 0, total: 0, error: null, engineId: null };
  return state.propelPreview;
}

/**
 * Read-only rehearsal of the selected clients: the same source reads the real run makes,
 * classified against the ledger and ScalePad, with nothing written. The selection is left
 * intact so Migrate can follow straight after.
 */
async function previewClientMigration() {
  const c = clientState();
  const picks = [...c.selected.entries()];
  if (!picks.length) return;
  const engine = eng();
  const source = sourceById(engine.id);
  const p = previewState();
  Object.assign(p, { running: true, rows: [], done: 0, total: picks.length, error: null, engineId: engine.id });
  renderPropel(source);

  const initTpls = await send({ type: 'LIST_INITIATIVE_TEMPLATE_NAMES' });
  const initTemplates = new Set((initTpls.data || []).map((t) => t.name.trim().toLowerCase()));
  try {
    for (const [companyId, sel] of picks) {
      const co = c.companies.find((x) => x.id === companyId);
      const m = c.matches.get(companyId);
      const row = { name: co?.name || companyId, client: m?.clientName || '', create: 0, update: 0, skip: 0, initiatives: 0, assessments: 0, notes: [] };
      if (!m?.clientId) {
        row.notes.push('No ScalePad CS client is matched, so this company would be skipped.');
        p.rows.push(row);
        p.done++;
        renderPropel(source);
        continue;
      }
      let projects = [];
      let audits = [];
      if (sel.roadmap) {
        const res = await runInPropel({ mode: 'companyProjects', companyId });
        if (!res.ok) row.notes.push('Roadmap could not be read: ' + res.error);
        else {
          projects = engine.adaptProjects ? await engine.adaptProjects(res.projects) : res.projects;
          const missing = [...new Set(projects.map((x) => x.templateName).filter(Boolean))].filter((n) => !initTemplates.has(n.trim().toLowerCase()));
          if (missing.length) row.notes.push(missing.length + ' initiative template' + (missing.length === 1 ? '' : 's') + ' would be created: ' + missing.slice(0, 3).join(', ') + (missing.length > 3 ? '…' : ''));
        }
      }
      if (sel.assessments) {
        const res = await runInPropel({ mode: 'companyAudits', companyId, includeIncomplete: !!sel.includeIncomplete });
        if (!res.ok) row.notes.push(cap(engine.audits) + ' could not be read: ' + res.error);
        else {
          audits = window.Propel.pickAuditsToMigrate(res.audits, sel.auditRange || 'latest');
          if (!audits.length) row.notes.push('No ' + engine.audits + ' in the selected date range.');
        }
      }
      const pf = await send({ type: 'PREFLIGHT_CLIENT', payload: {
        client: { id: m.clientId, name: m.clientName },
        projects: projects.map((x) => ({ id: x.id, name: x.name })),
        audits: audits.map((x) => ({ id: x.id, name: x.name })),
      } });
      if (!pf.ok) row.notes.push(pf.error || 'Could not check this client against ScalePad CS.');
      else {
        row.initiatives = pf.data.projects.length;
        row.assessments = pf.data.audits.length;
        for (const entry of [...pf.data.projects, ...pf.data.audits]) {
          if (entry.action === 'create') row.create++;
          else if (entry.action === 'skip') row.skip++;
          else row.update++;
        }
      }
      p.rows.push(row);
      p.done++;
      renderPropel(source);
    }
  } catch (error) {
    p.error = error.message;
  }
  p.running = false;
  renderPropel(source);
}

function previewTotals(rows) {
  return rows.reduce((t, r) => ({
    create: t.create + r.create, update: t.update + r.update, skip: t.skip + r.skip,
    initiatives: t.initiatives + r.initiatives, assessments: t.assessments + r.assessments,
  }), { create: 0, update: 0, skip: 0, initiatives: 0, assessments: 0 });
}

function renderPreviewPanel() {
  const p = previewState();
  if (!p.rows.length && !p.running && !p.error) return '';
  if (p.engineId && p.engineId !== eng().id) return '';
  const t = previewTotals(p.rows);
  const close = h('button', { class: 'link-btn', type: 'button', onclick: () => { state.propelPreview = null; renderPropel(sourceById(eng().id)); } }, 'Close');
  return h('div', { class: 'callout callout-info', style: 'margin:0 0 12px; display:block' },
    h('div', { class: 'review-toolbar' },
      h('h2', { text: p.running ? 'Checking ' + p.done + ' of ' + p.total + '…' : 'Dry run — nothing was written' }),
      p.running ? '' : close),
    h('p', { class: 'muted small', text: t.create + ' to create · ' + t.update + ' to update · ' + t.skip + ' already migrated (' + t.initiatives + ' initiatives, ' + t.assessments + ' assessments across ' + p.rows.length + ' client' + (p.rows.length === 1 ? '' : 's') + ')' }),
    p.error ? h('p', { class: 'muted small', text: p.error }) : '',
    h('div', { class: 'client-list', style: 'margin-top:8px' }, ...p.rows.map((r) => h('div', { class: 'review-item' },
      h('span', { class: 'review-main' },
        h('strong', { text: r.name }),
        h('small', { text: r.create + ' create · ' + r.update + ' update · ' + r.skip + ' skip' + (r.client ? ' → ' + r.client : '') })),
      ...r.notes.map((n) => h('small', { class: 'field-help', text: n }))))),
    p.running || !p.rows.length ? '' : h('button', { class: 'link-btn', type: 'button', style: 'margin-top:8px', onclick: exportPreviewCsv }, 'Export dry run as CSV'));
}

function exportPreviewCsv() {
  const p = previewState();
  const rows = [['Company', 'ScalePad CS client', 'Create', 'Update', 'Already migrated', 'Initiatives', 'Assessments', 'Notes'],
    ...p.rows.map((r) => [r.name, r.client, r.create, r.update, r.skip, r.initiatives, r.assessments, r.notes.join('; ')])];
  const csv = rows.map((row) => row.map((v) => '"' + String(v ?? '').replace(/"/g, '""') + '"').join(',')).join('\n');
  const a = h('a', {
    href: URL.createObjectURL(new Blob([csv], { type: 'text/csv' })),
    download: 'migration-dry-run-' + new Date().toISOString().slice(0, 10) + '.csv',
  });
  document.body.appendChild(a);
  a.click();
  a.remove();
}

async function startClientMigration() {
  const c = clientState();
  const picks = [...c.selected.entries()];
  if (!picks.length || jobRunning('source-migration')) return;
  const assess = picks.filter(([, p]) => p.assessments).length;
  const road = picks.filter(([, p]) => p.roadmap).length;
  if (!confirm('Migrate ' + picks.length + ' client(s) from ' + eng().name + ' into ScalePad CS?\n\n' + road + ' roadmap(s) → initiatives\n' + assess
    + ' client(s) → ' + eng().audits + ' as assessments\n\nThis creates records in ScalePad CS. Already-migrated items are skipped.')) return;
  const run = runState();
  run.engineId = eng().id;
  const tab = await activeTab();
  run.tabId = tab?.id;
  run.items = picks.map(([companyId, sel]) => {
    const co = c.companies.find((x) => x.id === companyId);
    const m = c.matches.get(companyId);
    return { companyId, name: co?.name || companyId, client: { id: m.clientId, name: m.clientName }, sel, status: 'queued', summary: '', warnings: [], info: [] };
  });
  c.selected.clear();
  await executeRun();
}

async function retryFailedClients() {
  const run = runState();
  if (run.engineId) useEngine(run.engineId);
  for (const i of run.items) if (i.status === 'failed' || i.status === 'warning' || i.status === 'review') { i.status = 'queued'; i.warnings = []; i.info = []; i.summary = ''; i.groups = null; i.outcome = null; }
  const tab = await activeTab();
  run.tabId = tab?.id;
  await executeRun();
}

async function waitWhilePaused(run) {
  while (run.paused && run.running) await new Promise((r) => setTimeout(r, 400));
}

async function executeRun() {
  const run = runState();
  const engine = ENGINES[run.engineId] || eng();
  const source = sourceById(engine.id);
  if (!startJob('source-migration', {
    title: source.name + ' migration',
    read: () => ({ running: run.running, done: run.done, total: run.items.length,
      status: run.running ? (run.paused ? 'Paused · ' : '') + 'Client ' + Math.min(run.done + 1, run.items.length) + ' of ' + run.items.length + (run.phase ? ' · ' + run.phase.replace(/…$/, '') : '')
        : 'Finished · ' + run.items.filter((i) => i.status !== 'failed').length + ' of ' + run.items.length + ' clients migrated',
      tone: run.items.some((i) => i.status === 'failed') ? 'failed' : '' }),
    openDetails: () => openSource(engine.id),
    isOpen: () => state.view === 'source' && state.sourceId === engine.id,
  })) return;
  const clients = clientState();
  run.running = true;
  run.paused = false;
  run.done = run.items.filter((i) => !['queued', 'running'].includes(i.status)).length;
  const rerender = () => { if (state.view === 'source' && state.sourceId === engine.id && eng().id === engine.id) renderPropel(source); };

  // Lookups shared by every client.
  run.phase = 'Loading templates and users…';
  rerender();
  const [assessTpls, initTpls] = await Promise.all([send({ type: 'LIST_TEMPLATE_TITLES' }), send({ type: 'LIST_INITIATIVE_TEMPLATE_NAMES' })]);
  const assessTemplateId = new Map((assessTpls.data || []).map((t) => [t.title.trim().toLowerCase(), t.id]));
  const initTemplateMap = new Map((initTpls.data || []).map((t) => [t.name.trim().toLowerCase(), t.id]));
  let propelProjectTemplates = null;
  const createdTemplates = [];
  // Missing templates are created on the fly (from Propel's template, or rebuilt from the audit itself).
  const ensureInitiativeTemplate = async (name) => {
    const key = name.trim().toLowerCase();
    if (initTemplateMap.has(key)) return initTemplateMap.get(key);
    if (!propelProjectTemplates) {
      const res = await runInPropel({ mode: 'projectTemplates' });
      propelProjectTemplates = res.ok ? res.templates : [];
    }
    const tpl = propelProjectTemplates.find((t) => t.name.trim().toLowerCase() === key);
    if (!tpl) { initTemplateMap.set(key, null); return null; }
    const r = await send({ type: 'CREATE_INITIATIVE_TEMPLATE', template: tpl });
    const id = r.ok ? r.data.templateId : null;
    initTemplateMap.set(key, id);
    if (id) createdTemplates.push('initiative template "' + tpl.name + '"');
    return id;
  };
  const ensureAssessmentTemplate = async (audit, answers) => {
    const tplName = audit.templateName || audit.name;
    const key = tplName.trim().toLowerCase();
    if (assessTemplateId.get(key)) return assessTemplateId.get(key);
    // Rebuilt from the audit's own question copies: the source's current questionnaire may have changed
    // since the audit was taken, which would leave answers unmatched.
    const questionnaire = window.Propel.questionnaireFromAudit({ ...audit, name: tplName }, answers);
    if (engine.id !== 'propel') questionnaire.description = 'Built from the ' + engine.name + ' ' + engine.audit + ' "' + (audit.title || audit.name) + '".';
    const rebuilt = true;
    const r = await send({ type: 'CREATE_PROPEL_TEMPLATE', questionnaire, source: engine.id });
    if (!r.ok) throw new Error('Could not create assessment template "' + tplName + '": ' + r.error);
    assessTemplateId.set(key, r.data.templateId);
    assessTemplateId.set(questionnaire.name.trim().toLowerCase(), r.data.templateId);
    createdTemplates.push('assessment template "' + questionnaire.name + '"' + (rebuilt ? ' (built from ' + engine.audit + ')' : ''));
    return r.data.templateId;
  };
  const users = state.conn.users || [];
  const defaultEvaluator = state.config.evaluateUserId || users[0]?.user_id || null;

  for (const item of run.items) {
    if (item.status !== 'queued') continue;
    await waitWhilePaused(run);
    item.status = 'running';
    const counts = { initiatives: 0, assessments: 0, linked: 0, skipped: 0, repaired: 0, failed: 0 };
    const ini = { total: 0, done: 0 };
    const asm = { total: 0, done: 0 };
    const missingProjectTemplates = new Set();
    const missingAuditTemplates = new Set();
    const owners = clients.companies?.find((x) => x.id === item.companyId)?.owners || {};
    const advisorId = window.Propel.matchUser(owners.strategicAdvisor, users);
    const initiativeOwner = advisorId || defaultEvaluator;
    if (owners.strategicAdvisor && !advisorId) item.info.push('Strategic Advisor "' + owners.strategicAdvisor + '" has no matching ScalePad user — used the default user from Settings.');
    const createdBefore = createdTemplates.length;
    const setPhase = (t) => { run.phase = item.name + ': ' + t; rerender(); };
    try {
      if (item.sel.roadmap) {
        setPhase('reading roadmap…');
        const res = await runInPropel({ mode: 'companyProjects', companyId: item.companyId });
        if (!res.ok) throw new Error(engine.name + ' roadmap: ' + res.error);
        if (engine.adaptProjects) res.projects = await engine.adaptProjects(res.projects);
        for (const name of new Set(res.projects.map((p) => p.templateName).filter(Boolean))) {
          if (!initTemplateMap.has(name.trim().toLowerCase())) { setPhase('creating initiative template "' + name + '"…'); await ensureInitiativeTemplate(name); }
        }
        ini.total = res.projects.length;
        for (const [n, project] of res.projects.entries()) {
          await waitWhilePaused(run);
          setPhase('initiative ' + (n + 1) + ' of ' + res.projects.length);
          const r = await send({ type: 'MIGRATE_PROPEL_PROJECT', payload: { project, client: item.client, templateIdByName: [...initTemplateMap].filter(([, v]) => v), assignedUserId: initiativeOwner } });
          if (!r.ok) { counts.failed++; item.warnings.push(project.name + ': ' + r.error); continue; }
          ini.done++;
          if (r.data.repaired) counts.repaired++; else if (r.data.skipped) counts.skipped++; else counts.initiatives++;
          for (const w of r.data.warnings || []) item.warnings.push(project.name + ' — ' + w);
          for (const nt of r.data.notes || []) {
            if (nt.kind === 'template' && project.templateName) missingProjectTemplates.add(project.templateName);
            else if (nt.kind === 'firewall') item.warnings.push(project.name + ' — ' + nt.detail);
            else if (nt.kind === 'schedule' || nt.kind === 'recreated') item.info.push(project.name + ' — ' + nt.detail);
          }
        }
      }
      if (item.sel.assessments) {
        setPhase('reading audits…');
        const res = await runInPropel({ mode: 'companyAudits', companyId: item.companyId, includeIncomplete: !!item.sel.includeIncomplete });
        if (!res.ok) throw new Error(engine.name + ' ' + engine.audits + ': ' + res.error);
        const picked = window.Propel.pickAuditsToMigrate(res.audits, item.sel.auditRange || 'latest');
        if (!picked.length) item.info.push(item.sel.includeIncomplete ? 'No ' + engine.audits + ' in the selected date range.' : 'No completed ' + engine.audits + ' in the selected date range.');
        asm.total = picked.length;
        for (const audit of picked) {
          await waitWhilePaused(run);
          setPhase('audit "' + audit.name + '"');
          const ans = await runInPropel({ mode: 'auditAnswers', auditId: audit.id });
          if (!ans.ok) { counts.failed++; item.warnings.push(audit.name + ': ' + ans.error); continue; }
          if (ans.meta) Object.assign(audit, { templateName: ans.meta.templateName, summaryLines: ans.meta.summaryLines, auditor: ans.meta.auditor || audit.auditor, reviewer: ans.meta.reviewer || audit.reviewer });
          let templateId = null;
          try { templateId = await ensureAssessmentTemplate(audit, ans.answers); } catch (e) { item.warnings.push(e.message); }
          if (!templateId) { missingAuditTemplates.add(audit.name); continue; }
          const evaluatorId = window.Propel.matchUser(audit.auditor, users) || advisorId || defaultEvaluator;
          const r = await send({ type: 'MIGRATE_PROPEL_AUDIT', payload: { audit, answers: ans.answers, client: item.client, templateId, evaluatorId } });
          if (!r.ok) { counts.failed++; item.warnings.push(audit.name + ': ' + r.error); continue; }
          asm.done++;
          if (r.data.skipped) { counts.skipped++; continue; }
          if (r.data.repaired) counts.repaired++; else counts.assessments++;
          for (const w of r.data.warnings || []) item.warnings.push(audit.name + ' — ' + w);
          if (r.data.unmatched) item.warnings.push(audit.name + ' — ' + r.data.unmatched + ' answer(s) had no matching template question (listed in the assessment notes).');
          if (r.data.links?.length) {
            const l = await send({ type: 'LINK_PROPEL_FINDINGS', payload: { assessmentId: r.data.assessmentId, links: r.data.links } });
            if (l.ok) { counts.linked += l.data.linked; for (const w of l.data.warnings) item.warnings.push(audit.name + ' — ' + w); }
          }
        }
      }
      if (createdTemplates.length > createdBefore) item.info.push('Created ' + createdTemplates.slice(createdBefore).join(', ') + '.');
      for (const name of missingProjectTemplates) item.warnings.push(name + ' — Initiatives created without their template (it no longer exists in ' + engine.name + ')');
      if (missingAuditTemplates.size) item.warnings.push('Audits skipped — could not create an assessment template for: ' + [...missingAuditTemplates].join(', ') + '.');
    } catch (error) {
      item.warnings.unshift(error.message);
    }
    item.outcome = { ini, asm, linked: counts.linked, restored: (item.info || []).filter((m) => /created again/i.test(m)).length };
    item.groups = groupNotes([...item.warnings, ...(item.info || [])]);
    item.status = noteCount(item.groups.failed) || ini.total - ini.done ? 'failed' : noteCount(item.groups.review) || asm.total - asm.done ? 'review' : 'done';
    item.summary = [
      counts.initiatives && counts.initiatives + ' initiatives',
      counts.assessments && counts.assessments + ' assessments',
      counts.linked && counts.linked + ' findings linked',
      counts.repaired && counts.repaired + ' updated',
      counts.skipped && counts.skipped + ' already migrated',
      counts.failed && counts.failed + ' failed',
    ].filter(Boolean).join(' · ') || 'Nothing to migrate';
    setItemIssues(engine.id + '-clients', item.name, [
      ...item.groups.failed.map((g) => ({ severity: 'error', detail: groupLine(g) })),
      ...item.groups.review.map((g) => ({ severity: 'warning', detail: groupLine(g) })),
      ...item.groups.auto.map((g) => ({ severity: 'info', detail: groupLine(g) })),
    ]);
    await saveIssues();
    run.done++;
    rerender();
  }
  run.running = false;
  run.phase = '';
  rerender();
  const failedClients = run.items.filter((i) => i.status === 'failed').length;
  await recordEvent('Migrated ' + engine.name + ' clients', (run.items.length - failedClients) + ' of ' + run.items.length + ' clients migrated');
  showToast(failedClients ? failedClients + ' client(s) need attention — see the summary.' : 'All ' + run.items.length + ' client(s) migrated.');
}

// ----- Propel project templates → ScalePad CS initiative templates -----

async function loadProjectTemplates() {
  const pt = state.propelProjects;
  const source = sourceById(eng().id);
  if (!state.access[eng().id] || !propelOnSource()) return;
  pt.loading = true;
  pt.error = null;
  renderPropel(source);
  const [res, names] = await Promise.all([
    runInPropel({ mode: 'projectTemplates' }),
    isConnected() ? send({ type: 'LIST_INITIATIVE_TEMPLATE_NAMES' }) : Promise.resolve({ ok: true, data: [] }),
  ]);
  pt.loading = false;
  if (!res.ok) pt.error = res.error;
  else pt.list = res.templates;
  if (names.ok) pt.existing = new Map(names.data.map((t) => [t.name.trim().toLowerCase(), t.id]));
  if (state.view === 'source' && state.sourceId === eng().id) renderPropel(source);
}

function formatMoney(n) {
  return '$' + Math.round(n).toLocaleString();
}

function projectCostLine(t) {
  const totals = window.Propel.initiativeTotals(t);
  const parts = [];
  if (totals.oneTime > 0) parts.push(formatMoney(totals.oneTime) + ' one-time' + (totals.tbd ? ' + TBD' : ''));
  else if (totals.tbd) parts.push('One-time TBD');
  if (totals.monthly > 0) parts.push(formatMoney(totals.monthly) + '/mo');
  if (!parts.length) parts.push('No costs');
  return parts.join(' · ');
}

function renderProjectPicker() {
  const pt = state.propelProjects;
  if (!pt.list) {
    return h('section', { class: 'card' },
      h('h2', { class: 'card-title', text: 'Project templates' }),
      h('p', { class: 'muted', text: 'Each project template you pick becomes an initiative template in ScalePad CS, with its costs, business case, and category tag.' }),
      h('button', { class: 'btn btn-primary btn-block', type: 'button', disabled: pt.loading, onclick: loadProjectTemplates },
        icon('scan'), pt.loading ? 'Reading Project Templates…' : 'Load Project Templates'));
  }
  const groups = new Map();
  for (const t of pt.list) {
    if (!groups.has(t.category)) groups.set(t.category, []);
    groups.get(t.category).push(t);
  }
  const categories = [...groups.keys()].sort((a, b) => a.localeCompare(b));
  const selectable = (t) => !propelProjectExistingId(t) && pt.results[t.id]?.status !== 'created';

  return h('div', {},
    h('div', { class: 'review-toolbar' },
      h('h2', { text: pt.list.length + ' project templates' }),
      h('button', { class: 'link-btn', type: 'button', disabled: pt.loading, onclick: () => { pt.list = null; loadProjectTemplates(); } }, pt.loading ? 'Loading…' : 'Reload')),
    h('p', { class: 'muted small pick-hint', text: 'Internal vCIO instructions are not migrated. Category and priority become initiative tags.' }),
    ...categories.map((category) => {
      const items = groups.get(category);
      const open = pt.open.has(category);
      const allSel = items.filter(selectable);
      const allOn = allSel.length && allSel.every((t) => pt.selected.has(t.id));
      return h('section', { class: 'q-group' + (open ? ' is-open' : '') },
        h('div', { class: 'q-group-row' },
          h('button', {
            class: 'q-group-head', type: 'button', 'aria-expanded': String(open),
            onclick: () => { open ? pt.open.delete(category) : pt.open.add(category); renderPropel(sourceById(eng().id)); },
          }, icon('chevron'), h('span', { text: category }), h('span', { class: 'q-count', text: String(items.length) })),
          open && allSel.length ? h('button', {
            class: 'link-btn q-select-all', type: 'button', disabled: pt.creating,
            onclick: () => { for (const t of allSel) allOn ? pt.selected.delete(t.id) : pt.selected.add(t.id); renderPropel(sourceById(eng().id)); },
          }, allOn ? 'Clear' : 'Select all') : ''),
        open ? h('div', { class: 'q-list' }, ...items.map(renderProjectTemplateRow)) : '');
    }),
  );
}

function propelProjectExistingId(t) {
  return state.propelProjects.existing.get(t.name.trim().toLowerCase()) || null;
}

function renderProjectTemplateRow(t) {
  const pt = state.propelProjects;
  const existingId = propelProjectExistingId(t);
  const result = pt.results[t.id];
  const locked = !!existingId || result?.status === 'created';
  const checkbox = h('input', { type: 'checkbox', 'aria-label': 'Select ' + t.name, disabled: locked || pt.creating });
  checkbox.checked = pt.selected.has(t.id) && !locked;
  checkbox.addEventListener('change', () => {
    checkbox.checked ? pt.selected.add(t.id) : pt.selected.delete(t.id);
    renderPropel(sourceById(eng().id));
  });

  let chip = '';
  if (result?.status === 'creating') chip = h('span', { class: 'chip chip-info', text: 'Creating…' });
  else if (result?.status === 'created') chip = h('span', { class: 'chip chip-success', text: 'Created' });
  else if (result?.status === 'failed') chip = h('span', { class: 'chip chip-danger', title: result.error, text: 'Failed' });
  else if (existingId) chip = h('span', { class: 'chip chip-neutral', title: 'An initiative template with this name already exists in ScalePad CS.', text: 'In ScalePad CS' });
  else if (t.priority) chip = h('span', { class: 'chip ' + (t.priority === 'High' || t.priority === 'Critical' ? 'chip-warn' : 'chip-neutral'), text: t.priority });

  const extras = [];
  if (t.businessValue || t.executiveSummary) extras.push('business case');
  if (t.agreements.length) extras.push(t.agreements.length + ' agreement' + (t.agreements.length === 1 ? '' : 's'));
  if (t.durationInDays) extras.push(t.durationInDays + ' days');

  return h('div', { class: 'review-item q-item' + (pt.selected.has(t.id) && !locked ? ' is-selected' : '') },
    h('div', { class: 'review-top' },
      checkbox,
      h('span', { class: 'review-main' },
        h('strong', { text: t.name }),
        h('small', { text: projectCostLine(t) + (extras.length ? ' · ' + extras.join(', ') : '') })),
      h('span', { class: 'row-end' }, issueIconFor('propel-projects', t.name), chip)));
}

async function createInitiativeTemplates() {
  const pt = state.propelProjects;
  const source = sourceById(eng().id);
  const items = pt.list.filter((t) => pt.selected.has(t.id) && !propelProjectExistingId(t));
  if (!items.length) return;
  pt.creating = true;
  pt.error = null;
  let created = 0;
  const load = startLoad('propel-create-initiatives', { title: 'Creating initiative templates', total: items.length });
  for (const [ti, t] of items.entries()) {
    load.progress(ti, 'Creating "' + t.name + '" · ' + (ti + 1) + ' of ' + items.length);
    pt.results[t.id] = { status: 'creating' };
    renderPropel(source);
    const response = await send({ type: 'CREATE_INITIATIVE_TEMPLATE', template: t });
    if (response.ok) {
      pt.results[t.id] = { status: 'created', templateId: response.data.templateId, notes: response.data.notes || [] };
      setItemIssues('propel-projects', t.name, (response.data.notes || []).filter((n) => n.kind === 'firewall' || n.kind === 'cycle')
        .map((n) => ({ severity: 'info', detail: n.kind === 'firewall' ? 'Script line left out (API firewall): ' + n.detail : n.detail })));
      pt.existing.set(t.name.trim().toLowerCase(), response.data.templateId);
      pt.selected.delete(t.id);
      created++;
    } else {
      pt.results[t.id] = { status: 'failed', error: response.error || 'Unknown error' };
      setItemIssues('propel-projects', t.name, [{ severity: 'error', detail: 'Not created: ' + (response.error || 'Unknown error') }]);
    }
    await saveIssues();
  }
  pt.creating = false;
  if (created === items.length) load.finish(created + ' initiative template' + (created === 1 ? '' : 's') + ' created'); else load.warn(created + ' of ' + items.length + ' created · open the list to see what needs attention');
  renderPropel(source);
  if (created) await recordEvent('Created initiative templates', created + ' from Propel project templates');
  showToast(created + ' of ' + items.length + ' initiative template' + (items.length === 1 ? '' : 's') + ' created in ScalePad CS.');
}

function renderPropelPicker() {
  const p = state.propel;
  if (!p.list) {
    return h('section', { class: 'card' },
      h('h2', { class: 'card-title', text: eng().questionnairesTitle }),
      h('p', { class: 'muted', text: 'Read the ' + eng().questionnaires + ' from your ' + eng().name + ' account. Each one you pick becomes an assessment template in ScalePad CS.' }),
      h('button', { class: 'btn btn-primary btn-block', type: 'button', disabled: p.loading, onclick: loadPropelList },
        icon('scan'), p.loading ? 'Reading ' + cap(eng().questionnaires) + '…' : 'Load ' + cap(eng().questionnaires)));
  }

  const groups = new Map();
  for (const q of p.list) {
    if (!groups.has(q.category)) groups.set(q.category, []);
    groups.get(q.category).push(q);
  }
  const categories = [...groups.keys()].sort(propelCategoryOrder);

  return h('div', {},
    h('div', { class: 'review-toolbar' },
      h('h2', { text: eng().questionnairesTitle }),
      h('button', { class: 'link-btn', type: 'button', disabled: p.loading, onclick: () => { p.list = null; p.details = {}; loadPropelList(); } }, p.loading ? 'Loading…' : 'Reload')),
    h('p', { class: 'muted small pick-hint', text: eng().weightsHint }),
    ...categories.map((category) => {
      const items = groups.get(category);
      const open = p.open.has(category);
      return h('section', { class: 'q-group' + (open ? ' is-open' : '') },
        h('button', {
          class: 'q-group-head', type: 'button', 'aria-expanded': String(open),
          onclick: () => { open ? p.open.delete(category) : p.open.add(category); renderPropel(sourceById(eng().id)); },
        }, icon('chevron'), h('span', { text: category }), h('span', { class: 'q-count', text: String(items.length) })),
        open ? h('div', { class: 'q-list' }, ...items.map(renderPropelQuestionnaire)) : '');
    }),
  );
}

function renderPropelQuestionnaire(q) {
  const p = state.propel;
  const detail = p.details[q.id];
  const stats = detail ? window.Propel.questionnaireStats(detail) : null;
  const existingId = propelExistingId(q.name);
  const result = p.results[q.id];
  const locked = !!existingId || result?.status === 'created';

  const checkbox = h('input', { type: 'checkbox', 'aria-label': 'Select ' + q.name, disabled: locked || p.creating });
  checkbox.checked = p.selected.has(q.id) && !locked;
  checkbox.addEventListener('change', async () => {
    if (checkbox.checked) {
      p.selected.add(q.id);
      if (!p.details[q.id]) {
        renderPropel(sourceById(eng().id));
        await loadPropelDetails([q.id]);
      }
    } else {
      p.selected.delete(q.id);
    }
    renderPropel(sourceById(eng().id));
  });

  let chip = '';
  if (result?.status === 'creating') chip = h('span', { class: 'chip chip-info', text: 'Creating…' });
  else if (result?.status === 'created') chip = h('span', { class: 'chip chip-success', text: 'Created' });
  else if (result?.status === 'failed') chip = h('span', { class: 'chip chip-danger', title: result.error, text: 'Failed' });
  else if (existingId) chip = h('span', { class: 'chip chip-neutral', title: 'A template with this name already exists in ScalePad CS.', text: 'In ScalePad CS' });

  const meta = stats
    ? stats.sections + ' categories · ' + stats.questions + ' questions' + (eng().id === 'propel' ? ' · ' + stats.points + ' pts' : '')
    : (q.passThreshold != null ? 'Pass at ' + q.passThreshold + '%' : q.description || 'Details load when selected');

  const row = h('div', { class: 'review-item q-item' + (p.selected.has(q.id) && !locked ? ' is-selected' : '') },
    h('div', { class: 'review-top' },
      checkbox,
      h('span', { class: 'review-main' }, h('strong', { text: q.name }), h('small', { text: meta })),
      h('span', { class: 'row-end' }, issueIconFor(engArea('questionnaires'), q.name), chip)),
    detail ? renderPropelWeights(detail) : '');
  return row;
}

function renderPropelWeights(detail) {
  const P = window.Propel;
  const sections = detail.sections.filter((s) => s.questions.length);
  const weights = P.distributeWeights(sections.map(P.sectionPoints));
  return h('details', { class: 'q-weights' },
    h('summary', {}, 'Preview categories and weights'),
    h('ol', {}, ...sections.map((s, i) => h('li', {},
      h('span', { class: 'w-name', text: s.name }),
      h('span', { class: 'w-meta', text: s.questions.length + ' q' + (eng().id === 'propel' ? ' · ' + P.sectionPoints(s) + ' pts' : '') }),
      h('span', { class: 'w-pct', text: weights[i] == null ? '—' : weights[i].toFixed(2) + '%' })))));
}

async function createPropelTemplates() {
  const p = state.propel;
  const source = sourceById(eng().id);
  const ids = [...p.selected].filter((id) => !propelExistingId(p.list.find((q) => q.id === id)?.name));
  if (!ids.length) return;
  p.creating = true;
  p.error = null;
  renderPropel(source);
  if (!(await loadPropelDetails(ids))) {
    p.creating = false;
    renderPropel(source);
    return;
  }
  let created = 0;
  const load = startLoad('propel-create-templates', { title: 'Creating assessment templates', total: ids.length });
  for (const [ti, id] of ids.entries()) {
    const detail = p.details[id];
    load.progress(ti, 'Creating "' + detail.name + '" · ' + (ti + 1) + ' of ' + ids.length);
    p.results[id] = { status: 'creating' };
    renderPropel(source);
    const response = await send({ type: 'CREATE_PROPEL_TEMPLATE', questionnaire: detail, source: eng().id });
    if (response.ok) {
      p.results[id] = { status: 'created', templateId: response.data.templateId, omissions: response.data.omissions || [] };
      const om = response.data.omissions || [];
      const fw = om.filter((o) => o.kind === 'firewall');
      const tr = om.filter((o) => o.kind === 'truncated');
      setItemIssues(engArea('questionnaires'), detail.name, [
        ...fw.map((o) => ({ severity: 'info', detail: 'Script line left out (API firewall) in "' + (o.question || o.category) + '"' })),
        ...tr.map((o) => ({ severity: 'info', detail: 'Instructions shortened to 2,500 characters in "' + o.question + '"' })),
      ]);
      p.existing.set(detail.name.trim().toLowerCase(), response.data.templateId);
      p.selected.delete(id);
      created++;
      await recordEvent('Created assessment template', detail.name + ' (from ' + eng().name + ')');
    } else {
      p.results[id] = { status: 'failed', error: response.error || 'Unknown error' };
      setItemIssues(engArea('questionnaires'), detail.name, [{ severity: 'error', detail: 'Not created: ' + (response.error || 'Unknown error') }]);
    }
    await saveIssues();
    renderPropel(source);
  }
  p.creating = false;
  if (created === ids.length) load.finish(created + ' template' + (created === 1 ? '' : 's') + ' created'); else load.warn(created + ' of ' + ids.length + ' created · open the list to see what needs attention');
  renderPropel(source);
  showToast(created + ' of ' + ids.length + ' template' + (ids.length === 1 ? '' : 's') + ' created in ScalePad CS.');
}

// ---------- tooltips ----------

const tooltip = $('tooltip');
let tipTimer = null;
function showTip(target) {
  const text = target.getAttribute('data-tip');
  if (!text) return;
  clearTimeout(tipTimer);
  tipTimer = setTimeout(() => {
    tooltip.textContent = text;
    tooltip.hidden = false;
    const rect = target.getBoundingClientRect();
    const tipRect = tooltip.getBoundingClientRect();
    const inRail = !!target.closest('.rail');
    let left = inRail ? rect.left - tipRect.width - 10 : rect.left + rect.width / 2 - tipRect.width / 2;
    let top = inRail ? rect.top + rect.height / 2 - tipRect.height / 2 : rect.bottom + 8;
    left = Math.max(8, Math.min(left, window.innerWidth - tipRect.width - 8));
    tooltip.style.left = left + 'px';
    tooltip.style.top = top + 'px';
  }, 250);
}
function hideTip() {
  clearTimeout(tipTimer);
  tooltip.hidden = true;
}
document.addEventListener('mouseover', (e) => { const t = e.target.closest('[data-tip]'); if (t) showTip(t); });
document.addEventListener('mouseout', (e) => { if (e.target.closest('[data-tip]')) hideTip(); });
document.addEventListener('focusin', (e) => { const t = e.target.closest('[data-tip]'); if (t && t.matches(':focus-visible')) showTip(t); });
document.addEventListener('focusout', hideTip);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hideTip(); });

// ---------- updates ----------
// The background asks the Chrome Web Store for a newer version; when one is downloaded the header shows
// an Update button that restarts the extension on it. Never while a migration or clean up is running.

const updateUi = { version: null, ready: false, lastCheck: null, checking: false, lastAsked: 0 };
function anyJobRunning() {
  for (const job of shell.jobs.values()) { try { if (job.read().running) return true; } catch { /* a closed screen */ } }
  return false;
}
function renderUpdateButton() {
  const btn = $('updateBtn');
  if (!btn) return;
  btn.hidden = !updateUi.version;
  if (!updateUi.version) return;
  const tip = updateUi.ready ? 'Version ' + updateUi.version + ' is ready. Restart to update' : 'Version ' + updateUi.version + ' is downloading';
  btn.setAttribute('aria-label', 'Update available: version ' + updateUi.version + (updateUi.ready ? '. Restart to update.' : ', downloading.'));
  btn.dataset.tip = tip;
  btn.classList.toggle('is-ready', updateUi.ready);
}
function setUpdateStatus(res) {
  if (!res?.ok) return;
  updateUi.version = res.data?.version || null;
  updateUi.ready = !!res.data?.ready;
  updateUi.lastCheck = res.data?.lastCheck || null;
  renderUpdateButton();
  if (state.view === 'settings') renderUpdatesCard();
}
async function checkUpdates() {
  updateUi.lastAsked = Date.now();
  updateUi.checking = true;
  if (state.view === 'settings') renderUpdatesCard();
  setUpdateStatus(await send({ type: 'GET_UPDATE_STATUS' }));
  const res = await send({ type: 'CHECK_FOR_UPDATE' });
  updateUi.checking = false;
  setUpdateStatus(res);
  if (state.view === 'settings') renderUpdatesCard();
}
const UPDATE_RESULT_TEXT = {
  update_available: (c) => 'Version ' + c.latest + ' is available.',
  up_to_date: () => 'You have the latest version.',
  not_store: () => 'Loaded from a folder, so the Chrome Web Store does not update this copy.',
  unknown: (c) => c.detail || 'The store did not report a version.',
  error: (c) => 'Could not check: ' + (c.detail || 'unknown error') + '.',
};
/** Settings → Updates: what the last check found, and a way to check now. */
function updatesCard() {
  const c = updateUi.lastCheck;
  const version = chrome.runtime.getManifest().version;
  const line = updateUi.checking ? 'Checking the Chrome Web Store…'
    : c ? (UPDATE_RESULT_TEXT[c.result] || UPDATE_RESULT_TEXT.unknown)(c) + ' Last checked ' + formatTime(c.at) + '.'
      : 'Not checked yet.';
  const tone = c?.result === 'update_available' ? 'is-warn' : c?.result === 'error' ? 'is-bad' : '';
  return h('section', { id: 'updatesCard', class: 'card', 'aria-labelledby': 'updatesTitle' },
    h('h2', { id: 'updatesTitle', class: 'card-title', text: 'Updates' }),
    h('p', { class: 'muted', text: 'Installed version ' + version + '. Checked when the panel opens and every 30 minutes.' }),
    h('p', { class: 'update-line ' + tone, 'aria-live': 'polite', text: line }),
    h('div', { class: 'btn-row' },
      h('button', { class: 'btn btn-secondary', type: 'button', disabled: updateUi.checking, onclick: checkUpdates }, icon('refresh'), 'Check now'),
      updateUi.version ? h('button', { class: 'btn btn-primary', type: 'button', onclick: applyUpdate }, updateUi.ready ? 'Restart to update' : 'Downloading…') : ''));
}
function renderUpdatesCard() {
  const old = document.getElementById('updatesCard');
  if (old) old.replaceWith(updatesCard());
}
async function applyUpdate() {
  if (!updateUi.ready) { showToast('Version ' + updateUi.version + ' is still downloading. Try again in a minute.'); checkUpdates(); return; }
  if (anyJobRunning()) { showToast('Finish or pause the current run first, then update.'); return; }
  const res = await send({ type: 'APPLY_UPDATE' });
  if (!res.ok) showToast(res.error || 'The update could not start.');
  else showToast('Restarting on version ' + updateUi.version + '…');
}
try { chrome.runtime.connect({ name: 'side-panel' }); } catch { /* preview */ }
chrome.storage.onChanged?.addListener((changes, area) => {
  if (area === 'local' && changes.pendingUpdate) send({ type: 'GET_UPDATE_STATUS' }).then(setUpdateStatus);
});
setInterval(checkUpdates, 30 * 60 * 1000);
// Coming back to the panel checks again, at most every 5 minutes.
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && Date.now() - updateUi.lastAsked > 5 * 60 * 1000) checkUpdates(); });

// ---------- wiring ----------

for (const button of document.querySelectorAll('[data-go]')) {
  button.addEventListener('click', () => setView(button.dataset.go));
}
$('homeLogoBtn').addEventListener('click', () => setView('home'));
$('appsBtn').addEventListener('click', () => appsOpen('all'));
$('updateBtn').addEventListener('click', applyUpdate);
// The count opens Migration issues directly, rather than the Apps list it sits next to.
$('issuesBadge').addEventListener('click', () => { state.issuesFilter = 'all'; setView('issues'); });
$('helpBtn').addEventListener('click', () => openHelp(helpTopic()));
$('settingsBtn').addEventListener('click', () => openSettings());
$('refreshContextBtn').addEventListener('click', () => refreshContext());

chrome.runtime.onMessage.addListener((message) => {
  if (!message) return;
  if (message.type === 'JOB_PROGRESS' && message.jobId) {
    shell.progress[message.jobId] = { text: message.text || '', done: message.done || 0, total: message.total || 1 };
    renderJobStrip();
  }
  if (message.type === 'TENANT_PROGRESS' && state.tenant?.run?.running) {
    state.tenant.run.subphase = message.phase;
    if (state.tenant.screen === 'results') rerenderTenant();
  }
  if (message.type === 'SIDE_PANEL_CONTEXT_UPDATED' && message.tabId === state.tab?.id) {
    state.data = message.data;
    renderContextBar();
    if (state.view === 'home') renderHome();
  }
  if (message.type === 'SIDE_PANEL_ACTIVE_TAB_CHANGED') {
    loadState().then(() => refreshContext({ silent: true })).then(() => { if (state.view === 'source') renderSource(); });
  }
  if (message.type === 'SIDE_PANEL_NAVIGATION' && message.tabId === state.tab?.id) {
    refreshContext({ silent: true }).then(() => { if (state.view === 'source') renderSource(); });
  }
});

(async function init() {
  checkUpdates();
  await window.ScalePadDiagnostics.restore();
  await loadIssues();
  await loadPrefs();
  renderFooter();
  renderRail();
  setView('home');
  await loadState();
  const configResponse = await send({ type: 'GET_CONFIG' });
  state.config = configResponse.data || {};
  await loadAccess();
  renderHome();
  // First run: offer to personalize. Skipping shows everything, and the question isn't asked again.
  if (!state.prefs?.experience) openPersonalize();
  verifyConnection(false);
  await refreshContext({ silent: true });
})();
