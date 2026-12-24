// Send to Account Manager setup for ConnectWise PSA (service worker side).
// ConnectWise callbacks post a fixed payload and can't call the ScalePad API, so a small Cloudflare
// Worker sits between them (extension/relay/connectwise-worker.js, validated end to end). This engine:
//   1. finds the three ticket custom fields the Worker reads (ConnectWise's API can't add fields to the
//      Service Ticket screen, so creating them is a manual step from the guide),
//   2. deploys the Worker to the customer's Cloudflare account with its settings,
//   3. runs the Worker's own /health and /setup links; /setup registers the owner-level ticket callback.
// Shares cfApi, cfSubdomain, randomToken and atWorkerCall with at-setup.js (loaded first).
// Manual, by ConnectWise design: the API member, its keys, the developer Client ID and the three fields.

const CW_CREDS_KEY = 'cwSetupCredentials';   // chrome.storage.session only
const CW_STATE_KEY = 'cwSetupState';         // chrome.storage.local: per-company tokens + created ids
const CW_CF = { send: 'Send to ScalePad CS', role: 'Assign ScalePad CS task to', note: 'Note for Account Manager' };
const CW_ACCEPT = 'application/vnd.connectwise.com+json; version=2022.1';

// ConnectWise cuts captions at 25 characters, so match on how the name starts (same rule as the Worker).
const cwSameCaption = (a, b) => {
  a = String(a || '').trim().toLowerCase(); b = String(b || '').trim().toLowerCase();
  return a === b || (a.length >= 20 && b.startsWith(a)) || (b.length >= 20 && a.startsWith(b));
};

async function cwCreds() {
  const { [CW_CREDS_KEY]: c } = await chrome.storage.session.get(CW_CREDS_KEY);
  if (!c?.companyId) throw new Error('Connect ConnectWise first.');
  return c;
}

async function cwApi(method, path, body, creds) {
  const c = creds || await cwCreds();
  const res = await fetch(c.apiUrl + path, {
    method,
    headers: {
      Authorization: 'Basic ' + btoa(c.companyId + '+' + c.publicKey + ':' + c.privateKey),
      clientId: c.clientId, 'Content-Type': 'application/json', Accept: CW_ACCEPT,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) {
    if (res.status === 401) throw new Error('ConnectWise rejected the API key (401). Check the company ID, public key and private key.');
    if (res.status === 403) throw new Error('ConnectWise refused ' + path.split('?')[0] + ' (403). Check the API member’s security role and the Client ID.');
    const why = data?.message || (data?.errors || []).map((e) => e.message).join(' ') || (typeof data === 'string' ? data : '') || res.statusText;
    throw new Error('ConnectWise ' + method + ' ' + path.split('?')[0] + ' -> ' + res.status + ': ' + String(why).slice(0, 300));
  }
  return data;
}

/** All pages of a ConnectWise list (page/pageSize paging). */
async function cwList(path, creds) {
  const out = [];
  const sep = path.includes('?') ? '&' : '?';
  for (let page = 1; page <= 50; page++) {
    const rows = await cwApi('GET', path + sep + 'pageSize=1000&page=' + page, null, creds);
    if (!Array.isArray(rows)) break;
    out.push(...rows);
    if (rows.length < 1000) break;
  }
  return out;
}

async function cwStateAll() { return (await chrome.storage.local.get(CW_STATE_KEY))[CW_STATE_KEY] || {}; }
async function cwState(key) { return (await cwStateAll())[key] || { tokens: {}, created: {} }; }
async function cwSaveState(key, st) { const all = await cwStateAll(); all[key] = st; await chrome.storage.local.set({ [CW_STATE_KEY]: all }); }
const cwKey = (c) => 'cw|' + c.site + '|' + c.companyId.toLowerCase();

// ---------- connect / status ----------

/** The site's API address: ConnectWise publishes each company's codebase at /login/companyinfo. */
async function cwResolveUrls(site, companyId) {
  let codebase = 'v4_6_release/';
  let apiHost = site;
  try {
    const r = await fetch('https://' + site + '/login/companyinfo/' + encodeURIComponent(companyId));
    const j = r.ok ? await r.json() : null;
    if (j?.Codebase) codebase = String(j.Codebase).replace(/^\/|\/?$/g, '') + '/';
    if (j?.SiteUrl) apiHost = String(j.SiteUrl).replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  } catch (_e) { /* keep the defaults */ }
  return { apiUrl: 'https://' + apiHost + '/' + codebase + 'apis/3.0/', webUrl: 'https://' + site + '/v4_6_release' };
}

async function cwConnect(p) {
  const site = String(p.site || 'na.myconnectwise.net').trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '').toLowerCase();
  const c = {
    site, companyId: String(p.companyId || '').trim(), publicKey: String(p.publicKey || '').trim(), privateKey: String(p.privateKey || '').trim(),
    clientId: String(p.clientId || '').trim(),
    cfAccount: String(p.cfAccount || '').trim(), cfToken: String(p.cfToken || '').trim(),
    worker: String(p.worker || 'scalepad-cs-connectwise').trim().toLowerCase().replace(/[^a-z0-9-]/g, '-'),
  };
  if (!/(^|\.)myconnectwise\.net$|(^|\.)connectwisedev\.com$/.test(site)) throw new Error('Use your ConnectWise cloud site, for example na.myconnectwise.net or eu.myconnectwise.net.');
  if (!c.companyId || !c.publicKey || !c.privateKey) throw new Error('Fill in the ConnectWise company ID, public key and private key.');
  if (!c.clientId) throw new Error('Fill in your ConnectWise developer Client ID. Every ConnectWise API call needs one.');
  if (!c.cfAccount || !c.cfToken) throw new Error('Fill in the Cloudflare account ID and API token.');
  Object.assign(c, await cwResolveUrls(site, c.companyId));
  const info = await cwApi('GET', 'system/info', null, c);       // proves the API member + Client ID
  const sub = await cfSubdomain(c);                                // proves the Cloudflare token + account
  await chrome.storage.session.set({ [CW_CREDS_KEY]: c });
  return { connected: true, site: c.site, version: info?.version || '', apiUrl: c.apiUrl, workerUrl: 'https://' + c.worker + '.' + sub + '.workers.dev' };
}
async function cwDisconnect() { await chrome.storage.session.remove(CW_CREDS_KEY); return { connected: false }; }
async function cwStatus() {
  const { [CW_CREDS_KEY]: c } = await chrome.storage.session.get(CW_CREDS_KEY);
  return { connected: !!c?.companyId, worker: c?.worker || '', site: c?.site || '' };
}

// ---------- scan ----------

/**
 * The three ticket custom fields. Each ticket lists the custom fields its board and location show,
 * so recent tickets are read until all three are found; a definition list entry, when ConnectWise has
 * one, adds the drop-down options.
 */
async function cwFindFields() {
  const out = { send: null, role: null, note: null };
  const want = Object.keys(CW_CF);
  try {
    const tickets = await cwApi('GET', 'service/tickets?pageSize=100&orderBy=' + encodeURIComponent('id desc') + '&fields=id,customFields');
    for (const t of tickets || []) {
      for (const k of want) {
        if (out[k]) continue;
        const f = (t.customFields || []).find((x) => cwSameCaption(x.caption, CW_CF[k]));
        if (f) out[k] = { id: f.id, caption: f.caption, ticketId: t.id };
      }
      if (want.every((k) => out[k])) break;
    }
  } catch (_e) { /* no tickets readable yet */ }
  if (out.role?.id) {
    const d = await cwApi('GET', 'system/userDefinedFields/' + out.role.id).catch(() => null);
    if (d) out.role = { ...out.role, options: d.options };
  }
  return out;
}

async function cwScan() {
  const c = await cwCreds();
  const companies = await cwList('company/companies?conditions=' + encodeURIComponent('deletedFlag=false') + '&fields=id,name');
  const spClients = await allLmxClients();
  const roles = (await lmxFetch('/app/v1/account-team/roles'))?.data?.map((r) => r.role_label).filter(Boolean) || [];
  // The Worker matches exactly, then ignoring case.
  const exact = new Set(spClients.map((s) => s.label));
  const loose = new Set(spClients.map((s) => s.label.trim().toLowerCase()));
  const paired = companies.filter((x) => exact.has(x.name) || loose.has(String(x.name).trim().toLowerCase()));
  const unpaired = companies.filter((x) => !paired.includes(x)).map((x) => x.name);
  const fields = await cwFindFields();
  const sub = await cfSubdomain(c);
  const script = await cfApi(c, 'GET', '/accounts/' + c.cfAccount + '/workers/scripts/' + c.worker + '/settings').catch(() => null);
  const st = await cwState(cwKey(c));
  return {
    site: c.site, workerUrl: 'https://' + c.worker + '.' + sub + '.workers.dev',
    pairing: { companies: companies.length, paired: paired.length, unpaired, sample: paired[0]?.name || null },
    roles, existing: {
      fields: { send: !!fields.send, role: !!fields.role, note: !!fields.note },
      roleValues: (fields.role?.options || []).filter((o) => !o.inactiveFlag).map((o) => o.optionValue),
      sampleTicket: fields.send?.ticketId || null,
      worker: !!script, installedByUtility: !!st.created.worker,
    },
  };
}

// ---------- set up ----------

async function cwSetup({ roles = [], dryRun = false }) {
  const c = await cwCreds();
  const key = cwKey(c);
  const st = await cwState(key);
  const plan = []; const notes = []; const manual = [];
  const say = (step, what) => plan.push({ step, what });
  if (!roles.length) throw new Error('Choose at least one ScalePad CS role.');

  // 1. Ticket custom fields: ConnectWise's API can't add fields to the Service Ticket screen.
  const f = await cwFindFields();
  for (const k of Object.keys(CW_CF)) {
    if (f[k]) say('Field', CW_CF[k] + ': found' + (k === 'role' && f.role.options ? ', add any missing roles' : ''));
    else { say('Field', CW_CF[k] + ': not found, create it by hand (see the guide)'); manual.push(CW_CF[k]); }
  }
  if (manual.length) notes.push('Create these ticket custom fields by hand in System › Setup Tables › Custom Fields › Ticket, then run Set up again: ' + manual.join(', ') + '. The Worker and callback are set up either way.');
  if (!dryRun && f.role?.id && Array.isArray(f.role.options)) {
    const have = new Set(f.role.options.map((o) => String(o.optionValue).toLowerCase()));
    const add = roles.filter((r) => !have.has(r.toLowerCase()));
    if (add.length) {
      const next = f.role.options.concat(add.map((v, i) => ({ optionValue: v, defaultFlag: false, inactiveFlag: false, sortOrder: f.role.options.length + i + 1 })));
      try { await cwApi('PATCH', 'system/userDefinedFields/' + f.role.id, [{ op: 'replace', path: 'options', value: next }]); notes.push('Added roles to the drop-down: ' + add.join(', ')); } catch (_e) { notes.push('Add these roles to the drop-down in Setup Tables › Custom Fields: ' + add.join(', ') + '.'); }
    }
  }

  // 2. Worker on Cloudflare, with its settings. Tokens are kept per ConnectWise company so the
  //    callback URL never changes under an existing callback.
  const sub = await cfSubdomain(c);
  const url = 'https://' + c.worker + '.' + sub + '.workers.dev';
  say('Worker', 'Deploy "' + c.worker + '" to Cloudflare (' + url + ') with its secrets');
  if (!dryRun) {
    st.tokens.callback = st.tokens.callback || randomToken(40);
    st.tokens.setup = st.tokens.setup || randomToken(32);
    await cwSaveState(key, st);
    const code = await (await fetch(chrome.runtime.getURL('relay/connectwise-worker.js'))).text();
    const form = new FormData();
    form.append('metadata', new Blob([JSON.stringify({
      main_module: 'worker.js', compatibility_date: '2026-11-01', keep_bindings: ['secret_text'],
      bindings: [{ type: 'plain_text', name: 'CW_API_URL', text: c.apiUrl.replace(/\/$/, '') }, { type: 'plain_text', name: 'CW_WEB_URL', text: c.webUrl }],
      observability: { enabled: true },
    })], { type: 'application/json' }));
    form.append('worker.js', new Blob([code], { type: 'application/javascript+module' }), 'worker.js');
    await cfApi(c, 'PUT', '/accounts/' + c.cfAccount + '/workers/scripts/' + c.worker, form);
    const secrets = {
      SCALEPAD_API_KEY: (await getConfig()).apiKey, CW_COMPANY_ID: c.companyId, CW_PUBLIC_KEY: c.publicKey, CW_PRIVATE_KEY: c.privateKey,
      CW_CLIENT_ID: c.clientId, CALLBACK_TOKEN: st.tokens.callback, SETUP_TOKEN: st.tokens.setup,
    };
    for (const [name, text] of Object.entries(secrets)) await cfApi(c, 'PUT', '/accounts/' + c.cfAccount + '/workers/scripts/' + c.worker + '/secrets', { name, text, type: 'secret_text' });
    await cfApi(c, 'POST', '/accounts/' + c.cfAccount + '/workers/scripts/' + c.worker + '/subdomain', { enabled: true, previews_enabled: false });
    st.created.worker = c.worker;
    st.workerUrl = url;
    await cwSaveState(key, st);
  }

  // 3. The Worker registers its own callback.
  say('Callback', 'Run the Worker’s setup: owner-level ticket callback to the Worker');
  let health = null; let setup = null;
  if (!dryRun) {
    health = await atWorkerCall(url, '/health', { token: st.tokens.setup, company: (await cwScan().catch(() => null))?.pairing?.sample || '' });
    setup = await atWorkerCall(url, '/setup', { token: st.tokens.setup });
    if (setup?.error) throw new Error('The Worker could not register the callback: ' + setup.error);
    if (setup?.callbackId) { st.created.callbackId = setup.callbackId; await cwSaveState(key, st); }
    const cf = setup?.customFields;
    if (cf && typeof cf === 'object') {
      const absent = Object.entries(cf).filter(([k, v]) => !v && !manual.includes(k)).map(([k]) => k);
      if (absent.length) notes.push('The Worker doesn’t see these fields on tickets yet: ' + absent.join(', ') + '. Check they are on the Service Ticket screen for every board, location and department that should use them.');
    }
  }
  return { plan, notes, dryRun, health, setup, workerUrl: url, manual };
}

async function cwHealth() {
  const c = await cwCreds();
  const st = await cwState(cwKey(c));
  if (!st.workerUrl || !st.tokens.setup) throw new Error('Set up first.');
  const sample = (await cwScan().catch(() => null))?.pairing?.sample || '';
  return atWorkerCall(st.workerUrl, '/health', { token: st.tokens.setup, company: sample });
}

// ---------- uninstall ----------

async function cwUninstall() {
  const c = await cwCreds();
  const key = cwKey(c);
  const st = await cwState(key);
  const done = []; const errors = [];
  try {
    const hooks = st.workerUrl ? (await cwList('system/callbacks?conditions=' + encodeURIComponent('url like "' + st.workerUrl + '/callback/%"'))).filter((h) => String(h.url || '').startsWith(st.workerUrl + '/callback/')) : [];
    for (const h of hooks) {
      try { await cwApi('DELETE', 'system/callbacks/' + h.id); done.push('Callback ' + h.id); } catch (e) {
        // A role that may add and edit callbacks but not delete them can still switch one off.
        if (!/\(403\)/.test(e.message)) throw e;
        await cwApi('PATCH', 'system/callbacks/' + h.id, [{ op: 'replace', path: 'inactiveFlag', value: true }]);
        done.push('Callback ' + h.id + ' switched off (the API member may not delete callbacks; delete it in System › Callbacks if you like)');
      }
    }
  } catch (e) { errors.push('Callback: ' + e.message); }
  if (st.created.worker) {
    try { await cfApi(c, 'DELETE', '/accounts/' + c.cfAccount + '/workers/scripts/' + st.created.worker + '?force=true'); done.push('Worker ' + st.created.worker); } catch (e) { errors.push('Worker: ' + e.message); }
  }
  if (!errors.length) { const all = await cwStateAll(); delete all[key]; await chrome.storage.local.set({ [CW_STATE_KEY]: all }); }
  if (!done.length && !errors.length) done.push('Nothing to remove: this browser did not set up ConnectWise for ' + c.companyId);
  return { done, errors };
}

self.CwSetup = { cwConnect, cwDisconnect, cwStatus, cwScan, cwSetup, cwHealth, cwUninstall };
