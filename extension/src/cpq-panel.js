// ConnectWise CPQ → Quoter and ScalePad CS: the panel.
// Main screen: connect (read the signed-in CPQ tab), settings and Quoter templates (sub-screens),
// customer → ScalePad client matching. Then Review (a dry run, nothing written) → Migrate →
// Results with plain-language notes, a CSV report and Retry.
// Mapping, matching and the dry run use the CPQ migrator's modules (cpq-lib.js, self.CpqLib);
// writes go to the service worker (cpq.js) a few records at a time. Loaded before sidepanel.js
// and uses its helpers (h, icon, send, …) at call time.

const CPQ_STORE_KEY = 'cpqWorkspace';
const CPQ_SOURCE = 'connectwisecpq';
const CPQ_CHUNK = 5;
const CPQ_COOLDOWNS = [30000, 60000, 180000];
const CPQ_KINDS = [
  ['openquote', 'Open quotes', 'Quoter draft quotes'],
  ['template', 'Quote templates', 'Quoter draft quotes named “TEMPLATE: …”'],
  ['product', 'Products', 'Quoter catalog items'],
  ['quote', 'Past quotes', 'ScalePad CS initiatives'],
];
const CPQ_KIND_LABEL = { openquote: 'Open quote', template: 'Template', product: 'Product', quote: 'Past quote' };
const CPQ_STATUS = { won: 'Won', lost: 'Lost', expired: 'Expired', draft: 'Draft' };
const CPQ_LM_STATUS = { New: 'New', Proposed: 'Proposed', Completed: 'Completed', Declined: 'Declined' };
const CpqL = () => self.CpqLib;

function cpqState() {
  if (!state.cpq) {
    state.cpq = {
      loaded: false, screen: 'main', batch: null, readInfo: null, lookups: null, busy: '', error: null,
      tab: null, readAll: false,
      settings: {
        kinds: { openquote: true, template: false, product: true, quote: true },
        testRun: true, testSize: 5, defaultTemplateId: '', layoutPicks: {},
        home: { clientId: '', email: '' }, history: null,
      },
      overrides: {}, search: '', filter: 'all', limit: 40, preview: null, run: null, results: [], lastRunTest: false,
    };
  }
  return state.cpq;
}

function rerenderCpq() {
  if (state.view !== 'source' || state.sourceId !== CPQ_SOURCE) return;
  const main = $('main');
  const top = main.scrollTop;
  renderSource();
  main.scrollTop = top;
}

async function cpqLoadSaved() {
  const s = cpqState();
  s.loaded = true;
  const saved = (await chrome.storage.local.get(CPQ_STORE_KEY))[CPQ_STORE_KEY];
  if (saved?.batch) {
    Object.assign(s, { batch: saved.batch, readInfo: saved.readInfo || null, overrides: saved.overrides || {}, results: saved.results || [], lastRunTest: !!saved.lastRunTest });
    Object.assign(s.settings, saved.settings || {});
    s.screen = s.results.length ? 'results' : 'main';
    // The panel closed (or the browser quit) while a run was going: say so and offer Resume.
    if (saved.runMarker) {
      s.interrupted = saved.runMarker;
      s.run = { running: false, stop: false, done: 0, total: 0, kind: '', cooldown: '', paused: true };
      s.screen = 'results';
    }
    cpqLoadLookups();
  }
  await cpqFindTab();
  rerenderCpq();
}

function cpqSave() {
  const s = cpqState();
  return chrome.storage.local.set({ [CPQ_STORE_KEY]: { batch: s.batch, readInfo: s.readInfo, settings: s.settings, overrides: s.overrides, results: s.results, lastRunTest: s.lastRunTest,
    runMarker: s.run?.running ? s.runMarker || null : s.interrupted || null } }).catch(() => {});
}

async function cpqFindTab() {
  const s = cpqState();
  const tabs = await chrome.tabs.query({ url: ['https://*.quosalsell.com/*'] }).catch(() => []);
  tabs.sort((a, b) => (b.active - a.active) || ((b.lastAccessed || 0) - (a.lastAccessed || 0)));
  s.tab = tabs[0] || null;
  return s.tab;
}

async function cpqLoadLookups() {
  const s = cpqState();
  if (!isConnected()) return;
  const res = await send({ type: 'CPQ_LOOKUPS' });
  if (!res.ok) { s.error = res.error; rerenderCpq(); return; }
  if (res.data.error) { s.error = res.data.error.title + '. ' + res.data.error.fix; rerenderCpq(); return; }
  s.lookups = res.data;
  if (!s.settings.defaultTemplateId && s.lookups.templates[0]) s.settings.defaultTemplateId = s.lookups.templates[0].id;
  rerenderCpq();
}

// ---------- reading CPQ ----------

async function cpqRead(source) {
  const s = cpqState();
  if (!state.access[source.id] && !(await requestAccess(source))) return;
  const tab = await cpqFindTab();
  if (!tab) { s.error = 'Open ConnectWise CPQ in a tab and sign in, then press Read from CPQ.'; rerenderCpq(); return; }
  s.busy = 'Reading quotes, templates and products from CPQ… Large accounts take a few minutes.';
  s.error = null;
  rerenderCpq();
  try {
    const [{ result } = {}] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: CpqL().extractInPage, args: [{ detail: s.readAll ? 'all' : 'open' }] });
    if (!result) throw new Error('The CPQ tab didn’t respond. Reload it and try again.');
    if (!result.ok) throw new Error(result.error);
    const batch = CpqL().cpqToBatch(result.raw);
    const problems = CpqL().validateBatch(batch);
    if (problems.length) throw new Error('CPQ returned data the migration can’t use: ' + problems.slice(0, 3).join('; '));
    s.batch = batch;
    s.readInfo = { at: new Date().toISOString(), origin: result.raw.origin, unreadable: Object.keys(result.raw.failures || {}).length, full: s.readAll };
    s.settings.history = CpqL().defaultFilter(batch);
    s.overrides = {};
    s.preview = null;
    await cpqSave();
    await recordEvent('ConnectWise CPQ read', batch.quotes.length + ' quote(s)').catch(() => {});
  } catch (err) {
    s.error = String(err.message || err);
    if (/Cannot access|permission/i.test(s.error)) s.error = 'Chrome didn’t let the utility read the CPQ tab. Press Allow page access, reload the CPQ tab, and try again.';
  }
  s.busy = '';
  if (!s.lookups) await cpqLoadLookups();
  rerenderCpq();
}

// ---------- scope ----------

/** What the run covers, by kind. A test run takes the first few of each; the full run skips them via the ledger. */
function cpqScope() {
  const s = cpqState();
  const L = CpqL();
  const b = s.batch;
  const st = s.settings;
  const history = st.history || L.defaultFilter(b);
  const filtered = L.applyFilter(b, history);
  const cap = (list) => (st.testRun ? list.slice(0, st.testSize) : list);
  // Open quotes Quoter can take (they have a contact email) go first, so a test run tests something.
  const ready = (list) => [...list.filter((q) => q.contact?.email), ...list.filter((q) => !q.contact?.email)];
  const quote = cap(st.kinds.quote ? filtered.quotes : []);
  const openquote = cap(st.kinds.openquote ? ready(L.openQuotes(b)) : []);
  const ids = new Set([...quote, ...openquote].map((q) => q.customerSourceId));
  return {
    product: cap(st.kinds.product ? b.products : []),
    openquote,
    template: cap(st.kinds.template ? b.templates : []),
    quote,
    customers: b.customers.filter((c) => ids.has(c.sourceId)),
  };
}

function cpqMatches(scope) {
  const s = cpqState();
  // Exact name only (after dropping Inc, LLC and punctuation): like every matcher in the utility, a
  // name is never guessed, and one that fits two clients is left for the operator.
  return CpqL().matchCustomers(scope.customers, s.lookups?.clients || [], { overrides: s.overrides, fuzzyThreshold: 2 });
}

function cpqLayoutTemplates(scope) {
  const s = cpqState();
  const L = CpqL();
  return L.resolveLayoutTemplates(L.layoutsOf(scope.openquote, scope.template), s.settings.layoutPicks, s.lookups?.templates || []);
}

/** Everything the loaders need besides the records, for the dry run and the real run alike. */
function cpqContext(scope) {
  const s = cpqState();
  const clients = s.lookups?.clients || [];
  const home = clients.find((c) => c.id === s.settings.home.clientId);
  return {
    matches: cpqMatches(scope).map((m) => ({ customerSourceId: m.customerSourceId, clientId: m.clientId })),
    clientNames: Object.fromEntries(clients.map((c) => [c.id, c.name])),
    defaultTemplateId: s.settings.defaultTemplateId,
    layoutTemplates: cpqLayoutTemplates(scope),
    clientId: s.settings.home.clientId, clientName: home?.name,
    contact: { email: s.settings.home.email.trim(), organization: home?.name },
    defaultCountry: CpqL().commonCountry(s.batch.quotes),
    internal: (s.settings.history || {}).internal !== false,
  };
}

const cpqName = (s, kind, id) => {
  const list = kind === 'product' ? s.batch.products : kind === 'template' ? s.batch.templates : s.batch.quotes;
  const x = list.find((r) => r.sourceId === id);
  return !x ? id : x.number ? x.name + ' (#' + x.number + ')' : x.name;
};

// ---------- review (dry run) ----------

async function cpqPreview() {
  const s = cpqState();
  const L = CpqL();
  s.busy = 'Checking what would be created…';
  s.error = null;
  rerenderCpq();
  try {
    const led = await send({ type: 'CPQ_LEDGER' });
    if (!led.ok) throw new Error(led.error);
    const ledger = L.createMemoryLedger(led.data || {});
    const scope = cpqScope();
    const ctx = cpqContext(scope);
    const templateId = (q) => L.templateFor(q, { layoutTemplates: ctx.layoutTemplates, defaultTemplateId: ctx.defaultTemplateId });
    const common = { ledger, dryRun: true };
    const tag = (kind) => (r) => ({ kind, sourceId: r.productSourceId ?? r.quoteSourceId, outcome: r.outcome, reason: r.reason, plan: r.plan || r.payload });
    const out = [];
    if (scope.product.length) out.push(...(await L.migrateProducts({ products: scope.product }, { ...common, existingItems: [] })).map(tag('product')));
    if (scope.openquote.length) out.push(...(await L.migrateOpenQuotes(scope.openquote, { ...common, matches: ctx.matches, clientNames: ctx.clientNames, templateId })).map(tag('openquote')));
    if (scope.template.length) out.push(...(await L.migrateTemplateDrafts(scope.template, { ...common, clientId: ctx.clientId, clientName: ctx.clientName, contact: ctx.contact, defaultCountry: ctx.defaultCountry, templateId })).map(tag('template')));
    if (scope.quote.length) out.push(...(await L.migrateQuotes({ quotes: scope.quote }, { ...common, matches: ctx.matches, internal: ctx.internal })).map(tag('quote')));
    s.preview = { items: out, at: Date.now() };
  } catch (err) {
    s.error = String(err.message || err);
  }
  s.busy = '';
  rerenderCpq();
}

function cpqSkipReason(kind, reason) {
  const what = { openquote: 'Open quotes', template: 'Templates', quote: 'Past quotes', product: 'Products' }[kind];
  if (reason === 'already migrated') return what + ' already migrated earlier';
  if (reason?.startsWith('customer not matched')) return what + ' of customers not matched to a ScalePad client';
  if (reason === 'no contact email in CPQ') return what + ' with no contact email in CPQ, which Quoter needs (add one in CPQ and read again)';
  if (reason === 'template has no line items') return what + ' with no line items, so nothing to copy';
  return what + ' skipped: ' + reason;
}

// ---------- migrate ----------

async function cpqMigrate({ only } = {}) {
  const s = cpqState();
  if (!only && !s.preview) await cpqPreview();
  const scope = cpqScope();
  const ctx = { ...cpqContext(scope), runId: Date.now() };
  const want = new Set((s.preview?.items || []).filter((x) => x.outcome === 'would-create').map((x) => x.kind + ':' + x.sourceId));
  const pick = (kind) => scope[kind].filter((r) => (only ? only.has(kind + ':' + r.sourceId) : want.has(kind + ':' + r.sourceId)));
  const queue = ['product', 'openquote', 'template', 'quote'].map((kind) => [kind, pick(kind)]).filter(([, list]) => list.length);
  const total = queue.reduce((n, [, list]) => n + list.length, 0);
  if (!total) {
    if (s.interrupted) { s.interrupted = null; if (s.run) s.run.paused = false; await cpqSave(); rerenderCpq(); }
    showToast('Nothing to migrate. Everything in scope is already migrated or skipped.');
    return;
  }
  if (!only && !confirm('Migrate ' + total + ' record(s) from ConnectWise CPQ' + (s.settings.testRun ? ' (test run)' : '') + '?\n\n'
    + 'This creates draft quotes and products in Quoter and initiatives in ScalePad CS. Nothing is changed in CPQ. Records already migrated are skipped.')) return;

  if (!startJob('cpq-migrate', {
    title: 'ConnectWise CPQ migration',
    read: () => ({ running: !!s.run?.running, done: s.run?.done || 0, total: s.run?.total || 0,
      tone: s.run?.running ? '' : s.results.some((r) => r.outcome === 'failed' || r.outcome === 'partial') ? 'warn' : '',
      status: s.run?.running ? (s.run.cooldown || (s.run.done + ' of ' + s.run.total + ' · ' + (CPQ_KIND_LABEL[s.run.kind] || '') + 's')) : 'Finished · ' + (s.run?.done || 0) + ' of ' + (s.run?.total || 0) }),
    openDetails: () => { s.screen = 'results'; openSource(CPQ_SOURCE); },
    isOpen: () => state.view === 'source' && state.sourceId === CPQ_SOURCE && s.screen === 'results',
  })) return;

  s.screen = 'results';
  if (!only) s.lastRunTest = s.settings.testRun;
  s.run = { running: true, stop: false, done: 0, total, kind: '', cooldown: '', paused: false };
  s.runMarker = { at: new Date().toISOString(), only: only ? [...only] : null, test: !!s.lastRunTest };
  s.interrupted = null;
  window.addEventListener('beforeunload', cpqLeaveWarning);
  await cpqSave();
  rerenderCpq();
  const keep = (r) => {
    const key = r.type + ':' + r.sourceId;
    s.results = [...s.results.filter((x) => x.type + ':' + x.sourceId !== key), { ...r, name: cpqName(s, r.type, r.sourceId), at: new Date().toISOString() }];
  };
  // ScalePad struggling (rate limits, timeouts): three temporary failures in a row wait 30 s, 1 min,
  // then 3 min; after that the run pauses itself and Retry carries on. Nothing is created twice.
  let streak = 0;
  let cooldowns = 0;
  const pass = async (items) => {
    for (const [kind, list] of items) {
      for (let i = 0; i < list.length && !s.run.stop; i += CPQ_CHUNK) {
        s.run.kind = kind;
        rerenderCpq();
        const res = await send({ type: 'CPQ_RUN', kind, records: list.slice(i, i + CPQ_CHUNK), ctx });
        const results = !res.ok ? list.slice(i, i + CPQ_CHUNK).map((r) => ({ type: kind, sourceId: r.sourceId, outcome: 'failed', transient: true, friendly: { title: 'The utility lost contact with its background worker', fix: 'Press Retry. Nothing already migrated is created twice.', detail: res.error } }))
          : res.data.error ? list.slice(i, i + CPQ_CHUNK).map((r) => ({ type: kind, sourceId: r.sourceId, outcome: 'failed', friendly: res.data.error }))
          : res.data.results;
        for (const r of results) {
          keep(r);
          s.run.done++;
          if (r.outcome === 'failed' && r.transient) streak++;
          else if (r.outcome !== 'failed') { streak = 0; cooldowns = 0; }
        }
        await cpqSave();
        if (streak >= 3) {
          if (cooldowns >= CPQ_COOLDOWNS.length) { s.run.stop = true; s.run.paused = true; break; }
          const ms = CPQ_COOLDOWNS[cooldowns++];
          s.run.cooldown = 'ScalePad is busy · waiting ' + (ms / 1000 >= 60 ? ms / 60000 + ' min' : ms / 1000 + ' s') + ' before carrying on';
          rerenderCpq();
          await new Promise((r) => setTimeout(r, ms));
          s.run.cooldown = '';
          streak = 0;
        }
        rerenderCpq();
      }
    }
  };
  await pass(queue);
  // Anything that failed only because ScalePad was busy gets one more try.
  const again = s.results.filter((r) => r.transient && (r.outcome === 'failed' || r.outcome === 'partial') && queue.some(([k, l]) => k === r.type && l.some((x) => x.sourceId === r.sourceId)));
  if (again.length && !s.run.stop) {
    s.run.cooldown = 'Retrying ' + again.length + ' record(s) that hit a temporary problem…';
    rerenderCpq();
    await new Promise((r) => setTimeout(r, 15000));
    s.run.cooldown = '';
    const ids = new Set(again.map((r) => r.type + ':' + r.sourceId));
    s.run.total += again.length;
    await pass(queue.map(([k, l]) => [k, l.filter((x) => ids.has(k + ':' + x.sourceId))]).filter(([, l]) => l.length));
  }
  s.run.running = false;
  s.runMarker = null;
  window.removeEventListener('beforeunload', cpqLeaveWarning);
  s.preview = null;
  await cpqSave();
  const issues = s.results.filter((r) => r.outcome === 'failed' || r.outcome === 'partial');
  setItemIssues(CPQ_SOURCE, 'ConnectWise CPQ', issues.map((r) => ({ severity: r.outcome === 'failed' ? 'error' : 'warning', detail: r.name + ': ' + (r.friendly ? r.friendly.title + '. ' + r.friendly.fix : r.reason || '') })));
  await saveIssues();
  await recordEvent('ConnectWise CPQ migration', s.run.done + ' record(s)').catch(() => {});
  rerenderCpq();
}

// Closing or reloading the panel mid-run stops the run (the ledger keeps what was done), so ask first.
function cpqLeaveWarning(e) {
  e.preventDefault();
  e.returnValue = '';
}

// Carries on a run the panel closed on: the same records, minus whatever the ledger says is done.
function cpqResumeInterrupted() {
  const s = cpqState();
  const marker = s.interrupted;
  if (!marker) return cpqMigrate({});
  s.lastRunTest = !!marker.test;
  return cpqMigrate(marker.only ? { only: new Set(marker.only) } : {});
}

function cpqDownloadReport() {
  const s = cpqState();
  const where = { openquote: 'Open quote → Quoter draft', template: 'Template → Quoter draft', quote: 'Past quote → ScalePad CS initiative', product: 'Product → Quoter item' };
  const rows = [['Type', 'CPQ ID', 'Name', 'Result', 'Details', 'ScalePad ID']];
  for (const r of s.results) {
    const detail = [r.friendly ? r.friendly.title + '. ' + r.friendly.fix + ' (' + r.friendly.detail + ')' : r.reason || '', ...(r.notes || [])].filter(Boolean).join(' | ');
    rows.push([where[r.type] || r.type, r.sourceId, r.name, r.outcome, detail, r.targetId || '']);
  }
  const csv = rows.map((row) => row.map((v) => '"' + String(v ?? '').replace(/"/g, '""') + '"').join(',')).join('\r\n');
  const a = h('a', { href: URL.createObjectURL(new Blob([csv], { type: 'text/csv' })), download: 'cpq-migration-report-' + new Date().toISOString().slice(0, 10) + '.csv' });
  document.body.appendChild(a); a.click(); a.remove();
}

async function cpqStartOver() {
  const s = cpqState();
  if (s.run?.running) return;
  if (!confirm('Start over? This clears what was read from CPQ and the results on this screen. The ledger of what was already migrated is kept, so nothing is created twice.')) return;
  state.cpq = null;
  await chrome.storage.local.remove(CPQ_STORE_KEY);
  const fresh = cpqState();
  fresh.loaded = true;
  await cpqFindTab();
  cpqLoadLookups();
  rerenderCpq();
}

// ---------- screens ----------
// Laid out like the ScalePad CS tenant migration (the README's reference): a flat main screen with
// connections, settings rows and the customer list; settings, templates and destinations are
// sub-screens; the primary action sits in the action bar.

const CPQ_TITLES = { main: 'ConnectWise CPQ', settings: 'Migration settings', templates: 'Quoter templates', review: 'Review migration', results: 'Migration results' };

function renderCpqSource(source) {
  const s = cpqState();
  if (!s.loaded) queueMicrotask(cpqLoadSaved);
  if (!s.batch && s.screen !== 'main') s.screen = 'main';
  const screen = s.screen;
  const footer = [
    s.busy ? h('p', { class: 'field-help', 'aria-live': 'polite', text: s.busy }) : '',
    s.error ? h('div', { class: 'notice' }, icon('alert'), h('span', { text: s.error })) : '',
  ];
  if (screen === 'main') {
    $('sourceDetail').replaceChildren(...detailHeader(source), isConnected() ? '' : connectCallout(), ...renderCpqMain(source), ...footer,
      h('div', { class: 'callout callout-info', style: 'margin-top:16px' }, icon('alert'), h('div', {}, h('strong', { text: 'In progress. ' }),
        'Built from the ConnectWise CPQ migrator and tested on sample data. It hasn’t been run against a live CPQ account yet, so start with a test run.')));
    return;
  }
  const back = 'main';
  const body = screen === 'settings' ? renderCpqSettings()
    : screen === 'templates' ? renderCpqTemplates()
    : screen === 'review' ? renderCpqReview()
    : screen === 'results' ? renderCpqResults()
    : screen.startsWith('dest:') ? renderCpqDestPick(screen.slice(5)) : [];
  $('sourceDetail').replaceChildren(
    h('button', { class: 'back-link', type: 'button', onclick: () => cpqGo(back) }, icon('back'), CPQ_TITLES[back]),
    h('h1', { class: 'screen-title', text: screen.startsWith('dest:') ? 'ScalePad client' : CPQ_TITLES[screen] }),
    ...body, ...footer);
}

function cpqGo(screen) {
  const s = cpqState();
  s.screen = screen;
  s.error = null;
  if (screen === 'review') s.preview = null;
  rerenderCpq();
  $('main').scrollTop = 0;
}

function cpqStatusLine(ok, title, text, action) {
  return h('div', { class: 'nav-row no-icon is-static' },
    h('span', { class: 'nav-text' }, h('strong', { text: title }), h('small', { class: ok ? null : 'is-warn', text })),
    action || h('span', { class: 'chip ' + (ok ? 'chip-success' : 'chip-neutral'), text: ok ? 'Ready' : 'Not ready' }));
}

function cpqToggle(label, checked, onChange) {
  const box = h('input', { type: 'checkbox' });
  box.checked = !!checked;
  box.addEventListener('change', () => onChange(box.checked));
  return h('label', { class: 'toggle-chip' }, box, label);
}

function cpqSelect(label, value, options, onChange) {
  const sel = h('select', { class: 'input', 'aria-label': label });
  for (const [v, t] of options) sel.appendChild(h('option', { value: v, text: t }));
  sel.value = value;
  sel.addEventListener('change', () => onChange(sel.value));
  return h('div', { class: 'field' }, h('label', { class: 'field-label', text: label }), sel);
}

/** What a customer's row says: the tenant migration's matching words. */
function cpqMatchSub(m, s) {
  const o = s.overrides[m.customerSourceId];
  if (o === CpqL().SKIP) return ['Not migrated', null];
  if (o) return ['Set by you', null];
  if (m.clientId) return ['Matched by name', null];
  return ['Choose destination', 'is-warn'];
}

function cpqBlockers(scope) {
  const s = cpqState();
  const st = s.settings;
  const out = [];
  if (!isConnected()) out.push(['Add your ScalePad API key in Settings.', null]);
  if ((scope.openquote.length || scope.template.length) && !st.defaultTemplateId) out.push(['Choose a default Quoter template.', 'templates']);
  if (scope.template.length && !(st.home.clientId && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(st.home.email))) out.push(['Choose where template drafts go: a client and a contact email.', 'settings']);
  return out;
}

function renderCpqMain(source) {
  const s = cpqState();
  const L = CpqL();
  const granted = !!state.access[source.id];
  const b = s.batch;
  const out = [
    s.interrupted && !s.run?.running ? h('button', { class: 'notice is-button', type: 'button', style: 'margin-bottom:12px', onclick: () => cpqGo('results') }, icon('alert'),
      h('span', { text: 'A migration was stopped partway. Open the results to resume it; nothing is created twice.' })) : '',
    h('div', { class: 'list-head' }, h('h2', { text: 'Connections' }),
      h('button', { class: 'link-btn', type: 'button', onclick: async () => { await cpqFindTab(); rerenderCpq(); } }, 'Check tabs again')),
    h('div', { class: 'nav-list' },
      cpqStatusLine(!!s.tab, 'ConnectWise CPQ', s.tab ? 'Signed-in tab found' : 'Open CPQ and sign in',
        s.tab ? null : h('button', { class: 'btn btn-secondary btn-sm', type: 'button', onclick: async () => { await chrome.tabs.create({ url: source.startUrl, active: true }); setTimeout(async () => { await cpqFindTab(); rerenderCpq(); }, 1500); } }, icon('external'), 'Open')),
      cpqStatusLine(isConnected(), 'Quoter and ScalePad CS', isConnected() ? 'Using the API key in Settings' : 'Add your API key in Settings')),
  ];
  if (!granted) {
    out.push(h('p', { class: 'field-help', style: 'margin:8px 2px 0', text: 'Chrome will ask before the utility can read quosalsell.com. Nothing is written to CPQ.' }),
      h('button', { class: 'btn btn-primary btn-block', type: 'button', style: 'margin-top:10px', onclick: () => requestAccess(source) }, icon('lock'), 'Allow Page Access'));
  }
  const canRead = granted && !!s.tab && !s.busy;
  out.push(
    h('div', { class: 'list-head' }, h('h2', { text: 'CPQ data' }),
      b ? h('button', { class: 'link-btn', type: 'button', disabled: !canRead, onclick: () => cpqRead(source) }, s.busy ? 'Reading…' : 'Read again') : ''),
    h('p', { class: 'field-help', text: b
      ? L.openQuotes(b).length + ' open and ' + (b.quotes.length - L.openQuotes(b).length) + ' past quote(s) for ' + b.customers.length + ' customer(s), ' + b.templates.length + ' template(s) and ' + b.products.length + ' product(s). Read ' + new Date(s.readInfo?.at || Date.now()).toLocaleString() + '.'
      : 'Reads your quotes, templates and the products on them through the signed-in CPQ tab. Open quotes and templates are read in full.' }),
    s.readInfo?.unreadable ? h('p', { class: 'field-help is-warn', text: s.readInfo.unreadable + ' quote(s) couldn’t be opened in CPQ and were read as a summary only.' }) : '',
    h('div', { class: 'chip-grid' }, cpqToggle('Read line items for past quotes too', s.readAll, (v) => { s.readAll = v; })),
    h('p', { class: 'field-help', text: 'Slower: opens every quote in CPQ, so past quotes’ initiatives get their line items and amounts.' }));

  if (!b) {
    setActionBar({ actions: [{ label: s.busy ? 'Reading…' : 'Read from CPQ', disabled: !canRead, title: !granted ? 'Allow page access first' : !s.tab ? 'Open CPQ and sign in' : null, onClick: () => cpqRead(source) }] });
    return out;
  }

  const st = s.settings;
  const scope = cpqScope();
  const kinds = CPQ_KINDS.filter(([k]) => st.kinds[k]).map(([, label]) => label.toLowerCase());
  const tpl = (s.lookups?.templates || []).find((t) => t.id === st.defaultTemplateId);
  const layouts = L.layoutsOf(scope.openquote, scope.template).filter((x) => x.layout).length;
  out.push(h('div', { class: 'nav-list', style: 'margin-top:16px' },
    navRow({ iconName: 'gear', title: 'Migration settings', sub: (kinds.join(', ') || 'Nothing chosen') + (st.testRun ? ' · test run' : ''), subTone: kinds.length ? null : 'is-warn', onClick: () => cpqGo('settings') }),
    st.kinds.openquote || st.kinds.template ? navRow({ iconName: 'layers', title: 'Quoter templates', sub: s.lookups?.quoterError ? 'Could not load Quoter templates' : tpl ? tpl.title + (layouts ? ' · ' + layouts + ' layout(s)' : '') : s.lookups ? 'Choose a default template' : 'Loading…',
      subTone: s.lookups?.quoterError || (s.lookups && !tpl) ? 'is-warn' : null, onClick: () => cpqGo('templates') }) : ''));

  const matches = cpqMatches(scope);
  const q = window.Propel.normName(s.search || '');
  const searched = matches.filter((m) => !q || window.Propel.normName(m.customerName).includes(q) || window.Propel.normName(m.clientName || '').includes(q));
  const filter = s.filter || 'all';
  const rows = searched.filter((m) => filter === 'all' || (filter === 'matched') === !!m.clientId);
  const matched = matches.filter((m) => m.clientId).length;
  const limit = s.limit || 40;
  const quoteCount = (id) => [...scope.openquote, ...scope.quote].filter((x) => x.customerSourceId === id).length;
  if (matches.length) {
    out.push(
      h('div', { class: 'list-head' }, h('h2', { text: 'Customers' }), h('span', { text: matched + ' of ' + matches.length + ' matched' })),
      h('div', { class: 'seg seg-3 seg-accent', role: 'tablist', 'aria-label': 'Show customers' },
        ...[['all', 'All', matches.length], ['matched', 'Matched', matched], ['unmatched', 'Unmatched', matches.length - matched]].map(([id, label, n]) => h('button', {
          class: 'seg-btn' + (filter === id ? ' is-active' : ''), type: 'button', role: 'tab', 'aria-selected': String(filter === id),
          onclick: () => { s.filter = id; s.limit = 40; rerenderCpq(); } }, label, h('b', { text: String(n) })))),
      matches.length > 8 ? searchBox(s.search || '', 'Search customers', (v) => { s.search = v; s.limit = 40; rerenderCpq(); }, 'cpq-customers') : '',
      h('div', { class: 'pick-list' },
        ...rows.slice(0, limit).map((m) => {
          const skip = s.overrides[m.customerSourceId] === L.SKIP;
          const box = h('input', { type: 'checkbox', 'aria-label': 'Migrate ' + m.customerName });
          box.checked = !!m.clientId;
          box.addEventListener('change', () => {
            if (box.checked && !m.clientId) { delete s.overrides[m.customerSourceId]; cpqGo('dest:' + m.customerSourceId); return; }
            if (box.checked) delete s.overrides[m.customerSourceId]; else s.overrides[m.customerSourceId] = L.SKIP;
            s.preview = null; cpqSave(); rerenderCpq();
          });
          const [sub, tone] = cpqMatchSub(m, s);
          const n = quoteCount(m.customerSourceId);
          return h('div', { class: 'pick-row' },
            h('label', { class: 'pick-check' }, box),
            h('button', { class: 'pick-main', type: 'button', 'aria-label': m.customerName + ': ' + (m.clientName || 'no ScalePad client') + '. Change', onclick: () => cpqGo('dest:' + m.customerSourceId) },
              m.clientId
                ? h('span', {}, h('strong', { class: 'pair' }, h('span', { text: m.customerName }), h('span', { class: 'pair-arrow', 'aria-hidden': 'true', text: ' → ' }), h('span', { text: m.clientName })),
                  h('small', { text: sub + ' · ' + n + ' quote' + (n === 1 ? '' : 's') }))
                : h('span', {}, h('strong', { text: m.customerName }), h('small', { class: skip ? null : tone, text: sub + ' · ' + n + ' quote' + (n === 1 ? '' : 's') })),
              icon('chevron')));
        }),
        !rows.length ? h('p', { class: 'list-empty', text: s.search ? 'No customer matches “' + s.search + '”.' : filter === 'matched' ? 'No customer has a ScalePad client yet.' : 'Every customer has a ScalePad client.' }) : '',
        rows.length > limit ? h('button', { class: 'list-more', type: 'button', onclick: () => { s.limit = limit + 40; rerenderCpq(); } }, 'Show more (' + (rows.length - limit) + ' left)') : ''),
      h('p', { class: 'field-help', text: 'Matched by name, ignoring Inc, LLC and punctuation. Quoter uses the same clients, so this covers both. A name that fits two clients is left for you to choose.' }));
  }
  const n = scope.product.length + scope.openquote.length + scope.template.length + scope.quote.length;
  setActionBar({ info: n + ' record' + (n === 1 ? '' : 's') + (st.testRun ? ' · test run' : ''), actions: [{ label: 'Review migration', disabled: !n || !s.lookups || !!s.busy, onClick: () => cpqGo('review') }] });
  return out;
}

function renderCpqSettings() {
  const s = cpqState();
  const L = CpqL();
  const b = s.batch;
  const st = s.settings;
  st.history ||= L.defaultFilter(b);
  const f = st.history;
  const changed = () => { s.preview = null; cpqSave(); rerenderCpq(); };
  const clients = s.lookups?.clients || [];
  const counts = { openquote: L.openQuotes(b).length, template: b.templates.length, product: b.products.length, quote: b.quotes.length - L.openQuotes(b).length };
  setActionBar({ actions: [{ label: 'Done', onClick: () => cpqGo('main') }] });
  const email = h('input', { class: 'input', type: 'email', value: st.home.email, placeholder: 'you@yourcompany.com', 'aria-label': 'Contact email for template drafts' });
  email.addEventListener('change', () => { st.home.email = email.value.trim(); changed(); });
  const since = h('input', { class: 'input', type: 'date', value: f.since || '', 'aria-label': 'Created on or after' });
  since.addEventListener('change', () => { f.since = since.value; changed(); });
  return [
    h('section', { class: 'settings-group' },
      h('div', { class: 'list-head', style: 'margin-top:0' }, h('h2', { text: 'What to migrate' })),
      h('div', { class: 'chip-grid' }, ...CPQ_KINDS.map(([k, label]) => cpqToggle(label + ' (' + counts[k] + ')', st.kinds[k], (v) => { st.kinds[k] = v; changed(); }))),
      h('ul', { class: 'field-help', style: 'margin:8px 0 0 16px; padding:0' }, ...CPQ_KINDS.map(([, label, dest]) => h('li', { text: label + ' → ' + dest })))),
    h('section', { class: 'settings-group' },
      h('h2', { text: 'Test run' }),
      h('div', { class: 'chip-grid' }, cpqToggle('Migrate only the first ' + st.testSize + ' of each kind', st.testRun, (v) => { st.testRun = v; changed(); })),
      h('p', { class: 'field-help', text: 'Check them in Quoter and ScalePad CS, then use Migrate the rest. What the test created is skipped.' })),
    st.kinds.quote ? h('section', { class: 'settings-group' },
      h('h2', { text: 'Past quotes' }),
      h('div', { class: 'chip-grid' }, ...Object.entries(CPQ_STATUS).filter(([k]) => b.quotes.some((q) => q.status === k)).map(([k, label]) =>
        cpqToggle(label, f.statuses.includes(k), (v) => { f.statuses = v ? [...f.statuses, k] : f.statuses.filter((x) => x !== k); changed(); }))),
      h('div', { class: 'field', style: 'margin-top:10px' }, h('label', { class: 'field-label', text: 'Created on or after (optional)' }), since),
      h('div', { class: 'chip-grid' },
        cpqToggle('Include quotes without a PDF', f.includeWithoutPdf, (v) => { f.includeWithoutPdf = v; changed(); }),
        cpqToggle('Keep initiatives internal', f.internal !== false, (v) => { f.internal = v; changed(); })),
      h('p', { class: 'field-help', text: 'The quote PDF is the point of keeping a past quote, but the utility can’t download PDFs from CPQ yet, so past quotes are left out unless you include them without one. Internal initiatives are seen only by your team.' })) : '',
    st.kinds.template ? h('section', { class: 'settings-group' },
      h('h2', { text: 'Where template drafts go' }),
      h('p', { class: 'field-help', text: 'Quoter can’t create templates through its API yet, so each CPQ template becomes a draft quote. Every quote needs a client and a contact: usually your own company.' }),
      cpqSelect('Client', st.home.clientId, [['', 'Choose a client…'], ...clients.map((c) => [c.id, c.name])], (v) => { st.home.clientId = v; changed(); }),
      h('div', { class: 'field' }, h('label', { class: 'field-label', text: 'Contact email' }), email)) : '',
  ];
}

function renderCpqTemplates() {
  const s = cpqState();
  const L = CpqL();
  const st = s.settings;
  const scope = cpqScope();
  const templates = s.lookups?.templates || [];
  const layouts = L.layoutsOf(scope.openquote, scope.template).filter((x) => x.layout);
  const resolved = cpqLayoutTemplates(scope);
  const changed = () => { s.preview = null; cpqSave(); rerenderCpq(); };
  setActionBar({ actions: [{ label: 'Done', onClick: () => cpqGo('main') }] });
  return [
    h('p', { class: 'screen-sub', text: 'A Quoter template sets each draft’s cover page, intro, closing and terms. Sections and line items come from CPQ.' }),
    s.lookups?.quoterError ? h('div', { class: 'notice' }, icon('alert'), h('span', { text: s.lookups.quoterError.title + '. ' + s.lookups.quoterError.fix })) : '',
    h('section', { class: 'settings-group' },
      h('h2', { text: 'Default template' }),
      cpqSelect('Default Quoter template', st.defaultTemplateId, templates.length ? [['', 'Choose a template…'], ...templates.map((t) => [t.id, t.title])] : [['', s.lookups ? 'No templates in Quoter' : 'Loading…']],
        (v) => { st.defaultTemplateId = v; changed(); }),
      h('p', { class: 'field-help', text: 'Used for every quote whose CPQ print layout has no template of its own.' })),
    layouts.length ? h('section', { class: 'settings-group' },
      h('h2', { text: 'CPQ print layouts' }),
      h('p', { class: 'field-help', text: 'Rebuild each layout once as a Quoter template. One with the same name is picked for you.' }),
      ...layouts.map((x) => cpqSelect(x.layout + ' · ' + (x.quotes + x.templates) + ' quote(s)', st.layoutPicks[x.layout] ?? resolved[x.layout] ?? '',
        [['', 'Default template'], ...templates.map((t) => [t.id, t.title])], (v) => { st.layoutPicks[x.layout] = v; changed(); }))) : '',
  ];
}

function renderCpqDestPick(customerId) {
  const s = cpqState();
  const L = CpqL();
  const m = cpqMatches(cpqScope()).find((x) => x.customerSourceId === customerId);
  if (!m) { queueMicrotask(() => cpqGo('main')); return []; }
  const q = window.Propel.normName(s.destSearch || '');
  const clients = (s.lookups?.clients || []).filter((c) => !q || window.Propel.normName(c.name).includes(q));
  const limit = s.destLimit || 60;
  const choose = (id) => {
    if (id === undefined) delete s.overrides[customerId]; else s.overrides[customerId] = id;
    s.preview = null; s.destSearch = ''; s.destLimit = 60; cpqSave(); cpqGo('main');
  };
  const current = s.overrides[customerId] === L.SKIP ? L.SKIP : m.clientId;
  const row = (id, title, sub, extra = '') => h('div', { class: 'pick-row is-plain' + extra + (current === id ? ' is-chosen' : '') },
    h('span', { class: 'pick-icon' }, h('span', { class: 'pick-radio' })),
    h('button', { class: 'pick-main', type: 'button', 'aria-pressed': String(current === id), onclick: () => choose(id) },
      h('span', {}, h('strong', { text: title }), sub ? h('small', { text: sub }) : ''), ''));
  setActionBar({ actions: [
    s.overrides[customerId] && s.overrides[customerId] !== L.SKIP ? { label: 'Match by name', kind: 'secondary', onClick: () => choose(undefined) } : null,
    { label: 'Cancel', kind: 'secondary', onClick: () => { s.destSearch = ''; cpqGo('main'); } },
  ].filter(Boolean) });
  return [
    h('p', { class: 'screen-sub', text: 'Where the quotes of ' + m.customerName + ' go. Quoter and ScalePad CS share these clients.' }),
    searchBox(s.destSearch || '', 'Search ScalePad clients', (v) => { s.destSearch = v; s.destLimit = 60; rerenderCpq(); }, 'cpq-dest'),
    h('div', { class: 'pick-list' },
      q ? '' : row(L.SKIP, 'Don’t migrate', 'Leave this customer’s quotes out', ' is-skip'),
      ...clients.slice(0, limit).map((c) => row(c.id, c.name, c.id === m.clientId && !s.overrides[customerId] ? 'Matched by name' : '')),
      !clients.length ? h('p', { class: 'list-empty', text: 'No ScalePad client matches.' }) : '',
      clients.length > limit ? h('button', { class: 'list-more', type: 'button', onclick: () => { s.destLimit = limit + 60; rerenderCpq(); } }, 'Show more (' + (clients.length - limit) + ' left)') : ''),
  ];
}

function cpqMoney(n) {
  const cur = cpqState().batch?.currency || 'USD';
  try { return new Intl.NumberFormat(undefined, { style: 'currency', currency: cur }).format(n); } catch { return n.toFixed(2); }
}

function cpqDraftRow(x) {
  const s = cpqState();
  const plan = x.plan;
  const client = (s.lookups?.clients || []).find((c) => c.id === plan.create.contact.client_id);
  const lines = plan.sections.flatMap((sec) => sec.lines);
  const total = (want) => lines.filter(want).reduce((sum, l) => sum + Number(l.quantity_decimal) * Number(l.unit_price_decimal) - Number(l.discount?.input_decimal ?? 0), 0);
  const recurring = total((l) => l.recurring_interval);
  const tpl = (s.lookups?.templates || []).find((t) => t.id === plan.create.template_id)?.title || 'Default template';
  return h('div', { class: 'run-item' },
    h('span', { class: 'review-main' }, h('strong', { text: plan.create.name, style: 'white-space:normal' }),
      h('small', { text: [client?.name, plan.sections.length + ' section(s), ' + lines.length + ' line(s)', recurring && !total((l) => !l.recurring_interval) ? '' : cpqMoney(total((l) => !l.recurring_interval)) + ' one-time',
        recurring ? cpqMoney(recurring) + (plan.interval === 'annual' ? ' yearly' : plan.interval === 'quarterly' ? ' quarterly' : ' monthly') : '', tpl, plan.coverLetter ? 'CPQ cover letter' : ''].filter(Boolean).join(' · ') })),
    h('span', { class: 'chip chip-info', text: 'Draft' }),
    plan.warnings.length ? h('details', { class: 'q-weights' }, h('summary', {}, plan.warnings.length + ' note(s)'),
      h('ul', { class: 'run-warnings' }, ...plan.warnings.map((w) => h('li', { class: 'is-info', text: w })))) : '');
}

function cpqInitiativeRow(x) {
  const s = cpqState();
  const plan = x.plan;
  const client = (s.lookups?.clients || []).find((c) => c.id === plan.create.client_key.id);
  const items = plan.items?.items || [];
  const sum = items.reduce((n, li) => n + li.cost_subunits, 0) / 100;
  const { quarter, year } = plan.schedule.fiscal_quarter;
  return h('div', { class: 'run-item' },
    h('span', { class: 'review-main' }, h('strong', { text: plan.create.name, style: 'white-space:normal' }),
      h('small', { text: [client?.name, 'Q' + quarter + ' ' + year, items.length ? items.length + ' line(s), ' + cpqMoney(sum) : 'No line items', plan.internal ? 'Your team only' : 'Visible to the client', plan.attachment ? 'Quote PDF' : 'No PDF'].filter(Boolean).join(' · ') })),
    h('span', { class: 'chip chip-neutral', text: CPQ_LM_STATUS[plan.status.initiative_status_id] || plan.status.initiative_status_id }));
}

function renderCpqReview() {
  const s = cpqState();
  const p = s.preview;
  if (!p && !s.busy) queueMicrotask(cpqPreview);
  const scope = cpqScope();
  const blockers = cpqBlockers(scope);
  const items = p?.items || [];
  const create = items.filter((x) => x.outcome === 'would-create');
  const running = !!s.run?.running;
  setActionBar({ actions: [
    { label: 'Back', kind: 'secondary', onClick: () => cpqGo('main') },
    { label: running ? 'Migration running' : s.settings.testRun ? 'Start test run' : 'Migrate ' + create.length + ' record' + (create.length === 1 ? '' : 's'),
      disabled: !p || running || !create.length || blockers.length > 0 || !!s.busy, onClick: () => cpqMigrate() },
  ] });
  const out = [
    h('p', { class: 'screen-sub', text: 'Nothing has been written yet.' + (s.settings.testRun ? ' Test run: the first ' + s.settings.testSize + ' of each kind.' : '') }),
    ...blockers.map(([text, go]) => h('button', { class: 'notice is-button', type: 'button', onclick: () => go && cpqGo(go) }, icon('alert'), h('span', { text }))),
  ];
  if (!p) return [...out, h('p', { class: 'field-help', text: 'Checking what would be created…' })];

  const byKind = (k) => items.filter((x) => x.kind === k);
  out.push(h('div', { class: 'stat-row' }, ...CPQ_KINDS.filter(([k]) => byKind(k).length).map(([k, label]) =>
    h('div', { class: 'stat' }, h('strong', { text: String(byKind(k).filter((x) => x.outcome === 'would-create').length) }), h('small', { text: label + ' to create' })))));
  const section = (k, row, title) => {
    const list = byKind(k).filter((x) => x.outcome === 'would-create');
    if (!list.length) return [];
    return [h('div', { class: 'list-head' }, h('h2', { text: title }), h('span', { text: String(list.length) })),
      h('div', { class: 'run-list', style: 'max-height:none; overflow:visible' }, ...list.slice(0, 40).map(row)),
      list.length > 40 ? h('p', { class: 'field-help', text: 'And ' + (list.length - 40) + ' more.' }) : ''];
  };
  out.push(...section('openquote', cpqDraftRow, 'Draft quotes for Quoter'), ...section('template', cpqDraftRow, 'Template drafts for Quoter'), ...section('quote', cpqInitiativeRow, 'Initiatives for ScalePad CS'));
  if (byKind('product').length) out.push(h('div', { class: 'list-head' }, h('h2', { text: 'Products for Quoter' }), h('span', { text: String(byKind('product').filter((x) => x.outcome === 'would-create').length) })),
    h('p', { class: 'field-help', text: 'Items already in Quoter with the same part number, SKU or name are reused, not duplicated. Missing categories are created.' }));
  const skips = new Map();
  for (const x of items.filter((x) => x.outcome === 'skipped')) {
    const why = cpqSkipReason(x.kind, x.reason);
    skips.set(why, (skips.get(why) || 0) + 1);
  }
  if (skips.size) out.push(h('div', { class: 'list-head' }, h('h2', { text: 'Skipped' }), h('span', { text: String([...skips.values()].reduce((a, b) => a + b, 0)) })),
    h('ul', { class: 'run-warnings' }, ...[...skips].map(([why, n]) => h('li', { class: 'is-info', text: why + ': ' + n }))));
  out.push(h('p', { class: 'field-help', style: 'margin-top:12px', text: 'This creates draft quotes and products in Quoter and initiatives in ScalePad CS. Nothing is changed in CPQ. Anything migrated before is skipped, so a re-run only fills gaps.' }));
  return out;
}

function renderCpqResults() {
  const s = cpqState();
  const run = s.run;
  const results = s.results;
  const running = !!run?.running;
  const failed = results.filter((r) => r.outcome === 'failed' || r.outcome === 'partial');
  const createdBy = (k) => results.filter((r) => r.type === k && (r.outcome === 'created' || r.outcome === 'partial')).length;
  const already = results.filter((r) => r.outcome === 'skipped' && r.reason === 'already migrated').length;
  const linked = results.filter((r) => r.outcome === 'linked').length;
  const test = s.lastRunTest;
  setActionBar(running ? { actions: [{ label: run.stop ? 'Stopping…' : 'Stop', kind: 'secondary', disabled: run.stop, onClick: () => { run.stop = true; rerenderCpq(); } }] } : { actions: [
    failed.length || run?.paused ? { label: run?.paused ? 'Resume' : 'Retry ' + failed.length + ' record' + (failed.length === 1 ? '' : 's'), kind: test && !s.interrupted ? 'secondary' : 'primary', onClick: () => s.interrupted ? cpqResumeInterrupted() : cpqMigrate(run?.paused ? {} : { only: new Set(failed.map((r) => r.type + ':' + r.sourceId)) }) } : null,
    test && !s.interrupted ? { label: 'Migrate the rest', onClick: () => { s.settings.testRun = false; cpqSave(); cpqGo('review'); } } : null,
  ].filter(Boolean) });

  const sub = running ? (run.cooldown || 'Running · ' + run.done + ' of ' + run.total + ' done · ' + (CPQ_KIND_LABEL[run.kind] || '') + 's') + '. Keep this panel open; if it closes, open it and press Resume. Nothing is created twice.'
    : s.interrupted ? 'A migration was stopped partway, probably because the panel closed. Everything migrated so far is saved; press Resume to carry on. Nothing is created twice.'
    : run?.paused ? 'Paused. Everything migrated so far is saved; press Resume to carry on.'
    : !results.length ? 'Nothing has been migrated yet.'
    : (test ? 'Test run finished' : 'Finished') + (failed.length ? ' · ' + failed.length + ' record(s) need a look.' : '. Drafts are under Quotes › Drafts in Quoter.');
  const stats = [
    [createdBy('openquote'), 'draft quotes in Quoter'], [createdBy('template'), 'template drafts in Quoter'], [createdBy('quote'), 'initiatives in ScalePad CS'],
    [createdBy('product'), 'products added to Quoter'], [linked, 'products already in Quoter'], [already, 'migrated before'], [failed.length, 'need attention'],
  ].filter(([n]) => n);
  const tone = { created: 'chip-success', linked: 'chip-success', partial: 'chip-warn', failed: 'chip-danger', skipped: 'chip-neutral' };
  const label = { created: 'Done', linked: 'Reused', partial: 'Partial', failed: 'Failed', skipped: 'Skipped' };
  const order = { failed: 0, partial: 1, created: 2, linked: 3, skipped: 4 };
  const rows = results.slice().sort((a, b) => order[a.outcome] - order[b.outcome]);
  const limit = s.resultLimit || 40;
  return [
    h('p', { class: 'screen-sub', style: 'margin:0 0 12px', 'aria-live': 'polite', text: sub }),
    stats.length ? h('div', { class: 'stat-row' }, ...stats.map(([n, l]) => h('div', { class: 'stat' }, h('strong', { text: String(n) }), h('small', { text: l })))) : '',
    rows.length ? h('div', { class: 'list-head' }, h('h2', { text: 'Records' }), h('span', { text: String(rows.length) })) : '',
    h('div', { class: 'run-list', style: 'max-height:none; overflow:visible' }, ...rows.slice(0, limit).map((r) => {
      const notes = [...(r.friendly ? [r.friendly.title + '. ' + r.friendly.fix] : []), ...(r.outcome === 'skipped' && r.reason ? [r.reason.charAt(0).toUpperCase() + r.reason.slice(1) + '.'] : []), ...(r.notes || [])];
      return h('div', { class: 'run-item' },
        h('span', { class: 'review-main' }, h('strong', { text: r.name, style: 'white-space:normal' }), h('small', { text: CPQ_KIND_LABEL[r.type] + ' → ' + ({ product: 'Quoter item', openquote: 'Quoter draft', template: 'Quoter draft', quote: 'ScalePad CS initiative' })[r.type] })),
        h('span', { class: 'chip ' + (tone[r.outcome] || 'chip-neutral'), text: label[r.outcome] || r.outcome }),
        notes.length ? h('details', { class: 'q-weights', open: r.outcome === 'failed' || r.outcome === 'partial' }, h('summary', {}, notes.length + ' note(s)'),
          h('ul', { class: 'run-warnings' }, ...notes.map((n, i) => h('li', { class: i === 0 && r.friendly ? null : 'is-info', text: n }))),
          r.friendly?.detail ? h('button', { class: 'link-btn', type: 'button', style: 'margin-top:6px', onclick: async () => { await navigator.clipboard.writeText(r.name + '\n' + r.friendly.detail); showToast('Details copied.'); } }, 'Copy details') : '') : '');
    })),
    rows.length > limit ? h('button', { class: 'list-more', type: 'button', onclick: () => { s.resultLimit = limit + 40; rerenderCpq(); } }, 'Show more (' + (rows.length - limit) + ' left)') : '',
    running ? '' : h('div', { class: 'picker-actions', style: 'margin:12px 0' },
      results.length ? h('button', { class: 'btn btn-secondary btn-sm', type: 'button', onclick: cpqDownloadReport }, icon('doc'), 'Download report') : '',
      h('button', { class: 'link-btn', type: 'button', onclick: cpqStartOver }, 'Start over')),
    h('p', { class: 'field-help', text: 'Problems are also listed under Apps › Migration issues. What was migrated is recorded in Settings › Backup.' }),
  ];
}
