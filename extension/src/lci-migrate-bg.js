/**
 * Lifecycle Insights → ScalePad CS migration: the writer. Runs in the background worker
 * (importScripts after background.js helpers are defined) and writes with the API key in
 * Settings. The side panel reads each client from the signed-in LCI tab, converts rich text,
 * and hands the records over one client at a time.
 *
 * Every record created is written to the ledger (chrome.storage.local `lciMigrationLedger`)
 * straight after its create call, keyed `destClientId|type|lciId` (assessment templates are
 * account-wide: `account|assessmentTemplate|lciTemplateId`), so a re-run skips what exists and
 * never duplicates it. Nothing is ever written to Lifecycle Insights.
 */
const LCIM_LEDGER_KEY = 'lciMigrationLedger';

async function lcimLedger() {
  return (await chrome.storage.local.get(LCIM_LEDGER_KEY))[LCIM_LEDGER_KEY] || {};
}
async function lcimRecord(key, value) {
  const ledger = await lcimLedger();
  ledger[key] = value;
  await chrome.storage.local.set({ [LCIM_LEDGER_KEY]: ledger });
}
/** True when a ledger entry's record still exists; a 404/403 means it was deleted (e.g. the client was wiped). */
async function lcimAlive(path) {
  return lmxFetch(path).then(() => true).catch((e) => !/-> (404|403)/.test(e.message));
}
/** LCI rich text → plain text: assessment fields in ScalePad CS don't render HTML. Keeps line breaks and list bullets. */
function lcimPlain(html) {
  const ent = { nbsp: ' ', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', ndash: '–', mdash: '—', hellip: '…', bull: '•' };
  return String(html || '')
    .replace(/<\s*br\s*\/?>/gi, '\n')
    .replace(/<\s*li[^>]*>/gi, '\n• ')
    .replace(/<\/\s*(p|div|h[1-6]|tr|ul|ol|blockquote)\s*>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, e) => (e[0] === '#' ? String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : ent[e.toLowerCase()] ?? m))
    .replace(/[ \t ]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').replace(/[ \t]{2,}/g, ' ')
    .trim();
}
/** Strips HTML from every text field of one LCI assessment event (in place). */
function lcimPlainEvent(ev) {
  if (ev.__plain) return ev;
  ev.template_description = lcimPlain(ev.template_description);
  ev.comments = lcimPlain(ev.comments);
  for (const c of ev.categories || []) {
    c.title = lcimPlain(c.title); c.description = lcimPlain(c.description);
    for (const i of c.items || []) {
      for (const k of ['title', 'instructions', 'explanation', 'publicComment', 'privateComment']) i[k] = lcimPlain(i[k]);
      for (const x of i.choices || []) x.text = lcimPlain(x.text);
    }
  }
  ev.__plain = true;
  return ev;
}
/** Ids of every record a client-filtered list endpoint returns (all pages). */
async function lcimClientIds(path, clientId) {
  const ids = new Set();
  let cursor = null;
  for (let guard = 0; guard < 50; guard++) {
    const r = await lmxFetch(path + '?filter%5Bclient.id%5D=' + encodeURIComponent('eq:' + clientId) + '&page_size=100' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''));
    for (const x of r?.data || []) ids.add(String(x.id || x.assessment_id));
    cursor = r?.next_cursor;
    if (!cursor) break;
  }
  return ids;
}
/** A ledger hit that still exists, or null after forgetting a deleted one. */
async function lcimKnown(ledger, key, path) {
  const id = ledger[key];
  if (!id) return null;
  if (typeof id !== 'string' || id === 'created' || (await lcimAlive(path(id)))) return id;
  delete ledger[key];
  const l = await lcimLedger(); delete l[key]; await chrome.storage.local.set({ [LCIM_LEDGER_KEY]: l });
  return null;
}
const LCIM_ROLLUP_TITLE = 'LCI Transferred Meeting Notes';
/** Reviews newest first (undated last); each review's notes newest first. */
function lcimSortReviews(meetings) {
  const day = (v) => lcimDay(v) || '';
  return (meetings || []).map((m) => ({ ...m, notes: (m.notes || []).slice().sort((a, b) => day(b.meeting_note_date).localeCompare(day(a.meeting_note_date))) }))
    .sort((a, b) => day(b.meeting_date).localeCompare(day(a.meeting_date)) || Number(b.meeting_id || 0) - Number(a.meeting_id || 0));
}
/** "QBR - 2026-12-03 - Cassidy Lackovic": how a review is named everywhere in the roll-up. */
function lcimReviewTitle(m) {
  return [lcimShortType(m.meeting_type_moniker || 'Business Review'), lcimDay(m.meeting_date), lcimPerson(m.account_manager)].filter(Boolean).join(' - ');
}
/** "2026-12-03 QBR - Network diagram.pdf": attachment named after its review, extension kept. */
function lcimAttachmentName(m, name) {
  const file = String(name || 'Attachment').replace(/[\\/:*?"<>|]+/g, ' ').trim();
  const ext = (file.match(/\.[a-z0-9]{1,5}$/i) || [''])[0];
  const prefix = [lcimDay(m.meeting_date), lcimShortType(m.meeting_type_moniker || 'Business Review')].filter(Boolean).join(' ') + ' - ';
  return lcimClip(prefix + file.slice(0, file.length - ext.length), 150 - ext.length) + ext;
}
/**
 * Roll-up agenda: a short intro, then every review newest first with its facts, its attachments
 * (named as they appear in linked items) and its notes. Notes with a linkTitle are linked notes,
 * so the agenda names them instead; with inAgenda false every note is treated that way.
 */
function lcimRollupAgenda(reviews, { inAgenda = true } = {}) {
  const p = (t, marks) => ({ type: 'paragraph', content: [marks ? { type: 'text', text: t, marks } : { type: 'text', text: t }] });
  const bold = [{ type: 'bold' }];
  const dated = reviews.map((r) => lcimDay(r.meeting_date)).filter(Boolean);
  const content = [p(reviews.length + ' business review' + (reviews.length === 1 ? '' : 's') + ' from Lifecycle Insights' + (dated.length ? ' (' + dated[dated.length - 1] + ' to ' + dated[0] + ')' : '') + ', newest first. Attachments and long notes are under Linked items, named with the review date.')];
  for (const r of reviews) {
    content.push(p('-'.repeat(70)), { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: lcimReviewTitle(r) }] });
    const facts = [r.meeting_status && 'Status: ' + r.meeting_status, 'LCI review score: ' + (r.display_score || '--'),
      r.contact_name && 'Client contact: ' + lcimPerson(r.contact_name), r.account_manager && 'Account manager: ' + lcimPerson(r.account_manager)].filter(Boolean);
    content.push(p(facts.join(' | ')));
    if ((r.artifacts || []).length) {
      content.push(p('Attachments (in Linked items):', bold),
        { type: 'bulletList', content: r.artifacts.map((a) => ({ type: 'listItem', content: [p(lcimAttachmentName(r, a.name))] })) });
    }
    if (!(r.notes || []).length) { content.push(p('No notes in Lifecycle Insights.')); continue; }
    for (const n of r.notes) {
      content.push({ type: 'heading', attrs: { level: 3 }, content: [{ type: 'text', text: ['Notes', lcimDay(n.meeting_note_date), lcimPerson(n.meeting_note_user)].filter(Boolean).join(' - ') }] });
      if (!inAgenda || n.linkTitle) { content.push(p('In Linked items: "' + (n.linkTitle || lcimReviewTitle(r) + ' - Notes') + '"')); continue; }
      let body = null;
      try { body = n.doc ? JSON.parse(n.doc).content : null; } catch (_e) { body = null; }
      content.push(...(body && body.length ? body : String(n.meeting_note || '').replace(/<[^>]*>/g, ' ').split(/\n+/).filter((t) => t.trim()).map((t) => p(t))));
    }
  }
  return JSON.stringify({ type: 'doc', content });
}
/** "Quarterly Business Review" → "QBR": three-word-plus meeting types become their initials in titles. */
function lcimShortType(t) {
  const w = String(t || '').trim().split(/\s+/).filter(Boolean);
  return w.length >= 3 ? w.map((x) => x[0].toUpperCase()).join('') : w.join(' ');
}
const LCIM_ATTACH_TYPES = /\.(pdf|docx?|xlsx|jpe?g|png|webp|pptx|pptm|ppt|txt)$/i;
const LCIM_ATTACH_MAX = 25 * 1024 * 1024;
const LCIM_AGENDA_NOTE_MAX = 8000; // characters of note text kept in the agenda; longer notes become linked notes
async function lcimForgetClient(destClientId) {
  const ledger = await lcimLedger();
  let n = 0;
  for (const k of Object.keys(ledger)) if (k.startsWith(destClientId + '|')) { delete ledger[k]; n++; }
  await chrome.storage.local.set({ [LCIM_LEDGER_KEY]: ledger });
  return n;
}

const lcimNorm = (s) => String(s || '').toLowerCase().replace(/<[^>]*>/g, ' ').replace(/&[a-z#0-9]+;/g, ' ').replace(/[^a-z0-9]+/g, ' ').trim();
/** LCI writes people as "Last, First". */
const lcimPerson = (v) => { const t = String(v || '').trim(); const m = t.match(/^([^,]+),\s*(.+)$/); return m ? m[2] + ' ' + m[1] : t; };
const lcimClip = (s, n) => { const t = String(s || ''); return t.length > n ? t.slice(0, n - 1) + '…' : t; };
const lcimDay = (v) => (v && /^\d{4}-\d{2}-\d{2}/.test(String(v)) ? String(v).slice(0, 10) : null);
const lcimMoney = (v) => { const n = Number(String(v ?? '').replace(/[^0-9.-]/g, '')); return Number.isFinite(n) ? n : 0; };
const LCIM_LABEL = { atrisk: 'AtRisk', needsattention: 'NeedsAttention', acceptablerisk: 'AcceptableRisk', satisfactory: 'Satisfactory', notapplicable: 'NotApplicable', na: 'NotApplicable', unknown: 'Unknown' };
const lcimLabel = (score) => LCIM_LABEL[String(score || '').toLowerCase().replace(/[^a-z]/g, '')] || 'Unknown';
const lcimDocText = (text) => JSON.stringify({ type: 'doc', content: String(text || '').split(/\n+/).filter(Boolean).map((t) => ({ type: 'paragraph', content: [{ type: 'text', text: t }] })) });

function lcimInitiativeStatus(s) {
  const n = String(s || '').toLowerCase().replace(/[^a-z]/g, '');
  return ({ planned: 'Proposed', proposed: 'Proposed', notstarted: 'Proposed', new: 'New', approved: 'Approved', accepted: 'Approved', inprogress: 'InProgress', started: 'InProgress',
    complete: 'Completed', completed: 'Completed', done: 'Completed', declined: 'Declined', rejected: 'Declined', cancelled: 'Declined', canceled: 'Declined', onhold: 'OnHold', deferred: 'OnHold' })[n] || null;
}
function lcimPriority(p) {
  const n = String(p || '').toLowerCase();
  return /crit|high|urgent/.test(n) ? 'High' : /med|normal/.test(n) ? 'Medium' : /low/.test(n) ? 'Low' : null;
}
function lcimCycle(c) {
  const n = String(c || '').toLowerCase();
  if (/month/.test(n)) return 'Monthly';
  if (/quarter/.test(n)) return 'Quarterly';
  if (/semi|bi-?ann|half/.test(n)) return 'SemiAnnually';
  if (/ann|year/.test(n)) return 'Annually';
  if (/one|once/.test(n)) return 'OneTime';
  return 'Unknown';
}
/** ScalePad CS requires a billing start; LCI often has none, so fall back to a year before the end, then today. */
function lcimContractStart(c) {
  const s = lcimDay(c.start_date) || lcimDay(c.contract_start_date) || lcimDay(c.next_due_date) || lcimDay(c.begin_date) || lcimDay(c.effective_date);
  if (s) return s;
  const e = lcimDay(c.end_date);
  if (e) { const d = new Date(e + 'T00:00:00Z'); d.setUTCFullYear(d.getUTCFullYear() - 1); d.setUTCDate(d.getUTCDate() + 1); return d.toISOString().slice(0, 10); }
  return new Date().toISOString().slice(0, 10);
}
function lcimSchedule(start, end) {
  const s = lcimDay(start);
  if (!s) return null;
  const e = lcimDay(end) && lcimDay(end) >= s ? lcimDay(end) : s;
  const last = (d) => { const x = new Date(d.slice(0, 7) + '-01T00:00:00Z'); return new Date(Date.UTC(x.getUTCFullYear(), x.getUTCMonth() + 1, 0)).toISOString().slice(0, 10); };
  return {
    primary: { target_start_date: s.slice(0, 7) + '-01', target_end_date: last(e), target_precision: 'Month' },
    fallback: { fiscal_quarter: { year: Number(s.slice(0, 4)), quarter: Math.ceil(Number(s.slice(5, 7)) / 3) } },
  };
}

/** ScalePad CS assessment template built from one LCI assessment event's structure. */
function lcimTemplatePayload(ev) {
  return {
    assessment_template: {
      title: lcimClip(ev.assessment_template_moniker || 'Lifecycle Insights assessment', 200),
      description: lcimClip([ev.template_description, 'Migrated from Lifecycle Insights.'].filter(Boolean).join('\n\n'), 2000),
      is_category_weight_evenly_distributed: true,
      categories: (ev.categories || []).filter((c) => (c.items || []).length).map((c) => ({
        title: lcimClip(c.title || 'Category', 200),
        description: lcimClip(c.description || c.title || 'Category', 1000),
        is_question_weight_evenly_distributed: true,
        weight_in_percentage: null,
        questions: c.items.map((i) => ({
          title: lcimClip(i.title || 'Question', 120),
          description: lcimClip(i.explanation || i.title || 'Question', 2000),
          remediation_tips: null,
          criterion_label_type_enum: 'MultiResponse',
          scoring_instructions: i.instructions ? lcimClip(i.instructions, 2500) : null,
          weight_in_percentage: null,
          tag_ids: [],
          scope: 'client',
          criteria: (i.choices || []).length
            ? i.choices.map((x) => ({ label_enum: lcimLabel(x.score), description: lcimClip(x.text || x.score || 'Answer', 1000) }))
            : [{ label_enum: 'Satisfactory', description: 'Satisfactory' }, { label_enum: 'AtRisk', description: 'At Risk' }],
        })),
      })),
    },
  };
}

async function lcimEnsureTemplate(ev, out) {
  const key = 'account|assessmentTemplate|' + ev.assessment_template_id;
  const known = (await lcimLedger())[key];
  if (known) {
    const alive = await lmxFetch('/lifecycle-manager/v1/assessment-templates/' + known).then(() => true).catch((e) => !/-> (404|403)/.test(e.message));
    if (alive) return known;
  }
  const { payload, omissions } = self.Propel.sanitizeTemplatePayload(lcimTemplatePayload(ev), 'Lifecycle Insights');
  const created = await lmxFetch('/lifecycle-manager/v1/assessment-templates', { method: 'POST', body: payload });
  const id = created.assessment_template_id || created.id;
  await lcimRecord(key, id);
  out.counts.assessmentTemplates = (out.counts.assessmentTemplates || 0) + 1;
  if (omissions?.length) out.warnings.push('Assessment template "' + ev.assessment_template_moniker + '": ' + omissions.length + ' text item(s) left out (blocked by the ScalePad API).');
  return id;
}

// LCI billing cycle (via lcimCycle) → initiative recurring frequency, which is Monthly or Yearly only.
const LCIM_RECURRING = { Monthly: ['Monthly', 1], Quarterly: ['Monthly', 1 / 3], SemiAnnually: ['Monthly', 1 / 6], Annually: ['Yearly', 1] };

/**
 * POST /initiative-templates body for one LCI recommendation template: name, description as the
 * executive summary, labor and materials as one-time lines, recurring charges as recurring lines,
 * priority as a "Priority: …" tag. Returns { payload, notes }.
 */
function lcimInitiativeTemplatePayload(t, tagIds) {
  const notes = [];
  const oneTime = [['Labor', t.labor_cost], ['Materials', t.materials_cost]]
    .map(([label, v]) => ({ label, cost_subunits: Math.round(lcimMoney(v) * 100), cost_type: 'Fixed' })).filter((l) => l.cost_subunits > 0);
  const recurring = [];
  for (const c of t.recurring || []) {
    const label = lcimClip([[c.vendor, c.account].filter(Boolean).join(' '), c.description].filter(Boolean).join(' - ') || 'Recurring charge', 380);
    const cents = Math.round(lcimMoney(c.cost) * 100);
    const cycle = lcimCycle(c.billing_cycle);
    if (cycle === 'OneTime') { oneTime.push({ label, cost_subunits: cents, cost_type: 'Fixed' }); notes.push(label + ': one-time charge added to the one-time budget'); continue; }
    const [frequency, factor] = LCIM_RECURRING[cycle] || ['Monthly', 1];
    if (!LCIM_RECURRING[cycle]) notes.push(label + ': billing cycle "' + (c.billing_cycle || 'none') + '" not recognised; set to Monthly');
    else if (factor !== 1) notes.push(label + ': ' + c.billing_cycle + ' converted to ' + frequency);
    recurring.push({ label: lcimClip(label + (factor !== 1 ? ' (converted from ' + c.billing_cycle + ')' : ''), 400), cost_subunits: Math.round(cents * factor), cost_type: 'Fixed', frequency });
  }
  let order = 0;
  for (const l of oneTime) l.display_order = order++;
  for (const l of recurring) l.display_order = order++;
  const desc = lcimPlain(t.description);
  return {
    notes,
    payload: { initiative_template: {
      name: lcimClip(t.moniker || 'Recommendation template', 250),
      executive_summary_json: desc ? lcimDocText(desc) : null,
      business_value_json: null,
      budget_line_items: oneTime,
      recurring_line_items: recurring,
      action_items: [],
      tag_ids: tagIds || [],
      budget_model: 'flat',
      cost_type: oneTime.length && recurring.length ? 'one_time_plus_recurring' : recurring.length ? 'recurring' : oneTime.length ? 'one_time' : null,
      duration: null,
    } },
  };
}

/** Create one initiative template from an LCI recommendation template; account-wide, tracked in the ledger. */
async function lcimCreateInitiativeTemplate(t) {
  const key = 'account|initiativeTemplate|' + t.tenant_project_template_id;
  const known = await lcimKnown(await lcimLedger(), key, (id) => '/cs/v1/initiative-templates/' + id);
  if (known) return { templateId: known, skipped: true, notes: [] };
  const pr = lcimPriority(t.priority);
  const tagIds = pr ? await ensureInitiativeTags(['Priority: ' + pr]) : [];
  const { payload, notes } = lcimInitiativeTemplatePayload(t, tagIds);
  let created;
  try { created = await lmx.createInitiativeTemplate(payload); }
  catch (error) {
    if (/-> 403/.test(error.message)) throw new Error('The ScalePad CS API firewall rejected some of this template\'s text (HTTP 403). Check the API key\'s permissions, or shorten the description.');
    throw error;
  }
  const id = created.initiative_template_id || created.id;
  await lcimRecord(key, id);
  return { templateId: id, notes };
}

/**
 * Migrate one LCI client into one ScalePad CS client.
 * data: the panel's converted records; each rich-text field arrives as a ProseMirror JSON string.
 */
async function lcimMigrateClient({ dst, lci, data = {}, objects = {}, evaluatorId, ownerId }) {
  const out = { counts: {}, warnings: [], errors: [] };
  const bump = (type, k) => { out.counts[type] = out.counts[type] || { created: 0, skipped: 0, failed: 0, updated: 0 }; out.counts[type][k]++; };
  const ledger = await lcimLedger();
  const lk = (type, id) => dst.id + '|' + type + '|' + id;
  const progress = (text) => reportMigrationProgress({ type: 'LCIM_PROGRESS', client: lci.name, text });
  const initiativeMap = {}; // LCI project id -> ScalePad CS initiative id

  // ----- Initiatives (LCI recommendations) -----
  if (objects.initiatives) {
    for (const p of data.initiatives || []) {
      const pid = p.tenant_company_project_id || p.project_id;
      const key = lk('initiative', pid);
      if (await lcimKnown(ledger, key, (id) => '/cs/v1/initiatives/' + id)) { initiativeMap[pid] = ledger[key]; bump('initiatives', 'skipped'); continue; }
      progress('Initiative: ' + p.moniker);
      try {
        const created = await lmx.createInitiative({ client_key: { id: dst.id, name: dst.name }, name: lcimClip(p.moniker || 'Recommendation', 250), executive_summary_json: p.descriptionDoc || null });
        const id = created.id;
        await lcimRecord(key, id);
        initiativeMap[pid] = id;
        const w = [];
        const lines = [['Labor Cost', p.labor_cost], ['Materials Cost', p.materials_cost], ['Replacement Cost', p.replacement_cost]]
          .map(([label, v]) => ({ label, cost_subunits: Math.round(lcimMoney(v) * 100), cost_type: 'Fixed' })).filter((l) => l.cost_subunits > 0)
          .map((l, i) => ({ ...l, display_order: i }));
        if (lines.length) await attempt(w, 'One-time budget', () => lmx.setInitiativeBudget(id, lines));
        const rec = Math.round(lcimMoney(p.recurring_cost) * 100);
        if (rec > 0) await attempt(w, 'Recurring cost', () => lmx.setInitiativeRecurring(id, [{ label: 'Recurring Cost', cost_subunits: rec, cost_type: 'Fixed', frequency: 'Monthly', display_order: lines.length }]));
        const sched = lcimSchedule(p.start_date, p.end_date);
        if (sched) await setPropelSchedule(id, sched, w, null);
        const pr = lcimPriority(p.priority);
        if (pr) await attempt(w, 'Priority', () => lmx.setInitiativePriority(id, pr));
        const st = lcimInitiativeStatus(p.status) || lcimInitiativeStatus(p.project_state);
        if (st) await attempt(w, 'Status', () => lmx.setInitiativeStatus(id, st));
        if (ownerId) await attempt(w, 'Owner', () => lmx.setInitiativeAssignedUser(id, ownerId));
        for (const x of w) out.warnings.push('Initiative "' + p.moniker + '" — ' + x);
        bump('initiatives', 'created');
      } catch (error) { bump('initiatives', 'failed'); out.errors.push('Initiative "' + p.moniker + '": ' + error.message); }
      await sleep(120);
    }
  }
  for (const [k, v] of Object.entries(ledger)) { const m = k.match(/\|initiative\|(.+)$/); if (k.startsWith(dst.id + '|') && m && !initiativeMap[m[1]]) initiativeMap[m[1]] = v; }

  // ----- Meetings: every LCI business review rolled into one ScalePad CS meeting per client -----
  // One "LCI Transferred Meeting Notes" meeting holds the whole history, newest review first, so
  // nobody has to open reviews one by one. Attachments and long notes go in its linked items,
  // each named after the review it came from (date, type, account manager).
  // A client migrated before 1.15 has one meeting per review; adding the roll-up would duplicate them.
  const perReview = Object.keys(ledger).filter((k) => k.startsWith(dst.id + '|meeting|')).length;
  if (objects.meetings && (data.meetings || []).length && perReview) {
    bump('meetings', 'skipped');
    out.warnings.push('Business reviews were migrated here earlier as ' + perReview + ' separate meeting(s), so "' + LCIM_ROLLUP_TITLE + '" was not created. To switch, delete those meetings in ScalePad CS (Client Clean Up), use "Forget migrated records" for this client, then migrate again.');
  } else if (objects.meetings && (data.meetings || []).length) {
    const reviews = lcimSortReviews(data.meetings);
    const key = lk('meetingRollup', 'all');
    let meetingId = await lcimKnown(ledger, key, (id) => '/cs/v1/meetings/' + id);
    const fresh = !meetingId;
    const textLen = (n) => String(n.meeting_note || '').replace(/<[^>]*>/g, '').length || String(n.doc || '').length / 3;
    // Notes too long for the agenda become linked notes; the agenda points at them by title.
    for (const r of reviews) for (const n of r.notes) n.linkTitle = textLen(n) > LCIM_AGENDA_NOTE_MAX ? lcimClip(lcimReviewTitle(r) + ' - Notes' + (n.meeting_note_user ? ' (' + lcimPerson(n.meeting_note_user) + ')' : ''), 200) : null;
    if (!fresh) bump('meetings', 'skipped');
    else {
      progress('Meeting: ' + LCIM_ROLLUP_TITLE);
      let types = [];
      try { const r = await lmxFetch('/cs/v1/meeting-types'); types = Array.isArray(r) ? r : r?.data || r?.meeting_types || r?.items || []; } catch (_e) { /* default type */ }
      const t = types.find((x) => lcimNorm(x.label || x.name || x.title || x.display_name) === lcimNorm(reviews[0].meeting_type_moniker));
      const day = reviews.map((r) => lcimDay(r.meeting_date)).find(Boolean);
      const body = {
        client_key: { id: dst.id }, title: LCIM_ROLLUP_TITLE, type: t ? (t.meeting_type_id || t.id) : null,
        starts_at: day ? day + 'T15:00:00Z' : null, ends_at: day ? day + 'T16:00:00Z' : null,
        agenda_json: lcimRollupAgenda(reviews, { inAgenda: true }),
        owned_by: ownerId ? { id: ownerId } : null,
        user_attendee_keys: [], contact_attendee_keys: [], external_attendees: [],
        outlook_linking_disabled: true, // migrated meetings must not create calendar events
      };
      const post = (b) => lmxFetch('/cs/v2/meetings', { method: 'POST', body: b });
      try {
        let created;
        try { created = await post(body); }
        catch (error) {
          if (/-> 403/.test(error.message) && /outlook/i.test(error.message)) { delete body.outlook_linking_disabled; created = await post(body); }
          else if (/-> (400|422)/.test(error.message)) {
            // Agenda refused (usually its size): keep the review list in the agenda, move every note to linked notes.
            for (const r of reviews) for (const n of r.notes) n.linkTitle = n.linkTitle || lcimClip(lcimReviewTitle(r) + ' - Notes' + (n.meeting_note_user ? ' (' + lcimPerson(n.meeting_note_user) + ')' : ''), 200);
            created = await post({ ...body, agenda_json: lcimRollupAgenda(reviews, { inAgenda: false }) });
            out.warnings.push(LCIM_ROLLUP_TITLE + ' — the full agenda was refused, so every review\'s notes are linked notes instead.');
          } else throw error;
        }
        meetingId = created.id || created.meeting_id;
        await lcimRecord(key, meetingId);
        await attempt(out.warnings, LCIM_ROLLUP_TITLE + ' complete', () => lmxFetch('/cs/v1/meetings/' + meetingId + '/completion-status', { method: 'PUT', body: { is_completed: true } }));
        bump('meetings', 'created');
        out.counts['business reviews in agenda'] = reviews.length;
      } catch (error) { bump('meetings', 'failed'); out.errors.push(LCIM_ROLLUP_TITLE + ': ' + error.message); }
    }

    if (meetingId) {
      // Linked items are added newest review first, each named after its review.
      const leftover = [];
      for (const r of reviews) {
        const rTitle = lcimReviewTitle(r);
        for (const n of r.notes.filter((x) => x.linkTitle)) {
          const nKey = lk('note', n.meeting_note_id);
          if (ledger[nKey] && !fresh) { bump('meeting notes', 'skipped'); continue; }
          try {
            const created = await lmxFetch('/lifecycle-manager/v1/notes', { method: 'POST', body: { client_key: { id: dst.id }, title: n.linkTitle, description_json: n.doc || lcimDocText(n.meeting_note || '') } });
            const noteId = created.id || created.note_id;
            await lcimRecord(nKey, noteId);
            await attempt(out.warnings, 'Link note "' + n.linkTitle + '"', () => lmxFetch('/cs/v1/meetings/' + meetingId + '/notes/' + noteId, { method: 'POST' }));
            bump('meeting notes', 'created');
          } catch (error) { bump('meeting notes', 'failed'); out.errors.push('Note "' + n.linkTitle + '": ' + error.message); }
          await sleep(100);
        }
        for (const att of r.artifacts || []) {
          const aKey = lk('attachment', r.meeting_id + ':' + (att.path || att.name));
          const label = lcimAttachmentName(r, att.name);
          if (ledger[aKey] && !fresh) { bump('attachments', 'skipped'); continue; }
          if (!LCIM_ATTACH_TYPES.test(att.name || '')) { leftover.push([rTitle, att.name + ' (file type not accepted by ScalePad CS)']); continue; }
          if (!att.url) { leftover.push([rTitle, att.name + ' (no download link from Lifecycle Insights)']); continue; }
          try {
            progress('Attachment: ' + label);
            const res = await fetch(att.url);
            if (!res.ok) throw new Error('download ' + res.status);
            const blob = await res.blob();
            if (blob.size > LCIM_ATTACH_MAX) { leftover.push([rTitle, att.name + ' (over 25 MB)']); continue; }
            const form = new FormData();
            form.append('file', blob, label);
            form.append('scope', 'Occurrence');
            const up = await lmxFetch('/cs/v1/meetings/' + meetingId + '/attachments', { method: 'POST', body: form });
            await lcimRecord(aKey, up?.attachment?.id || 'created');
            bump('attachments', 'created');
          } catch (error) {
            leftover.push([rTitle, att.name + ' (' + (/Failed to fetch/i.test(error.message) ? 'download blocked: allow Amazon S3 access when asked' : error.message.replace(/^.*-> /, '')) + ')']);
          }
        }
        // Recommendations linked to any review are linked to the one meeting.
        for (const pid of r.linked || []) {
          const lKey = lk('meetingLink', 'rollup:' + pid);
          if ((ledger[lKey] && !fresh) || !initiativeMap[pid]) continue;
          const ok = await attempt(out.warnings, 'Link ' + LCIM_ROLLUP_TITLE + ' to an initiative', () => lmxFetch('/cs/v1/meetings/' + meetingId + '/initiatives/' + initiativeMap[pid], { method: 'POST' }));
          if (ok !== null) { await lcimRecord(lKey, true); ledger[lKey] = true; }
        }
      }
      if (leftover.length) {
        bump('attachments', 'failed');
        const content = [{ type: 'paragraph', content: [{ type: 'text', text: 'Attachments in Lifecycle Insights that could not be copied. Download them there and attach them here.' }] }];
        for (const rTitle of [...new Set(leftover.map(([t]) => t))]) {
          content.push({ type: 'heading', attrs: { level: 3 }, content: [{ type: 'text', text: rTitle }] },
            { type: 'bulletList', content: leftover.filter(([t]) => t === rTitle).map(([, x]) => ({ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: lcimClip(x, 400) }] }] })) });
        }
        try {
          const created = await lmxFetch('/lifecycle-manager/v1/notes', { method: 'POST', body: { client_key: { id: dst.id }, title: 'Attachments not copied from Lifecycle Insights', description_json: JSON.stringify({ type: 'doc', content }) } });
          await attempt(out.warnings, 'Link the attachments note', () => lmxFetch('/cs/v1/meetings/' + meetingId + '/notes/' + (created.id || created.note_id), { method: 'POST' }));
        } catch (_e) { /* the warning below still names them */ }
        out.warnings.push('Attachments not copied: ' + leftover.map(([t, x]) => t + ': ' + x).join('; ') + '.');
      }
    }
  }

  // ----- Agreements (LCI contracts) -----
  if (objects.agreements) {
    for (const c of data.agreements || []) {
      const cid = c.tenant_company_contract_id || c.contract_id;
      const key = lk('agreement', cid);
      const name = c.description || c.vendor || 'Contract';
      if (await lcimKnown(ledger, key, (id) => '/cs/v1/agreements/' + id)) { bump('agreements', 'skipped'); continue; }
      progress('Agreement: ' + name);
      const payload = {
        title: lcimClip(name, 250), category: c.department_moniker || null,
        impact: ({ low: 'Low', medium: 'Medium', high: 'High' })[String(c.business_impact || '').toLowerCase()] || 'Unspecified',
        status: /inactive|expired|terminated|cancel/i.test(c.contract_status || '') ? 'Inactive' : 'Active', location: c.location_moniker || null,
        description: lcimClip([c.vendor && 'Vendor: ' + c.vendor, c.account && 'Account: ' + c.account, c.contract_status && 'LCI status: ' + c.contract_status,
          c.notice_to_terminate_in_days != null && 'Notice to terminate: ' + c.notice_to_terminate_in_days + ' days' + (c.notice_date ? ' (' + lcimDay(c.notice_date) + ')' : ''),
          c.link_url && 'Link: ' + c.link_url, c.notes || c.comments].filter(Boolean).join('\n'), 2000) || null,
        is_third_party: c.is_third_party_flag == null ? null : !!Number(c.is_third_party_flag), billing_cycle: lcimCycle(c.billing_cycle),
        billing_cost_subunits: Math.round(lcimMoney(c.cost) * 100), billing_cost_currency_code: null, billing_cost_type: /estimate/i.test(c.cost_type || '') ? 'Estimate' : 'Actual',
        billing_per_seat_cost_subunits: null, billing_number_of_seats: Number(c.number_of_seats) > 0 ? Number(c.number_of_seats) : null,
        billing_start_at: lcimContractStart(c) + 'T00:00:00Z',
        billing_is_auto_renew: !!(Number(c.auto_renew_flag) || c.is_auto_renew),
        end_at: lcimDay(c.end_date) ? lcimDay(c.end_date) + 'T00:00:00Z' : null,
        should_budget_past_end_date: !!Number(c.budget_past_end_date_flag),
        // LCI alerts a lead time before the end date, or before the notice date (itself notice days before the end).
        notify_days_before_end_date: (Number(c.lead_time_to_alert_in_days) || 30) + (/notice/i.test(c.alert_trigger || '') ? Number(c.notice_to_terminate_in_days) || 0 : 0),
        // Billable unless LCI excludes the contract from Customer Success MRR.
        is_billable: !Number(c.exclude_cs_mrr_calc_flag),
      };
      try {
        let created;
        try { created = await lmxFetch('/cs/v1/agreements', { method: 'POST', body: { client_key: { id: dst.id }, create_payload: payload } }); }
        catch (error) {
          if (!/-> (400|422)/.test(error.message) || payload.billing_cycle === 'Unknown') throw error;
          created = await lmxFetch('/cs/v1/agreements', { method: 'POST', body: { client_key: { id: dst.id }, create_payload: { ...payload, billing_cycle: 'Unknown' } } });
          out.warnings.push('Agreement "' + name + '" — billing cycle "' + c.billing_cycle + '" was not accepted; set to Unknown.');
        }
        await lcimRecord(key, created.agreement_id || created.id);
        if (!lcimDay(c.start_date) && !lcimDay(c.contract_start_date) && !lcimDay(c.next_due_date) && !lcimDay(c.begin_date) && !lcimDay(c.effective_date)) out.warnings.push('Agreement "' + name + '" — no start date in Lifecycle Insights; billing start set to ' + lcimContractStart(c) + (lcimDay(c.end_date) ? ' (a year before the end date).' : ' (today).'));
        bump('agreements', 'created');
      } catch (error) { bump('agreements', 'failed'); out.errors.push('Agreement "' + name + '": ' + error.message); }
      await sleep(120);
    }
  }

  // ----- Asset types: this client's replacement cost and age -----
  if (objects.assetTypes && (data.assetTypes || []).length) {
    let destTypes = [];
    try { destTypes = (await lmxFetch('/app/v1/clients/' + encodeURIComponent(dst.id) + '/types'))?.data || []; } catch (error) { out.errors.push('Asset types: ' + error.message); }
    const unmatched = [];
    for (const a of data.assetTypes || []) {
      const t = destTypes.find((x) => lcimNorm(x.name) === lcimNorm(a.asset_type_moniker));
      if (!t) { unmatched.push(a.asset_type_moniker); continue; }
      const months = Number(a.default_life_in_months) || 0;
      const body = {};
      if (months > 0) body.maximum_age = Math.max(1, Math.min(9, Math.round(months / 12)));
      const cost = Math.round(lcimMoney(a.default_replacement_cost));
      if (cost > 0) body.cost = cost;
      if (!Object.keys(body).length) { bump('asset types', 'skipped'); continue; }
      try {
        await lmxFetch('/app/v1/clients/' + encodeURIComponent(dst.id) + '/types/' + encodeURIComponent(t.id) + '/replacement', { method: 'PATCH', body });
        await lcimRecord(lk('assetType', t.id), body);
        if (months > 0 && months % 12) out.warnings.push('Asset type "' + a.asset_type_moniker + '": ' + months + ' months rounded to ' + body.maximum_age + ' year(s) (ScalePad CS uses whole years).');
        bump('asset types', 'updated');
      } catch (error) { bump('asset types', 'failed'); out.errors.push('Asset type "' + a.asset_type_moniker + '": ' + error.message); }
    }
    if (unmatched.length) out.warnings.push('Asset types with no ScalePad CS type of the same name (not set): ' + unmatched.join(', ') + '.');
  }

  // ----- Assessments (template created from the event, then answers and comments) -----
  if (objects.assessments) {
    let liveAssessments = null;
    try { liveAssessments = await lcimClientIds('/cs/v1/assessments', dst.id); } catch (_e) { /* fall back to the ledger */ }
    for (const ev of data.assessments || []) {
      lcimPlainEvent(ev);
      const key = lk('assessment', ev.assessment_event_id);
      const label = (ev.assessment_template_moniker || 'Assessment') + ' (' + (lcimDay(ev.assessment_date) || '') + ')';
      if (ledger[key] && liveAssessments && !liveAssessments.has(String(ledger[key]))) { delete ledger[key]; const l = await lcimLedger(); delete l[key]; await chrome.storage.local.set({ [LCIM_LEDGER_KEY]: l }); }
      if (ledger[key]) { bump('assessments', 'skipped'); continue; }
      if (!evaluatorId) { bump('assessments', 'failed'); out.errors.push('Assessment ' + label + ': choose a default evaluating user in Settings.'); continue; }
      progress('Assessment: ' + label);
      try {
        const templateId = await lcimEnsureTemplate(ev, out);
        const created = await lmx.createAssessment({
          client_key: { id: dst.id }, title: lcimClip(ev.assessment_template_moniker + (ev.event_type_moniker ? ' - ' + ev.event_type_moniker : ''), 200),
          assessment_template_id: templateId, evaluate_user_id: evaluatorId,
          evaluate_at: lcimDay(ev.assessment_date) ? lcimDay(ev.assessment_date) + 'T12:00:00Z' : new Date().toISOString(),
        });
        const aid = created.id;
        await lcimRecord(key, aid);
        const inst = (await lmx.getAssessment(aid))?.assessment || {};
        const target = new Map();
        for (const c of inst.category_list || []) for (const q of c.question_list || []) target.set(lcimNorm(c.title) + '|' + lcimNorm(q.title), q);
        const evaluations = [];
        const comments = [];
        let unmatched = 0;
        for (const c of ev.categories || []) for (const i of c.items || []) {
          const q = target.get(lcimNorm(c.title) + '|' + lcimNorm(lcimClip(i.title, 120)));
          const sel = (i.choices || []).find((x) => x.selected);
          if (!q) { if (sel) unmatched++; continue; }
          if (sel) {
            const want = lcimLabel(sel.score);
            const crit = q.criteria_list || [];
            const pickC = crit.find((x) => lcimNorm(x.description) === lcimNorm(sel.text) && String(x.label_enum || x.label_key) === want)
              || crit.find((x) => lcimNorm(x.description) === lcimNorm(sel.text))
              || crit.find((x) => String(x.label_enum || x.label_key) === want);
            if (pickC) evaluations.push({ question_id: q.assessment_question_id, selected_criteria_id: pickC.assessment_criterion_id });
            else unmatched++;
          }
          if (i.publicComment) comments.push({ id: q.assessment_question_id, kind: 'public', text: i.publicComment });
          if (i.privateComment) comments.push({ id: q.assessment_question_id, kind: 'internal', text: i.privateComment });
        }
        const w = [];
        for (let k = 0; k < evaluations.length; k += 25) await attempt(w, 'Answers', () => lmx.evaluate(aid, { question_evaluations: evaluations.slice(k, k + 25) }));
        for (const cm of comments) await attempt(w, cm.kind + ' comment', () => (cm.kind === 'public' ? lmx.setQuestionPublicComment(aid, cm.id, lcimClip(cm.text, 1000)) : lmx.setQuestionInternalComment(aid, cm.id, lcimClip(cm.text, 1000))));
        const summary = ['Migrated from Lifecycle Insights assessment event ' + ev.assessment_event_id + (ev.event_type_moniker ? ' (' + ev.event_type_moniker + ')' : '') + '.',
          ev.performed_by_name ? 'Performed by: ' + lcimPerson(ev.performed_by_name) : '', ev.display_score ? 'LCI score: ' + ev.display_score : '',
          'Answered in LCI: ' + (ev.nbr_items_answered ?? '?') + ' of ' + (ev.total_items ?? '?'), ev.comments ? 'Comments: ' + ev.comments : ''].filter(Boolean).join('\n');
        await attempt(w, 'Summary', () => lmx.setAssessmentInternalComment(aid, lcimClip(summary, 1000)));
        await attempt(w, 'Mark complete', () => lmx.setCompletionStatus(aid, true));
        if (unmatched) w.push(unmatched + ' answer(s) could not be matched to a question');
        for (const x of w) out.warnings.push('Assessment ' + label + ' — ' + x);
        bump('assessments', 'created');
      } catch (error) { bump('assessments', 'failed'); out.errors.push('Assessment ' + label + ': ' + error.message); }
      await sleep(150);
    }
  }

  // ----- Deliverables from LCI Report Builder reports -----
  if (objects.deliverables && (data.deliverables || []).length) {
    let catalog = [];
    try { catalog = (await lmxFetch('/cs/v1/clients/' + encodeURIComponent(dst.id) + '/deliverables/catalog/components'))?.data || []; } catch (error) { out.warnings.push('Deliverable components could not be listed: ' + error.message); }
    const MAP = { lci_assessment_summary: 'Assessments', lci_assessment_item_detail: 'Assessments', lci_contract_list: 'Contracts', lci_project_roadmap: 'Roadmap', lci_asset_list: 'Assets',
      lci_user_list: 'Contacts', lci_ms365_summary: 'M365UsersLicensing', lci_tickets: 'ServiceDelivery', lci_smileback: 'SmileBack', lci_budget_forecast: 'Budget', lci_company_goals: 'Goals' };
    for (const rep of data.deliverables) {
      const key = lk('deliverable', rep.template_id);
      if (await lcimKnown(ledger, key, (id) => '/cs/v1/deliverables/' + id)) { bump('deliverables', 'skipped'); continue; }
      progress('Deliverable: ' + rep.name);
      const sections = [];
      const skipped = [];
      const used = new Set();
      // Keeps the report's layout: the LCI component still gets its own section, with a note on what to add.
      const placeholder = (c, why) => {
        skipped.push(c.moniker);
        const doc = { type: 'doc', content: [
          { type: 'paragraph', content: [{ type: 'text', text: 'From the Lifecycle Insights report: ' + c.moniker + '.', marks: [{ type: 'bold' }] }] },
          { type: 'paragraph', content: [{ type: 'text', text: why + '. Add the matching content or section here.' }] }] };
        sections.push({ section_key: 'Custom', name: lcimClip(c.moniker || 'Section', 120), display_order: sections.length + 1, include_cover_page: false, include_exec_summary: false,
          components: [{ component_key: 'Custom', component_type_configuration: { type: 'Custom' }, configuration: { data: { content: { type: 'RichText', content_json: JSON.stringify(doc) } } } }] });
      };
      for (const c of rep.components || []) {
        if (c.type === 'wysiwyg') {
          if (!c.doc) continue;
          sections.push({ section_key: 'Custom', name: lcimClip(c.moniker || 'Notes', 120), display_order: sections.length + 1, include_cover_page: false, include_exec_summary: false,
            components: [{ component_key: 'Custom', component_type_configuration: { type: 'Custom' }, configuration: { data: { content: { type: 'RichText', content_json: c.doc } } } }] });
          continue;
        }
        const ck = MAP[c.type];
        const entry = ck && catalog.find((x) => x.component_key === ck);
        if (!entry) { placeholder(c, 'There is no matching ScalePad CS section'); continue; }
        if (used.has(ck)) continue;
        used.add(ck);
        const cfg = { ...(entry.component_type || {}) };
        if (cfg.type === 'Vendor' && !cfg.integration_configuration_id) { placeholder(c, 'The ' + (entry.component_name || ck) + ' integration is not set up for this client in ScalePad CS'); continue; }
        // ScalePad CS's own default settings for the section; Assessments must name a template, so it
        // points at the template(s) this migration created for the client's assessments.
        let cdata = entry.configuration?.default_values?.data ? JSON.parse(JSON.stringify(entry.configuration.default_values.data)) : null;
        if (ck === 'Assessments') {
          const base = cdata?.assessment_reports?.[0] || { report_type: 'Single', include_public_comments: true, include_linked_initiatives: true, show_summary: true, show_category_scores: true, show_responses: true, response_grouping: 'Response', show_assessor: true, expand_response_details: false, excluded_responses: ['NotApplicable'], pdf_report_type: 'Summary' };
          const ledgerNow = await lcimLedger();
          const seen = new Set();
          const reports = [];
          for (const ev of data.assessments || []) {
            const tid = ledgerNow['account|assessmentTemplate|' + ev.assessment_template_id];
            if (!tid || seen.has(tid)) continue;
            seen.add(tid);
            reports.push({ ...base, assessment_template_id: tid, report_title: lcimClip(ev.assessment_template_moniker || 'Assessment', 200) });
          }
          if (!reports.length) { placeholder(c, 'No assessment was migrated for this client (include Assessments in the run)'); continue; }
          cdata = { ...(cdata || {}), assessment_reports: reports };
        }
        sections.push({ section_key: entry.section_key, name: c.moniker || entry.section_name, display_order: sections.length + 1,
          components: [{ component_key: ck, component_type_configuration: cfg, configuration: cdata ? { data: cdata } : null }] });
      }
      if (!sections.length) { bump('deliverables', 'skipped'); out.warnings.push('Deliverable "' + rep.name + '": nothing to build.'); continue; }
      try {
        // A refused section names its component: drop just that one and try again, so the rest stay.
        const url = '/cs/v1/clients/' + encodeURIComponent(dst.id) + '/deliverables';
        let res = null;
        let tries = sections.slice();
        for (let i = 0; i < 8 && !res; i++) {
          try { res = await lmxFetch(url, { method: 'POST', body: { name: rep.name, sections: tries.map((s, k) => ({ ...s, display_order: k + 1 })) } }); }
          catch (error) {
            if (!/-> (400|422)/.test(error.message)) throw error;
            const bad = (error.message.match(/component '([^']+)'/i) || [])[1];
            const next = bad ? tries.filter((s) => !s.components.some((x) => x.component_key === bad)) : tries.filter((s) => s.section_key === 'Custom');
            if (!next.length || next.length === tries.length) throw error;
            out.warnings.push('Deliverable "' + rep.name + '" — ' + (bad ? 'the ' + bad + ' section was refused' : 'data sections were refused') + ' (' + error.message.replace(/^.*-> /, '') + '); left out. Add it in ScalePad CS.');
            tries = next;
          }
        }
        await lcimRecord(key, res?.deliverable?.id || 'created');
        if (skipped.length) out.warnings.push('Deliverable "' + rep.name + '" — placeholder sections added for: ' + skipped.join(', ') + ' (no ScalePad CS data section available).');
        bump('deliverables', 'created');
      } catch (error) { bump('deliverables', 'failed'); out.errors.push('Deliverable "' + rep.name + '": ' + error.message); }
    }
  }
  return out;
}
