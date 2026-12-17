// ---------- Lifecycle Insights → ScalePad CS migration (side panel) ----------
// Reads each chosen LCI client from the signed-in LCI tab, turns its rich text into ScalePad CS
// documents, and sends it to the background worker, which writes with the API key in Settings.
// Destination clients are picked by hand (auto-matched by name), so a sandbox account works too.

const LCIM_PAIRS_KEY = 'lciMigratePairs';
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
      reportMatch: 'lackovic', run: null, results: {}, search: '', error: null, loadedPairs: false };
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

/** The chosen destination for an LCI client: a saved pick, else a same-name client. */
function lcimDest(mapping) {
  const m = lcimState();
  const id = String(mapping.lci_tenant_company_id);
  if (m.pairs[id] !== undefined) return m.pairs[id] ? (m.clients || []).find((c) => c.id === m.pairs[id]) || null : null;
  const n = window.Propel.normName;
  return (m.clients || []).find((c) => n(c.name) === n(mapping.lci_display_name)) || (m.clients || []).find((c) => n(c.name) === n(mapping.lm_display_name)) || null;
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
  const list = s.setup.mappings.filter((x) => m.selected.has(String(x.lci_tenant_company_id)));
  const jobs = list.map((x) => ({ mapping: x, dest: lcimDest(x) })).filter((j) => j.dest);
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
    const read = await lcirReadLci({ mode: 'migrate', companyId: job.mapping.lci_tenant_company_id, types, reportTemplateMatch: m.reportMatch || 'lackovic' });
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

// ----- Recommendation templates → initiative templates (account-wide) -----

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
    return h('section', { class: 'card' },
      h('h2', { class: 'card-title', text: 'Recommendation templates → initiative templates' }), intro,
      rt.error ? h('div', { class: 'callout callout-warn', style: 'margin-bottom:10px' }, icon('alert'), h('div', { text: rt.error })) : '',
      h('button', { class: 'btn btn-secondary btn-block', type: 'button', disabled: rt.loading, onclick: lcimLoadRecTemplates },
        icon('scan'), rt.loading ? 'Reading recommendation templates…' : 'Load recommendation templates'));
  }
  const selectable = rt.list.filter(lcimRtSelectable);
  const allOn = selectable.length && selectable.every((t) => rt.selected.has(t.tenant_project_template_id));
  const picked = rt.list.filter((t) => rt.selected.has(t.tenant_project_template_id) && lcimRtSelectable(t)).length;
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
  return h('section', { class: 'card' },
    h('div', { class: 'review-toolbar', style: 'margin-top:0' },
      h('h2', { class: 'card-title', text: 'Recommendation templates → initiative templates' }),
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
    out.push(h('section', { class: 'card' }, h('p', { class: 'muted', text: 'Load the Lifecycle Insights clients above to start.' })));
    return out;
  }
  const running = !!m.run?.running;

  if (m.run) {
    out.push(h('section', { class: 'card' },
      h('h2', { class: 'card-title', text: running ? 'Migrating…' : 'Last run' }),
      h('p', { class: 'muted small', text: m.run.done + ' of ' + m.run.total + ' client(s) done' + (m.run.current ? ' · ' + m.run.current : '') }),
      running ? h('button', { class: 'btn btn-secondary btn-sm', type: 'button', disabled: m.run.stop, onclick: () => { m.run.stop = true; rerenderLcir(); } }, m.run.stop ? 'Stopping after this client…' : 'Stop') : ''));
  }

  const results = Object.entries(m.results);
  if (results.length) {
    out.push(h('section', { class: 'card' },
      h('h2', { class: 'card-title', text: 'Results' }),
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
      })));
  }

  out.push(renderLcimRecTemplates());

  // Picker
  const n = window.Propel.normName;
  const q = n(m.search);
  const list = s.setup.mappings.filter((x) => !q || n(x.lci_display_name).includes(q) || n(x.lm_display_name).includes(q));
  const search = h('input', { class: 'input', type: 'search', placeholder: 'Filter clients…', 'aria-label': 'Filter Lifecycle Insights clients', value: m.search });
  search.addEventListener('input', () => {
    m.search = search.value; rerenderLcir();
    const a = document.querySelector('.lcim-search input'); if (a) { a.focus(); a.setSelectionRange(a.value.length, a.value.length); }
  });
  const typeChip = (t) => {
    const box = h('input', { type: 'checkbox', disabled: running });
    box.checked = m.types.has(t.id);
    box.addEventListener('change', () => { box.checked ? m.types.add(t.id) : m.types.delete(t.id); rerenderLcir(); });
    return h('label', { class: 'toggle-chip' + (running ? ' is-disabled' : '') }, box, t.label);
  };
  const match = h('input', { class: 'input', type: 'text', value: m.reportMatch, disabled: running, 'aria-label': 'Report Builder template name contains' });
  match.addEventListener('change', () => { m.reportMatch = match.value.trim() || 'lackovic'; });
  const ready = [...m.selected].filter((id) => lcimDest(s.setup.mappings.find((x) => String(x.lci_tenant_company_id) === id) || {})).length;

  out.push(h('section', { class: 'card' },
    h('h2', { class: 'card-title', text: 'Clients to migrate' }),
    renderLcirClientSource(),
    h('p', { class: 'muted small', text: 'Pick the ScalePad CS client each one goes into. Clients with the same name are matched for you; your picks are remembered.' }),
    m.loadingClients ? h('p', { class: 'muted small', text: 'Loading ScalePad CS clients…' }) : '',
    m.error ? h('div', { class: 'callout callout-warn' }, icon('alert'), h('div', { text: m.error })) : '',
    h('div', { class: 'type-grid' }, ...LCIM_TYPES.map(typeChip)),
    m.types.has('deliverables') ? h('label', { class: 'field' }, h('span', { class: 'small', text: 'Report Builder templates whose name contains' }), match) : '',
    h('div', { class: 'lcim-search client-search' }, search),
    list.length ? h('div', { style: 'display:flex;justify-content:space-between;align-items:center;margin:6px 0' },
      h('span', { class: 'muted small', text: m.selected.size + ' of ' + s.setup.mappings.length + ' selected' + (q ? ' · ' + list.length + ' match the filter' : '') }),
      h('button', { class: 'link-btn', type: 'button', disabled: running, onclick: () => {
        // Select all / Clear works on the clients the filter shows.
        const ids = list.map((x) => String(x.lci_tenant_company_id));
        const allOn = ids.every((id) => m.selected.has(id));
        for (const id of ids) allOn ? m.selected.delete(id) : m.selected.add(id);
        rerenderLcir();
      } }, list.every((x) => m.selected.has(String(x.lci_tenant_company_id))) ? 'Clear all' : (q ? 'Select all matching' : 'Select all'))) : '',
    !list.length ? h('p', { class: 'muted small', text: s.setup.mappings.length ? 'No client matches the filter.' : 'No clients to migrate.' }) : '',
    h('div', { class: 'lcir-clients' }, ...list.map((x) => {
      const id = String(x.lci_tenant_company_id);
      const box = h('input', { type: 'checkbox', 'aria-label': 'Migrate ' + x.lci_display_name, disabled: running });
      box.checked = m.selected.has(id);
      box.addEventListener('change', () => { box.checked ? m.selected.add(id) : m.selected.delete(id); rerenderLcir(); });
      const dest = lcimDest(x);
      const sel = h('select', { class: 'input input-sm', disabled: running || !m.clients, 'aria-label': 'ScalePad CS client for ' + x.lci_display_name },
        h('option', { value: '', text: '— not migrated —' }),
        ...(m.clients || []).map((c) => { const o = h('option', { value: c.id, text: c.name }); if (dest && dest.id === c.id) o.selected = true; return o; }));
      sel.addEventListener('change', async () => { await lcimSetPair(id, sel.value); rerenderLcir(); });
      const done = m.results[id];
      return h('div', { class: 'lcir-client lcim-row' }, box,
        h('span', {}, h('strong', { text: x.lci_display_name }), done ? h('small', { text: done.error ? ' · failed' : ' · migrated' }) : ''), sel);
    })),
    h('div', { class: 'picker-actions', style: 'margin-top:10px' },
      h('button', { class: 'btn btn-primary btn-block', type: 'button', disabled: running || !ready || !m.types.size, onclick: lcimStart },
        icon('swap'), running ? 'Migrating…' : 'Migrate ' + ready + ' client' + (ready === 1 ? '' : 's'))),
    h('p', { class: 'muted small', text: 'Re-running skips anything already migrated (tracked in this browser and included in Settings › Backup). After wiping a client in ScalePad CS, use “Forget migrated records” before migrating it again.' })));
  return out;
}
