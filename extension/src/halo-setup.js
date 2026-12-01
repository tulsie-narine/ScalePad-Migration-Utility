// Send to Account Manager setup for Halo PSA (service worker side).
// Installs, into the customer's Halo tenant, the ticket button that hands a ticket to the client's
// account team as a ScalePad CS task. Built from Halo's own exports of a working setup
// (extension/halo/*.json) and verified against Halo's API:
//   role field (FieldInfo) → on chosen ticket types (TicketType) → button (Outcome) → allowed on
//   workflows (Workflow) → ScalePad API integration + 3 methods (CustomIntegration) → runbook
//   (Webhook) → trigger (Notification: "Action added by agent" for that button → runbook).
// Every task lands on the matching client: the runbook looks the ScalePad CS client up by the
// ticket's Halo client name each time. Nothing is mapped to one fixed client.
//
// Re-runs reuse what exists (matched by name). Ticket types and workflows are saved before they are
// changed, and everything created is recorded per tenant so Uninstall can remove it in the right order.

const HALO_CREDS_KEY = 'haloSetupCredentials';   // chrome.storage.session only
const HALO_STATE_KEY = 'haloSetupState';         // chrome.storage.local: per-tenant created ids + backups
const HALO_NAMES = {
  field: 'csTaskAssigneeRole',                   // Halo stores it as CFcsTaskAssigneeRole
  fieldLabel: 'Assign ScalePad CS task to',
  action: 'Sent to Account Manager',
  button: 'Send to Account Manager',
  integration: 'ScalePad API',
  runbook: 'Send to Account Manager - ScalePad CS Task',
};
const HALO_NOTE_FIELD_ID = 90;                   // Halo's built-in "Note" field

let haloToken = null; // { value, exp, base }

function haloBase(url) {
  const u = new URL(/^https?:\/\//i.test(url) ? url : 'https://' + url);
  if (!/\.halopsa\.com$/i.test(u.hostname)) throw new Error('Enter your Halo address, for example https://yourcompany.halopsa.com');
  return 'https://' + u.hostname;
}

async function haloCreds() {
  const { [HALO_CREDS_KEY]: c } = await chrome.storage.session.get(HALO_CREDS_KEY);
  if (!c?.clientId) throw new Error('Connect Halo first.');
  return c;
}

async function haloMint(c) {
  const res = await fetch(c.base + '/auth/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: c.clientId, client_secret: c.clientSecret, scope: 'all' }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) {
    throw new Error('Halo did not accept these credentials (HTTP ' + res.status + (data.error_description ? ': ' + data.error_description : data.error ? ': ' + data.error : '') + '). Use a Halo API application with "Client ID and Secret (Services)" and the "all" permission.');
  }
  return { value: data.access_token, exp: Date.now() + ((Number(data.expires_in) || 3600) - 120) * 1000, base: c.base };
}

async function haloApi(method, path, body, { retry = true } = {}) {
  if (!haloToken || haloToken.exp < Date.now()) haloToken = await haloMint(await haloCreds());
  const res = await fetch(haloToken.base + '/api' + path, {
    method,
    headers: { Authorization: 'Bearer ' + haloToken.value, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 401 && retry) { haloToken = null; return haloApi(method, path, body, { retry: false }); }
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) {
    const detail = typeof data === 'string' ? data : data?.Message || data?.message || JSON.stringify(data);
    throw new Error('Halo ' + method + ' ' + path.split('?')[0] + ' -> ' + res.status + ': ' + String(detail || '').slice(0, 300));
  }
  return data;
}
const haloOne = (x) => (Array.isArray(x) ? x[0] : x);
const haloList = (x, key) => (Array.isArray(x) ? x : x?.[key] || x?.records || []);
const hNorm = (s) => String(s || '').trim().toLowerCase();
const hStrip = (o, keys) => { const c = { ...o }; for (const k of keys) delete c[k]; return c; };
const uuid = () => crypto.randomUUID();

async function haloTemplate(name) {
  const res = await fetch(chrome.runtime.getURL('halo/' + name));
  return res.json();
}

async function haloStateAll() {
  const { [HALO_STATE_KEY]: s } = await chrome.storage.local.get(HALO_STATE_KEY);
  return s || {};
}
async function haloState(base) { return (await haloStateAll())[base] || { created: {}, backups: { ticketTypes: {}, workflows: {} } }; }
async function haloSaveState(base, st) {
  const all = await haloStateAll();
  all[base] = st;
  await chrome.storage.local.set({ [HALO_STATE_KEY]: all });
}

// ---------- connect ----------

async function haloConnect({ url, clientId, clientSecret }) {
  const c = { base: haloBase(url), clientId: String(clientId || '').trim(), clientSecret: String(clientSecret || '').trim() };
  if (!c.clientId || !c.clientSecret) throw new Error('Paste the Halo client ID and client secret.');
  haloToken = await haloMint(c);
  await chrome.storage.session.set({ [HALO_CREDS_KEY]: c });
  const types = haloList(await haloApi('GET', '/TicketType?showall=true'), 'tickettypes');
  return { connected: true, base: c.base, ticketTypes: types.length };
}
async function haloDisconnect() { haloToken = null; await chrome.storage.session.remove(HALO_CREDS_KEY); return { connected: false }; }
async function haloStatus() {
  const { [HALO_CREDS_KEY]: c } = await chrome.storage.session.get(HALO_CREDS_KEY);
  return { connected: !!c?.clientId, base: c?.base || '' };
}

// ---------- scan: what exists, what pairs, what to choose ----------

async function haloFindExisting() {
  const fields = haloList(await haloApi('GET', '/FieldInfo?includevalues=true'), 'fields');
  const field = fields.find((f) => hNorm(f.name) === hNorm('CF' + HALO_NAMES.field)) || null;
  const outcomes = haloList(await haloApi('GET', '/Outcome?search=' + encodeURIComponent(HALO_NAMES.action)), 'outcomes');
  const action = outcomes.find((o) => hNorm(o.outcome) === hNorm(HALO_NAMES.action)) || null;
  const integrations = haloList(await haloApi('GET', '/CustomIntegration'), 'integrations');
  const integration = integrations.find((i) => hNorm(i.name) === hNorm(HALO_NAMES.integration) && /api\.scalepad\.com/i.test(i.resourcebaseurl || '')) || null;
  const runbooks = haloList(await haloApi('GET', '/Webhook?type=1'), 'webhooks');
  const runbook = runbooks.find((r) => hNorm(r.name) === hNorm(HALO_NAMES.runbook)) || null;
  return { field, action, integration, runbook };
}

async function haloScan() {
  const { base } = await haloCreds();
  const [types, workflows, existing] = await Promise.all([
    haloApi('GET', '/TicketType?showall=true').then((r) => haloList(r, 'tickettypes')),
    haloApi('GET', '/Workflow').then((r) => haloList(r, 'workflows')),
    haloFindExisting(),
  ]);
  // Halo clients, all pages.
  const haloClients = [];
  for (let page = 1; page <= 50; page++) {
    const r = await haloApi('GET', '/Client?pageinate=true&page_size=100&page_no=' + page + '&includeinactive=false');
    const rows = haloList(r, 'clients');
    haloClients.push(...rows);
    if (rows.length < 100) break;
  }
  // ScalePad CS side, through the same lookup the runbook uses.
  const spClients = await allLmxClients();
  const spRoles = haloList(await lmxFetch('/app/v1/account-team/roles'), 'data').map((r) => r.role_label).filter(Boolean);
  const exact = new Set(spClients.map((c) => c.label));
  const loose = new Map(spClients.map((c) => [hNorm(c.label), c.label]));
  const paired = []; const nearMiss = []; const unpaired = [];
  for (const c of haloClients.filter((x) => !x.inactive)) {
    if (exact.has(c.name)) paired.push(c.name);
    else if (loose.has(hNorm(c.name))) nearMiss.push({ halo: c.name, scalepad: loose.get(hNorm(c.name)) });
    else unpaired.push(c.name);
  }
  // Which ticket types already carry the field, and which workflow each uses.
  const typeDetails = [];
  for (const t of types.filter((x) => x.use !== false)) {
    const d = await haloApi('GET', '/TicketType/' + t.id + '?includedetails=true').catch(() => null);
    typeDetails.push({ id: t.id, name: t.name, workflowId: d?.workflow_id || 0, hasField: !!(existing.field && (d?.fields || []).some((f) => f.fieldid === existing.field.id)) });
  }
  const state = await haloState(base);
  return {
    base,
    existing: {
      field: existing.field ? { id: existing.field.id, values: (existing.field.values || []).map((v) => v.name) } : null,
      action: existing.action ? { id: existing.action.id } : null,
      integration: existing.integration ? { id: existing.integration.id } : null,
      runbook: existing.runbook ? { id: existing.runbook.id, active: existing.runbook.active } : null,
      installedByUtility: Object.keys(state.created || {}).length > 0,
    },
    pairing: { halo: haloClients.length, paired: paired.length, nearMiss, unpaired },
    roles: spRoles,
    ticketTypes: typeDetails,
    workflows: workflows.map((w) => ({ id: w.id, name: w.name })),
  };
}

// ---------- set up ----------

async function haloSetup({ ticketTypeIds = [], workflowIds = [], roles = [], dryRun = false }) {
  const { base } = await haloCreds();
  const st = await haloState(base);
  const plan = [];
  const notes = [];
  const say = (step, what) => plan.push({ step, what });
  const existing = await haloFindExisting();
  if (!roles.length) throw new Error('Choose at least one ScalePad CS role for the dropdown.');
  if (!ticketTypeIds.length) throw new Error('Choose at least one ticket type for the button.');

  // 1. Role field
  let field = existing.field;
  if (field) {
    const have = new Set((field.values || []).map((v) => hNorm(v.name)));
    const missing = roles.filter((r) => !have.has(hNorm(r)));
    say('Role field', missing.length ? 'Add ' + missing.join(', ') + ' to the existing dropdown' : 'Already set up');
    if (!dryRun && missing.length) {
      const full = await haloApi('GET', '/FieldInfo/' + field.id + '?includedetails=true');
      await haloApi('POST', '/FieldInfo', [{ ...full, values: [...(full.values || []), ...missing.map((name) => ({ name }))] }]);
    }
  } else {
    say('Role field', 'Create "' + HALO_NAMES.fieldLabel + '" with ' + roles.join(', '));
    if (!dryRun) {
      // Built from a working field's own settings (standard drop-down, agents only); a bare
      // create leaves the input type unset and Halo renders it with no label or values.
      const fieldTpl = await haloTemplate('send-to-am-field.json');
      // Halo only registers a field's label for the ticket screens when the label is *changed*
      // on an existing field; a label set at create time shows as "!#?UnknownString?#!" with no
      // options. So create with a temporary label, then rename it to the real one (verified live).
      field = haloOne(await haloApi('POST', '/FieldInfo', [{ ...fieldTpl, name: HALO_NAMES.field, label: HALO_NAMES.fieldLabel + ' (setting up)', values: roles.map((name) => ({ name })) }]));
      st.created.field = field.id;
      await haloSaveState(base, st);
      // Rename to the real label, and default to Account Manager (or the first role) as the hand-built field does.
      const full = await haloApi('GET', '/FieldInfo/' + field.id + '?includedetails=true');
      const def = (full.values || []).find((v) => hNorm(v.name) === 'account manager') || (full.values || [])[0];
      await haloApi('POST', '/FieldInfo', [{ ...full, label: HALO_NAMES.fieldLabel, ...(def ? { defaultvalue: String(def.id) } : {}) }]);
      field = { ...field, name: full.name };
    }
  }

  const actionTpl = await haloTemplate('send-to-am-action.json');

  // 2. Field on each chosen ticket type (backed up first)
  for (const id of ticketTypeIds) {
    const t = await haloApi('GET', '/TicketType/' + id + '?includedetails=true');
    if (field?.id && (t.fields || []).some((f) => f.fieldid === field.id)) { say('Ticket type', t.name + ': field already on it'); continue; }
    say('Ticket type', t.name + ': add the role field');
    if (dryRun) continue;
    if (!st.backups.ticketTypes[id]) { st.backups.ticketTypes[id] = t; await haloSaveState(base, st); }
    const seq = Math.max(0, ...(t.fields || []).map((f) => f.seq || 0)) + 1;
    await haloApi('POST', '/TicketType', [{ ...t, fields: [...(t.fields || []), { ...actionTpl._ticketTypeFieldEntry, fieldid: field.id, seq }] }]);
  }

  // 3. The button (Outcome)
  let action = existing.action;
  if (action) say('Button', '"' + HALO_NAMES.button + '" already exists; ticket types updated');
  else say('Button', 'Create "' + HALO_NAMES.button + '" (private note + role, required)');
  if (!dryRun) {
    const tickettypes = ticketTypeIds.map((v) => ({ value: String(v) }));
    if (action) {
      const full = await haloApi('GET', '/Outcome/' + action.id + '?includedetails=true');
      const haveTypes = new Set((full.tickettypes || []).map((x) => String(x.value)));
      const merged = [...(full.tickettypes || []), ...tickettypes.filter((x) => !haveTypes.has(x.value))];
      if (merged.length !== (full.tickettypes || []).length) await haloApi('POST', '/Outcome', [{ ...full, tickettypes: merged }]);
    } else {
      const body = { ...hStrip(actionTpl, ['_roleFieldEntry', '_ticketTypeFieldEntry']), outcome: HALO_NAMES.action, buttonname: HALO_NAMES.button, hidefromuser: true, tickettypes,
        fields: [...actionTpl.fields, { ...actionTpl._roleFieldEntry, fieldid: field.id }] };
      action = haloOne(await haloApi('POST', '/Outcome', [body]));
      st.created.action = action.id;
      await haloSaveState(base, st);
    }
  }

  // 4. Allow the button on each chosen workflow's start step (backed up first)
  for (const id of workflowIds) {
    const w = await haloApi('GET', '/Workflow/' + id + '?includedetails=true');
    const start = (w.steps || []).find((s) => s.isstart) || (w.steps || [])[0];
    if (!start) { notes.push('Workflow ' + w.name + ' has no steps; the button was not added to it.'); continue; }
    if (action?.id && (start.actions || []).some((a) => a.action_id === action.id)) { say('Workflow', w.name + ': button already allowed'); continue; }
    say('Workflow', w.name + ': allow the button on "' + start.name + '"');
    if (dryRun) continue;
    if (!st.backups.workflows[id]) { st.backups.workflows[id] = w; await haloSaveState(base, st); }
    start.actions = [...(start.actions || []), { flow_id: w.id, flow_type: 1, start_step: start.step_id, end_step: start.step_id, action_type: 1, action_id: action.id, action_name: HALO_NAMES.button, action_outcome: HALO_NAMES.action, use_work_hours: true, seq: (start.actions || []).length + 1, approval_result: -1, conditions: [], conditions_exec: [], group_restrictions: [] }];
    await haloApi('POST', '/Workflow', [w]);
  }

  // 5. ScalePad API integration + methods
  const integTpl = await haloTemplate('scalepad-api-integration.json');
  let integration = existing.integration;
  let methods = [];
  if (integration) {
    const full = await haloApi('GET', '/CustomIntegration/' + integration.id + '?includedetails=true');
    methods = full.methods || haloList(await haloApi('GET', '/CustomIntegrationMethod?integration_id=' + integration.id).catch(() => []), 'methods').filter((m) => m.integration_id === integration.id);
    const have = new Set(methods.map((m) => hNorm(m.name)));
    const missing = integTpl.methods.filter((m) => !have.has(hNorm(m.name)));
    say('Integration', '"' + HALO_NAMES.integration + '" exists' + (missing.length ? '; add ' + missing.map((m) => m.name).join(', ') : ''));
    if (!dryRun && missing.length) {
      await haloApi('POST', '/CustomIntegration', [{ ...full, methods: [...methods, ...missing.map((m) => ({ ...hStrip(m, ['id', 'integration_id', 'integration_name', 'integration_baseurl', 'full_name']), guid: uuid() }))] }]);
      const again = await haloApi('GET', '/CustomIntegration/' + integration.id + '?includedetails=true');
      methods = again.methods || methods;
    }
  } else {
    say('Integration', 'Create "' + HALO_NAMES.integration + '" (api.scalepad.com, x-api-key) with 3 methods');
    if (!dryRun) {
      const key = (await getConfig()).apiKey;
      integration = haloOne(await haloApi('POST', '/CustomIntegration', [{
        // The header value is written through new_client_secret (what Halo's own form posts);
        // client_secret is ignored and leaves Halo sending an invalid key (401).
        ...hStrip(integTpl, ['id', 'guid']), guid: uuid(), name: HALO_NAMES.integration, new_client_secret: key,
        methods: integTpl.methods.map((m) => ({ ...hStrip(m, ['id', 'integration_id', 'integration_name', 'integration_baseurl', 'full_name']), guid: uuid() })),
      }]));
      st.created.integration = integration.id;
      await haloSaveState(base, st);
      const full = await haloApi('GET', '/CustomIntegration/' + integration.id + '?includedetails=true');
      methods = full.methods || haloList(await haloApi('GET', '/CustomIntegrationMethod?integration_id=' + integration.id).catch(() => []), 'methods').filter((m) => m.integration_id === integration.id);
      notes.push('The ScalePad API key from Settings was sent to the integration. Halo never shows it back, so the test ticket is what confirms it.');
    }
  }

  // 6. Runbook, steps re-pointed at this tenant's methods
  const rbTpl = await haloTemplate('send-to-am-runbook.json');
  let runbook = existing.runbook;
  if (runbook) say('Runbook', '"' + HALO_NAMES.runbook + '" already exists');
  else {
    say('Runbook', 'Create "' + HALO_NAMES.runbook + '" (pair client by name → account team → task)');
    if (!dryRun) {
      const tplMethods = integTpl.methods;
      let text = JSON.stringify(rbTpl);
      for (const tm of tplMethods) {
        const live = methods.find((m) => hNorm(m.name) === hNorm(tm.name));
        if (!live?.guid) throw new Error('The integration is missing the method "' + tm.name + '".');
        text = text.split(tm.guid).join(live.guid);
      }
      for (const s of rbTpl.steps) text = text.split(s.guid).join(uuid());
      const rb = JSON.parse(text);
      const vars = rb.input_variables.map((v) => {
        const c = hStrip(v, ['id', 'guid', 'runbook_id']);
        if (c.key === 'halo_link') c.value = base + '/ticket?id=<<ticket^id>>';
        // Read the role from the field this setup actually uses (Halo names it CF + field name).
        if (c.key === 'cs_role') c.value = '<<' + (field?.name || 'CF' + HALO_NAMES.field) + '!>>';
        return c;
      });
      runbook = haloOne(await haloApi('POST', '/Webhook', [{
        ...hStrip(rb, ['id', '___loaded_at', 'last_status', 'average_steps_executed', 'max_steps_executed', 'average_execution_time', 'max_execution_time', 'run_count_hour', 'run_count_day', 'run_count_week']),
        name: HALO_NAMES.runbook, events: [], input_variables: vars, steps: rb.steps.map((s) => hStrip(s, ['fdid'])),
        notify_on_failure_tech: 0, notify_on_failure_template: 0, active: true, disabled: false,
      }]));
      st.created.runbook = runbook.id;
      await haloSaveState(base, st);
    }
  }

  // 7. Trigger: "Action added by agent" for the button → the runbook
  if (!dryRun && runbook?.id && action?.id) {
    const full = await haloApi('GET', '/Webhook/' + runbook.id + '?includedetails=true');
    const has = (full.events || []).some((e) => Number(e.value1) === Number(action.id));
    say('Trigger', has ? 'Already starts the runbook' : 'Start the runbook when an agent uses the button');
    if (!has) {
      const evTpl = rbTpl.events[0];
      const n = haloOne(await haloApi('POST', '/Notification', [{ ...hStrip(evTpl, ['id', 'guid', 'name', 'emailtemplate_guid', 'emailtemplate_id']), webhook_id: runbook.id, value1: action.id }]));
      st.created.notification = n.id;
      await haloSaveState(base, st);
    }
  } else if (dryRun) {
    let has = false;
    if (runbook?.id && action?.id) {
      const full = await haloApi('GET', '/Webhook/' + runbook.id + '?includedetails=true').catch(() => null);
      has = (full?.events || []).some((e) => Number(e.value1) === Number(action.id));
    }
    say('Trigger', has ? 'Already starts the runbook' : 'Start the runbook when an agent uses the button');
  }

  if (!dryRun) { st.installedAt = new Date().toISOString(); await haloSaveState(base, st); }
  return { plan, notes, dryRun };
}

// ---------- uninstall: reverse order, restore what was changed ----------

async function haloUninstall() {
  const { base } = await haloCreds();
  const st = await haloState(base);
  const done = []; const errors = [];
  const del = async (label, path) => { try { await haloApi('DELETE', path); done.push(label); } catch (e) { errors.push(label + ': ' + e.message); } };
  if (st.created.notification) await del('Trigger', '/Notification/' + st.created.notification);
  if (st.created.runbook) await del('Runbook', '/Webhook/' + st.created.runbook);
  if (st.created.integration) await del('Integration', '/CustomIntegration/' + st.created.integration);
  // Workflows and ticket types: remove only what we added, so later edits by the customer survive.
  for (const [id, backup] of Object.entries(st.backups.workflows || {})) {
    try {
      const w = await haloApi('GET', '/Workflow/' + id + '?includedetails=true');
      for (const s of w.steps || []) s.actions = (s.actions || []).filter((a) => a.action_id !== st.created.action);
      await haloApi('POST', '/Workflow', [w]);
      done.push('Workflow ' + (backup.name || id));
    } catch (e) { errors.push('Workflow ' + id + ': ' + e.message); }
  }
  for (const [id, backup] of Object.entries(st.backups.ticketTypes || {})) {
    try {
      const t = await haloApi('GET', '/TicketType/' + id + '?includedetails=true');
      await haloApi('POST', '/TicketType', [{ ...t, fields: (t.fields || []).filter((f) => f.fieldid !== st.created.field) }]);
      done.push('Ticket type ' + (backup.name || id));
    } catch (e) { errors.push('Ticket type ' + id + ': ' + e.message); }
  }
  if (st.created.action) await del('Button', '/Outcome/' + st.created.action);
  if (st.created.field) await del('Role field', '/FieldInfo/' + st.created.field);
  if (!errors.length) {
    const all = await haloStateAll();
    delete all[base];
    await chrome.storage.local.set({ [HALO_STATE_KEY]: all });
  }
  if (!done.length && !errors.length) done.push('Nothing to remove: this browser did not install the button in ' + base);
  return { done, errors };
}

self.HaloSetup = { haloConnect, haloDisconnect, haloStatus, haloScan, haloSetup, haloUninstall };
