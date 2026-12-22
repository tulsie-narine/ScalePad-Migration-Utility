/**
 * Lifecycle Insights (LCI) → ScalePad CS comparison report. Read-only.
 *
 * Two readers and one comparison engine:
 *  - lciPageRead runs inside the user's signed-in app.lifecycleinsights.io tab (executeScript,
 *    world: MAIN). LCI keeps its Cognito idToken in localStorage; the reader sends it as the raw
 *    Authorization header (no "Bearer"), by XHR, the way LCI's own app does. Only GETs and LCI's
 *    "get_*" read operations are used. The token never leaves the page.
 *  - spPageRead runs inside the signed-in lm.scalepad.com tab (world: MAIN) and reuses the bearer
 *    token that lm-auth-hook.js remembered from the app's own API calls. With an API key in
 *    Settings the background worker reads the same data through the public API instead.
 *    Paths are written in public-API form (/cs/…, /app/…); the tab reader maps them to the web
 *    app's /api/lm/… and /api/app/… equivalents, which return the same shapes.
 *  - compareClient / compareAccount pair records on natural keys and compare field values.
 *
 * Shared between the side panel (window) and the background worker (importScripts).
 */
(function (root) {
  const LCI_API = 'https://p1.api.lifecycleinsights.io/v3/';

  /** Runs inside the LCI tab (executeScript, world: 'MAIN'). Must be self-contained. */
  async function lciPageRead(args) {
    const key = Object.keys(localStorage).find((k) => /^CognitoIdentityServiceProvider\..+\.idToken$/.test(k));
    const token = key && localStorage.getItem(key);
    if (!token) return { ok: false, error: 'Sign in to Lifecycle Insights in this browser, then try again.' };
    let claims = {};
    try { claims = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))); } catch (_e) { /* fall through */ }
    if (claims.exp && claims.exp * 1000 < Date.now()) return { ok: false, error: 'Your Lifecycle Insights session has expired. Reload Lifecycle Insights, then try again.' };
    const T = String(args.tenantId || claims['custom:currentTenantId'] || '');
    const userId = Number(claims.userId) || null;
    if (!T) return { ok: false, error: 'Could not tell which Lifecycle Insights tenant you are signed in to.' };
    const API = 'https://p1.api.lifecycleinsights.io/v3/';
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    // companyManager answers 200 with an empty body if ANY query parameter is present, so the
    // cache-buster has to be skippable: pass bare for those reads.
    const once = (path, body, bare) => new Promise((resolve, reject) => {
      const x = new XMLHttpRequest();
      const url = API + path + (body || bare ? '' : (path.includes('?') ? '&' : '?') + 'random=' + Math.random());
      x.open(body ? 'POST' : 'GET', url);
      // Re-read the token on every call: LCI's app renews it in localStorage while it runs.
      x.setRequestHeader('Authorization', localStorage.getItem(key) || token);
      x.setRequestHeader('Accept', 'application/json, text/plain, */*');
      if (body) x.setRequestHeader('Content-Type', 'application/json');
      x.timeout = 60000;
      x.onload = () => {
        if (x.status === 401 || x.status === 403) return reject(Object.assign(new Error('Lifecycle Insights refused ' + path.split('?')[0] + ' (' + x.status + '). Reload Lifecycle Insights and sign in again.'), { auth: x.status === 401 }));
        if (x.status === 429 || x.status >= 500) return reject(Object.assign(new Error('Lifecycle Insights ' + path.split('?')[0] + ' → ' + x.status), { retry: true }));
        if (x.status < 200 || x.status >= 300) return reject(new Error('Lifecycle Insights ' + path.split('?')[0] + ' → ' + x.status));
        try { resolve(JSON.parse(x.responseText || 'null')); } catch (_e) { reject(new Error('Lifecycle Insights returned something that is not JSON for ' + path.split('?')[0])); }
      };
      x.onerror = () => reject(Object.assign(new Error('Network error reaching Lifecycle Insights.'), { retry: true }));
      x.ontimeout = () => reject(Object.assign(new Error('Lifecycle Insights took too long to answer ' + path.split('?')[0]), { retry: true }));
      x.send(body ? JSON.stringify(body) : null);
    });
    const call = async (path, body, bare) => {
      for (let attempt = 0; ; attempt++) {
        try { return await once(path, body, bare); } catch (e) {
          if (!e.retry || attempt >= 3) throw e;
          await sleep(800 * (attempt + 1) * (attempt + 1));
        }
      }
    };
    // LCI's read operations (POST with an operation name). Only get_* operations are ever sent.
    const op = (path, operation, payload) => {
      if (!/^get_/.test(operation)) throw new Error('Refusing a non-read Lifecycle Insights operation.');
      return call(path, { userId, operation, payload: payload || {} });
    };
    const signArtifacts = async (path, meetings) => {
      for (const m of meetings) for (const a of m.artifacts || []) {
        if (!a.path) continue;
        try { a.url = (await call(path, { operation: 'generate_presigned_url', user_id: userId, payload: { report_path: a.path } }))?.presigned_url || ''; } catch (_e) { a.url = ''; }
      }
      return meetings;
    };
    // The full Report Builder template list is large (LCI hands it over through a signed download),
    // so it is fetched once per page load and kept for 15 minutes.
    const reportBuilderAll = async (fresh) => {
      const cache = window.__lciReportBuilder;
      if (!fresh && cache && Date.now() - cache.at < 15 * 60000) return cache.data;
      let r = await call('tenant/' + T + '/reportBuilder?fetchAllProps=yes');
      if (r && r.s3_key && !r.templates) r = await (await fetch(r.s3_key)).json();
      const all = r?.templates || [];
      window.__lciReportBuilder = { at: Date.now(), data: all };
      return all;
    };
    const pick = (o, keys) => { const out = {}; for (const k of keys) if (o && o[k] !== undefined) out[k] = o[k]; return out; };

    try {
      if (args.mode === 'setup') {
        const mappings = [];
        for (let offset = 0, guard = 0; guard < 100; guard++) {
          const res = await call('lmx-migration/' + T + '/clients/connected/list?limit=100&offset=' + offset);
          const rows = res?.mappings || [];
          mappings.push(...rows);
          offset += rows.length;
          if (!rows.length || !res?.pagination?.has_more) break;
        }
        const history = [];
        for (let page = 1; page <= 50; page++) {
          const res = await call('lmx-migration/' + T + '/migration/list/history?page=' + page + '&pageSize=50').catch(() => null);
          history.push(...(res?.migrations || []));
          if (!res || page >= (res.pagination?.totalPages || 1)) break;
        }
        const anyCompany = mappings[0]?.lci_tenant_company_id;
        const [assessmentTemplates, recTemplates] = await Promise.all([
          op('tenant/' + T + '/assessments/', 'get_assessments').then((r) => r?.assessments || []).catch((e) => ({ error: e.message })),
          anyCompany
            ? op('tenant/' + T + '/company/' + anyCompany + '/projecttemplate/0', 'get_tenant_templates', { project: { tenant_company_project_id: 0 } }).then((r) => r?.templates || []).catch((e) => ({ error: e.message }))
            : Promise.resolve([]),
        ]);
        return {
          ok: true,
          tenantId: T,
          mappings: mappings.map((m) => pick(m, ['lci_tenant_company_id', 'lci_display_name', 'lm_client_id', 'lm_display_name'])),
          history: history.map((h) => pick(h, ['data_type', 'status', 'created_at', 'completed_at', 'updated_at', 'name'])),
          assessmentTemplates: Array.isArray(assessmentTemplates) ? assessmentTemplates.map((t) => pick(t, ['assessment_template_id', 'moniker', 'owner_tenant_moniker', 'in_use_count'])) : assessmentTemplates,
          recTemplates: Array.isArray(recTemplates) ? recTemplates.map((t) => pick(t, ['tenant_project_template_id', 'moniker', 'priority', 'labor_cost', 'materials_cost'])) : recTemplates,
        };
      }

      // Every recommendation template with what migrating it needs: description and recurring charges.
      // LCI serves the account's templates under any company id.
      // Report Builder templates for the pick list: name, section count and how many clients use each.
      if (args.mode === 'reportTemplates') {
        const all = await reportBuilderAll(!!args.fresh);
        return {
          ok: true,
          templates: all.map((t) => {
            const clients = new Set();
            for (const c of t.report_components || []) for (const k of Object.keys(c.properties || {})) clients.add(k);
            return { template_id: t.template_id, name: t.template_moniker || 'Untitled template', sections: (t.report_components || []).length, clients: clients.size };
          }),
        };
      }

      if (args.mode === 'recTemplates') {
        if (!args.companyId) return { ok: false, error: 'Load clients first: Lifecycle Insights lists templates through a client.' };
        const r = await op('tenant/' + T + '/company/' + args.companyId + '/projecttemplate/0', 'get_tenant_templates', { project: { tenant_company_project_id: 0 } });
        return {
          ok: true,
          templates: (r?.templates || []).map((t) => ({
            ...pick(t, ['tenant_project_template_id', 'moniker', 'priority', 'description', 'labor_cost', 'materials_cost']),
            recurring: (t.project_contracts || []).map((c) => pick(c, ['vendor', 'account', 'description', 'cost', 'billing_cycle'])),
          })),
        };
      }

      // Every client in the LCI tenant. The backup for accounts that never linked their clients in
      // LCI's own Migrate Data to Lifecycle Manager tool, where clients/connected/list is empty.
      if (args.mode === 'allClients') {
        // One bare call: companyManager answers 200 with an empty body if it is given any query
        // parameter at all, its own paging included, and it returns the whole tenant on one page.
        const res = await call('tenant/' + T + '/companyManager', null, true);
        const companies = res?.companies || [];
        if (!res || !Array.isArray(res.companies)) return { ok: false, error: 'Lifecycle Insights did not return its client list.' };
        const pages = Number(res.pageInfo?.totalPages) || 1;
        return {
          ok: true,
          tenantId: T,
          // Said plainly rather than silently dropping clients, if LCI ever starts paging this route.
          truncated: pages > 1 ? pages : 0,
          clients: companies
            .filter((c) => c.tenant_company_id != null && String(c.company_name || '').trim())
            .map((c) => ({
              lci_tenant_company_id: c.tenant_company_id,
              lci_display_name: String(c.company_name).trim(),
              active: c.is_active !== undefined ? !!c.is_active : !!c.active_flag,
              source: c.source || '',
            })),
        };
      }

      if (args.mode === 'client') {
        const C = args.companyId;
        const base = 'tenant/' + T + '/company/' + C + '/';
        const want = new Set(args.types || []);
        const out = { ok: true, errors: {} };
        const job = async (type, fn) => {
          if (!want.has(type)) return;
          try { out[type] = await fn(); } catch (e) { out.errors[type] = e.message; if (e.auth) throw e; }
        };
        await Promise.all([
          job('meetings', async () => {
            const r = await call(base + 'qbrManager');
            return (r?.meetings || []).map((m) => ({
              ...pick(m, ['meeting_id', 'meeting_date', 'meeting_type_moniker', 'meeting_status', 'contact_name', 'account_manager']),
              note_count: (m.meeting_notes || []).length,
              attendee_count: Array.isArray(m.attendees) ? m.attendees.length : Array.isArray(m.meeting_attendees) ? m.meeting_attendees.length : null,
            }));
          }),
          job('initiatives', async () => {
            const r = await call(base + 'projectList');
            return (r?.projects || []).map((p) => pick(p, ['tenant_company_project_id', 'moniker', 'start_date', 'end_date', 'priority', 'status', 'project_state', 'labor_cost', 'materials_cost', 'replacement_cost', 'recurring_cost', 'total_cost']));
          }),
          job('agreements', async () => {
            const r = await call(base + 'contracts');
            return (r?.contracts || []).map((c) => pick(c, ['tenant_company_contract_id', 'vendor', 'description', 'cost', 'mrr', 'billing_cycle', 'end_date', 'auto_renew_flag', 'is_auto_renew', 'contract_status', 'integration_moniker']));
          }),
          job('assetTypes', async () => {
            const r = await call(base + 'companyAssetType');
            return (r?.assetTypes || []).map((a) => pick(a, ['asset_type_id', 'asset_type_moniker', 'default_life_in_months', 'default_replacement_cost']));
          }),
          job('assessments', async () => {
            const r = await op(base + 'assessmentEvents/', 'get_events');
            return (r?.assessments || []).map((a) => pick(a, ['assessment_event_id', 'assessment_template_id', 'assessment_template_moniker', 'event_type_moniker', 'assessment_date', 'display_score', 'total_items', 'nbr_items_answered', 'pct_complete']));
          }),
        ]);
        return out;
      }
      // Full records for migrating one client: everything the comparison reads, plus note text,
      // whole assessment events (questions, choices, answers, comments) and Report Builder content.
      if (args.mode === 'migrate') {
        const C = args.companyId;
        const base = 'tenant/' + T + '/company/' + C + '/';
        const want = new Set(args.types || []);
        const out = { ok: true, errors: {} };
        const job = async (type, fn) => {
          if (!want.has(type)) return;
          try { out[type] = await fn(); } catch (e) { out.errors[type] = e.message; if (e.auth) throw e; }
        };
        await job('meetings', async () => signArtifacts(base + 'qbrManager', ((await call(base + 'qbrManager'))?.meetings || []).map((m) => ({
          ...pick(m, ['meeting_id', 'meeting_date', 'meeting_type_moniker', 'meeting_status', 'contact_name', 'account_manager', 'display_score']),
          notes: (m.meeting_notes || []).map((n) => pick(n, ['meeting_note_id', 'meeting_note_date', 'meeting_note', 'meeting_note_user'])),
          artifacts: (m.artifacts || []).map((a) => (typeof a === 'string' ? { name: a } : { name: a.moniker || a.file_name || a.name || 'Attachment', path: a.report_path || '' })),
          linked: (m.linked_recommendations || []).map((r) => r.tenant_company_project_id || r.project_id || r.id).filter(Boolean),
        }))));
        await job('initiatives', async () => (await call(base + 'projectList'))?.projects || []);
        await job('agreements', async () => (await call(base + 'contracts'))?.contracts || []);
        await job('assetTypes', async () => (await call(base + 'companyAssetType'))?.assetTypes || []);
        await job('assessments', async () => {
          const events = (await op(base + 'assessmentEvents/', 'get_events'))?.assessments || [];
          const full = [];
          for (const ev of events) {
            const r = await op(base + 'assessmentEvents/', 'get_event', { assessmentEventId: ev.assessment_event_id });
            const a = r?.assessment || {};
            // The event's date can sit under several names; keep every date-like field for the warning.
            const dateFields = {};
            for (const src of [ev, a]) for (const [k, v] of Object.entries(src)) if (/date|_at$/i.test(k) && v != null && v !== '' && typeof v !== 'object') dateFields[k] = v;
            const pickDate = ['assessment_date', 'event_date', 'assessment_event_date', 'date_performed', 'performed_date', 'performed_at', 'completed_date', 'completed_at']
              .map((k) => ev[k] ?? a[k]).find((v) => v != null && v !== '');
            full.push({
              ...pick(ev, ['assessment_event_id', 'assessment_template_id', 'assessment_template_moniker', 'event_type_moniker', 'assessment_date', 'display_score', 'total_items', 'nbr_items_answered', 'pct_complete', 'performed_by_name', 'comments']),
              assessment_date: pickDate ?? ev.assessment_date ?? null,
              // Who performed it: LCI's field name varies, so take the first person-like text field.
              performed_by_name: ev.performed_by_name || a.performed_by_name || Object.entries({ ...a, ...ev })
                .find(([k, v]) => /perform|evaluat|assessor|conducted/i.test(k) && !/id$|email|date|_at$/i.test(k) && typeof v === 'string' && v.trim())?.[1] || '',
              performed_by_email: Object.entries({ ...a, ...ev }).find(([k, v]) => /perform|evaluat|assessor|conducted/i.test(k) && /email/i.test(k) && typeof v === 'string' && v.includes('@'))?.[1] || '',
              date_fields: dateFields,
              template_description: a.assessment_template_description || '',
              categories: (a.assessment_categories || []).map((c) => ({
                id: c.assessment_template_category_id, title: c.category_moniker, description: c.category_description || '', weight: Number(c.category_weight) || 1,
                items: (c.category_items || []).map((i) => ({
                  id: i.assessment_item_id, title: i.assessment_item_moniker, weight: Number(i.item_weight) || 1,
                  instructions: i.scoring_instructions || '', explanation: i.item_explanation || '',
                  publicComment: i.public_comments || '', privateComment: i.private_comments || '',
                  choices: (i.choices || []).map((x) => ({ id: x.assessment_item_choice_id, text: String(x.choice_moniker || '').trim(), score: x.score_moniker, selected: !!x.selected || (i.assessment_item_choice_id != null && x.assessment_item_choice_id === i.assessment_item_choice_id) })),
                })),
              })),
            });
          }
          return full;
        });
        await job('deliverables', async () => {
          // Only the templates picked in Migration settings (none picked → no deliverables).
          const picked = new Set((args.reportTemplateIds || []).map(String));
          if (!picked.size) return [];
          const all = (await reportBuilderAll()).filter((t) => picked.has(String(t.template_id)));
          const key = String(C);
          return all.map((t) => ({
            template_id: t.template_id, name: t.template_moniker,
            hasClient: (t.report_components || []).some((c) => c.properties && c.properties[key]),
            components: (t.report_components || []).slice().sort((a, b) => (a.sort_order || 0) - (b.sort_order || 0)).map((c) => ({
              moniker: c.moniker, type: c.type,
              html: c.type === 'wysiwyg' ? (c.properties?.[key]?.activeFlag === false ? '' : c.properties?.[key]?.content || '') : undefined,
            })),
          })).filter((t) => t.hasClient);
        });
        return out;
      }
      return { ok: false, error: 'Unknown Lifecycle Insights read: ' + args.mode };
    } catch (e) {
      return { ok: false, error: e.message || String(e), auth: !!e.auth };
    }
  }

  /** Runs inside the lm.scalepad.com tab (executeScript, world: 'MAIN'). Must be self-contained. */
  async function spPageRead(args) {
    const auth = () => window.__spcsLmAuth && window.__spcsLmAuth.value;
    if (!auth()) return { ok: false, auth: true, error: 'The ScalePad CS tab needs refreshing. Reload lm.scalepad.com, then try again.' };
    const BASE = 'https://app.scalepad.com/api';
    const toTab = (p) => BASE + p.replace(/^\/cs\//, '/lm/');
    const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    const get = async (path) => {
      for (let attempt = 0; ; attempt++) {
        const res = await fetch(toTab(path), { headers: { authorization: auth(), accept: 'application/json' } }).catch(() => null);
        if (res && res.ok) return res.json();
        if (res && res.status === 401) throw Object.assign(new Error('Your ScalePad CS session needs refreshing. Reload lm.scalepad.com, then try again.'), { auth: true });
        const retry = !res || res.status === 429 || res.status >= 500;
        if (!retry || attempt >= 3) throw new Error('ScalePad CS ' + path.split('?')[0] + ' → ' + (res ? res.status : 'network error'));
        await sleep(800 * (attempt + 1) * (attempt + 1));
      }
    };
    const out = { ok: true, data: {}, errors: {} };
    try {
      await Promise.all((args.reqs || []).map(async (req) => {
        try {
          if (!req.paged) { out.data[req.key] = await get(req.path); return; }
          const rows = [];
          let cursor = null;
          for (let page = 0; page < 200; page++) {
            const sep = req.path.includes('?') ? '&' : '?';
            const res = await get(req.path + sep + 'page_size=100' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''));
            rows.push(...(res?.data || []));
            cursor = res?.next_cursor;
            if (!cursor) break;
          }
          out.data[req.key] = rows;
        } catch (e) {
          out.errors[req.key] = e.message;
          if (e.auth) throw e;
        }
      }));
      // Drop the heavy rich-text fields before the result crosses into the panel.
      for (const v of Object.values(out.data)) {
        for (const r of Array.isArray(v) ? v : v?.data || []) {
          if (r && typeof r === 'object') {
            if (r.agenda_json !== undefined) r.agenda_json = r.agenda_json ? String(r.agenda_json).length : 0;
            delete r.executive_summary_json; delete r.business_value_json;
          }
        }
      }
      return out;
    } catch (e) {
      return { ok: false, error: e.message || String(e), auth: !!e.auth };
    }
  }

  // ---------- requests for the ScalePad CS side (public-API paths) ----------

  const enc = (s) => encodeURIComponent(s);
  function spAccountReqs() {
    return [
      { key: 'assessmentTemplates', path: '/cs/v1/assessment-templates', paged: true },
      { key: 'initiativeTemplates', path: '/cs/v1/initiative-templates', paged: true },
      { key: 'meetingTypes', path: '/cs/v1/meeting-types', paged: true },
    ];
  }
  function spClientReqs(clientId, types) {
    const f = 'filter%5Bclient.id%5D=' + enc('eq:' + clientId);
    const all = {
      meetings: { key: 'meetings', path: '/cs/v1/meetings?include_attendees=true&' + f, paged: true },
      initiatives: { key: 'initiatives', path: '/cs/v2/initiatives?include_unscheduled=true&' + f, paged: true },
      agreements: { key: 'agreements', path: '/cs/v1/agreements?' + f, paged: true },
      assetTypes: { key: 'assetTypes', path: '/app/v1/clients/' + enc(clientId) + '/types', paged: false },
      assessments: { key: 'assessments', path: '/cs/v1/assessments?' + f, paged: true },
    };
    return (types || Object.keys(all)).map((t) => all[t]).filter(Boolean);
  }

  /** Phase two: notes of the ScalePad CS meetings that pair with an LCI review that has notes. */
  function spNotesReqs(meetingIds) {
    return (meetingIds || []).map((id) => ({ key: 'notes:' + id, path: '/cs/v1/meetings/' + enc(id) + '/notes', paged: true }));
  }
  /** Which ScalePad CS meetings need their notes counted: same day as an LCI review with notes. */
  function meetingsNeedingNotes(lciMeetings, spMeetings) {
    const days = new Set((lciMeetings || []).filter((m) => m.note_count > 0).map((m) => day(m.meeting_date)));
    return (spMeetings || []).filter((m) => days.has(day(m.starts_at))).map((m) => m.id).filter(Boolean);
  }

  // ---------- comparison ----------

  const TYPES = [
    { id: 'meetings', lci: 'Business reviews', sp: 'Meetings', history: ['business_review'] },
    { id: 'initiatives', lci: 'Recommendations', sp: 'Initiatives', history: ['recommendation'] },
    { id: 'agreements', lci: 'Contracts', sp: 'Agreements', history: ['contract'] },
    { id: 'assetTypes', lci: 'Asset types', sp: 'Hardware types', history: ['asset_type'] },
    { id: 'assessments', lci: 'Assessment events', sp: 'Assessments', history: ['assessment_event'] },
  ];
  const ACCOUNT_TYPES = [
    { id: 'initiativeTemplates', lci: 'Recommendation templates', sp: 'Initiative templates', history: ['recommendation_template'] },
    { id: 'assessmentTemplates', lci: 'Assessment templates', sp: 'Assessment templates', history: ['assessment_template'] },
  ];
  const CLASSES = ['matched', 'differs', 'missing', 'extra'];
  const CLASS_LABELS = { matched: 'Matched', differs: 'Matched with differences', missing: 'Missing in ScalePad CS', extra: 'Only in ScalePad CS' };

  const stripHtml = (s) => String(s == null ? '' : s).replace(/<[^>]*>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&');
  /** Name key: lower case, LCI migration suffixes removed, punctuation collapsed. */
  function normName(s) {
    return stripHtml(s).toLowerCase()
      .replace(/\(?\s*-?\s*migrated from (lci|lifecycle insights)\s*\(?[\d\s-]*\)?\s*\)?/g, ' ')
      .replace(/[^a-z0-9]+/g, ' ').trim();
  }
  // LCI sends some dates as MM-DD-YYYY or MM/DD/YYYY; ScalePad CS sends ISO. Compare them as YYYY-MM-DD.
  const day = (s) => { if (!s) return ''; const t = String(s).trim(); const m = t.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})/); if (!m) return t.slice(0, 10); const [mo, d] = +m[1] > 12 ? [m[2], m[1]] : [m[1], m[2]]; return m[3] + '-' + mo.padStart(2, '0') + '-' + d.padStart(2, '0'); };
  const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : null; };
  const money = (v) => { const n = num(v); return n == null ? null : Math.round(n * 100) / 100; };
  const subunits = (v, ratio = 100) => { const n = num(v); return n == null ? null : Math.round(n) / ratio; };
  const quarter = (d) => { const s = day(d); if (!s) return ''; const m = Number(s.slice(5, 7)); return s.slice(0, 4) + ' Q' + Math.ceil(m / 3); };
  const textEq = (a, b) => normName(a) === normName(b);
  /** LCI writes people as "Last, First". */
  const personName = (s) => { const t = String(s || '').trim(); const m = t.match(/^([^,]+),\s*(.+)$/); return m ? m[2] + ' ' + m[1] : t; };

  function initiativeStatus(s) {
    const n = String(s || '').toLowerCase().replace(/[^a-z]/g, '');
    return ({ planned: 'proposed', proposed: 'proposed', notstarted: 'proposed', approved: 'accepted', accepted: 'accepted', inprogress: 'inprogress', started: 'inprogress', complete: 'completed', completed: 'completed', done: 'completed', declined: 'declined', rejected: 'declined', onhold: 'onhold', deferred: 'onhold', cancelled: 'declined', canceled: 'declined' })[n] || n;
  }
  function meetingState(lciStatus) {
    const n = String(lciStatus || '').toLowerCase();
    if (/cancel/.test(n)) return 'Cancelled';
    if (/complete|done|held/.test(n)) return 'Completed';
    return 'Open';
  }
  const spMeetingState = (m) => (m.is_cancelled ? 'Cancelled' : m.is_complete ? 'Completed' : 'Open');
  const sumLines = (items) => (items || []).reduce((t, i) => t + (num(i.cost_subunits) ?? (num(i.cost) != null ? num(i.cost) * 100 : 0)), 0) / 100;
  const lines = (items, re) => sumLines((items || []).filter((i) => re.test(i.label || i.name || '')));

  /**
   * Per type: how to name a record, how well two records match (0 = not the same record), and
   * which fields to compare. A field is [label, lci value, ScalePad CS value, kind, note?].
   * Kinds: text, date, money, num, bool, enum (compared after a value map), skip-if-null on LCI side.
   */
  const SPECS = {
    meetings: {
      lciTitle: (l) => (l.meeting_type_moniker || 'Business review') + ' · ' + day(l.meeting_date),
      spTitle: (s) => (s.title || 'Meeting') + ' · ' + day(s.starts_at),
      score: (l, s) => {
        const sameDay = day(l.meeting_date) && day(l.meeting_date) === day(s.starts_at);
        if (!sameDay) return 0;
        return 3 + (textEq(l.meeting_type_moniker, s.type) ? 2 : 0) + (String(s.title || '').includes(day(l.meeting_date)) ? 1 : 0);
      },
      fields: (l, s) => [
        ['Date', day(l.meeting_date), day(s.starts_at), 'date'],
        ['Type', l.meeting_type_moniker, s.type, 'text'],
        ['Status', meetingState(l.meeting_status), spMeetingState(s), 'text', l.meeting_status ? 'LCI: ' + l.meeting_status : ''],
        ['Attendees', l.attendee_count, s.attendees ? (s.user_attendees_count || 0) + (s.contact_attendees_count || 0) + (s.external_attendees_count || 0) : null, 'num'],
        ['Client contact', personName(l.contact_name), (s.attendees || []).map((a) => a.display_name).join(', '), 'custom', 'Looked for among the meeting’s attendees', (a, b) => normName(b).includes(normName(a))],
        ['Notes', l.note_count || null, s.note_count != null ? s.note_count : s.agenda_json ? 'agenda only' : 0, 'num', 'LCI notes vs ScalePad CS meeting notes'],
      ],
    },
    initiatives: {
      lciTitle: (l) => l.moniker || 'Recommendation',
      spTitle: (s) => s.name || 'Initiative',
      score: (l, s) => {
        if (!textEq(l.moniker, s.name)) return 0;
        return 3 + (quarter(l.start_date) && quarter(l.start_date) === spQuarter(s) ? 1 : 0);
      },
      fields: (l, s) => {
        const items = s.budget?.line_items || [];
        const ratio = s.budget?.currency?.subunit_ratio || s.calculated_value?.subunit_ratio || 100;
        const oneTime = s.calculated_value ? subunits(s.calculated_value.one_time_subunits, ratio) : sumLines(items);
        const monthly = s.calculated_value ? subunits(s.calculated_value.monthly_recurring_subunits, ratio) : sumLines(s.budget?.recurring_line_items);
        const lOne = (num(l.labor_cost) || 0) + (num(l.materials_cost) || 0) + (num(l.replacement_cost) || 0);
        return [
          ['Name', l.moniker, s.name, 'text'],
          ['Schedule (quarter)', quarter(l.start_date), spQuarter(s), 'text', 'LCI ' + day(l.start_date) + (l.end_date ? ' → ' + day(l.end_date) : '')],
          ['Priority', l.priority, s.priority, 'text'],
          ['Status', l.status, s.status, 'enum', l.project_state ? 'LCI state: ' + l.project_state : '', initiativeStatus],
          ['One-time cost', money(lOne), money(oneTime), 'money'],
          ['Labor cost', money(l.labor_cost), num(l.labor_cost) ? money(lines(items, /labou?r/i)) : null, 'money'],
          ['Materials cost', money(l.materials_cost), num(l.materials_cost) ? money(lines(items, /material/i)) : null, 'money'],
          ['Recurring cost (monthly)', money(l.recurring_cost), money(monthly), 'money'],
        ];
      },
    },
    agreements: {
      lciTitle: (l) => [l.vendor, l.description].filter(Boolean).join(' · ') || 'Contract',
      spTitle: (s) => s.display_name || s.name || 'Agreement',
      score: (l, s) => {
        const lk = [l.description, l.vendor, [l.vendor, l.description].filter(Boolean).join(' ')].map(normName).filter(Boolean);
        const sk = [s.display_name, s.name, s.description].map(normName).filter(Boolean);
        const hit = lk.some((k) => sk.includes(k));
        if (!hit) return 0;
        return 3 + (day(l.end_date) && day(l.end_date) === day(s.end_at) ? 2 : 0) + (money(l.cost) === spCost(s) ? 1 : 0);
      },
      fields: (l, s) => [
        ['Name', [l.vendor, l.description].filter(Boolean).join(' · '), s.display_name || s.name, 'custom', 'Matches when the agreement is named after the vendor, the description, or both',
          (_a, b) => [l.vendor, l.description, [l.vendor, l.description].filter(Boolean).join(' ')].some((k) => k && textEq(k, b)) || textEq(l.description, s.description)],
        ['Cost', money(l.cost), spCost(s), 'money'],
        ['Billing cycle', l.billing_cycle, s.billing_cycle, 'text'],
        ['End date', day(l.end_date), day(s.end_at), 'date'],
        ['Auto-renew', !!(l.auto_renew_flag || l.is_auto_renew), !!s.is_auto_renew, 'bool'],
      ],
      spNote: (s) => (s.source && s.source !== 'Manual' ? 'Source: ' + s.source : ''),
    },
    assetTypes: {
      lciTitle: (l) => l.asset_type_moniker || 'Asset type',
      spTitle: (s) => s.name || 'Hardware type',
      score: (l, s) => (textEq(l.asset_type_moniker, s.name) ? 3 : 0),
      fields: (l, s) => [
        ['Name', l.asset_type_moniker, s.name, 'text'],
        ['Default life (months)', num(l.default_life_in_months), s.replacement?.maximum_age != null ? num(s.replacement.maximum_age) * 12 : null, 'num', s.replacement?.maximum_age != null ? 'ScalePad CS: ' + s.replacement.maximum_age + ' years' : ''],
        ['Replacement cost', money(l.default_replacement_cost), money(s.replacement?.cost), 'money'],
      ],
      spNote: (s) => (s.source ? 'Setting from: ' + (s.replacement?.source || s.source) : ''),
    },
    assessments: {
      lciTitle: (l) => (l.assessment_template_moniker || 'Assessment') + ' · ' + day(l.assessment_date),
      spTitle: (s, ctx) => (spTemplateName(s, ctx) || s.title || 'Assessment') + ' · ' + day(s.evaluated_at || s.completed_at),
      score: (l, s, ctx) => {
        const sameTpl = textEq(l.assessment_template_moniker, spTemplateName(s, ctx)) || textEq(l.assessment_template_moniker, s.title);
        const sameDay = day(l.assessment_date) && day(l.assessment_date) === day(s.evaluated_at);
        if (!sameTpl && !sameDay) return 0;
        return (sameTpl ? 2 : 0) + (sameDay ? 2 : 0) + (num(l.total_items) === num(s.question_count) ? 1 : 0);
      },
      fields: (l, s, ctx) => [
        ['Template', l.assessment_template_moniker, spTemplateName(s, ctx) || s.title, 'text'],
        ['Date', day(l.assessment_date), day(s.evaluated_at), 'date'],
        ['Score', num(l.display_score), s.overall_score != null ? Math.round(num(s.overall_score)) : null, 'num', 'Scored differently: LCI weights items, ScalePad CS averages'],
        ['Items answered', num(l.nbr_items_answered), num(s.question_answered_count), 'num'],
        ['Item count', num(l.total_items), num(s.question_count), 'num'],
      ],
    },
    initiativeTemplates: {
      lciTitle: (l) => l.moniker || 'Recommendation template',
      spTitle: (s) => s.name || 'Initiative template',
      score: (l, s) => (textEq(l.moniker, s.name) ? 3 : 0),
      fields: (l, s) => [
        ['Name', l.moniker, s.name, 'text'],
        ['One-time cost', money((num(l.labor_cost) || 0) + (num(l.materials_cost) || 0)), money(sumLines(s.budget_line_items)), 'money'],
      ],
    },
    assessmentTemplates: {
      lciTitle: (l) => l.moniker || 'Assessment template',
      spTitle: (s) => s.title || 'Assessment template',
      score: (l, s) => (textEq(l.moniker, s.title) ? 3 : 0),
      fields: (l, s, ctx) => [
        ['Name', l.moniker, s.title, 'text'],
        ['Item count', ctx?.lciItemCount?.[l.assessment_template_id] ?? null, ctx?.spItemCount?.[s.assessment_template_id] ?? null, 'num', 'From assessments seen in this report'],
      ],
    },
  };

  function spQuarter(s) {
    if (s.fiscal_quarter?.year) return s.fiscal_quarter.year + ' Q' + s.fiscal_quarter.quarter;
    return quarter(s.target_start_date);
  }
  function spCost(s) {
    if (s.billing_cost_subunits != null) return subunits(s.billing_cost_subunits);
    return money(s.total_price);
  }
  function spTemplateName(s, ctx) {
    return ctx?.spTemplateNames?.[s.assessment_template_id] || '';
  }

  function sameValue(kind, a, b, map) {
    if (kind === 'custom') return !!map(a, b);
    if (kind === 'money') return Math.abs((a || 0) - (b || 0)) < 0.01;
    if (kind === 'num') return Number(a) === Number(b);
    if (kind === 'bool') return !!a === !!b;
    if (kind === 'date') return day(a) === day(b);
    if (kind === 'enum') return map(a) === map(b);
    return normName(a) === normName(b);
  }
  const show = (v, kind) => (v == null || v === '' ? '—' : typeof v === 'boolean' ? (v ? 'Yes' : 'No') : kind === 'money' && Number.isFinite(Number(v)) ? Number(v).toFixed(2) : String(v));

  /** Pair two lists of one type and classify every record. */
  function compareType(typeId, lciList, spList, ctx) {
    const spec = SPECS[typeId];
    const L = lciList || [];
    const S = spList || [];
    const pairs = [];
    for (let i = 0; i < L.length; i++) for (let j = 0; j < S.length; j++) {
      const sc = spec.score(L[i], S[j], ctx);
      if (sc > 0) pairs.push([sc, i, j]);
    }
    pairs.sort((a, b) => b[0] - a[0] || a[1] - b[1] || a[2] - b[2]);
    const usedL = new Set();
    const usedS = new Set();
    const rows = [];
    for (const [, i, j] of pairs) {
      if (usedL.has(i) || usedS.has(j)) continue;
      usedL.add(i); usedS.add(j);
      const diffs = [];
      for (const [label, lv, sv, kind, note, map] of spec.fields(L[i], S[j], ctx)) {
        if (lv == null || lv === '') continue; // nothing in LCI to carry over
        if (!sameValue(kind, lv, sv, map)) diffs.push({ field: label, lci: show(lv, kind), sp: show(sv, kind), note: note || '' });
      }
      rows.push({ cls: diffs.length ? 'differs' : 'matched', title: spec.lciTitle(L[i], ctx), spTitle: spec.spTitle(S[j], ctx), diffs, note: spec.spNote ? spec.spNote(S[j]) : '' });
    }
    L.forEach((l, i) => { if (!usedL.has(i)) rows.push({ cls: 'missing', title: spec.lciTitle(l, ctx), spTitle: '', diffs: [], note: '' }); });
    S.forEach((s, j) => { if (!usedS.has(j)) rows.push({ cls: 'extra', title: '', spTitle: spec.spTitle(s, ctx), diffs: [], note: spec.spNote ? spec.spNote(s) : '' }); });
    const order = { missing: 0, differs: 1, extra: 2, matched: 3 };
    rows.sort((a, b) => order[a.cls] - order[b.cls] || String(a.title || a.spTitle).localeCompare(String(b.title || b.spTitle)));
    return { counts: countRows(rows), lciCount: L.length, spCount: S.length, rows };
  }

  function countRows(rows) {
    const c = { matched: 0, differs: 0, missing: 0, extra: 0 };
    for (const r of rows) c[r.cls]++;
    return c;
  }

  /** Context the engine needs from account-level data: template names by id. */
  function buildContext(account) {
    const spTemplateNames = {};
    for (const t of account?.sp?.assessmentTemplates || []) spTemplateNames[t.assessment_template_id] = t.title;
    return { spTemplateNames, lciItemCount: {}, spItemCount: {} };
  }

  /** One client: LCI data + ScalePad CS data → per-type comparison. */
  function compareClient(lci, sp, types, ctx) {
    const out = {};
    for (const t of types) {
      const lErr = lci?.errors?.[t];
      const sErr = sp?.errors?.[t];
      const spList = t === 'assetTypes' ? (sp?.data?.assetTypes?.data || sp?.data?.assetTypes || []) : sp?.data?.[t];
      out[t] = lErr || sErr
        ? { error: [lErr && 'LCI: ' + lErr, sErr && 'ScalePad CS: ' + sErr].filter(Boolean).join(' · '), counts: countRows([]), rows: [] }
        : compareType(t, lci?.[t], Array.isArray(spList) ? spList : [], ctx);
    }
    // Item counts per template, seen on real assessments, feed the account-level template compare.
    for (const a of lci?.assessments || []) if (a.total_items != null) ctx.lciItemCount[a.assessment_template_id] = Math.max(ctx.lciItemCount[a.assessment_template_id] || 0, a.total_items);
    for (const a of sp?.data?.assessments || []) if (a.question_count != null) ctx.spItemCount[a.assessment_template_id] = Math.max(ctx.spItemCount[a.assessment_template_id] || 0, a.question_count);
    return out;
  }

  function compareAccount(account, ctx) {
    const out = {};
    const lci = account?.lci || {};
    const sp = account?.sp || {};
    for (const t of ACCOUNT_TYPES) {
      const lErr = lci[t.id]?.error;
      const sErr = sp.errors?.[t.id];
      out[t.id] = lErr || sErr
        ? { error: [lErr && 'LCI: ' + lErr, sErr && 'ScalePad CS: ' + sErr].filter(Boolean).join(' · '), counts: countRows([]), rows: [] }
        : compareType(t.id, lci[t.id] || [], sp[t.id] || [], ctx);
    }
    return out;
  }

  /** LCI's own migration runs, summarised per data type: latest run and how many of each status. */
  function historyByType(history) {
    const by = {};
    for (const h of history || []) {
      const e = by[h.data_type] || (by[h.data_type] = { latest: null, counts: {} });
      e.counts[h.status] = (e.counts[h.status] || 0) + 1;
      if (!e.latest || String(h.created_at) > String(e.latest.created_at)) e.latest = h;
    }
    return by;
  }

/**
 * Pairs LCI clients with ScalePad CS clients on name, for accounts with no mapping of their own.
 * Rows come back shaped exactly like LCI's own mappings, so everything downstream is unchanged;
 * an unpaired row carries an empty lm_client_id and is left for the user to pick by hand.
 */
  function pairClientsByName(lciClients, spClients) {
    const byName = new Map();
    const ambiguous = new Set();
    for (const c of spClients || []) {
      const k = normName(c.name);
      if (!k) continue;
      // Two destination clients with the same name can't be told apart: pair neither.
      if (byName.has(k)) ambiguous.add(k); else byName.set(k, c);
    }
    const mappings = [];
    const unmatched = [];
    for (const c of lciClients || []) {
      const k = normName(c.lci_display_name);
      const dest = k && !ambiguous.has(k) ? byName.get(k) : null;
      mappings.push({
        lci_tenant_company_id: c.lci_tenant_company_id,
        lci_display_name: c.lci_display_name,
        lm_client_id: dest ? dest.id : '',
        lm_display_name: dest ? dest.name : '',
        active: c.active !== false,
        source: c.source || '',
        byName: true,
      });
      if (!dest) unmatched.push(c.lci_display_name);
    }
    mappings.sort((a, b) => String(a.lci_display_name).localeCompare(String(b.lci_display_name)));
    return { mappings, unmatched, ambiguous: [...ambiguous] };
  }

  function csvCell(v) {
    const s = v == null ? '' : String(v);
    return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }

  /** One CSV row per record (and per differing field), for every client and account type. */
  function toCsv(report) {
    const head = ['Client (LCI)', 'Client (ScalePad CS)', 'Data type', 'Result', 'LCI record', 'ScalePad CS record', 'Field', 'LCI value', 'ScalePad CS value', 'Note'];
    const out = [head];
    const label = (id) => [...TYPES, ...ACCOUNT_TYPES].find((t) => t.id === id);
    const push = (lciName, spName, typeId, r) => {
      const t = label(typeId);
      const typeName = t ? t.lci + ' → ' + t.sp : typeId;
      if (r.diffs?.length) for (const d of r.diffs) out.push([lciName, spName, typeName, CLASS_LABELS[r.cls], r.title, r.spTitle, d.field, d.lci, d.sp, [d.note, r.note].filter(Boolean).join('; ')]);
      else out.push([lciName, spName, typeName, CLASS_LABELS[r.cls], r.title, r.spTitle, '', '', '', r.note || '']);
    };
    for (const [typeId, res] of Object.entries(report.account || {})) {
      if (res.error) out.push(['(account)', '(account)', typeId, 'Error', '', '', '', '', '', res.error]);
      for (const r of res.rows || []) push('(account)', '(account)', typeId, r);
    }
    for (const c of report.clients || []) {
      if (c.error) { out.push([c.lciName, c.spName, '', 'Error', '', '', '', '', '', c.error]); continue; }
      for (const [typeId, res] of Object.entries(c.types || {})) {
        if (res.error) out.push([c.lciName, c.spName, typeId, 'Error', '', '', '', '', '', res.error]);
        for (const r of res.rows || []) push(c.lciName, c.spName, typeId, r);
      }
    }
    return out.map((row) => row.map(csvCell).join(',')).join('\r\n');
  }

  root.LciReconcile = {
    LCI_API, TYPES, ACCOUNT_TYPES, CLASSES, CLASS_LABELS,
    lciPageRead, spPageRead, spAccountReqs, spClientReqs, spNotesReqs, meetingsNeedingNotes,
    normName, pairClientsByName, compareType, compareClient, compareAccount, buildContext, historyByType, toCsv, countRows,
  };
})(typeof self !== 'undefined' ? self : this);
