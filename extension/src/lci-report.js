// Lifecycle Insights → ScalePad CS comparison report (read-only). The engine and the page readers
// live in lci.js; this file is the panel: connect, pick clients, run (pausable), read the report,
// export. Loaded before sidepanel.js and uses its helpers (h, icon, send, …) at call time.

const LCIR_STORE_KEY = 'lciReport';
const LCIR = () => window.LciReconcile;

function lcirState() {
  if (!state.lcir) {
    state.lcir = {
      setup: null, loading: false, error: null, search: '', selected: new Set(), types: new Set(LCIR().TYPES.map((t) => t.id)),
      tabs: { lci: null, lm: null }, run: null, report: null, openClient: null, view: 'attention', loadedSaved: false,
      clientFilter: 'all', limit: 40,
    };
  }
  return state.lcir;
}

function rerenderLcir() {
  if (state.view !== 'source' || state.sourceId !== 'lifecycleinsights') return;
  const main = $('main');
  const top = main.scrollTop;
  renderSource();
  main.scrollTop = top;
}

// ---------- tabs and readers ----------

async function lcirFindTabs() {
  const s = lcirState();
  const [lci, lm] = await Promise.all([
    chrome.tabs.query({ url: 'https://app.lifecycleinsights.io/*' }).catch(() => []),
    chrome.tabs.query({ url: 'https://lm.scalepad.com/*' }).catch(() => []),
  ]);
  // Prefer the tab the user is looking at, then the most recently used: an old, discarded or
  // error-page tab on the same site can't be read, and the first match is often one of those.
  const rank = (t) => (t.active ? 2e13 : 0) + (t.lastAccessed || 0) - (t.discarded ? 1e13 : 0);
  const order = (list) => list.slice().sort((a, b) => rank(b) - rank(a));
  s.tabList = { lci: order(lci), lm: order(lm) };
  s.tabs = { lci: s.tabList.lci[0] || null, lm: s.tabList.lm[0] || null };
  return s.tabs;
}

async function lcirExec(tabId, func, args) {
  try {
    const [result] = await chrome.scripting.executeScript({ target: { tabId }, func, args: [args], world: 'MAIN' });
    return result?.result || { ok: false, error: 'The page did not return any data.' };
  } catch (error) {
    const raw = error.message || String(error);
    // Show the browser's own reason too: Edge and Chrome refuse for several different causes.
    return /Cannot access|permission|host/i.test(raw)
      ? { ok: false, access: true, error: 'The browser would not let the utility read this tab (' + raw + '). Click Allow page access again, then Load clients. If it still fails, set this extension’s Site access to “On all sites” (or add app.lifecycleinsights.io) in the browser’s extension settings.' }
      : { ok: false, error: raw };
  }
}

async function lcirReloadAndWait(tabId, ready) {
  await chrome.tabs.reload(tabId);
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 500));
    const t = await chrome.tabs.get(tabId).catch(() => null);
    if (t?.status === 'complete') break;
  }
  for (let i = 0; i < 20; i++) { // give the app time to sign in again and make its first call
    if (!ready || (await ready())) return;
    await new Promise((r) => setTimeout(r, 750));
  }
}

async function lcirReadLci(args) {
  const s = lcirState();
  await lcirFindTabs(); // the tab may have been closed, reopened or discarded since the last read
  if (!s.tabs.lci) return { ok: false, error: 'Open Lifecycle Insights in a tab and sign in, then try again.' };
  let first = await lcirExec(s.tabs.lci.id, LCIR().lciPageRead, args);
  // A tab that can't be scripted: try the other Lifecycle Insights tabs before giving up.
  for (const t of (s.tabList?.lci || []).slice(1)) {
    if (!first.access) break;
    const next = await lcirExec(t.id, LCIR().lciPageRead, args);
    if (!next.access) { s.tabs.lci = t; first = next; }
  }
  if (first.ok || !first.auth) return first;
  await lcirReloadAndWait(s.tabs.lci.id);
  return lcirExec(s.tabs.lci.id, LCIR().lciPageRead, args);
}

/** ScalePad CS: the API key in Settings when there is one, otherwise the signed-in lm.scalepad.com tab. */
async function lcirReadSp(reqs) {
  if (!reqs.length) return { ok: true, data: {}, errors: {} };
  if (isConnected()) {
    const res = await send({ type: 'LCIR_SP_READ', reqs });
    return res.ok ? res.data : { ok: false, error: res.error };
  }
  const s = lcirState();
  if (!s.tabs.lm) await lcirFindTabs();
  if (!s.tabs.lm) return { ok: false, error: 'Open ScalePad CS (lm.scalepad.com) in a tab and sign in, or add an API key in Settings.' };
  const first = await lcirExec(s.tabs.lm.id, LCIR().spPageRead, { reqs });
  if (first.ok || !first.auth) return first;
  const tabId = s.tabs.lm.id;
  await lcirReloadAndWait(tabId, async () => {
    const [r] = await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', func: () => !!window.__spcsLmAuth }).catch(() => [null]);
    return !!r?.result;
  });
  return lcirExec(tabId, LCIR().spPageRead, { reqs });
}

// ---------- setup ----------

/**
 * Backup client list, for accounts that never linked their clients in LCI's own Migrate Data to
 * Lifecycle Manager tool: read every client in the LCI tenant and pair it with the ScalePad CS
 * client of the same name. The pairs are a starting point the user can correct, not a mapping of
 * record; the destination comes from the API key, so it is the account being migrated into even
 * when LCI itself is linked to a different one.
 */
async function lcirLoadByName() {
  if (!isConnected()) return { ok: false, error: 'Add a ScalePad CS API key in Settings to match clients by name.' };
  const [lci, sp] = await Promise.all([
    lcirReadLci({ mode: 'allClients' }),
    send({ type: 'LIST_LMX_CLIENTS' }),
  ]);
  if (!lci.ok) return lci;
  if (!sp.ok) return { ok: false, error: sp.error || 'Could not read the ScalePad CS clients.' };
  const dest = (sp.data || []).map((x) => ({ id: x.id, name: x.label || x.name || x.id }));
  // Inactive clients are left out: LCI tenants carry far more of them than live ones (PSA-synced
  // shells, mostly), and migrating them is never the intent.
  const all = lci.clients || [];
  const live = all.filter((c) => c.active);
  const { mappings, unmatched, ambiguous } = LCIR().pairClientsByName(live, dest);
  return { ok: true, tenantId: lci.tenantId, mappings, unmatched, ambiguous, destCount: dest.length, lciCount: live.length, inactive: all.length - live.length, truncated: lci.truncated || 0 };
}

async function lcirLoadSetup() {
  const s = lcirState();
  s.loading = true;
  s.error = null;
  rerenderLcir();
  await lcirFindTabs();
  const load = startLoad('lci-load', { title: 'Loading Lifecycle Insights clients', total: 2 });
  load.progress(0, 'Reading Lifecycle Insights and ScalePad CS…');
  let loaded = 0;
  const tick = (label) => (r) => { load.progress(++loaded, label); return r; };
  const [lci, sp] = await Promise.all([lcirReadLci({ mode: 'setup' }).then(tick('Lifecycle Insights read')), lcirReadSp(LCIR().spAccountReqs()).then(tick('ScalePad CS read'))]);
  s.loading = false;
  s.accessError = !lci.ok && !!lci.access;
  const diag = (eventType, severity, message, metadata) => window.ScalePadDiagnostics?.record({ eventType, severity, stepName: 'Load Lifecycle Insights clients', message, metadata: { lciTabFound: !!s.tabs.lci, scalePadReadVia: isConnected() ? 'api_key' : 'lm_tab', ...metadata } });
  if (!lci.ok) {
    s.error = lci.error;
    s.lastLoadError = { source: 'Lifecycle Insights', message: lci.error, accessBlocked: !!lci.access, sessionExpired: !!lci.auth, at: new Date().toISOString() };
    load.fail('Lifecycle Insights client list failed · ' + lci.error);
    diag('load_clients_failed', 'error', 'Lifecycle Insights client list failed: ' + lci.error, { failedSide: 'lifecycle_insights', accessBlocked: !!lci.access, sessionExpired: !!lci.auth });
  } else if (!sp.ok) {
    s.error = sp.error;
    s.lastLoadError = { source: 'ScalePad CS', message: sp.error, sessionExpired: !!sp.auth, at: new Date().toISOString() };
    load.fail('ScalePad CS read failed · ' + sp.error);
    diag('load_clients_failed', 'error', 'ScalePad CS read failed: ' + sp.error, { failedSide: 'scalepad_cs', sessionExpired: !!sp.auth });
  } else {
    s.lastLoadError = null;
    let setup = lci;
    let count = (lci.mappings || []).length;
    // Nothing linked in LCI: fall back to the whole tenant, paired on name.
    if (!count) {
      const byName = await lcirLoadByName();
      if (byName.ok && !byName.mappings.length) byName.error = 'Lifecycle Insights has no active clients to match.';
      if (byName.ok && byName.mappings.length) {
        setup = { ...lci, mappings: byName.mappings, byName: true, unmatched: byName.unmatched, ambiguous: byName.ambiguous, destCount: byName.destCount, lciCount: byName.lciCount, inactive: byName.inactive, truncated: byName.truncated };
        count = byName.mappings.length;
        const paired = byName.mappings.length - byName.unmatched.length;
        load.finish(count + ' clients read from Lifecycle Insights · ' + paired + ' matched by name');
        diag('load_clients_by_name', 'warning', 'Lifecycle Insights has no connected clients, so the backup list was used: ' + count + ' clients read from the tenant and ' + paired + ' paired with a ScalePad CS client of the same name.',
          { mappedClients: 0, byNameClients: count, byNamePaired: paired, byNameUnmatched: byName.unmatched.length, byNameAmbiguous: (byName.ambiguous || []).length, byNameInactiveSkipped: byName.inactive, byNameTruncatedPages: byName.truncated, destClients: byName.destCount, historyRuns: (lci.history || []).length, tenantId: lci.tenantId || null });
      } else {
        load.warn('No clients are linked in Lifecycle Insights yet');
        setup = { ...lci, byNameError: byName.error };
        diag('load_clients_empty', 'warning', 'Lifecycle Insights returned 0 connected clients and the backup name match could not run: ' + byName.error,
          { mappedClients: 0, byNameError: byName.error, historyRuns: (lci.history || []).length, tenantId: lci.tenantId || null });
      }
    } else {
      load.finish(count + ' clients loaded');
      diag('load_clients_ok', 'info', count + ' mapped clients loaded.', { mappedClients: count, historyRuns: (lci.history || []).length, tenantId: lci.tenantId || null });
    }
    s.setup = { ...setup, sp: { ...sp.data, errors: sp.errors } };
    // Only clients with a destination are ticked; the rest wait for a pick.
    const known = new Set(s.setup.mappings.map((m) => String(m.lci_tenant_company_id)));
    const pairable = new Set(s.setup.mappings.filter((m) => m.lm_client_id).map((m) => String(m.lci_tenant_company_id)));
    s.selected = new Set([...s.selected].filter((id) => known.has(id)));
    if (!s.selected.size) s.selected = new Set(pairable);
    await recordEvent('Loaded Lifecycle Insights clients', count + (s.setup.byName ? ' clients matched by name' : ' mapped clients'));
  }
  rerenderLcir();
}

async function lcirLoadSaved() {
  const s = lcirState();
  s.loadedSaved = true;
  try {
    const stored = (await chrome.storage.local.get(LCIR_STORE_KEY))[LCIR_STORE_KEY];
    if (stored?.clients && !s.report) { s.report = stored; rerenderLcir(); }
  } catch (_e) { /* nothing saved */ }
}

async function lcirSaveReport() {
  try { await chrome.storage.local.set({ [LCIR_STORE_KEY]: lcirState().report }); } catch (_e) { /* too large to keep; it stays in memory */ }
}

// ---------- run ----------

async function lcirStart() {
  const s = lcirState();
  const L = LCIR();
  const types = L.TYPES.map((t) => t.id).filter((t) => s.types.has(t));
  const items = s.setup.mappings.filter((m) => s.selected.has(String(m.lci_tenant_company_id)) && m.lm_client_id)
    .sort((a, b) => String(a.lci_display_name).localeCompare(String(b.lci_display_name)));
  if (!items.length || !types.length) return;
  if (!startJob('lci-compare', {
    title: 'Lifecycle Insights comparison',
    read: () => ({ running: !!s.run?.running, done: s.run?.done || 0, total: s.run?.total || 0,
      status: s.run?.running ? (s.run.paused ? 'Paused · ' : '') + 'Client ' + Math.min(s.run.done + 1, s.run.total) + ' of ' + s.run.total + (s.run.current ? ' · ' + s.run.current : '')
        : 'Finished · ' + (s.run?.done || 0) + ' clients compared' }),
    openDetails: () => { s.mode = 'compare'; openSource('lifecycleinsights'); },
    isOpen: () => state.view === 'source' && state.sourceId === 'lifecycleinsights' && s.mode === 'compare',
  })) return;
  const ctx = L.buildContext(s.setup);
  s.report = {
    startedAt: new Date().toISOString(), finishedAt: null, tenantId: s.setup.tenantId, types,
    reader: isConnected() ? 'api' : 'tab', history: s.setup.history, account: null, clients: [],
  };
  s.openClient = null;
  s.run = { running: true, paused: false, stopped: false, done: 0, total: items.length, current: '' };
  rerenderLcir();
  await recordEvent('Started LCI comparison', items.length + ' clients');

  let next = 0;
  const worker = async () => {
    while (next < items.length && !s.run.stopped) {
      while (s.run.paused && !s.run.stopped) await new Promise((r) => setTimeout(r, 400));
      if (s.run.stopped) break;
      const m = items[next++];
      s.run.current = m.lci_display_name;
      rerenderLcir();
      s.report.clients.push(await lcirCompareOne(m, types, ctx));
      s.run.done++;
      rerenderLcir();
    }
  };
  await Promise.all([worker(), worker()]); // two clients at a time keeps both apps comfortable
  // Templates are account-wide; item counts come from the assessments seen above.
  s.report.account = L.compareAccount({ lci: { assessmentTemplates: s.setup.assessmentTemplates, initiativeTemplates: s.setup.recTemplates }, sp: s.setup.sp }, ctx);
  s.report.clients.sort((a, b) => String(a.lciName).localeCompare(String(b.lciName)));
  s.report.finishedAt = new Date().toISOString();
  s.report.partial = s.report.clients.length < items.length;
  s.run.running = false;
  await lcirSaveReport();
  rerenderLcir();
  showToast(s.report.partial ? 'Stopped. The report covers the ' + s.report.clients.length + ' clients compared so far.' : 'Comparison finished.');
}

async function lcirCompareOne(m, types, ctx) {
  const L = LCIR();
  const base = { lciId: String(m.lci_tenant_company_id), lciName: m.lci_display_name, spId: m.lm_client_id, spName: m.lm_display_name };
  const [lci, sp] = await Promise.all([
    lcirReadLci({ mode: 'client', companyId: m.lci_tenant_company_id, types }),
    lcirReadSp(L.spClientReqs(m.lm_client_id, types)),
  ]);
  if (!lci.ok) return { ...base, error: 'Lifecycle Insights: ' + lci.error };
  if (!sp.ok) return { ...base, error: 'ScalePad CS: ' + sp.error };
  // Phase two: count notes on the ScalePad CS meetings that pair with an LCI review that has notes.
  if (types.includes('meetings') && Array.isArray(sp.data.meetings)) {
    const ids = L.meetingsNeedingNotes(lci.meetings, sp.data.meetings);
    if (ids.length) {
      const notes = await lcirReadSp(L.spNotesReqs(ids));
      for (const meeting of sp.data.meetings) {
        const list = notes.ok ? notes.data['notes:' + meeting.id] : undefined;
        if (Array.isArray(list)) meeting.note_count = list.length;
      }
    }
  }
  return { ...base, types: L.compareClient(lci, sp, types, ctx) };
}

// ---------- summaries ----------

function lcirTotals(report) {
  const L = LCIR();
  const byType = {};
  const all = { matched: 0, differs: 0, missing: 0, extra: 0 };
  for (const t of [...L.TYPES, ...L.ACCOUNT_TYPES]) byType[t.id] = { matched: 0, differs: 0, missing: 0, extra: 0, lci: 0, sp: 0, errors: 0 };
  const add = (id, res) => {
    const b = byType[id];
    if (!b) return;
    if (res.error) { b.errors++; return; }
    for (const k of L.CLASSES) { b[k] += res.counts[k]; all[k] += res.counts[k]; }
    b.lci += res.lciCount || 0;
    b.sp += res.spCount || 0;
  };
  for (const c of report.clients || []) for (const [id, res] of Object.entries(c.types || {})) add(id, res);
  for (const [id, res] of Object.entries(report.account || {})) add(id, res);
  return { byType, all };
}

function lcirClientCounts(c) {
  const t = { matched: 0, differs: 0, missing: 0, extra: 0, errors: c.error ? 1 : 0 };
  for (const res of Object.values(c.types || {})) {
    if (res.error) { t.errors++; continue; }
    for (const k of LCIR().CLASSES) t[k] += res.counts[k];
  }
  return t;
}

function lcirHistoryChip(typeDef) {
  const by = LCIR().historyByType(lcirState().report?.history || lcirState().setup?.history);
  const runs = (typeDef.history || []).map((k) => by[k]).filter(Boolean);
  if (!runs.length) return h('span', { class: 'chip chip-neutral', text: 'Not run in LCI' });
  const latest = runs.map((r) => r.latest).sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))[0];
  const st = String(latest.status || '').toLowerCase();
  const cls = st === 'completed' ? 'chip-success' : st === 'failed' ? 'chip-danger' : 'chip-info';
  const counts = runs.reduce((t, r) => { for (const [k, v] of Object.entries(r.counts)) t[k] = (t[k] || 0) + v; return t; }, {});
  const tip = Object.entries(counts).map(([k, v]) => v + ' ' + k).join(', ');
  return h('span', { class: 'chip ' + cls, title: 'LCI migration runs: ' + tip, text: (latest.status || 'unknown') + ' ' + String(latest.created_at || '').slice(0, 10) });
}

// ---------- render ----------

function renderLciReport(source) {
  const s = lcirState();
  if (!s.loadedSaved) queueMicrotask(lcirLoadSaved);
  if (!s.tabs.lci && !s.tabs.lm && !s._probed) { s._probed = true; queueMicrotask(async () => { await lcirFindTabs(); rerenderLcir(); }); }
  const granted = !!state.access[source.id];
  const body = [];

  // Choosing a destination takes over the panel: at this width a list of clients, each with its own
  // dropdown of every destination, is unusable.
  const screen = s.mig?.screen;
  if (screen) {
    const titles = { settings: 'Migration settings', rectemplates: 'Recommendation templates' };
    const body = screen === 'settings' ? renderLcimSettings()
      : screen === 'rectemplates' ? renderLcimRecTemplatesScreen()
      : renderLcimDestPick(screen.slice(5));
    $('sourceDetail').replaceChildren(
      h('button', { class: 'back-link', type: 'button', onclick: lcimCloseDest }, icon('back'), screen.startsWith('dest:') ? 'Clients' : 'Migrate'),
      h('h1', { class: 'screen-title', text: titles[screen] || 'Destination' }),
      ...body);
    return;
  }

  const mode = s.mode || 'migrate';
  const migrate = mode === 'migrate';
  const busy = !!s.run?.running || !!s.mig?.run?.running;
  const modeBtn = (id, label) => h('button', { class: 'seg-btn' + (mode === id ? ' is-active' : ''), type: 'button', role: 'tab', 'aria-selected': String(mode === id),
    disabled: busy && mode !== id, onclick: () => { s.mode = id; rerenderLcir(); } }, label);
  body.push(h('div', { class: 'seg', role: 'tablist', 'aria-label': 'Lifecycle Insights mode' }, modeBtn('migrate', 'Migrate'), modeBtn('compare', 'Compare')));
  body.push(migrate
    ? h('div', { class: 'callout callout-info', style: 'margin:0 0 12px' }, icon('swap'),
      h('div', {}, h('strong', { text: 'Migration. ' }), 'Reads Lifecycle Insights and creates the records in ScalePad CS with your API key. Nothing is written to Lifecycle Insights.'))
    : h('div', { class: 'callout callout-info', style: 'margin:0 0 12px' }, icon('eye'),
      h('div', {}, h('strong', { text: 'Report only. ' }), 'Nothing is written to Lifecycle Insights or ScalePad CS. Switch to Migrate to copy the data across.')));

  // Connect: a Connections heading over a nav-list, like every other app's screen.
  const spLine = isConnected()
    ? lcirStatusLine(true, 'ScalePad CS', 'Using the API key in Settings')
    : lcirStatusLine(!!s.tabs.lm, 'ScalePad CS', s.tabs.lm ? 'Using your lm.scalepad.com tab' : 'Sign in to lm.scalepad.com, or add a key',
      s.tabs.lm ? null : h('button', { class: 'btn btn-secondary btn-sm', type: 'button', onclick: () => lcirOpen('https://lm.scalepad.com/clients') }, icon('external'), 'Open'));
  body.push(h('div', { class: 'list-head' }, h('h2', { text: 'Connections' }),
    h('button', { class: 'link-btn', type: 'button', onclick: async () => { await lcirFindTabs(); rerenderLcir(); } }, 'Check tabs again')));
  body.push(h('div', { class: 'nav-list' },
    lcirStatusLine(!!s.tabs.lci, 'Lifecycle Insights', s.tabs.lci ? 'Signed-in tab found' : 'Open it and sign in',
      s.tabs.lci ? null : h('button', { class: 'btn btn-secondary btn-sm', type: 'button', onclick: () => lcirOpen(source.startUrl) }, icon('external'), 'Open')),
    spLine));
  if (!granted) {
    body.push(h('p', { class: 'field-help', style: 'margin:8px 2px 0', text: 'Chrome will ask before the utility can read app.lifecycleinsights.io and lm.scalepad.com.' }));
    body.push(h('button', { class: 'btn btn-primary btn-block', type: 'button', style: 'margin-top:10px', onclick: () => requestAccess(source) }, icon('lock'), 'Allow Page Access'));
  }
  body.push(h('div', { class: 'picker-actions', style: 'margin:10px 0 16px' },
    h('button', { class: 'btn ' + (s.setup ? 'btn-secondary' : 'btn-primary') + ' btn-sm', type: 'button', disabled: !granted || s.loading || s.run?.running, onclick: lcirLoadSetup },
      icon('refresh'), s.loading ? 'Loading…' : s.setup ? 'Reload clients' : 'Load clients')));
  if (s.error) body.push(h('div', { class: 'callout callout-warn' }, icon('alert'), h('div', { text: s.error })));
  if (s.error && s.accessError) {
    body.push(h('button', { class: 'btn btn-primary btn-sm', type: 'button', style: 'margin-top:8px', onclick: async () => {
      // Ask again even when the browser reports the permission as held: re-granting fixes a withheld site access.
      const ok = await new Promise((r) => chrome.permissions.request({ origins: source.origins }, (g) => r(!chrome.runtime.lastError && !!g)));
      if (ok) { state.access[source.id] = true; s.error = null; s.accessError = false; await lcirLoadSetup(); }
      else showToast('Page access was not granted.');
    } }, icon('lock'), 'Allow page access again'));
  }

  // A finished report leads; the setup below it folds away so the results aren't pushed off screen.
  if (migrate) body.push(...renderLcimPanel());
  if (!migrate && s.run?.running) body.push(renderLcirProgress());
  if (migrate) { /* migration panel only */ } else if (s.report && s.openClient) body.push(renderLcirClient());
  else {
    if (s.report) body.push(renderLcirReportBody());
    if (s.setup) {
      const setup = [renderLcirHistory(), renderLcirPicker()];
      if (s.report && !s.run?.running) {
        const fold = h('details', { class: 'lcir-fold' },
          h('summary', {}, h('strong', { text: 'Run another comparison' }), h('small', { text: s.selected.size + ' of ' + s.setup.mappings.length + ' clients selected · LCI migration runs' })),
          ...setup);
        fold.open = !!s.foldOpen;
        fold.addEventListener('toggle', () => { s.foldOpen = fold.open; });
        body.push(fold);
      } else body.push(...setup);
    }
  }

  mountLcirBar();
  $('sourceDetail').replaceChildren(...detailHeader(source), ...body);
}

/** One connection, as a nav row: the shared vocabulary, so this reads like every other app. */
function lcirStatusLine(ok, title, text, action) {
  return h('div', { class: 'nav-row no-icon is-static' },
    h('span', { class: 'nav-text' }, h('strong', { text: title }), h('small', { class: ok ? null : 'is-warn', text })),
    action || h('span', { class: 'chip ' + (ok ? 'chip-success' : 'chip-neutral'), text: ok ? 'Ready' : 'Not ready' }),
    '');
}

async function lcirOpen(url) {
  await chrome.tabs.create({ url, active: true });
  setTimeout(async () => { await lcirFindTabs(); rerenderLcir(); }, 1500);
}

function renderLcirHistory() {
  const s = lcirState();
  const L = LCIR();
  const by = L.historyByType(s.setup.history);
  const rows = [...L.TYPES, ...L.ACCOUNT_TYPES].map((t) => h('div', { class: 'lcir-hrow' },
    h('span', { text: t.lci }),
    lcirHistoryChip(t)));
  const total = s.setup.history.length;
  return h('div', {},
    h('div', { class: 'list-head' }, h('h2', { text: 'LCI’s own migration runs' }),
      h('span', { text: total ? total + ' run' + (total === 1 ? '' : 's') : 'none' })),
    h('div', { class: 'lcir-history' }, ...rows),
    h('p', { class: 'field-help', text: total ? total + ' run' + (total === 1 ? '' : 's') + ' of “Migrate Data to Lifecycle Manager”. Latest run per data type; hover for every run.' : 'Lifecycle Insights has no migration runs on record.' }),
    Object.keys(by).some((k) => ![...L.TYPES, ...L.ACCOUNT_TYPES].some((t) => t.history.includes(k)))
      ? h('p', { class: 'muted small', text: 'Other runs: ' + Object.keys(by).filter((k) => ![...L.TYPES, ...L.ACCOUNT_TYPES].some((t) => t.history.includes(k))).join(', ') }) : '');
}

/**
 * Where the client list came from, and what to do about it. Both tabs show this: Migrate is the tab
 * the panel opens on, so the empty case has to explain itself there too.
 */
function renderLcirClientSource() {
  const AR = '\u203a', RQ = '\u2019';
  const s = lcirState();
  const setup = s.setup;
  if (!setup) return '';
  if (setup.byName) {
    const paired = setup.mappings.filter((m) => m.lm_client_id).length;
    const waiting = setup.mappings.length - paired;
    return h('div', { class: 'callout callout-info', style: 'margin-bottom:12px' }, icon('alert'),
      h('div', {},
        h('strong', { text: 'Matched by name. ' }),
        'No clients are connected in Lifecycle Insights, so all ' + setup.mappings.length + ' clients in the Lifecycle Insights account were read instead and paired with the ScalePad CS client of the same name. ' + paired + ' matched' + (waiting ? ', ' + waiting + ' still need a client picked' : '') + '.',
        h('p', { class: 'small', style: 'margin:6px 0 0', text: 'Check the pairs before migrating. For a mapping Lifecycle Insights keeps itself, open Migrate Data to Lifecycle Manager in Lifecycle Insights, connect the clients there and click Reload clients.' }),
        (setup.ambiguous || []).length ? h('p', { class: 'small', style: 'margin:6px 0 0', text: (setup.ambiguous || []).length + ' name(s) match more than one ScalePad CS client and were left unpaired.' }) : '',
        setup.inactive ? h('p', { class: 'small', style: 'margin:6px 0 0', text: setup.inactive + ' inactive client(s) in Lifecycle Insights were left out.' }) : '',
        setup.truncated ? h('p', { class: 'small', style: 'margin:6px 0 0', text: 'Lifecycle Insights split its client list over ' + setup.truncated + ' pages and only the first was read, so some clients are missing. Report this with Help ' + AR + ' Report a problem.' }) : ''));
  }
  if (!setup.mappings.length) {
    return h('div', { class: 'callout callout-warn', style: 'margin-bottom:12px' }, icon('alert'),
      h('div', {}, h('strong', { text: 'No clients are linked in Lifecycle Insights' }),
        h('p', { class: 'small', text: 'This list comes from Lifecycle Insights' + RQ + ' own client mapping, not from your API key. In Lifecycle Insights, open Migrate Data to Lifecycle Manager and connect each client to its ScalePad CS client, then click Reload clients.' }),
        setup.byNameError
          ? h('p', { class: 'small', text: 'The backup, matching clients by name, could not run: ' + setup.byNameError })
          : h('p', { class: 'small', text: 'If you have already done that, use Help ' + AR + ' Report a problem and send the file to support.' })));
  }
  return '';
}

function renderLcirPicker() {
  const s = lcirState();
  const L = LCIR();
  const running = !!s.run?.running;
  const norm = window.Propel.normName;
  const q = norm(s.search);
  const all = s.setup.mappings;
  const pairable = (m) => !!m.lm_client_id;
  const searched = all.filter((m) => !q || norm(m.lci_display_name).includes(q) || norm(m.lm_display_name || '').includes(q));
  const matchedAll = all.filter(pairable).length;
  const filter = s.clientFilter || 'all';
  const rows = searched.filter((m) => filter === 'all' || (filter === 'matched') === pairable(m))
    .sort((a, b) => String(a.lci_display_name).localeCompare(String(b.lci_display_name)));
  const limit = s.limit || 40;
  const shown = rows.slice(0, limit);
  const selectable = rows.filter(pairable);
  const allShownOn = selectable.length && selectable.every((m) => s.selected.has(String(m.lci_tenant_company_id)));
  const typeChip = (t) => {
    const box = h('input', { type: 'checkbox', disabled: running });
    box.checked = s.types.has(t.id);
    box.addEventListener('change', () => { box.checked ? s.types.add(t.id) : s.types.delete(t.id); rerenderLcir(); });
    return h('label', { class: 'toggle-chip' + (running ? ' is-disabled' : '') }, box, t.lci);
  };
  const allTypesOn = L.TYPES.every((t) => s.types.has(t.id));
  return h('div', {},
    h('div', { class: 'list-head' }, h('h2', { text: 'Data to compare' }),
      h('button', { class: 'link-btn', type: 'button', disabled: running, onclick: () => {
        for (const t of L.TYPES) allTypesOn ? s.types.delete(t.id) : s.types.add(t.id);
        rerenderLcir();
      } }, allTypesOn ? 'Clear all' : 'Select all')),
    h('div', { class: 'chip-grid' }, ...L.TYPES.map(typeChip)),
    h('p', { class: 'field-help', text: 'Recommendation and assessment templates are compared once for the whole account, not per client.' }),
    renderLcirClientSource(),
    h('div', { class: 'list-head' }, h('h2', { text: 'Clients' }),
      h('span', {}, s.selected.size + ' selected', selectable.length ? ' · ' : '',
        selectable.length ? h('button', { class: 'link-btn', type: 'button', disabled: running, title: 'Selects clients paired with a ScalePad CS client' + (q || filter !== 'all' ? ', in this list' : ''), onclick: () => {
          for (const m of selectable) {
            const id = String(m.lci_tenant_company_id);
            allShownOn ? s.selected.delete(id) : s.selected.add(id);
          }
          rerenderLcir();
        } }, allShownOn ? 'Clear' : 'Select matched') : '')),
    h('div', { class: 'seg seg-3 seg-accent', role: 'tablist', 'aria-label': 'Show clients' },
      ...[['all', 'All', all.length], ['matched', 'Matched', matchedAll], ['unmatched', 'Unmatched', all.length - matchedAll]].map(([id, label, count]) => h('button', {
        class: 'seg-btn' + (filter === id ? ' is-active' : ''), type: 'button', role: 'tab', 'aria-selected': String(filter === id),
        onclick: () => { s.clientFilter = id; s.limit = 40; rerenderLcir(); } }, label, h('b', { text: String(count) })))),
    all.length - matchedAll ? h('p', { class: 'field-help', text: 'A client with no pair cannot be compared. Give it a ScalePad CS client on the Migrate tab, or connect it in Lifecycle Insights.' }) : '',
    searchBox(s.search, 'Search clients', (v) => { s.search = v; s.limit = 40; rerenderLcir(); }, 'lcir-clients'),
    h('div', { class: 'pick-list' },
      ...shown.map((m) => {
        const id = String(m.lci_tenant_company_id);
        const paired = pairable(m);
        const box = h('input', { type: 'checkbox', 'aria-label': 'Compare ' + m.lci_display_name, disabled: running || !paired });
        box.checked = s.selected.has(id) && paired;
        box.addEventListener('change', () => { box.checked ? s.selected.add(id) : s.selected.delete(id); rerenderLcir(); });
        return h('div', { class: 'pick-row' },
          h('label', { class: 'pick-check' }, box),
          h('span', { class: 'pick-main is-static' },
            paired
              ? h('span', {}, h('strong', { class: 'pair' },
                  h('span', { text: m.lci_display_name }),
                  h('span', { class: 'pair-arrow', 'aria-hidden': 'true', text: ' → ' }),
                  h('span', { text: m.lm_display_name || m.lm_client_id })),
                h('small', { text: s.setup.byName ? 'Matched by name' : 'Linked in Lifecycle Insights' }))
              : h('span', {}, h('strong', { text: m.lci_display_name }),
                h('small', { class: 'is-warn', text: 'Not paired' }))));
      }),
      !rows.length ? h('p', { class: 'list-empty', text: s.search ? 'No client matches “' + s.search + '”.'
        : filter === 'matched' ? 'No client is paired with a ScalePad CS client yet.'
        : filter === 'unmatched' ? 'Every client is paired.'
        : 'Lifecycle Insights has no clients to compare.' }) : '',
      rows.length > limit ? h('button', { class: 'list-more', type: 'button', onclick: () => { s.limit = limit + 40; rerenderLcir(); } }, 'Show more (' + (rows.length - limit) + ' left)') : ''));
}

function renderLcirProgress() {
  const r = lcirState().run;
  const pct = r.total ? Math.round((r.done / r.total) * 100) : 0;
  return h('section', { class: 'run-panel' },
    h('div', { class: 'review-toolbar', style: 'margin-top:0' }, h('h2', { text: r.paused ? 'Paused' : 'Comparing…' }), h('span', { class: 'muted small', text: r.done + ' of ' + r.total + ' clients' })),
    h('p', { class: 'muted small', 'aria-live': 'polite', text: r.paused ? 'Paused after the clients being read now.' : r.current ? 'Reading ' + r.current + '…' : '' }));
}

function mountLcirBar() {
  const s = lcirState();
  // Migrate and the drill-downs set their own bar as they render; only clear what nothing owns.
  if ((s.mode || 'migrate') === 'migrate') { if (!s.setup) clearActionBar(); return; }
  if (!s.setup && !s.run?.running) { clearActionBar(); return; }
  const r = s.run;
  if (r?.running) {
    setActionBar({ info: r.done + '/' + r.total + ' compared', actions: [
      { label: r.paused ? 'Resume' : 'Pause', kind: 'secondary', onClick: () => { r.paused = !r.paused; rerenderLcir(); } },
      { label: 'Stop', kind: 'secondary', onClick: () => { r.stopped = true; r.paused = false; rerenderLcir(); } }] });
    return;
  }
  const n = s.selected.size;
  setActionBar({ info: n + ' selected', actions: [{ label: 'Compare ' + n + ' client' + (n === 1 ? '' : 's'), disabled: !n || !s.types.size || jobRunning('lci-compare'), onClick: lcirStart }] });
}

function lcirCountChips(c) {
  return [
    c.missing ? h('span', { class: 'chip chip-danger', text: c.missing + ' missing' }) : '',
    c.differs ? h('span', { class: 'chip chip-warn', text: c.differs + ' differ' }) : '',
    c.extra ? h('span', { class: 'chip chip-neutral', text: c.extra + ' only in CS' }) : '',
    c.errors ? h('span', { class: 'chip chip-danger', text: c.errors + ' error' + (c.errors === 1 ? '' : 's') }) : '',
    !c.missing && !c.differs && !c.errors ? h('span', { class: 'chip chip-success', text: c.matched + ' matched' }) : '',
  ];
}

function renderLcirReportBody() {
  const s = lcirState();
  const L = LCIR();
  const rep = s.report;
  const { byType, all } = lcirTotals(rep);
  const typeRow = (t) => {
    const b = byType[t.id];
    const ran = (rep.types || []).includes(t.id) || L.ACCOUNT_TYPES.includes(t);
    return h('tr', {},
      h('th', { scope: 'row' }, h('span', { text: t.lci }), h('small', { text: '→ ' + t.sp })),
      ...(ran ? [b.lci, b.matched, b.differs, b.missing, b.extra].map((v, i) => h('td', { class: i === 3 && v ? 'is-bad' : i === 2 && v ? 'is-warn' : '', text: String(v) })) : [h('td', { colspan: '5', class: 'muted', text: 'Not compared' })]),
      h('td', {}, lcirHistoryChip(t), b.errors ? h('span', { class: 'chip chip-danger', text: b.errors + ' error' + (b.errors === 1 ? '' : 's') }) : ''));
  };
  const clients = rep.clients || [];
  const attention = clients.filter((c) => { const k = lcirClientCounts(c); return k.missing || k.differs || k.errors; });
  const shown = s.view === 'attention' ? attention : clients;

  return h('div', { class: 'lcir-report' },
    h('div', { class: 'review-toolbar', style: 'margin:14px 0 8px' },
      h('h2', { text: rep.partial ? 'Report (stopped early)' : 'Report' }),
      h('span', { class: 'muted small', text: clients.length + ' client' + (clients.length === 1 ? '' : 's') + ' · ' + formatWhen(rep.finishedAt || rep.startedAt) })),
    h('div', { class: 'stat-row lcir-stats' },
      h('div', { class: 'stat' }, h('strong', { text: String(all.matched) }), h('small', { text: 'matched' })),
      h('div', { class: 'stat' }, h('strong', { text: String(all.differs) }), h('small', { text: 'matched, differs' })),
      h('div', { class: 'stat is-bad' }, h('strong', { text: String(all.missing) }), h('small', { text: 'missing in CS' })),
      h('div', { class: 'stat' }, h('strong', { text: String(all.extra) }), h('small', { text: 'only in CS' }))),
    h('section', { class: 'card lcir-table-card' },
      h('table', { class: 'lcir-table' },
        h('thead', {}, h('tr', {}, ...['Data type', 'LCI', 'Match', 'Differs', 'Missing', 'Only CS', 'LCI run'].map((x) => h('th', { scope: 'col', text: x })))),
        h('tbody', {}, ...L.TYPES.map(typeRow), h('tr', { class: 'lcir-sep' }, h('td', { colspan: '7', text: 'Account-wide' })), ...L.ACCOUNT_TYPES.map(typeRow)))),
    h('div', { class: 'picker-actions', style: 'margin:0 0 12px' },
      h('button', { class: 'btn btn-secondary btn-sm', type: 'button', onclick: lcirExportCsv }, icon('copy'), 'Export CSV'),
      h('button', { class: 'btn btn-secondary btn-sm', type: 'button', onclick: lcirPrint }, icon('book'), 'Printable summary'),
      h('button', { class: 'link-btn', type: 'button', onclick: () => { s.openClient = '__account'; rerenderLcir(); } }, 'Templates')),
    h('div', { class: 'seg', role: 'tablist' },
      ...[['attention', 'Needs attention · ' + attention.length], ['all', 'All clients · ' + clients.length]].map(([id, label]) => h('button', {
        class: 'seg-btn' + (s.view === id ? ' is-active' : ''), type: 'button', role: 'tab', 'aria-selected': String(s.view === id),
        onclick: () => { s.view = id; rerenderLcir(); } }, label))),
    shown.length ? h('div', { class: 'client-list', style: 'margin-top:10px' }, ...shown.map((c) => h('button', {
      class: 'review-item lcir-row', type: 'button', onclick: () => { s.openClient = c.lciId; $('main').scrollTop = 0; rerenderLcir(); },
    },
    h('span', { class: 'review-main' }, h('strong', { text: c.lciName }), c.error ? h('small', { text: c.error }) : (window.Propel.normName(c.lciName) !== window.Propel.normName(c.spName) ? h('small', { text: '→ ' + c.spName }) : '')),
    h('span', { class: 'lcir-chips' }, ...lcirCountChips(lcirClientCounts(c))))))
      : h('p', { class: 'empty', text: s.view === 'attention' ? 'Nothing needs attention.' : 'No clients compared yet.' }));
}

function renderLcirClient() {
  const s = lcirState();
  const L = LCIR();
  const isAccount = s.openClient === '__account';
  const c = isAccount ? { lciName: 'Account-wide templates', spName: '', types: s.report.account || {} } : s.report.clients.find((x) => x.lciId === s.openClient);
  const back = h('button', { class: 'link-btn', type: 'button', onclick: () => { s.openClient = null; rerenderLcir(); } }, '← All clients');
  if (!c) { s.openClient = null; return h('div', {}, back); }
  const defs = isAccount ? L.ACCOUNT_TYPES : L.TYPES.filter((t) => c.types?.[t.id]);
  return h('div', { class: 'lcir-client-detail' },
    back,
    h('h2', { class: 'card-title', style: 'margin:10px 0 2px', text: c.lciName }),
    c.spName ? h('p', { class: 'muted small', text: 'ScalePad CS: ' + c.spName }) : '',
    c.error ? h('div', { class: 'callout callout-warn' }, icon('alert'), h('div', { text: c.error })) : '',
    ...defs.map((t) => lcirTypeSection(t, c.types[t.id])));
}

function lcirTypeSection(t, res) {
  const L = LCIR();
  if (!res) return '';
  const counts = res.counts || L.countRows([]);
  const open = res.error || counts.missing || counts.differs;
  const det = h('details', { class: 'lcir-type' + (res.error ? ' has-error' : '') },
    h('summary', {},
      h('span', { class: 'lcir-type-name' }, h('strong', { text: t.lci }), h('small', { text: '→ ' + t.sp + ' · LCI ' + (res.lciCount ?? 0) + ' / CS ' + (res.spCount ?? 0) })),
      h('span', { class: 'lcir-chips' }, ...lcirCountChips({ ...counts, errors: res.error ? 1 : 0 }), lcirHistoryChip(t))),
    res.error ? h('div', { class: 'callout callout-warn', style: 'margin:8px 0 0' }, icon('alert'), h('div', { text: res.error })) : '',
    res.rows?.length ? h('ul', { class: 'lcir-records' }, ...res.rows.map(lcirRecord)) : (!res.error ? h('p', { class: 'muted small', text: 'No records on either side.' }) : ''));
  if (open) det.open = true;
  return det;
}

const LCIR_CLASS_CHIP = { matched: 'chip-success', differs: 'chip-warn', missing: 'chip-danger', extra: 'chip-neutral' };
function lcirRecord(r) {
  const L = LCIR();
  return h('li', { class: 'lcir-rec is-' + r.cls },
    h('div', { class: 'lcir-rec-head' },
      h('span', { class: 'chip ' + LCIR_CLASS_CHIP[r.cls], text: L.CLASS_LABELS[r.cls] }),
      h('strong', { text: r.title || r.spTitle })),
    r.title && r.spTitle && window.Propel.normName(r.title) !== window.Propel.normName(r.spTitle) ? h('small', { class: 'muted', text: 'In ScalePad CS: ' + r.spTitle }) : '',
    r.note ? h('small', { class: 'muted', text: r.note }) : '',
    r.diffs?.length ? h('table', { class: 'lcir-diff' },
      h('thead', {}, h('tr', {}, h('th', { text: 'Field' }), h('th', { text: 'LCI' }), h('th', { text: 'ScalePad CS' }))),
      h('tbody', {}, ...r.diffs.map((d) => h('tr', {},
        h('th', { scope: 'row' }, d.field, d.note ? h('small', { text: d.note }) : ''),
        h('td', { text: d.lci }), h('td', { text: d.sp }))))) : '');
}

// ---------- export ----------

function lcirExportCsv() {
  const csv = LCIR().toCsv(lcirState().report);
  const a = h('a', { href: URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv' })), download: 'lci-vs-scalepad-cs-' + new Date().toISOString().slice(0, 10) + '.csv' });
  document.body.appendChild(a);
  a.click();
  a.remove();
}

function lcirEsc(v) {
  return String(v == null ? '' : v).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]);
}

function lcirSummaryHtml() {
  const L = LCIR();
  const rep = lcirState().report;
  const { byType, all } = lcirTotals(rep);
  const by = L.historyByType(rep.history);
  const runOf = (t) => {
    const latest = (t.history || []).map((k) => by[k]?.latest).filter(Boolean).sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))[0];
    return latest ? lcirEsc(latest.status + ' ' + String(latest.created_at || '').slice(0, 10)) : 'not run';
  };
  const typeRows = [...L.TYPES, ...L.ACCOUNT_TYPES].map((t) => {
    const b = byType[t.id];
    return '<tr><th>' + lcirEsc(t.lci) + ' → ' + lcirEsc(t.sp) + '</th><td>' + b.lci + '</td><td>' + b.matched + '</td><td>' + b.differs + '</td><td class="bad">' + b.missing + '</td><td>' + b.extra + '</td><td>' + runOf(t) + '</td></tr>';
  }).join('');
  const clientRows = (rep.clients || []).map((c) => {
    const k = lcirClientCounts(c);
    const typeCells = L.TYPES.map((t) => {
      const r = c.types?.[t.id];
      if (!r) return '<td>–</td>';
      if (r.error) return '<td class="bad">error</td>';
      return '<td' + (r.counts.missing ? ' class="bad"' : '') + '>' + (r.counts.matched + r.counts.differs) + '/' + r.lciCount + (r.counts.missing ? ' (' + r.counts.missing + ' missing)' : '') + '</td>';
    }).join('');
    return '<tr><th>' + lcirEsc(c.lciName) + (c.error ? '<br><small>' + lcirEsc(c.error) + '</small>' : '') + '</th>' + typeCells + '<td>' + k.differs + '</td></tr>';
  }).join('');
  return '<!doctype html><html><head><meta charset="utf-8"><title>Lifecycle Insights → ScalePad CS comparison</title><style>'
    + 'body{font:12px/1.45 Inter,Segoe UI,Arial,sans-serif;color:#1d2129;margin:24px}h1{font-size:20px;margin:0 0 4px}h2{font-size:14px;margin:22px 0 6px}'
    + 'p{margin:0 0 6px;color:#555}table{border-collapse:collapse;width:100%}th,td{border:1px solid #d9dce1;padding:4px 6px;text-align:left;vertical-align:top}'
    + 'thead th{background:#f3f4f6}.bad{color:#b42318;font-weight:600}.stats span{display:inline-block;margin-right:18px}.stats b{font-size:16px;display:block}small{color:#777}'
    + '@media print{body{margin:0}}</style></head><body>'
    + '<h1>Lifecycle Insights → ScalePad CS comparison</h1>'
    + '<p>LCI tenant ' + lcirEsc(rep.tenantId) + ' · ' + (rep.clients || []).length + ' clients · ' + lcirEsc(new Date(rep.finishedAt || rep.startedAt).toLocaleString()) + (rep.partial ? ' · stopped early' : '') + '. Read-only report; nothing was changed.</p>'
    + '<p class="stats"><span><b>' + all.matched + '</b>matched</span><span><b>' + all.differs + '</b>matched with differences</span><span class="bad"><b>' + all.missing + '</b>missing in ScalePad CS</span><span><b>' + all.extra + '</b>only in ScalePad CS</span></p>'
    + '<h2>By data type</h2><table><thead><tr><th>Data type</th><th>In LCI</th><th>Matched</th><th>Differs</th><th>Missing</th><th>Only in CS</th><th>LCI migration run</th></tr></thead><tbody>' + typeRows + '</tbody></table>'
    + '<h2>By client</h2><p>Each cell: LCI records found in ScalePad CS / LCI records.</p><table><thead><tr><th>Client</th>' + L.TYPES.map((t) => '<th>' + lcirEsc(t.lci) + '</th>').join('') + '<th>Records that differ</th></tr></thead><tbody>' + clientRows + '</tbody></table>'
    + '</body></html>';
}

function lcirPrint() {
  const html = lcirSummaryHtml();
  const w = window.open('', '_blank');
  if (!w) {
    const a = h('a', { href: URL.createObjectURL(new Blob([html], { type: 'text/html' })), download: 'lci-vs-scalepad-cs-summary.html' });
    document.body.appendChild(a); a.click(); a.remove();
    return;
  }
  w.document.open();
  w.document.write(html);
  w.document.close();
  setTimeout(() => { try { w.focus(); w.print(); } catch (_e) { /* the summary stays open to print by hand */ } }, 300);
}
