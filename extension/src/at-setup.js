// Send to Account Manager setup for Autotask PSA (service worker side).
// Autotask can't call the ScalePad API itself, so a small Cloudflare Worker sits between them
// (extension/relay/autotask-worker.js, validated end to end). This engine:
//   1. creates the three ticket UDFs the Worker reads (names must match it exactly),
//   2. deploys the Worker to the customer's Cloudflare account with its settings,
//   3. runs the Worker's own /health and /setup links; /setup registers the signed ticket webhook,
//      subscribes the trigger UDF, leaves out the API user's own updates and activates it.
// The client is matched by name on every ticket (Autotask company → ScalePad CS client), so each
// task lands on the matching client. Manual, by Autotask design: the API user and its security
// level, and showing the three fields on each ticket category.

const AT_CREDS_KEY = 'atSetupCredentials';   // chrome.storage.session only
const AT_STATE_KEY = 'atSetupState';         // chrome.storage.local: per-zone tokens + created ids
const AT_UDF = { send: 'Send to ScalePad CS', role: 'Assign ScalePad CS task to', note: 'Note for Account Manager' };
const CF_API = 'https://api.cloudflare.com/client/v4';

let atZone = null; // { base, user }

async function atCreds() {
  const { [AT_CREDS_KEY]: c } = await chrome.storage.session.get(AT_CREDS_KEY);
  if (!c?.username) throw new Error('Connect Autotask first.');
  return c;
}

async function atBase(c) {
  if (atZone?.user === c.username) return atZone.base;
  const r = await fetch('https://webservices.autotask.net/atservicesrest/v1.0/zoneInformation?user=' + encodeURIComponent(c.username));
  const z = await r.json().catch(() => ({}));
  if (!r.ok || !z.url) throw new Error('Autotask did not recognise the API username (zone lookup ' + r.status + ').');
  atZone = { base: z.url.replace(/\/?$/, '/') + 'v1.0/', user: c.username };
  return atZone.base;
}

async function atApi(method, path, body, creds) {
  const c = creds || await atCreds();
  const base = await atBase(c);
  const res = await fetch(/^https?:/.test(path) ? path : base + path, {
    method,
    headers: { ApiIntegrationcode: c.integrationCode, UserName: c.username, Secret: c.secret, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) {
    const why = (data?.errors || []).join(' ') || (typeof data === 'string' ? data : '') || res.statusText;
    if (res.status === 401) throw new Error('Autotask rejected the API user (401). Check the username, secret and tracking identifier.');
    throw new Error('Autotask ' + method + ' ' + path.split('?')[0] + ' -> ' + res.status + ': ' + String(why).slice(0, 300));
  }
  return data;
}

/** All pages of an Autotask query. */
async function atQuery(entity, filter, includeFields) {
  const out = [];
  let next = null;
  for (let page = 0; page < 40; page++) {
    const res = next ? await atApi('GET', next) : await atApi('POST', entity + '/query', { filter, ...(includeFields ? { IncludeFields: includeFields } : {}) });
    out.push(...(res?.items || []));
    next = res?.pageDetails?.nextPageUrl || null;
    if (!next) break;
  }
  return out;
}

async function atStateAll() { return (await chrome.storage.local.get(AT_STATE_KEY))[AT_STATE_KEY] || {}; }
async function atState(key) { return (await atStateAll())[key] || { tokens: {}, created: {} }; }
async function atSaveState(key, st) { const all = await atStateAll(); all[key] = st; await chrome.storage.local.set({ [AT_STATE_KEY]: all }); }
const atKey = (c) => 'at|' + c.username;
const randomToken = (n = 32) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'[b % 62]).join('');

// ---------- Cloudflare ----------

async function cfApi(c, method, path, body, { raw = false } = {}) {
  const res = await fetch(CF_API + path, {
    method,
    headers: { Authorization: 'Bearer ' + c.cfToken, ...(body && !(body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}) },
    body: body instanceof FormData ? body : body ? JSON.stringify(body) : undefined,
  });
  if (raw) return res;
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.success === false) {
    const why = (data.errors || []).map((e) => e.message).join('; ') || res.statusText;
    throw new Error('Cloudflare ' + method + ' ' + path.replace(/accounts\/[^/]+/, 'accounts/…') + ' -> ' + res.status + ': ' + why);
  }
  return data.result;
}

async function cfSubdomain(c) {
  const r = await cfApi(c, 'GET', '/accounts/' + c.cfAccount + '/workers/subdomain').catch(() => null);
  if (!r?.subdomain) throw new Error('This Cloudflare account has no workers.dev subdomain yet. In Cloudflare, open Workers & Pages once to create it, then try again.');
  return r.subdomain;
}

// ---------- connect / status ----------

async function atConnect(p) {
  const c = {
    username: String(p.username || '').trim(), secret: String(p.secret || '').trim(), integrationCode: String(p.integrationCode || '').trim(),
    webUrl: String(p.webUrl || 'https://ww2.autotask.net').trim().replace(/\/$/, ''),
    cfAccount: String(p.cfAccount || '').trim(), cfToken: String(p.cfToken || '').trim(),
    worker: String(p.worker || 'scalepad-cs-autotask').trim().toLowerCase().replace(/[^a-z0-9-]/g, '-'),
  };
  if (!c.username || !c.secret || !c.integrationCode) throw new Error('Fill in the Autotask API username, secret and tracking identifier.');
  if (!c.cfAccount || !c.cfToken) throw new Error('Fill in the Cloudflare account ID and API token.');
  atZone = null;
  await atApi('GET', 'ThresholdInformation', null, c);            // proves the Autotask user
  const sub = await cfSubdomain(c);                               // proves the Cloudflare token + account
  await chrome.storage.session.set({ [AT_CREDS_KEY]: c });
  return { connected: true, zone: atZone.base, workerUrl: 'https://' + c.worker + '.' + sub + '.workers.dev' };
}
async function atDisconnect() { atZone = null; await chrome.storage.session.remove(AT_CREDS_KEY); return { connected: false }; }
async function atStatus() {
  const { [AT_CREDS_KEY]: c } = await chrome.storage.session.get(AT_CREDS_KEY);
  return { connected: !!c?.username, worker: c?.worker || '' };
}

// ---------- scan ----------

async function atFindUdfs() {
  const rows = await atQuery('UserDefinedFieldDefinitions', [{ op: 'in', field: 'name', value: Object.values(AT_UDF) }]);
  const by = (n) => rows.find((r) => r.name === n) || null;
  return { send: by(AT_UDF.send), role: by(AT_UDF.role), note: by(AT_UDF.note) };
}

async function atScan() {
  const c = await atCreds();
  const companies = await atQuery('Companies', [{ op: 'eq', field: 'isActive', value: true }], ['id', 'companyName']);
  const spClients = await allLmxClients();
  const roles = (await lmxFetch('/app/v1/account-team/roles'))?.data?.map((r) => r.role_label).filter(Boolean) || [];
  // The Worker matches exactly, then ignoring case.
  const exact = new Set(spClients.map((s) => s.label));
  const loose = new Set(spClients.map((s) => s.label.trim().toLowerCase()));
  const paired = companies.filter((x) => exact.has(x.companyName) || loose.has(String(x.companyName).trim().toLowerCase()));
  const unpaired = companies.filter((x) => !paired.includes(x)).map((x) => x.companyName);
  const udfs = await atFindUdfs();
  const roleItems = udfs.role ? (await atApi('GET', 'UserDefinedFields/' + udfs.role.id + '/ListItems'))?.items || [] : [];
  const sub = await cfSubdomain(c);
  const script = await cfApi(c, 'GET', '/accounts/' + c.cfAccount + '/workers/scripts/' + c.worker + '/settings').catch(() => null);
  const st = await atState(atKey(c));
  return {
    zone: atZone.base, workerUrl: 'https://' + c.worker + '.' + sub + '.workers.dev',
    pairing: { companies: companies.length, paired: paired.length, unpaired, sample: paired[0]?.companyName || null },
    roles, existing: {
      udfs: Object.fromEntries(Object.entries(udfs).map(([k, v]) => [k, !!v])),
      roleValues: roleItems.filter((i) => i.isActive !== false).map((i) => i.valueForDisplay),
      worker: !!script, installedByUtility: !!(st.created.worker || st.created.udfs),
    },
  };
}

// ---------- set up ----------

async function atPicklist() {
  const info = await atApi('GET', 'UserDefinedFieldDefinitions/entityInformation/fields');
  const field = (n) => (info?.fields || []).find((f) => f.name.toLowerCase() === n.toLowerCase());
  const pick = (n, re) => (field(n)?.picklistValues || []).find((v) => re.test(v.label))?.value;
  return { ticket: pick('udfType', /^ticket$/i), list: pick('dataType', /^list$/i), string: pick('dataType', /^string$/i), multiline: pick('displayFormat', /text box|multi/i) };
}

async function atEnsureListItems(udfId, values) {
  const have = new Set(((await atApi('GET', 'UserDefinedFields/' + udfId + '/ListItems'))?.items || []).map((i) => i.valueForDisplay));
  const added = [];
  for (const v of values) {
    if (have.has(v)) continue;
    await atApi('POST', 'UserDefinedFields/' + udfId + '/ListItems', { udfFieldId: udfId, valueForDisplay: v, valueForExport: v, isActive: true });
    added.push(v);
  }
  return added;
}

async function atSetup({ roles = [], dryRun = false }) {
  const c = await atCreds();
  const key = atKey(c);
  const st = await atState(key);
  const plan = []; const notes = [];
  const say = (step, what) => plan.push({ step, what });
  if (!roles.length) throw new Error('Choose at least one ScalePad CS role.');

  // 1. Ticket UDFs (Autotask can't delete UDFs, so existing ones are always reused).
  const udfs = await atFindUdfs();
  const pk = dryRun ? null : await atPicklist();
  const create = async (name, dataType, extra = {}) => {
    const r = await atApi('POST', 'UserDefinedFieldDefinitions', { name, udfType: pk.ticket, dataType, isActive: true, isRequired: false, isVisibleToClientPortal: false, isProtected: false, isEncrypted: false, description: 'ScalePad CS: Send to Account Manager', ...extra });
    st.created.udfs = [...(st.created.udfs || []), r.itemId];
    await atSaveState(key, st);
    return { id: r.itemId };
  };
  say('Field', AT_UDF.role + (udfs.role ? ': exists, add any missing roles' : ': create (list of ' + roles.length + ' roles)'));
  say('Field', AT_UDF.note + (udfs.note ? ': exists' : ': create (multi-line text)'));
  say('Field', AT_UDF.send + (udfs.send ? ': exists' : ': create (list with "Send")'));
  if (!dryRun) {
    const role = udfs.role || await create(AT_UDF.role, pk.list);
    const added = await atEnsureListItems(role.id, roles);
    if (added.length && udfs.role) notes.push('Added roles to the existing dropdown: ' + added.join(', '));
    if (!udfs.note) await create(AT_UDF.note, pk.string, pk.multiline != null ? { displayFormat: pk.multiline } : {});
    const send = udfs.send || await create(AT_UDF.send, pk.list);
    await atEnsureListItems(send.id, ['Send']);
  }

  // 2. Worker on Cloudflare, with its settings. Tokens are kept per Autotask user so the webhook's
  //    signing secret never changes under an existing webhook.
  const sub = await cfSubdomain(c);
  const url = 'https://' + c.worker + '.' + sub + '.workers.dev';
  say('Worker', 'Deploy "' + c.worker + '" to Cloudflare (' + url + ') with its secrets');
  if (!dryRun) {
    st.tokens.webhook = st.tokens.webhook || randomToken(40);
    st.tokens.setup = st.tokens.setup || randomToken(32);
    await atSaveState(key, st);
    const code = await (await fetch(chrome.runtime.getURL('relay/autotask-worker.js'))).text();
    const form = new FormData();
    form.append('metadata', new Blob([JSON.stringify({
      main_module: 'worker.js', compatibility_date: '2026-11-01', keep_bindings: ['secret_text'],
      bindings: [{ type: 'plain_text', name: 'AT_WEB_URL', text: c.webUrl }],
      observability: { enabled: true },
    })], { type: 'application/json' }));
    form.append('worker.js', new Blob([code], { type: 'application/javascript+module' }), 'worker.js');
    await cfApi(c, 'PUT', '/accounts/' + c.cfAccount + '/workers/scripts/' + c.worker, form);
    const secrets = { SCALEPAD_API_KEY: (await getConfig()).apiKey, AT_USERNAME: c.username, AT_SECRET: c.secret, AT_INTEGRATION_CODE: c.integrationCode, WEBHOOK_SECRET: st.tokens.webhook, SETUP_TOKEN: st.tokens.setup };
    for (const [name, text] of Object.entries(secrets)) await cfApi(c, 'PUT', '/accounts/' + c.cfAccount + '/workers/scripts/' + c.worker + '/secrets', { name, text, type: 'secret_text' });
    await cfApi(c, 'POST', '/accounts/' + c.cfAccount + '/workers/scripts/' + c.worker + '/subdomain', { enabled: true, previews_enabled: false });
    st.created.worker = c.worker;
    st.workerUrl = url;
    await atSaveState(key, st);
  }

  // 3. The Worker registers its own webhook.
  say('Webhook', 'Run the Worker’s setup: signed ticket webhook on "' + AT_UDF.send + '", active');
  let health = null; let setup = null;
  if (!dryRun) {
    health = await atWorkerCall(url, '/health', { token: st.tokens.setup, company: (await atScan().catch(() => null))?.pairing?.sample || '' });
    setup = await atWorkerCall(url, '/setup', { token: st.tokens.setup });
    if (setup?.webhookId) { st.created.webhookId = setup.webhookId; await atSaveState(key, st); }
    if (setup?.error) throw new Error('The Worker could not register the webhook: ' + setup.error);
    if (setup && setup.active !== true) notes.push('The webhook was created but not switched on: ' + setup.active + '. Check that the API user’s security level allows webhooks.');
  }
  return { plan, notes, dryRun, health, setup, workerUrl: url };
}

/** Call the deployed Worker; a fresh deploy can take a few seconds to answer. */
async function atWorkerCall(url, path, params) {
  const q = new URLSearchParams(params).toString();
  let last = null;
  for (let i = 0; i < 6; i++) {
    const r = await fetch(url + path + '?' + q).catch((e) => ({ ok: false, status: 0, text: async () => e.message }));
    const t = await r.text();
    try { const j = JSON.parse(t); if (r.ok || j.error) return j; } catch { /* not JSON yet */ }
    last = r.status + ' ' + t.slice(0, 120);
    await sleep(2500);
  }
  throw new Error('The Worker at ' + url + ' did not answer ' + path + ' (' + last + ').');
}

async function atHealth() {
  const c = await atCreds();
  const st = await atState(atKey(c));
  if (!st.workerUrl || !st.tokens.setup) throw new Error('Set up first.');
  const sample = (await atScan().catch(() => null))?.pairing?.sample || '';
  return atWorkerCall(st.workerUrl, '/health', { token: st.tokens.setup, company: sample });
}

// ---------- uninstall ----------

async function atUninstall() {
  const c = await atCreds();
  const key = atKey(c);
  const st = await atState(key);
  const done = []; const errors = [];
  // Webhook: only its owner (this API user) can delete it.
  try {
    const hooks = st.workerUrl ? await atQuery('TicketWebhooks', [{ op: 'eq', field: 'webhookUrl', value: st.workerUrl + '/webhook' }]) : [];
    for (const h of hooks) { await atApi('DELETE', 'TicketWebhooks/' + h.id); done.push('Webhook ' + h.id); }
  } catch (e) { errors.push('Webhook: ' + e.message); }
  if (st.created.worker) {
    try { await cfApi(c, 'DELETE', '/accounts/' + c.cfAccount + '/workers/scripts/' + st.created.worker + '?force=true'); done.push('Worker ' + st.created.worker); } catch (e) { errors.push('Worker: ' + e.message); }
  }
  // Autotask can't delete UDFs through its API; switch off the ones this utility created.
  for (const id of st.created.udfs || []) {
    try { await atApi('PATCH', 'UserDefinedFieldDefinitions', { id, isActive: false }); done.push('Field ' + id + ' switched off'); } catch (e) { errors.push('Field ' + id + ': ' + e.message + ' (switch it off in Admin › User-Defined Fields)'); }
  }
  if (!errors.length) { const all = await atStateAll(); delete all[key]; await chrome.storage.local.set({ [AT_STATE_KEY]: all }); }
  if (!done.length && !errors.length) done.push('Nothing to remove: this browser did not set up Autotask for ' + c.username);
  return { done, errors };
}

self.AtSetup = { atConnect, atDisconnect, atStatus, atScan, atSetup, atHealth, atUninstall };
