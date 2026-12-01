// Drata → ControlMap migration (service worker side).
// Reads Drata's Public API v2 with a read-only API key the user creates, writes into one
// ControlMap client through the ScalePad key saved in Settings. Loaded after vanta.js, so it reuses
// the shared ControlMap helpers there (cmCreateWithOwner, cmControlIndex, cmUploadEvidenceFile,
// vNorm/vCode/vFrameworkKey/vHtml/vCounts) and tenantFetch / cmtSearch / cmtBase from background.js.
//
// Drata facts this file is built around (developers.drata.com, API v2):
//   - Bearer API key, created in Drata under Settings → API Keys ("All read" = read-only).
//   - Regions: public-api.drata.com, public-api.eu.drata.com, public-api.apac.drata.com; paths /public/v2.
//   - Cursor paging: size (≤500) + cursor, next cursor in pagination.cursor; expand[] for related objects.
//   - Frameworks, requirements, controls and evidence belong to a workspace; policies, risks,
//     vendors and users are account-wide.
//   - About 500 requests a minute per IP.

const DRATA_KEY = 'drataCredentials';          // chrome.storage.session only
const DRATA_LEDGER_KEY = 'drataMigrationLedger';
const DRATA_MIN_GAP_MS = 150;                  // ≈400 requests a minute, under Drata's 500
const DRATA_BASES = { na: 'https://public-api.drata.com', eu: 'https://public-api.eu.drata.com', apac: 'https://public-api.apac.drata.com' };

let drataLastCall = 0;

async function drataCreds() {
  const { [DRATA_KEY]: creds } = await chrome.storage.session.get(DRATA_KEY);
  if (!creds?.apiKey) throw new Error('Connect Drata first.');
  return creds;
}

async function drataPace() {
  const wait = drataLastCall + DRATA_MIN_GAP_MS - Date.now();
  if (wait > 0) await sleep(wait);
  drataLastCall = Date.now();
}

function drataError(status, path, body) {
  const message = body?.message || body?.error || '';
  if (status === 401) return new Error('Drata rejected the API key (401). Check it hasn’t expired or been revoked, and that the region is right.');
  if (status === 402) return new Error('Drata says this needs a plan feature the account doesn’t have (402): ' + path);
  if (status === 403) return new Error('The Drata key can’t read ' + path + ' (403). Give it the "All read" access level.');
  if (status === 412) return new Error('Drata needs its terms accepted in the Drata app before the API can be used (412).');
  return new Error('Drata GET ' + path + ' -> ' + status + (message ? ': ' + message : ''));
}

/** GET against Drata. `accept` lets a caller ask for HTML (policy text); raw returns the Response. */
async function drataGet(path, { raw = false, accept = 'application/json', creds = null } = {}) {
  const c = creds || await drataCreds();
  const base = DRATA_BASES[c.region] || DRATA_BASES.na;
  const delays = [2000, 5000, 15000];
  for (let attempt = 0; ; attempt++) {
    await drataPace();
    const res = await fetch(base + '/public/v2' + path, { headers: { Authorization: 'Bearer ' + c.apiKey, Accept: accept } });
    if ((res.status === 429 || res.status >= 500) && attempt < delays.length) { await sleep(delays[attempt]); continue; }
    if (!res.ok) {
      let body = null;
      try { body = await res.json(); } catch { /* not JSON */ }
      throw drataError(res.status, path, body);
    }
    if (raw) return res;
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  }
}

/** All pages of a Drata v2 list. */
async function drataList(path, { max = 10000, creds = null } = {}) {
  const out = [];
  let cursor = null;
  for (let page = 0; page < 200; page++) {
    const sep = path.includes('?') ? '&' : '?';
    const res = await drataGet(path + sep + 'size=500' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''), { creds });
    out.push(...(res?.data || []));
    if (out.length >= max) break;
    cursor = res?.pagination?.cursor || null;
    if (!cursor) break;
  }
  return out;
}

async function drataConnect({ apiKey, region = 'na' }) {
  const creds = { apiKey: String(apiKey || '').trim(), region: DRATA_BASES[region] ? region : 'na' };
  if (!creds.apiKey) throw new Error('Paste the Drata API key.');
  const workspaces = await drataList('/workspaces', { creds }); // throws a readable error if the key is refused
  await chrome.storage.session.set({ [DRATA_KEY]: creds });
  drataCache.clear();
  return { connected: true, region: creds.region, workspaces: workspaces.length };
}

async function drataDisconnect() {
  await chrome.storage.session.remove(DRATA_KEY);
  drataCache.clear();
  return { connected: false };
}

async function drataStatus() {
  const { [DRATA_KEY]: creds } = await chrome.storage.session.get(DRATA_KEY);
  return { connected: !!creds?.apiKey, region: creds?.region || 'na' };
}

// ---------- read cache (one run's worth) ----------

const drataCache = new Map();
async function dCached(key, load) {
  const hit = drataCache.get(key);
  if (hit && Date.now() - hit.at < 30 * 60 * 1000) return hit.data;
  const data = await load();
  drataCache.set(key, { at: Date.now(), data });
  return data;
}
const dList = (path) => dCached('list:' + path, () => drataList(path));

async function drataWorkspaces() {
  const rows = await dList('/workspaces');
  return rows.map((w) => ({ id: w.id, name: w.name || 'Workspace ' + w.id, primary: !!w.primary }));
}

/** Frameworks enabled in a workspace (the panel's framework list). */
async function drataFrameworks({ workspaceId } = {}) {
  if (!workspaceId) {
    const ws = await drataWorkspaces();
    workspaceId = (ws.find((w) => w.primary) || ws[0])?.id;
  }
  if (!workspaceId) return [];
  const rows = await dList('/workspaces/' + workspaceId + '/frameworks');
  return rows.filter((f) => f.isEnabled !== false).map((f) => ({ id: f.id, name: f.name || f.tag || f.slug || String(f.id), tag: f.tag || '' }));
}

// ---------- ledger: drata|<cmClientId> -> type -> drataId -> { id, at, ... } ----------

async function drataLedgerFor(cmClientId) {
  const { [DRATA_LEDGER_KEY]: l } = await chrome.storage.local.get(DRATA_LEDGER_KEY);
  return (l || {})['drata|' + cmClientId] || {};
}
async function drataRecord(cmClientId, type, drataId, cmId, extra = {}) {
  const { [DRATA_LEDGER_KEY]: l0 } = await chrome.storage.local.get(DRATA_LEDGER_KEY);
  const l = l0 || {};
  const k = 'drata|' + cmClientId;
  l[k] = l[k] || {};
  l[k][type] = l[k][type] || {};
  l[k][type][drataId] = { id: cmId, at: new Date().toISOString(), ...extra };
  await chrome.storage.local.set({ [DRATA_LEDGER_KEY]: l });
}

// The readiness check and the steps read the same URLs, so the step reuses the cached list.
const DRATA_PATHS = {
  policies: '/policies?expand[]=owner&expand[]=controls',
  evidence: '/evidence?expand[]=owners&expand[]=controls&expand[]=artifacts',
  risks: '/risks-search?expand[]=owners&expand[]=controls&expand[]=categories',
};

// ---------- context ----------

const dEmail = (o) => o?.email || o?.user?.email || null;
const dActive = (x) => !x?.archivedAt;

async function drataContext({ cmClientId, workspaceId, frameworkIds = [], includeLibrary = false }) {
  if (!cmClientId) throw new Error('Choose a ControlMap client.');
  if (!workspaceId) throw new Error('Choose a Drata workspace.');
  const base = cmtBase(cmClientId);
  const ws = '/workspaces/' + workspaceId;
  const all = await dList(ws + '/frameworks');
  const chosen = all.filter((f) => frameworkIds.map(String).includes(String(f.id)));
  const cmFrameworks = (await tenantFetch('dest', base + '/frameworks/objectives/summary').catch(() => null))?.framework_stats || [];

  const frameworks = [];
  const controlObjectives = new Map(); // drata control id → Set(objective id)
  const inFramework = new Set();       // drata control ids linked to a chosen framework
  for (const f of chosen) {
    const requirements = await dList(ws + '/frameworks/' + f.id + '/requirements?expand[]=controls');
    for (const r of requirements) for (const c of r.controls || []) inFramework.add(c.id);
    const keys = [f.name, f.tag, f.slug].map(vFrameworkKey).filter(Boolean);
    const cm = cmFrameworks.find((c) => keys.includes(vFrameworkKey(c.name)))
      || cmFrameworks.find((c) => keys.some((k) => k && (vFrameworkKey(c.name).includes(k) || k.includes(vFrameworkKey(c.name)))));
    let matched = 0;
    if (cm) {
      const objectives = await cmtSearch('dest', base + '/frameworks/' + cm.id + '/objectives/search', { pick: (r) => r?.objectives }).catch(() => []);
      const byCode = new Map(objectives.map((o) => [vCode(o.code), o.id]));
      for (const r of requirements) {
        // Drata's samples put the requirement code ("CC6.1", "A.5.1.1") in `code`, older ones in `name`.
        const objectiveId = byCode.get(vCode(r.code)) || byCode.get(vCode(r.name));
        if (!objectiveId) continue;
        matched++;
        for (const c of r.controls || []) {
          if (!controlObjectives.has(c.id)) controlObjectives.set(c.id, new Set());
          controlObjectives.get(c.id).add(objectiveId);
        }
      }
    }
    frameworks.push({ id: f.id, name: f.name || f.tag, cmName: cm?.name || null, cmId: cm?.id || null, requirements: requirements.length, requirementsMatched: matched });
  }

  const controls = (await dList(ws + '/controls')).filter(dActive).filter((c) => includeLibrary || inFramework.has(c.id));
  return { base, ws, frameworks, controls, controlObjectives };
}

// ---------- preflight ----------

async function drataPreflight(payload) {
  const ctx = await drataContext(payload);
  const ledger = await drataLedgerFor(payload.cmClientId);
  const objects = new Set(payload.objects || []);
  const notes = [];
  const counts = { controls: ctx.controls.length };
  const index = await cmControlIndex(ctx.base);
  let match = 0; let create = 0;
  for (const c of ctx.controls) {
    if (ledger.controls?.[c.id] || index.byCode.has(vCode(c.code)) || index.byName.has(vNorm(c.name))) match++; else create++;
  }
  if (objects.has('policies')) counts.policies = (await dList(DRATA_PATHS.policies)).filter((p) => p.status !== 'ARCHIVED' && p.status !== 'REPLACED').length;
  if (objects.has('evidence')) counts.evidence = (await dList(ctx.ws + DRATA_PATHS.evidence)).length;
  if (objects.has('risks')) {
    const risks = (await dList(DRATA_PATHS.risks)).filter((r) => r.status !== 'ARCHIVED');
    counts.risks = risks.length;
    const cats = await tenantFetch('dest', ctx.base + '/risks/categories').catch(() => []);
    const have = new Set((Array.isArray(cats) ? cats : cats?.data || []).map((c) => vNorm(c.name)));
    const missing = [...new Set(risks.flatMap((r) => (r.categories || []).map((c) => c.name || c)))].filter((n) => n && !have.has(vNorm(n)));
    if (missing.length) notes.push('Risk categories not in ControlMap (risks are created without a category): ' + missing.slice(0, 8).join(', ') + (missing.length > 8 ? '…' : '') + '.');
    if (risks.some((r) => r.impact > 5 || r.likelihood > 5)) notes.push('Some Drata risks use a scale above 5. ControlMap scores 1–5, so those scores are written into the description instead.');
  }
  if (objects.has('vendors')) counts.vendors = (await dList('/vendors')).length;

  if (objects.has('controls') && create && (!payload.controlSet || !payload.controlFamily)) {
    notes.push(create + ' control(s) need creating, which requires a control set and family. Create them in ControlMap if the lists are empty; the API cannot.');
  }
  const unmatched = ctx.frameworks.filter((f) => !f.cmName);
  if (unmatched.length) notes.push('Enable ' + unmatched.map((f) => f.name).join(', ') + ' on the ControlMap client to link controls to their requirements. Frameworks cannot be enabled through the API.');
  notes.push('Owners are matched by email. ControlMap users cannot be created through the API, so owners who are not users there are left unset.');
  return { counts, frameworks: ctx.frameworks, controls: { match, create }, notes };
}

// ---------- steps ----------

/** Split policy HTML into ControlMap sections on top-level headings; one section if there are none. */
function drataSections(html, fallbackTitle) {
  const parts = String(html || '').split(/(?=<h[12][^>]*>)/i).map((s) => s.trim()).filter(Boolean);
  const sections = parts.map((part) => {
    const m = part.match(/^<h[12][^>]*>([\s\S]*?)<\/h[12]>/i);
    const title = m ? m[1].replace(/<[^>]+>/g, '').trim() : '';
    return { title: (title || fallbackTitle).slice(0, 250), description: m ? part.slice(m[0].length).trim() || '<p></p>' : part };
  });
  return sections.length ? sections : [{ title: fallbackTitle, description: '<p></p>' }];
}

async function drataStep(payload) {
  const { type, dryRun = false, cmClientId } = payload;
  const notes = [];
  const errors = [];
  const { counts, bump } = vCounts();
  const ctx = await drataContext(payload);
  let ledger = await drataLedgerFor(cmClientId);
  const record = async (t, id, cmId, extra) => { await drataRecord(cmClientId, t, id, cmId, extra); ledger = await drataLedgerFor(cmClientId); };
  // Drata refers to controls by code (DCF-12) in policies, evidence and risks.
  const cmCodeForDrataCode = () => new Map(Object.values(ledger.controls || {}).filter((e) => e.srcCode).map((e) => [vCode(e.srcCode), e.code]));

  if (type === 'controls') {
    const index = await cmControlIndex(ctx.base);
    const needCreate = ctx.controls.some((c) => !ledger.controls?.[c.id] && !index.byCode.has(vCode(c.code)) && !index.byName.has(vNorm(c.name)));
    if (needCreate && !dryRun && (!payload.controlSet || !payload.controlFamily)) throw new Error('Choose a control set and family for new controls.');
    for (const c of ctx.controls) {
      const label = 'Control ' + (c.code || c.name);
      if (ledger.controls?.[c.id]) { bump('controls', 'skipped'); continue; }
      const existing = index.byCode.get(vCode(c.code)) || index.byName.get(vNorm(c.name));
      if (dryRun) { bump('controls', existing ? 'updated' : 'created'); continue; }
      try {
        let cm = existing;
        if (!cm) {
          const owner = dEmail((c.owners || [])[0]);
          cm = await cmCreateWithOwner(ctx.base + '/controls', {
            type: 'Preventive', name: c.name, description: c.description || c.name,
            control_set_name: payload.controlSet, control_family_name: payload.controlFamily,
            ...(owner ? { owner_email: owner } : {}),
          }, 'owner_email', notes, label);
          const implementation = [
            c.activity ? 'Activity: ' + c.activity : null, c.question ? 'Question: ' + c.question : null,
            c.rationale ? 'Rationale: ' + c.rationale : null, c.code ? 'Drata control ' + c.code : null,
          ].filter(Boolean).join('\n\n');
          if (implementation) await tenantFetch('dest', ctx.base + '/controls/' + cm.id, { method: 'PATCH', body: { implementation_notes: implementation } }).catch((e) => notes.push(label + ' notes: ' + e.message));
        }
        const objectiveIds = [...(ctx.controlObjectives.get(c.id) || [])];
        if (objectiveIds.length) {
          await tenantFetch('dest', ctx.base + '/controls/' + cm.id + '/mappings', { method: 'POST', body: { objective_ids: objectiveIds.slice(0, 200) } })
            .catch((e) => notes.push(label + ' framework links: ' + e.message));
        }
        await record('controls', c.id, cm.id, { code: cm.code, srcCode: c.code || null });
        bump('controls', existing ? 'updated' : 'created');
      } catch (error) { bump('controls', 'failed'); errors.push(label + ': ' + error.message); }
    }
  }

  if (type === 'status') {
    // Drata's own readiness verdict: ready → Implemented; some passing tests or valid evidence → Partially.
    const tally = { 'Implemented': 0, 'Partially Implemented': 0, 'Not Implemented': 0 };
    for (const c of ctx.controls) {
      const entry = ledger.controls?.[c.id];
      if (!entry) continue;
      const passing = (c.testIds?.passing || []).length;
      const validEvidence = (c.evidenceIds?.valid || c.evidenceIds?.validEvidenceIds || []).length;
      const status = c.flags?.isReady ? 'Implemented' : passing || validEvidence ? 'Partially Implemented' : 'Not Implemented';
      if (dryRun) { bump('status', 'updated'); tally[status]++; continue; }
      try {
        await tenantFetch('dest', ctx.base + '/controls/' + entry.id, { method: 'PATCH', body: { status } });
        tally[status]++;
        bump('status', 'updated');
      } catch (error) { bump('status', 'failed'); errors.push('Status for ' + (c.code || c.name) + ': ' + error.message); }
    }
    notes.push('Control status from Drata readiness: ' + Object.entries(tally).map(([k, n]) => n + ' ' + k).join(', ') + '.');
  }

  if (type === 'policies') {
    const policies = (await dList(DRATA_PATHS.policies)).filter((p) => p.status !== 'ARCHIVED' && p.status !== 'REPLACED');
    const existing = await cmtSearch('dest', ctx.base + '/policies/search', { pick: (r) => r?.policies }).catch(() => []);
    const byTitle = new Map(existing.map((p) => [vNorm(p.title), p]));
    const codeMap = cmCodeForDrataCode();
    let textless = 0;
    for (const p of policies) {
      const label = 'Policy ' + p.name;
      if (ledger.policies?.[p.id]) { bump('policies', 'skipped'); continue; }
      const match = byTitle.get(vNorm(p.name));
      if (dryRun) { bump('policies', match ? 'updated' : 'created'); continue; }
      try {
        let cm = match;
        if (!cm) {
          let html = '';
          if (p.currentVersionId) {
            html = await drataGet('/policies/' + p.id + '/policy-versions/' + p.currentVersionId, { raw: true, accept: 'text/html' })
              .then((r) => r.text()).catch(() => '');
            if (/^\s*[{[]/.test(html)) html = ''; // got JSON details rather than the HTML body
          }
          if (!html) textless++;
          const about = vHtml(
            p.description,
            'Drata version ' + [p.version, p.subVersion].filter((x) => x != null).join('.') + (p.approvedAt ? ', approved ' + String(p.approvedAt).slice(0, 10) : '') + (p.renewalDate ? ', renewal ' + String(p.renewalDate).slice(0, 10) : '') + '.',
          );
          const sections = html ? drataSections(html, p.name) : [{ title: 'Overview', description: about + vHtml('Migrated from Drata. The policy text was not available through the API; copy it from Drata.') }];
          if (html) sections.unshift({ title: 'About this policy', description: about });
          cm = await tenantFetch('dest', ctx.base + '/policies', { method: 'POST', body: { title: p.name, sections } });
          const owner = dEmail(p.owner);
          if (owner) await tenantFetch('dest', ctx.base + '/policies/' + cm.id, { method: 'PATCH', body: { owner } }).catch(() => notes.push(label + ': owner ' + owner + ' is not a user in this ControlMap client, so it was left unset.'));
        }
        const codes = (p.controls || []).map((c) => codeMap.get(vCode(c.code))).filter(Boolean);
        if (codes.length) await tenantFetch('dest', ctx.base + '/policies/' + cm.id + '/mappings', { method: 'POST', body: { control_codes: codes } }).catch((e) => notes.push(label + ' control links: ' + e.message));
        await record('policies', p.id, cm.id, { code: cm.code });
        bump('policies', match ? 'updated' : 'created');
      } catch (error) { bump('policies', 'failed'); errors.push(label + ': ' + error.message); }
    }
    if (textless) notes.push(textless + ' polic' + (textless === 1 ? 'y' : 'ies') + ' came across without text (Drata returned no HTML); copy the text from Drata.');
    if (policies.length) notes.push('New ControlMap policies start In Review; Drata approval history stays in Drata.');
  }

  if (type === 'evidence') {
    const evidence = await dList(ctx.ws + DRATA_PATHS.evidence);
    const codeMap = cmCodeForDrataCode();
    for (const e of evidence) {
      const label = 'Evidence ' + e.name;
      let entry = ledger.evidence?.[e.id];
      if (dryRun) { bump('evidence', entry ? 'skipped' : 'created'); continue; }
      try {
        if (!entry) {
          const owner = dEmail((e.owners || [])[0]);
          const created = await cmCreateWithOwner(ctx.base + '/evidences', {
            title: e.name,
            description: [e.description, e.implementationGuidance ? 'Guidance: ' + e.implementationGuidance : null, e.status ? 'Drata status: ' + e.status : null, e.renewalDate ? 'Renewal: ' + String(e.renewalDate).slice(0, 10) : null].filter(Boolean).join('\n\n'),
            ...(owner ? { owner_email: owner } : {}),
          }, 'owner_email', notes, label);
          const codes = (e.controls || []).map((c) => codeMap.get(vCode(c.code))).filter(Boolean);
          if (codes.length) await tenantFetch('dest', ctx.base + '/evidences/' + created.id + '/mappings', { method: 'POST', body: { control_codes: codes } }).catch((x) => notes.push(label + ' control links: ' + x.message));
          await record('evidence', e.id, created.id, { requestId: created.evidence_request_id });
          entry = ledger.evidence[e.id];
          bump('evidence', 'created');
        } else bump('evidence', 'skipped');
        await drataCopyArtifacts(e, entry, ctx, { record, ledger: () => ledger, bump, notes, errors });
      } catch (error) { bump('evidence', 'failed'); errors.push(label + ': ' + error.message); }
    }
    if (dryRun) notes.push('Files are counted during the real run: each evidence item’s file artifacts are downloaded from Drata and attached; link artifacts become evidence links.');
  }

  if (type === 'risks') {
    const risks = (await dList(DRATA_PATHS.risks)).filter((r) => r.status !== 'ARCHIVED');
    const cats = await tenantFetch('dest', ctx.base + '/risks/categories').catch(() => []);
    const catNames = new Map((Array.isArray(cats) ? cats : cats?.data || []).map((c) => [vNorm(c.name), c.name]));
    const codeMap = cmCodeForDrataCode();
    const score = (n) => (Number.isInteger(n) && n >= 1 && n <= 5 ? n : undefined);
    for (const r of risks) {
      const label = 'Risk ' + (r.riskId || r.title);
      if (ledger.risks?.[r.id]) { bump('risks', 'skipped'); continue; }
      if (dryRun) { bump('risks', 'created'); continue; }
      try {
        const category = (r.categories || []).map((c) => catNames.get(vNorm(c.name || c))).find(Boolean);
        const extra = [
          r.treatmentPlan ? 'Treatment in Drata: ' + r.treatmentPlan + (r.treatmentDetails ? ' — ' + r.treatmentDetails : '') : null,
          r.residualImpact || r.residualLikelihood ? 'Residual impact / likelihood in Drata: ' + (r.residualImpact ?? '–') + ' / ' + (r.residualLikelihood ?? '–') + (r.residualScore != null ? ' (score ' + r.residualScore + ')' : '') : null,
          !score(r.impact) || !score(r.likelihood) ? 'Inherent impact / likelihood in Drata: ' + (r.impact ?? '–') + ' / ' + (r.likelihood ?? '–') : null,
          r.anticipatedCompletionDate ? 'Anticipated completion: ' + String(r.anticipatedCompletionDate).slice(0, 10) : null,
          (r.categories || []).length ? 'Drata categories: ' + r.categories.map((c) => c.name || c).join(', ') : null,
          r.riskId ? 'Drata risk ' + r.riskId : null,
        ].filter(Boolean).join('\n');
        const owner = dEmail((r.owners || [])[0]);
        const created = await cmCreateWithOwner(ctx.base + '/risks', {
          name: r.title || r.riskId || 'Risk', description: [r.description, extra].filter(Boolean).join('\n\n'),
          ...(category ? { risk_category: category } : {}), ...(owner ? { owner_email: owner } : {}),
          ...(score(r.impact) ? { impact: r.impact } : {}), ...(score(r.likelihood) ? { likelihood: r.likelihood } : {}),
        }, 'owner_email', notes, label);
        await record('risks', r.id, created.id, { code: created.code });
        const codes = (r.controls || []).map((c) => codeMap.get(vCode(c.code))).filter(Boolean);
        if (codes.length) await tenantFetch('dest', ctx.base + '/risks/' + created.id + '/mappings', { method: 'POST', body: { control_codes: codes } }).catch((x) => notes.push(label + ' control links: ' + x.message));
        bump('risks', 'created');
      } catch (error) { bump('risks', 'failed'); errors.push(label + ': ' + error.message); }
    }
    if (risks.length) notes.push('Risk treatment and residual scores cannot be set through the ControlMap API, so they are written into each risk’s description.');
  }

  if (type === 'vendors') {
    const vendors = await dList('/vendors');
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
          const owner = dEmail(v.user);
          const contactEmail = Array.isArray(v.contactsEmail) ? v.contactsEmail[0] : v.contactsEmail;
          const contact = v.contactAtVendor && contactEmail && v.contactAtVendor.length <= 45 && contactEmail.length <= 45;
          const description = [
            v.servicesProvided, v.notes,
            [v.category ? 'Category: ' + v.category : null, v.status ? 'Drata status: ' + v.status : null, v.critical ? 'Critical vendor' : null, v.hasPii ? 'Handles PII' : null].filter(Boolean).join(' · '),
            'Risk in Drata: ' + (v.risk || '–') + ' · inherent ' + (v.inherentRiskLevel || '–') + ' · residual ' + (v.residualRiskLevel || '–'),
            (v.dataAccessedOrProcessedList || []).length ? 'Data accessed: ' + v.dataAccessedOrProcessedList.map((d) => d.name || d).join(', ') : null,
            v.renewalDate ? 'Renewal: ' + String(v.renewalDate).slice(0, 10) : null,
            String(v.name || '').length > 45 ? 'Full name: ' + v.name : null,
          ].filter(Boolean).join('\n');
          cm = await cmCreateWithOwner(ctx.base + '/vendors', {
            name, description, ...(owner ? { owner_email: owner } : {}),
            ...(contact ? { contact_name: v.contactAtVendor, contact_email: contactEmail } : {}),
          }, 'owner_email', notes, label);
          const risks = cm.lookup_options?.manual_risks || [];
          const level = { HIGH: 'high', MODERATE: 'medium', MEDIUM: 'medium', LOW: 'low', CRITICAL: 'critical' }[v.risk || v.residualRiskLevel || v.inherentRiskLevel];
          const manual = level && risks.find((r) => vNorm(r.name).includes(level));
          if (manual) await tenantFetch('dest', ctx.base + '/vendors/' + encodeURIComponent(cm.code), { method: 'PATCH', body: { manual_risk: manual.name } }).catch(() => {});
          if (v.url) await tenantFetch('dest', ctx.base + '/vendors/' + encodeURIComponent(cm.code) + '/links', { method: 'POST', body: { name: 'Website', url: v.url } }).catch((x) => notes.push(label + ' website link: ' + x.message));
        }
        await record('vendors', v.id, cm.id, { code: cm.code });
        bump('vendors', match ? 'updated' : 'created');
      } catch (error) { bump('vendors', 'failed'); errors.push(label + ': ' + error.message); }
    }
  }

  return { counts, notes, errors };
}

/** File artifacts → download through Drata's signed URL and attach; link artifacts → evidence links. */
async function drataCopyArtifacts(e, entry, ctx, { record, ledger, bump, notes, errors }) {
  const artifacts = (e.artifacts || []).filter(dActive);
  for (const a of artifacts) {
    const key = e.id + ':' + (a.id || a.artifactName);
    if (ledger().files?.[key]) { bump('files', 'skipped'); continue; }
    const name = a.artifactName || a.name || 'file';
    try {
      if (a.artifactType === 'URL') {
        if (!a.source) { bump('files', 'skipped'); continue; }
        await tenantFetch('dest', ctx.base + '/evidence-requests/links', { method: 'POST', body: { evidence_request_id: entry.requestId, name: name.slice(0, 255), hyperlink: String(a.source).slice(0, 2000) } });
      } else if (a.artifactType === 'TEST_RESULT') {
        bump('files', 'skipped');
        continue;
      } else {
        const detail = await drataGet(ctx.ws + '/evidence-library/' + e.id + '/versions/' + (a.versionId || a.id) + '?expand[]=downloadUrl');
        const url = typeof detail?.downloadUrl === 'string' ? detail.downloadUrl : detail?.downloadUrl?.signedUrl || detail?.downloadUrl?.url;
        if (!url) throw new Error('Drata returned no download link');
        const res = await fetch(url);
        if (!res.ok) throw new Error('download -> ' + res.status);
        const fileName = /\.[a-z0-9]{2,5}$/i.test(name) ? name : name + (a.extension ? '.' + String(a.extension).replace(/^\./, '') : '');
        await cmUploadEvidenceFile(ctx.base, entry.requestId, await res.blob(), fileName);
      }
      await record('files', key, entry.id);
      bump('files', 'created');
    } catch (error) { bump('files', 'failed'); errors.push('File "' + name + '" (' + e.name + '): ' + error.message); }
  }
}

self.Drata = {
  drataConnect, drataDisconnect, drataStatus, drataWorkspaces, drataFrameworks, drataPreflight, drataStep,
  drataGet, drataList, drataLedgerFor,
};
