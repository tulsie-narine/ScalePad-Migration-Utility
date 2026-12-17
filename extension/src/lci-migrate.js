// ---------- Lifecycle Insights → ScalePad CS migration (side panel) ----------
// Reads each chosen LCI client from the signed-in LCI tab, turns its rich text into ScalePad CS
// documents, and sends it to the background worker, which writes with the API key in Settings.
// Destination clients are picked by hand (auto-matched by name), so a sandbox account works too.

const LCIM_PAIRS_KEY = 'lciMigratePairs';
const LCIM_REPORTS_KEY = 'lciReportTemplatePicks'; // Report Builder template ids to rebuild as deliverables
const LCIM_TYPES = [
  { id: 'initiatives', label: 'Recommendations → initiatives' },
  { id: 'meetings', label: 'Business reviews + notes → meetings' },
  { id: 'agreements', label: 'Contracts → agreements' },
  { id: 'assetTypes', label: 'Asset type lifecycle → client hardware settings' },
  { id: 'assessments', label: 'Assessments (+ templates) → assessments' },
  { id: 'deliverables', label: 'Report Builder → deliverables' },
];

function lcimState() {
  const s = lcirState();
  if (!s.mig) {
    s.mig = { clients: null, loadingClients: false, pairs: {}, selected: new Set(), types: new Set(LCIM_TYPES.map((t) => t.id)),
      run: null, results: {}, search: '', error: null, loadedPairs: false,
      clientFilter: 'all', limit: 40, screen: null, destSearch: '', destLimit: 60, pendingSelect: null };
  }
  return s.mig;
}

async function lcimLoadClients() {
  const m = lcimState();
  m.loadingClients = true; m.error = null; rerenderLcir();
  const load = startLoad('lcim-load', { title: 'Loading ScalePad CS clients' });
  load.progress(0, 'Reading clients from ScalePad CS…');
  const res = await send({ type: 'LIST_LMX_CLIENTS' });
  m.loadingClients = false;
  if (res.ok) load.finish((res.data || []).length + ' clients loaded'); else load.fail('Could not load ScalePad CS clients · ' + (res.error || 'Unknown error'));
  if (res.ok) m.clients = (res.data || []).map((x) => ({ id: x.id, name: x.label || x.name || x.id })).sort((a, b) => a.name.localeCompare(b.name));
  else m.error = res.error || 'Could not load ScalePad CS clients.';
  if (!m.loadedPairs) {
    m.loadedPairs = true;
    m.pairs = (await chrome.storage.local.get(LCIM_PAIRS_KEY))[LCIM_PAIRS_KEY] || {};
  }
  rerenderLcir();
}

/**
 * The chosen destination for an LCI client: a saved pick, else the one ScalePad CS client of the
 * same name. Two destination clients sharing that name can't be told apart, so neither is used and
 * the client is left for the operator to choose, the way the tenant migration does it.
 */
function lcimDest(mapping) {
  const m = lcimState();
  const id = String(mapping.lci_tenant_company_id);
  if (m.pairs[id] !== undefined) return m.pairs[id] ? (m.clients || []).find((c) => c.id === m.pairs[id]) || null : null;
  const n = window.Propel.normName;
  const only = (name) => {
    const k = n(name);
    if (!k) return null;
    const hits = (m.clients || []).filter((c) => n(c.name) === k);
    return hits.length === 1 ? hits[0] : null;
  };
  return only(mapping.lci_display_name) || only(mapping.lm_display_name) || null;
}

/** The clients a run would actually copy: selected, and with somewhere to go. */
function lcimReady() {
  const s = lcirState();
  const m = lcimState();
  return (s.setup?.mappings || []).filter((x) => m.selected.has(String(x.lci_tenant_company_id)) && lcimDest(x));
}

/** Writes every pick at once, for the bulk actions over a filtered list. */
async function lcimSavePairs() {
  await chrome.storage.local.set({ [LCIM_PAIRS_KEY]: lcimState().pairs });
}

async function lcimSetPair(lciId, destId) {
  const m = lcimState();
  m.pairs[lciId] = destId || '';
  await chrome.storage.local.set({ [LCIM_PAIRS_KEY]: m.pairs });
}

const lcimDocJson = async (html) => {
  if (!html || !String(html).replace(/<[^>]*>|&nbsp;|\s/g, '')) return null;
  try { const doc = await window.Propel.htmlToDoc(html); return doc && doc.content?.length ? JSON.stringify(doc) : null; } catch (_e) { return null; }
};

async function lcimStart() {
  // Attachment files download from LCI's Amazon S3 bucket; ask while the click still counts as a user gesture.
  const s3 = chrome.permissions?.request ? chrome.permissions.request({ origins: ['https://lciweb-ue1-saved-reports.s3.amazonaws.com/*'] }).catch(() => false) : Promise.resolve(false);
  const s = lcirState();
  const m = lcimState();
  const jobs = lcimReady().map((x) => ({ mapping: x, dest: lcimDest(x) }));
  if (!jobs.length) { showToast('Pick at least one client with a ScalePad CS destination.'); return; }
  const types = [...m.types];
  const objects = Object.fromEntries(types.map((t) => [t, true]));
  if (!startJob('lci-migrate', {
    title: 'Lifecycle Insights migration',
    read: () => ({ running: !!m.run?.running, done: m.run?.done || 0, total: m.run?.total || 0,
      status: m.run?.running ? 'Client ' + Math.min(m.run.done + 1, m.run.total) + ' of ' + m.run.total + (m.run.current ? ' · ' + m.run.current.replace(/…$/, '') : '')
        : 'Finished · ' + (m.run?.done || 0) + ' of ' + (m.run?.total || 0) + ' clients' }),
    openDetails: () => { s.mode = 'migrate'; openSource('lifecycleinsights'); },
    isOpen: () => state.view === 'source' && state.sourceId === 'lifecycleinsights' && (s.mode || 'migrate') === 'migrate',
  })) return;
  m.run = { running: true, stop: false, done: 0, total: jobs.length, current: '' };
  rerenderLcir();
  for (const job of jobs) {
    if (m.run.stop) break;
    const lciId = String(job.mapping.lci_tenant_company_id);
    m.run.current = job.mapping.lci_display_name + ': reading Lifecycle Insights…';
    rerenderLcir();
    const read = await lcirReadLci({ mode: 'migrate', companyId: job.mapping.lci_tenant_company_id, types, reportTemplateIds: lcimRbPicked().map((t) => String(t.template_id)) });
    if (!read.ok) { m.results[lciId] = { dest: job.dest, error: read.error }; m.run.done++; if (read.auth) break; continue; }
    m.run.current = job.mapping.lci_display_name + ': preparing rich text…';
    rerenderLcir();
    for (const mt of read.meetings || []) for (const n of mt.notes || []) n.doc = await lcimDocJson(n.meeting_note);
    for (const p of read.initiatives || []) p.descriptionDoc = await lcimDocJson(p.description || p.project_description || p.notes || '');
    for (const rep of read.deliverables || []) for (const c of rep.components || []) if (c.type === 'wysiwyg') { c.doc = await lcimDocJson(c.html); delete c.html; }
    for (const mt of read.meetings || []) for (const n of mt.notes || []) if (n.doc) delete n.meeting_note;
    m.run.current = job.mapping.lci_display_name + ' → ' + job.dest.name + ': writing to ScalePad CS…';
    rerenderLcir();
    const res = await send({ type: 'LCIM_MIGRATE_CLIENT', dst: job.dest, lci: { companyId: job.mapping.lci_tenant_company_id, name: job.mapping.lci_display_name },
      data: read, objects, evaluatorId: state.config.evaluateUserId || null, ownerId: state.config.evaluateUserId || null });
    const readErrors = Object.entries(read.errors || {}).map(([t, e]) => 'Reading ' + t + ' from Lifecycle Insights: ' + e);
    m.results[lciId] = res.ok ? { dest: job.dest, ...res.data, errors: [...readErrors, ...(res.data.errors || [])], at: new Date().toISOString() } : { dest: job.dest, error: res.error };
    m.run.done++;
    rerenderLcir();
  }
  m.run.running = false;
  m.run.current = '';
  await recordEvent('Lifecycle Insights migration', m.run.done + ' client(s)').catch(() => {});
  rerenderLcir();
}

async function lcimForget(lciId) {
  const m = lcimState();
  const r = m.results[lciId];
  const dest = r?.dest || lcimDest(lcirState().setup.mappings.find((x) => String(x.lci_tenant_company_id) === lciId) || {});
  if (!dest) return;
  if (!confirm('Forget what was migrated into "' + dest.name + '"? Do this only after deleting those records in ScalePad CS (Client Clean Up). The next run creates everything again.')) return;
  const res = await send({ type: 'LCIM_FORGET_CLIENT', destClientId: dest.id });
  showToast(res.ok ? res.data + ' record(s) forgotten for ' + dest.name + '.' : (res.error || 'Could not clear the records.'));
  delete m.results[lciId];
  rerenderLcir();
}

// ----- Report Builder templates → deliverables: which ones (account-wide pick, remembered) -----

function lcimRb() {
  const m = lcimState();
  if (!m.rb) {
    m.rb = { list: null, loading: false, error: null, selected: new Set(), loadedPicks: false };
    chrome.storage.local.get(LCIM_REPORTS_KEY).then((r) => {
      for (const id of r[LCIM_REPORTS_KEY] || []) m.rb.selected.add(String(id));
      m.rb.loadedPicks = true; rerenderLcir();
    }).catch(() => { m.rb.loadedPicks = true; });
  }
  return m.rb;
}
const lcimRbSave = () => chrome.storage.local.set({ [LCIM_REPORTS_KEY]: [...lcimRb().selected] }).catch(() => {});

/** Picked templates that still exist in Lifecycle Insights (all picks until the list is loaded). */
function lcimRbPicked() {
  const rb = lcimRb();
  return rb.list ? rb.list.filter((t) => rb.selected.has(String(t.template_id))) : [...rb.selected].map((id) => ({ template_id: id }));
}

async function lcimLoadReportTemplates(fresh) {
  const rb = lcimRb();
  const companyId = lcirState().setup?.mappings?.[0]?.lci_tenant_company_id;
  rb.loading = true; rb.error = null; rerenderLcir();
  const res = await lcirReadLci({ mode: 'reportTemplates', companyId, fresh: !!fresh });
  rb.loading = false;
  if (!res.ok) rb.error = res.error || 'Could not read the Lifecycle Insights Report Builder templates.';
  else rb.list = (res.templates || []).slice().sort((a, b) => String(a.name).localeCompare(String(b.name)));
  rerenderLcir();
}

function renderLcimReportPicker(running) {
  const rb = lcimRb();
  const help = h('p', { class: 'field-help', text: 'Each template you pick becomes a deliverable for every selected client that uses it, built from the template\u2019s own sections. Pick none to skip deliverables.' });
  if (!rb.list) {
    if (!rb.loading && !rb.error) queueMicrotask(lcimLoadReportTemplates);
    return [help,
      rb.error ? h('div', { class: 'callout callout-warn', style: 'margin-top:10px' }, icon('alert'), h('div', { text: rb.error })) : '',
      h('button', { class: 'btn btn-secondary btn-block', type: 'button', style: 'margin-top:10px', disabled: rb.loading, onclick: () => lcimLoadReportTemplates(true) },
        icon('scan'), rb.loading ? 'Reading Report Builder templates…' : 'Load Report Builder templates')];
  }
  if (!rb.list.length) return [help, h('p', { class: 'muted small', text: 'No Report Builder templates in Lifecycle Insights.' })];
  const row = (t) => {
    const id = String(t.template_id);
    const box = h('input', { type: 'checkbox', 'aria-label': 'Select ' + t.name, disabled: running });
    box.checked = rb.selected.has(id);
    box.addEventListener('change', () => { box.checked ? rb.selected.add(id) : rb.selected.delete(id); lcimRbSave(); rerenderLcir(); });
    const meta = t.sections + ' section' + (t.sections === 1 ? '' : 's') + ' \u00b7 ' + (t.clients ? t.clients + ' client' + (t.clients === 1 ? '' : 's') : 'no clients yet');
    return h('label', { class: 'review-item q-item' + (box.checked ? ' is-selected' : '') },
      h('div', { class: 'review-top' }, box, h('span', { class: 'review-main' }, h('strong', { text: t.name }), h('small', { text: meta }))));
  };
  return [help,
    h('div', { class: 'list-head' },
      h('span', { class: 'muted small', text: lcimRbPicked().length + ' of ' + rb.list.length + ' selected' }),
      h('span', {},
        h('button', { class: 'link-btn', type: 'button', disabled: running, onclick: () => {
          const allOn = rb.list.every((t) => rb.selected.has(String(t.template_id)));
          for (const t of rb.list) allOn ? rb.selected.delete(String(t.template_id)) : rb.selected.add(String(t.template_id));
          lcimRbSave(); rerenderLcir();
        } }, rb.list.every((t) => rb.selected.has(String(t.template_id))) ? 'Clear all' : 'Select all'),
        h('span', { class: 'muted small', text: ' \u00b7 ' }),
        h('button', { class: 'link-btn', type: 'button', disabled: rb.loading || running, onclick: () => { rb.list = null; lcimLoadReportTemplates(true); } }, rb.loading ? 'Loading…' : 'Reload'))),
    h('div', { class: 'q-list' }, ...rb.list.map(row))];
}

// ----- Recommendation templates → initiative templates (account-wide) -----

/** Recommendation templates ticked and still creatable. */
function lcimRtPicked() {
  const rt = lcimRt();
  return (rt.list || []).filter((t) => rt.selected.has(t.tenant_project_template_id) && lcimRtSelectable(t)).length;
}

function lcimRt() {
  const m = lcimState();
  if (!m.rt) m.rt = { list: null, loading: false, error: null, existing: new Map(), selected: new Set(), results: {}, creating: false };
  return m.rt;
}

async function lcimLoadRecTemplates() {
  const rt = lcimRt();
  const companyId = lcirState().setup?.mappings?.[0]?.lci_tenant_company_id;
  rt.loading = true; rt.error = null; rerenderLcir();
  const [res, names] = await Promise.all([lcirReadLci({ mode: 'recTemplates', companyId }), send({ type: 'LIST_INITIATIVE_TEMPLATE_NAMES' })]);
  rt.loading = false;
  if (!res.ok) rt.error = res.error || 'Could not read the Lifecycle Insights recommendation templates.';
  else rt.list = (res.templates || []).slice().sort((a, b) => String(a.moniker).localeCompare(String(b.moniker)));
  if (names.ok) rt.existing = new Map(names.data.map((t) => [t.name.trim().toLowerCase(), t.id]));
  else if (!rt.error) rt.error = names.error || 'Could not list the ScalePad CS initiative templates.';
  rerenderLcir();
}

const lcimRtExisting = (t) => lcimRt().existing.get(String(t.moniker || '').trim().toLowerCase()) || null;
const lcimRtSelectable = (t) => !lcimRtExisting(t) && lcimRt().results[t.tenant_project_template_id]?.status !== 'created';

async function lcimCreateRecTemplates() {
  const rt = lcimRt();
  const items = rt.list.filter((t) => rt.selected.has(t.tenant_project_template_id) && lcimRtSelectable(t));
  if (!items.length) return;
  rt.creating = true;
  let created = 0;
  for (const t of items) {
    const id = t.tenant_project_template_id;
    rt.results[id] = { status: 'creating' };
    rerenderLcir();
    const res = await send({ type: 'LCIM_CREATE_INITIATIVE_TEMPLATE', template: t });
    if (res.ok) {
      rt.results[id] = { status: 'created', notes: res.data.notes || [] };
      rt.existing.set(String(t.moniker).trim().toLowerCase(), res.data.templateId);
      rt.selected.delete(id);
      if (!res.data.skipped) created++;
    } else rt.results[id] = { status: 'failed', error: res.error || 'Unknown error' };
  }
  rt.creating = false;
  rerenderLcir();
  if (created) await recordEvent('Created initiative templates', created + ' from Lifecycle Insights recommendation templates').catch(() => {});
  showToast(created + ' of ' + items.length + ' initiative template' + (items.length === 1 ? '' : 's') + ' created in ScalePad CS.');
}

function renderLcimRecTemplates() {
  const rt = lcimRt();
  const intro = h('p', { class: 'muted small', text: 'Each template you pick becomes an initiative template in ScalePad CS: name, description (as the executive summary), labor and materials as one-time costs, recurring charges as recurring costs, and priority as a tag. Templates whose name already exists in ScalePad CS are skipped.' });
  if (!rt.list) {
    return h('div', {},
      h('div', { class: 'list-head' }, h('h2', { text: 'Recommendation templates' })), intro,
      rt.error ? h('div', { class: 'callout callout-warn', style: 'margin-bottom:10px' }, icon('alert'), h('div', { text: rt.error })) : '',
      h('button', { class: 'btn btn-secondary btn-block', type: 'button', disabled: rt.loading, onclick: lcimLoadRecTemplates },
        icon('scan'), rt.loading ? 'Reading recommendation templates…' : 'Load recommendation templates'));
  }
  const selectable = rt.list.filter(lcimRtSelectable);
  const allOn = selectable.length && selectable.every((t) => rt.selected.has(t.tenant_project_template_id));
  const picked = lcimRtPicked();
  const row = (t) => {
    const id = t.tenant_project_template_id;
    const existing = lcimRtExisting(t);
    const r = rt.results[id];
    const locked = !!existing || r?.status === 'created';
    const box = h('input', { type: 'checkbox', 'aria-label': 'Select ' + t.moniker, disabled: locked || rt.creating });
    box.checked = rt.selected.has(id) && !locked;
    box.addEventListener('change', () => { box.checked ? rt.selected.add(id) : rt.selected.delete(id); rerenderLcir(); });
    let chip = '';
    if (r?.status === 'creating') chip = h('span', { class: 'chip chip-info', text: 'Creating…' });
    else if (r?.status === 'created') chip = h('span', { class: 'chip chip-success', title: (r.notes || []).join('\n'), text: 'Created' });
    else if (r?.status === 'failed') chip = h('span', { class: 'chip chip-danger', title: r.error, text: 'Failed' });
    else if (existing) chip = h('span', { class: 'chip chip-neutral', title: 'An initiative template with this name already exists in ScalePad CS.', text: 'In ScalePad CS' });
    else if (t.priority) chip = h('span', { class: 'chip ' + (/high|crit/i.test(t.priority) ? 'chip-warn' : 'chip-neutral'), text: String(t.priority).replace(/^./, (c) => c.toUpperCase()) });
    const costs = [Number(t.labor_cost) > 0 && 'Labor ' + formatMoney(Number(t.labor_cost)), Number(t.materials_cost) > 0 && 'Materials ' + formatMoney(Number(t.materials_cost)),
      (t.recurring || []).length && t.recurring.length + ' recurring charge' + (t.recurring.length === 1 ? '' : 's')].filter(Boolean).join(' · ') || 'No costs';
    return h('div', { class: 'review-item q-item' + (box.checked ? ' is-selected' : '') },
      h('div', { class: 'review-top' }, box,
        h('span', { class: 'review-main' }, h('strong', { text: t.moniker }), h('small', { text: costs + (t.description ? ' · ' + String(t.description).replace(/<[^>]*>/g, ' ').trim().slice(0, 80) : '') }),
          r?.status === 'failed' ? h('small', { class: 'muted', text: 'Failed: ' + r.error }) : ''),
        h('span', { class: 'row-end' }, chip)));
  };
  return h('div', {},
    h('div', { class: 'list-head' },
      h('h2', { text: 'Recommendation templates' }),
      h('button', { class: 'link-btn', type: 'button', disabled: rt.loading || rt.creating, onclick: () => { rt.list = null; lcimLoadRecTemplates(); } }, rt.loading ? 'Loading…' : 'Reload')),
    intro,
    rt.error ? h('div', { class: 'callout callout-warn', style: 'margin-bottom:10px' }, icon('alert'), h('div', { text: rt.error })) : '',
    !rt.list.length ? h('p', { class: 'muted small', text: 'No recommendation templates in Lifecycle Insights.' }) : '',
    selectable.length ? h('button', { class: 'link-btn', type: 'button', disabled: rt.creating,
      onclick: () => { for (const t of selectable) allOn ? rt.selected.delete(t.tenant_project_template_id) : rt.selected.add(t.tenant_project_template_id); rerenderLcir(); } }, allOn ? 'Clear' : 'Select all') : '',
    h('div', { class: 'q-list' }, ...rt.list.map(row)),
    h('div', { class: 'picker-actions', style: 'margin-top:10px' },
      h('button', { class: 'btn btn-primary btn-block', type: 'button', disabled: rt.creating || !picked, onclick: lcimCreateRecTemplates },
        icon('swap'), rt.creating ? 'Creating…' : 'Create ' + picked + ' initiative template' + (picked === 1 ? '' : 's'))));
}

function renderLcimPanel() {
  const s = lcirState();
  const m = lcimState();
  const out = [];
  if (!isConnected()) {
    out.push(h('div', { class: 'callout callout-warn' }, icon('alert'),
      h('div', {}, h('strong', { text: 'Add an API key first. ' }), 'Migration writes with the ScalePad CS API key in Settings, into the account that key belongs to (your sandbox, for testing).')));
    return out;
  }
  if (!state.config.evaluateUserId) {
    out.push(h('div', { class: 'callout callout-warn', style: 'margin-bottom:12px' }, icon('alert'),
      h('div', {}, 'Choose a default assigned user in Settings. It evaluates migrated assessments and owns migrated initiatives and meetings.')));
  }
  if (!m.clients && !m.loadingClients && !m.error) queueMicrotask(lcimLoadClients);
  if (!s.setup) {
    out.push(h('p', { class: 'muted', text: 'Load the Lifecycle Insights clients above to start.' }));
    return out;
  }
  const running = !!m.run?.running;

  if (m.run) {
    out.push(h('div', { class: 'list-head' }, h('h2', { text: running ? 'Migrating…' : 'Last run' }),
      h('span', { text: m.run.done + ' of ' + m.run.total + ' done' })),
      m.run.current ? h('p', { class: 'field-help', style: 'margin:0 2px 8px', text: m.run.current }) : '',
      running ? h('button', { class: 'btn btn-secondary btn-sm', type: 'button', disabled: m.run.stop, onclick: () => { m.run.stop = true; rerenderLcir(); } }, m.run.stop ? 'Stopping after this client…' : 'Stop') : '');
  }

  const results = Object.entries(m.results);
  if (results.length) {
    out.push(h('div', { class: 'list-head' }, h('h2', { text: 'Results' }),
      h('span', { text: results.length + ' client' + (results.length === 1 ? '' : 's') })),
      ...results.map(([lciId, r]) => {
        const mp = s.setup.mappings.find((x) => String(x.lci_tenant_company_id) === lciId);
        const counts = Object.entries(r.counts || {}).map(([t, c]) => typeof c === 'number' ? t + ': ' + c : t + ': ' + [c.created && c.created + ' created', c.updated && c.updated + ' updated', c.skipped && c.skipped + ' already there', c.failed && c.failed + ' failed'].filter(Boolean).join(', '));
        const det = h('details', { class: 'lcir-fold' },
          h('summary', {}, h('strong', { text: (mp?.lci_display_name || lciId) + ' → ' + (r.dest?.name || '?') }),
            h('small', { text: r.error ? 'Failed' : (r.errors?.length ? r.errors.length + ' error(s) · ' : '') + (r.warnings?.length || 0) + ' note(s)' })),
          r.error ? h('p', { class: 'callout callout-warn', text: r.error }) : '',
          counts.length ? h('ul', { class: 'small' }, ...counts.map((t) => h('li', { text: t }))) : '',
          (r.errors || []).length ? h('div', {}, h('strong', { class: 'small', text: 'Errors' }), h('ul', { class: 'small' }, ...r.errors.map((t) => h('li', { text: t })))) : '',
          (r.warnings || []).length ? h('div', {}, h('strong', { class: 'small', text: 'Notes' }), h('ul', { class: 'small muted' }, ...r.warnings.map((t) => h('li', { text: t })))) : '',
          h('button', { class: 'link-btn', type: 'button', disabled: running, onclick: () => lcimForget(lciId) }, 'Forget migrated records for this client'));
        return det;
      }));
  }

  // ----- What to migrate: its own screen, reached from a nav row -----
  const rt = lcimRt();
  out.push(h('div', { class: 'nav-list' },
    navRow({ iconName: 'gear', title: 'Migration settings',
      sub: m.types.size + ' of ' + LCIM_TYPES.length + ' data types' + (m.types.has('deliverables') ? ' \u00b7 ' + lcimRbPicked().length + ' report' + (lcimRbPicked().length === 1 ? '' : 's') : ''),
      subTone: m.types.size ? null : 'is-warn',
      onClick: () => lcimGo('settings') }),
    navRow({ iconName: 'layers', title: 'Recommendation templates',
      sub: rt.loading ? 'Loading…' : rt.error ? 'Could not load templates' : rt.list ? lcimRtPicked() + ' of ' + rt.list.length + ' selected' : 'Create initiative templates first',
      subTone: rt.error ? 'is-warn' : null,
      onClick: () => { lcimGo('rectemplates'); if (!rt.list && !rt.loading) lcimLoadRecTemplates(); } })));

  // ----- Clients -----
  const norm = window.Propel.normName;
  const q = norm(m.search);
  const all = s.setup.mappings;
  const searched = all.filter((x) => !q || norm(x.lci_display_name).includes(q) || norm(lcimDest(x)?.name || '').includes(q));
  const matchedAll = all.filter((x) => lcimDest(x)).length;
  const filter = m.clientFilter || 'all';
  const rows = searched.filter((x) => filter === 'all' || (filter === 'matched') === !!lcimDest(x));
  const limit = m.limit || 40;
  const shown = rows.slice(0, limit);
  const selectable = rows.filter((x) => lcimDest(x));
  const allShownOn = selectable.length && selectable.every((x) => m.selected.has(String(x.lci_tenant_company_id)));
  const ready = lcimReady().length;

  setActionBar(running ? null : {
    info: m.selected.size + ' selected',
    actions: [{ label: 'Migrate ' + ready + ' client' + (ready === 1 ? '' : 's'), disabled: !ready || !m.types.size,
      title: !m.types.size ? 'Choose what to migrate in Migration settings' : ready ? '' : 'Select at least one client with a destination', onClick: lcimStart }],
  });
  out.push(renderLcirClientSource(),
    h('div', { class: 'list-head' }, h('h2', { text: 'Clients' }),
      h('span', {}, m.selected.size + ' selected', selectable.length ? ' · ' : '',
        selectable.length ? h('button', { class: 'link-btn', type: 'button', disabled: running, title: 'Selects clients that have a destination' + (q || filter !== 'all' ? ', in this list' : ''), onclick: () => {
          for (const x of selectable) {
            const id = String(x.lci_tenant_company_id);
            allShownOn ? m.selected.delete(id) : m.selected.add(id);
          }
          rerenderLcir();
        } }, allShownOn ? 'Clear' : 'Select matched') : '')),
    h('div', { class: 'seg seg-3 seg-accent', role: 'tablist', 'aria-label': 'Show clients' },
      ...[['all', 'All', all.length], ['matched', 'Matched', matchedAll], ['unmatched', 'Unmatched', all.length - matchedAll]].map(([id, label, count]) => h('button', {
        class: 'seg-btn' + (filter === id ? ' is-active' : ''), type: 'button', role: 'tab', 'aria-selected': String(filter === id),
        onclick: () => { m.clientFilter = id; m.limit = 40; rerenderLcir(); } }, label, h('b', { text: String(count) })))),
    rows.length ? h('div', { class: 'list-head', style: 'margin-top:6px' },
      h('span', { class: 'field-help', text: 'Set desired action for the ' + rows.length + ' client' + (rows.length === 1 ? '' : 's') + ' shown:' }),
      h('span', {},
        h('button', { class: 'link-btn', type: 'button', disabled: running, title: 'Mark every listed client “Don’t migrate”', onclick: async () => {
          for (const x of rows) { m.pairs[String(x.lci_tenant_company_id)] = ''; m.selected.delete(String(x.lci_tenant_company_id)); }
          await lcimSavePairs();
          showToast(rows.length + ' client' + (rows.length === 1 ? '' : 's') + ' set to Don’t migrate.');
          rerenderLcir();
        } }, 'Don’t migrate'), ' · ',
        h('button', { class: 'link-btn', type: 'button', disabled: running, title: 'Remove manual choices and go back to name matching', onclick: async () => {
          for (const x of rows) delete m.pairs[String(x.lci_tenant_company_id)];
          await lcimSavePairs();
          showToast('Back to name matching for ' + rows.length + ' client' + (rows.length === 1 ? '' : 's') + '.');
          rerenderLcir();
        } }, 'Match by name'))) : '',
    searchBox(m.search, 'Search clients', (v) => { m.search = v; m.limit = 40; rerenderLcir(); }, 'lcim-clients'),
    m.loadingClients ? h('p', { class: 'muted small', text: 'Loading ScalePad CS clients…' }) : '',
    m.error ? h('div', { class: 'callout callout-warn' }, icon('alert'), h('div', { text: m.error })) : '',
    h('div', { class: 'pick-list' },
      ...shown.map(renderLcimClientRow),
      !rows.length ? h('p', { class: 'list-empty', text: m.search ? 'No client matches “' + m.search + '”.'
        : filter === 'matched' ? 'No client has a destination yet.'
        : filter === 'unmatched' ? 'Every client has a destination.'
        : 'Lifecycle Insights has no clients to migrate.' }) : '',
      rows.length > limit ? h('button', { class: 'list-more', type: 'button', onclick: () => { m.limit = limit + 40; rerenderLcir(); } }, 'Show more (' + (rows.length - limit) + ' left)') : ''),
    h('p', { class: 'field-help', style: 'margin:10px 2px 0', text: 'Re-running skips anything already migrated (tracked in this browser and included in Settings › Backup). After wiping a client in ScalePad CS, use “Forget migrated records” before migrating it again.' }));
  return out;
}

/** One client: where it goes, how that was decided, and what the last run did with it. */
function renderLcimClientRow(mapping) {
  const m = lcimState();
  const id = String(mapping.lci_tenant_company_id);
  const dest = lcimDest(mapping);
  const running = !!m.run?.running;
  const box = h('input', { type: 'checkbox', 'aria-label': 'Migrate ' + mapping.lci_display_name, disabled: running });
  box.checked = m.selected.has(id) && !!dest;
  box.addEventListener('change', () => {
    // Nowhere to put it yet: choose that first, and tick it once chosen.
    if (box.checked && !dest) { m.pendingSelect = id; lcimGoDest(id); return; }
    box.checked ? m.selected.add(id) : m.selected.delete(id);
    rerenderLcir();
  });
  const done = m.results[id];
  const how = m.pairs[id] ? 'Set by you' : 'Matched by name';
  const ran = done ? ' · ' + (done.error ? 'failed' : 'migrated') : '';
  return h('div', { class: 'pick-row' },
    h('label', { class: 'pick-check' }, box),
    h('button', { class: 'pick-main', type: 'button', disabled: running,
      'aria-label': mapping.lci_display_name + ': destination ' + (dest ? dest.name : 'not chosen') + '. Change destination',
      onclick: () => lcimGoDest(id) },
      dest
        ? h('span', {}, h('strong', { class: 'pair' },
            h('span', { text: mapping.lci_display_name }),
            h('span', { class: 'pair-arrow', 'aria-hidden': 'true', text: ' → ' }),
            h('span', { text: dest.name })),
          h('small', { class: done?.error ? 'is-warn' : null, text: how + ran }))
        : h('span', {}, h('strong', { text: mapping.lci_display_name }),
          h('small', { class: m.pairs[id] === '' ? null : 'is-warn', text: (m.pairs[id] === '' ? 'Not migrated' : 'Choose destination') + ran })),
      icon('chevron')));
}

/** Open one of the migrate drill-downs: 'settings', or 'dest:<lci client id>'. */
function lcimGo(screen) {
  const m = lcimState();
  m.screen = screen;
  m.destSearch = '';
  m.destLimit = 60;
  rerenderLcir();
  $('main').scrollTop = 0;
}
const lcimGoDest = (lciId) => lcimGo('dest:' + lciId);

/** Back to the client list, dropping anything the drill-down was holding. */
function lcimCloseDest() {
  const m = lcimState();
  m.screen = null;
  m.pendingSelect = null;
  m.destSearch = '';
  rerenderLcir();
  $('main').scrollTop = 0;
}

/** Recommendation templates, as a screen rather than a block above the client list. */
function renderLcimRecTemplatesScreen() {
  setActionBar({ info: lcimRtPicked() + ' selected', actions: [{ label: 'Done', onClick: lcimCloseDest }] });
  return [renderLcimRecTemplates()];
}

/** What to copy, and the Report Builder name filter: its own screen, as in the tenant migration. */
function renderLcimSettings() {
  const m = lcimState();
  const running = !!m.run?.running;
  const typeChip = (x) => {
    const box = h('input', { type: 'checkbox', disabled: running });
    box.checked = m.types.has(x.id);
    box.addEventListener('change', () => { box.checked ? m.types.add(x.id) : m.types.delete(x.id); rerenderLcir(); });
    return h('label', { class: 'toggle-chip' + (running ? ' is-disabled' : '') }, box, x.label);
  };
  const allOn = LCIM_TYPES.every((x) => m.types.has(x.id));
  setActionBar({ info: m.types.size + ' selected', actions: [{ label: 'Done', onClick: lcimCloseDest }] });
  return [
    h('p', { class: 'screen-sub', text: 'What is copied for every client you select. Records already migrated are skipped, so a re-run only fills gaps.' }),
    h('section', { class: 'settings-group' },
      h('div', { class: 'list-head', style: 'margin-top:0' }, h('h2', { text: 'Client data' }),
        h('button', { class: 'link-btn', type: 'button', disabled: running, onclick: () => {
          for (const x of LCIM_TYPES) allOn ? m.types.delete(x.id) : m.types.add(x.id);
          rerenderLcir();
        } }, allOn ? 'Clear all' : 'Select all')),
      h('div', { class: 'chip-grid' }, ...LCIM_TYPES.map(typeChip))),
    m.types.has('deliverables') ? h('section', { class: 'settings-group' },
      h('h2', { text: 'Report Builder templates' }),
      ...renderLcimReportPicker(running)) : '',
  ];
}

/**
 * Which ScalePad CS client one Lifecycle Insights client is copied into. Mirrors the tenant
 * migration's destination screen: a search, "Don't migrate", then every destination client.
 */
function renderLcimDestPick(lciId) {
  const s = lcirState();
  const m = lcimState();
  const mapping = (s.setup?.mappings || []).find((x) => String(x.lci_tenant_company_id) === String(lciId));
  if (!mapping) { queueMicrotask(lcimCloseDest); return []; }
  const current = lcimDest(mapping);
  const norm = window.Propel.normName;
  const q = norm(m.destSearch || '');
  const dests = (m.clients || []).filter((d) => !q || norm(d.name).includes(q));
  const limit = m.destLimit || 60;
  const choose = async (destId) => {
    await lcimSetPair(lciId, destId);
    if (destId && (m.pendingSelect === String(lciId) || m.selected.has(String(lciId)))) m.selected.add(String(lciId));
    if (!destId) m.selected.delete(String(lciId));
    lcimCloseDest();
  };
  // What is ticked is what was decided, not what resolving it produced: a client nobody has chosen
  // for, and that no name matched, has nothing ticked rather than appearing set to Don't migrate.
  const picked = m.pairs[String(lciId)];
  const chosen = picked === '' ? null : picked || (current ? current.id : undefined);
  const row = (id, title, sub, extra = '') => h('div', { class: 'pick-row is-plain' + extra + (chosen === id ? ' is-chosen' : '') },
    h('span', { class: 'pick-icon' }, h('span', { class: 'pick-radio' })),
    h('button', { class: 'pick-main', type: 'button', 'aria-pressed': String(chosen === id), onclick: () => choose(id) },
      h('span', {}, h('strong', { text: title }), sub ? h('small', { text: sub }) : ''), ''));
  setActionBar({ actions: [{ label: 'Cancel', kind: 'secondary', onClick: lcimCloseDest }] });
  return [
    h('p', { class: 'screen-sub', text: 'Where ' + mapping.lci_display_name + ' is copied to in the ScalePad CS account your API key belongs to.' }),
    searchBox(m.destSearch || '', 'Search ScalePad CS clients', (v) => { m.destSearch = v; m.destLimit = 60; rerenderLcir(); }, 'lcim-dest'),
    h('div', { class: 'pick-list' },
      q ? '' : row(null, 'Don’t migrate', 'Leave this client out', ' is-skip'),
      ...dests.slice(0, limit).map((d) => row(d.id, d.name, current?.id === d.id && !picked ? 'Matched by name' : '')),
      !dests.length ? h('p', { class: 'list-empty', text: m.clients ? 'No ScalePad CS client matches.' : 'Loading ScalePad CS clients…' }) : '',
      dests.length > limit ? h('button', { class: 'list-more', type: 'button', onclick: () => { m.destLimit = limit + 60; rerenderLcir(); } }, 'Show more (' + (dests.length - limit) + ' left)') : ''),
  ];
}
