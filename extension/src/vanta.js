// Vanta → ControlMap migration (service worker side).
// Reads Vanta's Manage API with a read-only OAuth app the user creates, writes into one ControlMap
// client through the ScalePad API key saved in Settings. Loaded by background.js via importScripts,
// so it shares tenantFetch / cmtSearch / cmtGetPages / cmtBase / cmtNorm / sleep from there.
//
// Vanta facts this file is built around (developer.vanta.com):
//   - POST /oauth/token takes a JSON body (form encoding fails); tokens last an hour, no refresh.
//   - One active token per application: minting a new one revokes the old, so we mint once and
//     share it (single-flight), and only re-mint on expiry or a 401.
//   - About 50 requests a minute; no Retry-After header. We pace requests and back off on 429.
//   - Lists are cursor-paged: { results: { data, pageInfo: { endCursor, hasNextPage } } }.

const VANTA_CREDS_KEY = 'vantaCredentials';   // chrome.storage.session only
const VANTA_LEDGER_KEY = 'vantaMigrationLedger';
const VANTA_MIN_GAP_MS = 1300;                 // ≈46 requests a minute, under Vanta's 50
const VANTA_BASES = { us: 'https://api.vanta.com', gov: 'https://api.vanta-gov.com' };

let vantaToken = null;          // { value, exp, base }
let vantaTokenPromise = null;   // single-flight mint
let vantaLastCall = 0;

async function vantaCreds() {
  const { [VANTA_CREDS_KEY]: creds } = await chrome.storage.session.get(VANTA_CREDS_KEY);
  if (!creds?.clientId || !creds?.clientSecret) throw new Error('Connect Vanta first.');
  return creds;
}

async function vantaPace() {
  const wait = vantaLastCall + VANTA_MIN_GAP_MS - Date.now();
  if (wait > 0) await sleep(wait);
  vantaLastCall = Date.now();
}

async function vantaMint(creds) {
  const base = VANTA_BASES[creds.region] || VANTA_BASES.us;
  await vantaPace();
  const res = await fetch(base + '/oauth/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ client_id: creds.clientId, client_secret: creds.clientSecret, scope: 'vanta-api.all:read', grant_type: 'client_credentials' }),
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  if (!res.ok || !data?.access_token) {
    const why = data?.error_description || data?.message || data?.error || res.statusText || 'no token returned';
    throw new Error('Vanta did not accept these credentials (HTTP ' + res.status + ': ' + why + '). Check the client ID, secret and region, and that the app has the vanta-api.all:read scope.');
  }
  const ttl = Number(data.expires_in) || 3600;
  return { value: data.access_token, exp: Date.now() + (ttl - 120) * 1000, base };
}

async function vantaAccess(force = false) {
  if (!force && vantaToken && vantaToken.exp > Date.now()) return vantaToken;
  if (!vantaTokenPromise) {
    vantaTokenPromise = vantaCreds().then(vantaMint).then((t) => { vantaToken = t; return t; }).finally(() => { vantaTokenPromise = null; });
  }
  return vantaTokenPromise;
}

/** GET against Vanta. Returns parsed JSON, or the Response itself when raw is set. */
async function vantaGet(path, { raw = false } = {}) {
  let token = await vantaAccess();
  const delays = [5000, 10000, 20000];
  for (let attempt = 0; ; attempt++) {
    await vantaPace();
    const res = await fetch(token.base + '/v1' + path, { headers: { Authorization: 'Bearer ' + token.value, Accept: raw ? '*/*' : 'application/json' } });
    if (res.status === 401 && attempt === 0) { token = await vantaAccess(true); continue; }
    if ((res.status === 429 || res.status >= 500) && attempt < delays.length) { await sleep(delays[attempt]); continue; }
    if (!res.ok) {
      let detail = res.statusText;
      try { detail = (await res.json())?.message || detail; } catch { /* body not JSON */ }
      throw new Error('Vanta GET ' + path + ' -> ' + res.status + ': ' + detail);
    }
    if (raw) return res;
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  }
}

/** All pages of a Vanta list. */
async function vantaList(path, { max = 5000 } = {}) {
  const out = [];
  let cursor = null;
  for (let page = 0; page < 500; page++) {
    const sep = path.includes('?') ? '&' : '?';
    const res = await vantaGet(path + sep + 'pageSize=100' + (cursor ? '&pageCursor=' + encodeURIComponent(cursor) : ''));
    const box = res?.results || res;
    out.push(...(box?.data || []));
    if (out.length >= max) break;
    const info = box?.pageInfo || {};
    cursor = info.hasNextPage ? info.endCursor : null;
    if (!cursor) break;
  }
  return out;
}

async function vantaConnect({ clientId, clientSecret, region = 'us' }) {
  const creds = { clientId: String(clientId || '').trim(), clientSecret: String(clientSecret || '').trim(), region: region === 'gov' ? 'gov' : 'us' };
  if (!creds.clientId || !creds.clientSecret) throw new Error('Paste both the client ID and the client secret.');
  vantaToken = await vantaMint(creds);  // throws with a readable message if rejected
  await chrome.storage.session.set({ [VANTA_CREDS_KEY]: creds });
  const frameworks = await vantaFrameworks();
  return { connected: true, region: creds.region, frameworks: frameworks.length };
}

async function vantaDisconnect() {
  vantaToken = null;
  await chrome.storage.session.remove(VANTA_CREDS_KEY);
  return { connected: false };
}

async function vantaStatus() {
  const { [VANTA_CREDS_KEY]: creds } = await chrome.storage.session.get(VANTA_CREDS_KEY);
  return { connected: !!creds?.clientId, region: creds?.region || 'us' };
}

async function vantaFrameworks() {
  const rows = await vantaList('/frameworks');
  return rows.map((f) => ({ id: f.id, name: f.displayName || f.shorthandName || f.id, shorthand: f.shorthandName || '' })).filter((f) => f.id);
}

// ---------- ledger: vanta|<cmClientId> -> type -> vantaId -> { id, at } ----------

async function vantaLedger() {
  const { [VANTA_LEDGER_KEY]: l } = await chrome.storage.local.get(VANTA_LEDGER_KEY);
  return l || {};
}
async function vantaRecord(cmClientId, type, vantaId, cmId, extra = {}) {
  const l = await vantaLedger();
  const k = 'vanta|' + cmClientId;
  l[k] = l[k] || {};
  l[k][type] = l[k][type] || {};
  l[k][type][vantaId] = { id: cmId, at: new Date().toISOString(), ...extra };
  await chrome.storage.local.set({ [VANTA_LEDGER_KEY]: l });
}
async function vantaLedgerFor(cmClientId) {
  return (await vantaLedger())['vanta|' + cmClientId] || {};
}

// ---------- read cache ----------
// Each migration step is its own message, and Vanta is slow to read (≈46 requests a minute), so
// lists are cached for the length of a run rather than re-read by every step.

const VANTA_CACHE_TTL_MS = 30 * 60 * 1000;
const vantaCache = new Map();
async function vantaCached(key, load) {
  const hit = vantaCache.get(key);
  if (hit && Date.now() - hit.at < VANTA_CACHE_TTL_MS) return hit.data;
  const data = await load();
  vantaCache.set(key, { at: Date.now(), data });
  return data;
}
const vCachedList = (path) => vantaCached('list:' + path, () => vantaList(path));
const vCachedGet = (path) => vantaCached('get:' + path, () => vantaGet(path));

// ---------- helpers ----------

const vNorm = (s) => String(s || '').trim().toLowerCase();
const vCode = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
// "SOC 2 Type II" / "ISO 27001:2022" / "ISO-27001" → comparable keys.
const vFrameworkKey = (s) => vCode(String(s || '').replace(/type\s*(ii|2|i|1)\b/ig, '').replace(/[:\s-]?(19|20)\d\d\b/g, '').replace(/\bv?\d+\.\d+\b/g, ''));
const vEsc = (s) => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const vHtml = (...paras) => paras.filter(Boolean).map((p) => '<p>' + vEsc(p).replace(/\n/g, '<br>') + '</p>').join('');
const vOwnerError = (e) => /-> (400|404)/.test(e?.message || '') && /user/i.test(e?.message || '');

function vCounts() {
  const counts = {};
  const bump = (type, key) => { counts[type] = counts[type] || { created: 0, updated: 0, skipped: 0, failed: 0 }; counts[type][key]++; };
  return { counts, bump };
}

/** POST, and if ControlMap rejects the owner email, retry once without it (users can't be created by API). */
async function cmCreateWithOwner(path, body, ownerField, notes, label) {
  try { return await tenantFetch('dest', path, { method: 'POST', body }); }
  catch (error) {
    if (!body[ownerField] || !vOwnerError(error)) throw error;
    notes.push(label + ': owner ' + body[ownerField] + ' is not a user in this ControlMap client, so it was left unset.');
    const { [ownerField]: _drop, ...rest } = body;
    return tenantFetch('dest', path, { method: 'POST', body: rest });
  }
}

// ---------- context: what both sides hold for this run ----------

async function vantaContext({ cmClientId, frameworkIds = [], includeLibrary = true }) {
  if (!cmClientId) throw new Error('Choose a ControlMap client.');
  const base = cmtBase(cmClientId);
  const vFrameworks = await vCachedList('/frameworks');
  const chosen = vFrameworks.filter((f) => frameworkIds.includes(f.id));
  const cmFrameworks = (await tenantFetch('dest', base + '/frameworks/objectives/summary').catch(() => null))?.framework_stats || [];

  // Vanta requirement shorthand ("CC6.1", "A.5.1") → ControlMap objective id, per matched framework.
  const frameworks = [];
  const controlObjectives = new Map(); // vanta control id → Set(objective id)
  for (const f of chosen) {
    const detail = await vCachedGet('/frameworks/' + encodeURIComponent(f.id) + '?includeRequirements=true');
    const keys = [f.displayName, f.shorthandName].map(vFrameworkKey).filter(Boolean);
    const cm = cmFrameworks.find((c) => keys.includes(vFrameworkKey(c.name)))
      || cmFrameworks.find((c) => keys.some((k) => k && (vFrameworkKey(c.name).includes(k) || k.includes(vFrameworkKey(c.name)))));
    const requirements = detail?.requirements?.items
      || (detail?.requirementCategories || []).flatMap((cat) => (cat.requirements || []).map((r) => ({ ...r, controlIds: (r.controls || []).map((c) => c.id) })));
    let matched = 0;
    if (cm) {
      const objectives = await cmtSearch('dest', base + '/frameworks/' + cm.id + '/objectives/search', { pick: (r) => r?.objectives }).catch(() => []);
      const byCode = new Map(objectives.map((o) => [vCode(o.code), o.id]));
      for (const r of requirements) {
        const objectiveId = byCode.get(vCode(r.shorthand)) || byCode.get(vCode(r.name));
        if (!objectiveId) continue;
        matched++;
        for (const cid of r.controlIds || []) {
          if (!controlObjectives.has(cid)) controlObjectives.set(cid, new Set());
          controlObjectives.get(cid).add(objectiveId);
        }
      }
    }
    frameworks.push({ id: f.id, name: f.displayName || f.shorthandName, cmName: cm?.name || null, cmId: cm?.id || null, requirements: requirements.length, requirementsMatched: matched });
  }

  // Controls: every custom control, plus (optionally) Vanta library controls in the chosen frameworks.
  const all = await vCachedList('/controls');
  const want = new Map();
  for (const c of all) if (c.source === 'Custom') want.set(c.id, c);
  if (includeLibrary) {
    for (const f of chosen) for (const c of await vCachedList('/frameworks/' + encodeURIComponent(f.id) + '/controls')) want.set(c.id, c);
  }
  const users = await vCachedList('/users').catch(() => []);
  const userEmail = new Map(users.map((u) => [u.id, u.email]));
  return { base, frameworks, controls: [...want.values()], controlObjectives, userEmail };
}

async function cmControlIndex(base) {
  const rows = await cmtSearch('dest', base + '/controls/search', { pick: (r) => r?.controls }).catch(() => []);
  const byCode = new Map(); const byName = new Map();
  for (const r of rows) { if (r.code) byCode.set(vCode(r.code), r); if (r.name) byName.set(vNorm(r.name), r); }
  return { byCode, byName, size: rows.length };
}

// ---------- preflight ----------

async function vantaPreflight(payload) {
  const ctx = await vantaContext(payload);
  const ledger = await vantaLedgerFor(payload.cmClientId);
  const objects = new Set(payload.objects || []);
  const notes = [];
  const counts = { controls: ctx.controls.length };
  const index = await cmControlIndex(ctx.base);
  let match = 0; let create = 0;
  for (const c of ctx.controls) {
    if (ledger.controls?.[c.id] || index.byCode.has(vCode(c.externalId)) || index.byName.has(vNorm(c.name))) match++; else create++;
  }
  if (objects.has('policies')) counts.policies = (await vCachedList('/policies')).length;
  if (objects.has('evidence')) counts.evidence = (await vCachedList('/documents')).filter((d) => d.uploadStatus !== 'Not relevant').length;
  if (objects.has('risks')) {
    const risks = (await vCachedList('/risk-scenarios')).filter((r) => !r.isArchived);
    counts.risks = risks.length;
    const cats = await tenantFetch('dest', ctx.base + '/risks/categories').catch(() => []);
    const have = new Set((Array.isArray(cats) ? cats : cats?.data || []).map((c) => vNorm(c.name)));
    const missing = [...new Set(risks.flatMap((r) => r.categories || []))].filter((n) => !have.has(vNorm(n)));
    if (missing.length) notes.push('Risk categories not in ControlMap (risks are created without a category): ' + missing.slice(0, 8).join(', ') + (missing.length > 8 ? '…' : '') + '.');
  }
  if (objects.has('vendors')) counts.vendors = (await vCachedList('/vendors')).length;

  if (objects.has('controls') && create && (!payload.controlSet || !payload.controlFamily)) {
    notes.push(create + ' control(s) need creating, which requires a control set and family. Create them in ControlMap if the lists are empty; the API cannot.');
  }
  const unmatched = ctx.frameworks.filter((f) => !f.cmName);
  if (unmatched.length) notes.push('Enable ' + unmatched.map((f) => f.name).join(', ') + ' on the ControlMap client to link controls to their requirements. Frameworks cannot be enabled through the API.');
  if (objects.has('policies')) notes.push('Vanta’s API has no policy text or approvals: policies are created as an outline with a link back to Vanta, in status In Review.');
  notes.push('Owners are matched by email. ControlMap users cannot be created through the API, so owners who are not users there are left unset.');
  return { counts, frameworks: ctx.frameworks, controls: { match, create }, notes };
}

// ---------- migration steps ----------

async function vantaStep(payload) {
  const { type, dryRun = false, cmClientId } = payload;
  const notes = [];
  const errors = [];
  const { counts, bump } = vCounts();
  const ctx = await vantaContext(payload);
  let ledger = await vantaLedgerFor(cmClientId);
  const record = async (t, vid, cmId, extra) => { await vantaRecord(cmClientId, t, vid, cmId, extra); ledger = await vantaLedgerFor(cmClientId); };
  const controlCode = (vantaControlId) => ledger.controls?.[vantaControlId]?.code || null;

  if (type === 'controls') {
    const index = await cmControlIndex(ctx.base);
    const needCreate = ctx.controls.some((c) => !ledger.controls?.[c.id] && !index.byCode.has(vCode(c.externalId)) && !index.byName.has(vNorm(c.name)));
    if (needCreate && !dryRun && (!payload.controlSet || !payload.controlFamily)) throw new Error('Choose a control set and family for new controls.');
    for (const c of ctx.controls) {
      const label = 'Control ' + (c.externalId || c.name);
      if (ledger.controls?.[c.id]) { bump('controls', 'skipped'); continue; }
      const existing = index.byCode.get(vCode(c.externalId)) || index.byName.get(vNorm(c.name));
      if (dryRun) { bump('controls', existing ? 'updated' : 'created'); continue; }
      try {
        let cm = existing;
        if (!cm) {
          cm = await cmCreateWithOwner(ctx.base + '/controls', {
            type: 'Preventive', name: c.name, description: c.description || c.name,
            control_set_name: payload.controlSet, control_family_name: payload.controlFamily,
            ...(c.owner?.emailAddress ? { owner_email: c.owner.emailAddress } : {}),
          }, 'owner_email', notes, label);
          const implementation = [c.implementationDetails, c.externalId ? 'Vanta control ' + c.externalId : null].filter(Boolean).join('\n\n');
          if (implementation) await tenantFetch('dest', ctx.base + '/controls/' + cm.id, { method: 'PATCH', body: { implementation_notes: implementation } }).catch((e) => notes.push(label + ' notes: ' + e.message));
        }
        const objectiveIds = [...(ctx.controlObjectives.get(c.id) || [])];
        if (objectiveIds.length) {
          await tenantFetch('dest', ctx.base + '/controls/' + cm.id + '/mappings', { method: 'POST', body: { objective_ids: objectiveIds.slice(0, 200) } })
            .catch((e) => notes.push(label + ' framework links: ' + e.message));
        }
        await record('controls', c.id, cm.id, { code: cm.code });
        bump('controls', existing ? 'updated' : 'created');
      } catch (error) { bump('controls', 'failed'); errors.push(label + ': ' + error.message); }
    }
    if ((ctx.controls.some((c) => (c.domains || []).length))) notes.push('Vanta control domains were not carried over as tags: ControlMap tags must already exist.');
  }

  if (type === 'policies') {
    const policies = await vCachedList('/policies');
    const existing = await cmtSearch('dest', ctx.base + '/policies/search', { pick: (r) => r?.policies }).catch(() => []);
    const byTitle = new Map(existing.map((p) => [vNorm(p.title), p]));
    for (const p of policies) {
      const label = 'Policy ' + p.name;
      if (ledger.policies?.[p.id]) { bump('policies', 'skipped'); continue; }
      const match = byTitle.get(vNorm(p.name));
      if (dryRun) { bump('policies', match ? 'updated' : 'created'); continue; }
      try {
        let cm = match;
        if (!cm) {
          const links = (p.latestApprovedVersion?.documents || []).map((d) => (d.language && d.language !== 'NOT_SPECIFIED' ? d.language + ': ' : '') + d.url);
          const approved = p.approvedAtDate ? 'Last approved in Vanta on ' + String(p.approvedAtDate).slice(0, 10) + '.' : 'Not approved in Vanta.';
          cm = await tenantFetch('dest', ctx.base + '/policies', { method: 'POST', body: {
            title: p.name,
            sections: [{ title: 'Overview', description: vHtml(p.description || p.name, approved, links.length ? 'Policy document in Vanta:\n' + links.join('\n') : null, 'Migrated from Vanta. Replace this outline with the policy text.') }],
          } });
        }
        await record('policies', p.id, cm.id, { code: cm.code });
        bump('policies', match ? 'updated' : 'created');
      } catch (error) { bump('policies', 'failed'); errors.push(label + ': ' + error.message); }
    }
    if (policies.length) notes.push('Policies are outlines: Vanta’s API has no policy text, owner or approval history. New ControlMap policies start In Review.');
  }

  if (type === 'evidence') {
    const docs = (await vCachedList('/documents')).filter((d) => d.uploadStatus !== 'Not relevant');
    for (const d of docs) {
      const label = 'Evidence ' + d.title;
      let entry = ledger.evidence?.[d.id];
      if (dryRun) { bump('evidence', entry ? 'skipped' : 'created'); continue; }
      try {
        if (!entry) {
          const owner = ctx.userEmail.get(d.ownerId);
          const created = await cmCreateWithOwner(ctx.base + '/evidences', {
            title: d.title, description: [d.description, d.category ? 'Vanta category: ' + d.category : null, d.url ? 'In Vanta: ' + d.url : null].filter(Boolean).join('\n\n'),
            ...(owner ? { owner_email: owner } : {}),
          }, 'owner_email', notes, label);
          const controls = await vantaList('/documents/' + encodeURIComponent(d.id) + '/controls').catch(() => []);
          const codes = controls.map((c) => controlCode(c.id)).filter(Boolean);
          if (codes.length) await tenantFetch('dest', ctx.base + '/evidences/' + created.id + '/mappings', { method: 'POST', body: { control_codes: codes } }).catch((e) => notes.push(label + ' control links: ' + e.message));
          await record('evidence', d.id, created.id, { requestId: created.evidence_request_id });
          entry = ledger.evidence[d.id];
          bump('evidence', 'created');
        } else bump('evidence', 'skipped');
        await vantaCopyFiles(d, entry, ctx, { record, ledger: () => ledger, bump, notes, errors });
      } catch (error) { bump('evidence', 'failed'); errors.push(label + ': ' + error.message); }
    }
    if (dryRun) notes.push('Files are counted during the real run: each document’s uploads are downloaded from Vanta and attached to its evidence.');
  }

  if (type === 'risks') {
    const risks = (await vCachedList('/risk-scenarios')).filter((r) => !r.isArchived);
    const cats = await tenantFetch('dest', ctx.base + '/risks/categories').catch(() => []);
    const catNames = new Map((Array.isArray(cats) ? cats : cats?.data || []).map((c) => [vNorm(c.name), c.name]));
    const clamp = (n) => (Number.isInteger(n) && n >= 1 && n <= 5 ? n : undefined);
    for (const r of risks) {
      const label = 'Risk ' + (r.riskId || r.description);
      if (ledger.risks?.[r.id]) { bump('risks', 'skipped'); continue; }
      if (dryRun) { bump('risks', 'created'); continue; }
      try {
        const category = (r.categories || []).map((n) => catNames.get(vNorm(n))).find(Boolean);
        const extra = [
          r.treatment ? 'Treatment in Vanta: ' + r.treatment : null,
          r.residualLikelihood || r.residualImpact ? 'Residual likelihood / impact in Vanta: ' + (r.residualLikelihood ?? '–') + ' / ' + (r.residualImpact ?? '–') : null,
          (r.ciaCategories || []).length ? 'CIA: ' + r.ciaCategories.join(', ') : null,
          (r.categories || []).length ? 'Vanta categories: ' + r.categories.join(', ') : null,
          r.note ? 'Note: ' + r.note : null,
          r.riskId ? 'Vanta risk ' + r.riskId : null,
        ].filter(Boolean).join('\n');
        const created = await cmCreateWithOwner(ctx.base + '/risks', {
          name: r.description || r.riskId || 'Risk', description: [r.detailedDescription, extra].filter(Boolean).join('\n\n'),
          ...(category ? { risk_category: category } : {}), ...(r.owner ? { owner_email: r.owner } : {}),
          ...(clamp(r.impact) ? { impact: r.impact } : {}), ...(clamp(r.likelihood) ? { likelihood: r.likelihood } : {}),
        }, 'owner_email', notes, label);
        await record('risks', r.id, created.id, { code: created.code });
        const links = await vantaList('/risk-scenarios/' + encodeURIComponent(r.id) + '/controls').catch(() => []);
        const codes = links.map((l) => controlCode(l.controlId)).filter(Boolean);
        if (codes.length) await tenantFetch('dest', ctx.base + '/risks/' + created.id + '/mappings', { method: 'POST', body: { control_codes: codes } }).catch((e) => notes.push(label + ' control links: ' + e.message));
        bump('risks', 'created');
      } catch (error) { bump('risks', 'failed'); errors.push(label + ': ' + error.message); }
    }
    if (risks.length) notes.push('Risk treatment and residual scores cannot be set through the ControlMap API, so they are written into each risk’s description.');
  }

  if (type === 'vendors') {
    const vendors = await vCachedList('/vendors');
    const existing = await cmtSearch('dest', ctx.base + '/vendors/search', { pick: (r) => r }).catch(() => []);
    const byName = new Map(existing.map((v) => [vNorm(v.name), v]));
    for (const v of vendors) {
      const name = String(v.name || 'Vendor').slice(0, 45);
      const label = 'Vendor ' + v.name;
      if (ledger.vendors?.[v.id]) { bump('vendors', 'skipped'); continue; }
      const match = byName.get(vNorm(name));
      if (dryRun) { bump('vendors', match ? 'updated' : 'created'); continue; }
      try {
        let cm = match;
        if (!cm) {
          const owner = ctx.userEmail.get(v.securityOwnerUserId) || ctx.userEmail.get(v.businessOwnerUserId);
          const contact = v.accountManagerName && v.accountManagerEmail && v.accountManagerName.length <= 45 && v.accountManagerEmail.length <= 45;
          const description = [
            v.servicesProvided, v.additionalNotes,
            'Vanta status: ' + (v.status || '–') + ' · inherent risk ' + (v.inherentRiskLevel || '–') + ' · residual risk ' + (v.residualRiskLevel || '–'),
            v.latestDecision?.status ? 'Latest decision: ' + v.latestDecision.status : null,
            v.contractRenewalDate ? 'Contract renewal: ' + String(v.contractRenewalDate).slice(0, 10) : null,
            v.nextSecurityReviewDueDate ? 'Next security review: ' + String(v.nextSecurityReviewDueDate).slice(0, 10) : null,
            v.name.length > 45 ? 'Full name: ' + v.name : null,
          ].filter(Boolean).join('\n');
          cm = await cmCreateWithOwner(ctx.base + '/vendors', {
            name, description, ...(owner ? { owner_email: owner } : {}),
            ...(contact ? { contact_name: v.accountManagerName, contact_email: v.accountManagerEmail } : {}),
          }, 'owner_email', notes, label);
          const risks = cm.lookup_options?.manual_risks || [];
          const level = { CRITICAL: 'critical', HIGH: 'high', MEDIUM: 'medium', LOW: 'low' }[v.residualRiskLevel || v.inherentRiskLevel];
          const manual = level && risks.find((r) => vNorm(r.name).includes(level));
          if (manual) await tenantFetch('dest', ctx.base + '/vendors/' + encodeURIComponent(cm.code), { method: 'PATCH', body: { manual_risk: manual.name } }).catch(() => {});
          if (v.websiteUrl) await tenantFetch('dest', ctx.base + '/vendors/' + encodeURIComponent(cm.code) + '/links', { method: 'POST', body: { name: 'Website', url: v.websiteUrl } }).catch((e) => notes.push(label + ' website link: ' + e.message));
        }
        await record('vendors', v.id, cm.id, { code: cm.code });
        bump('vendors', match ? 'updated' : 'created');
      } catch (error) { bump('vendors', 'failed'); errors.push(label + ': ' + error.message); }
    }
  }

  if (type === 'status') {
    const map = { 'Implemented': 0, 'Partially Implemented': 0, 'Not Implemented': 0 };
    for (const c of ctx.controls) {
      const entry = ledger.controls?.[c.id];
      if (!entry) continue;
      try {
        const [tests, docs] = await Promise.all([
          vantaList('/controls/' + encodeURIComponent(c.id) + '/tests').catch(() => []),
          vantaList('/controls/' + encodeURIComponent(c.id) + '/documents').catch(() => []),
        ]);
        const items = [
          ...tests.filter((t) => !['DEACTIVATED', 'NOT_APPLICABLE'].includes(t.status)).map((t) => t.status === 'OK'),
          ...docs.filter((d) => d.uploadStatus !== 'Not relevant').map((d) => d.uploadStatus === 'OK'),
        ];
        if (!items.length) { bump('status', 'skipped'); continue; }
        const ok = items.filter(Boolean).length;
        const status = ok === items.length ? 'Implemented' : ok ? 'Partially Implemented' : 'Not Implemented';
        await tenantFetch('dest', ctx.base + '/controls/' + entry.id, { method: 'PATCH', body: { status } });
        map[status]++;
        bump('status', 'updated');
      } catch (error) { bump('status', 'failed'); errors.push('Status for ' + (c.externalId || c.name) + ': ' + error.message); }
    }
    notes.push('Estimated control status: ' + Object.entries(map).map(([k, n]) => n + ' ' + k).join(', ') + '. Worked out from Vanta test and document results; check before relying on it.');
  }

  return { counts, notes, errors };
}

/**
 * Attach a file to a ControlMap evidence request (shared with drata.js). Up to 10 MB goes as a
 * multipart upload; larger files use ControlMap's signed upload link.
 */
async function cmUploadEvidenceFile(base, requestId, blob, fileName) {
  if (!requestId) throw new Error('the evidence has no request to attach files to');
  if (blob.size <= 10 * 1024 * 1024) {
    const form = new FormData();
    form.append('file', blob, fileName);
    await tenantRaw('dest', base + '/evidence-requests/' + requestId + '/documents', { method: 'POST', body: form });
    return;
  }
  const signed = await tenantFetch('dest', base + '/evidence-requests/' + requestId + '/documents/signed-url', { method: 'POST', body: [{ file_name: fileName, file_size_bytes: blob.size }] });
  const target = signed?.documents?.[0];
  if (!target?.signed_url) throw new Error('ControlMap returned no upload link');
  const put = await fetch(target.signed_url, { method: target.method || 'PUT', body: blob, headers: blob.type ? { 'Content-Type': blob.type } : {} });
  if (!put.ok) throw new Error('large-file upload -> ' + put.status);
}

/** Download each current upload of a Vanta document and attach it to the ControlMap evidence request. */
async function vantaCopyFiles(doc, entry, ctx, { record, ledger, bump, notes, errors }) {
  const uploads = (await vantaList('/documents/' + encodeURIComponent(doc.id) + '/uploads').catch(() => [])).filter((u) => !u.deletionDate);
  for (const u of uploads) {
    const key = doc.id + ':' + u.id;
    if (ledger().files?.[key]) { bump('files', 'skipped'); continue; }
    const fileName = u.fileName || ((u.title || doc.title || 'file') + (u.mimeType?.split('/')[1] ? '.' + u.mimeType.split('/')[1].split(/[+;]/)[0] : ''));
    try {
      const res = await vantaGet('/documents/' + encodeURIComponent(doc.id) + '/uploads/' + encodeURIComponent(u.id) + '/media', { raw: true });
      await cmUploadEvidenceFile(ctx.base, entry.requestId, await res.blob(), fileName);
      await record('files', key, entry.id);
      bump('files', 'created');
    } catch (error) { bump('files', 'failed'); errors.push('File "' + fileName + '" (' + doc.title + '): ' + error.message); }
  }
}

async function vantaCmLookups({ cmClientId }) {
  const base = cmtBase(cmClientId);
  const [sets, families] = await Promise.all([
    cmtGetPages('dest', base + '/control-sets').catch(() => []),
    cmtGetPages('dest', base + '/control-families').catch(() => []),
  ]);
  return { controlSets: sets.map((s) => s.name).filter(Boolean), controlFamilies: families.map((f) => f.name).filter(Boolean) };
}

self.Vanta = {
  vantaConnect, vantaDisconnect, vantaStatus, vantaFrameworks, vantaPreflight, vantaStep, vantaCmLookups,
  vantaGet, vantaList, vantaRecord, vantaLedgerFor,
};
