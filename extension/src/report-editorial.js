// Executive Report Studio, editorial edition: a short, plain-language business review for a
// non-technical reader. Each deliverable section becomes a 1–2 page chapter (opener, a band of key
// numbers, one feature, "what this means for you", and only the top items). Before the chapters come
// the agenda, a recap of the previous meeting, an at-a-glance scorecard and the decisions needed; after
// them, next steps. The full data tables can follow as an optional appendix (report-build.js).
(function (root) {
  'use strict';
  const RB = () => root.ReportBuild;
  const GOOD = '2E7D5B';
  const WATCH = 'C27C0E';
  const ACT = 'B42318';
  const STATUS = { good: { color: GOOD, text: 'Good' }, watch: { color: WATCH, text: 'Watch' }, act: { color: ACT, text: 'Act' }, info: { color: null, text: 'Info' } };
  const isNum = (v) => typeof v === 'number' && isFinite(v);
  const pct = (a, b) => (isNum(a) && isNum(b) && b > 0 ? (a / b) * 100 : null);
  const n0 = (v) => (isNum(v) ? Math.round(v).toLocaleString('en-US') : '—');
  const p0 = (v) => (isNum(v) ? (v >= 99.5 || v < 10 ? Math.round(v * 10) / 10 : Math.round(v)) + '%' : '—');
  const worst = (...s) => (s.includes('act') ? 'act' : s.includes('watch') ? 'watch' : s.includes('good') ? 'good' : 'info');
  const byPct = (v, good = 95, watch = 80) => (!isNum(v) ? 'info' : v >= good ? 'good' : v >= watch ? 'watch' : 'act');
  const plural = (n, one, many) => n0(n) + ' ' + (n === 1 ? one : many || one + 's');
  const clip = (t, max) => { const s = String(t || '').replace(/\s+/g, ' ').trim(); if (s.length <= max) return s; const cut = s.slice(0, max); const stop = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('; ')); return (stop > max * 0.55 ? cut.slice(0, stop + 1) : cut.replace(/\s+\S*$/, '') + '…'); };
  const money = (sub, cur) => RB().fmtMoney(sub, cur);
  const asPct = (v) => (isNum(v) && v > 0 && v <= 1 ? v * 100 : v); // some sources send 0.904 for 90.4%

  // ---------- one line per tool, for the protection checklist ----------
  const SECURITY_AREAS = {
    Huntress: 'Threat detection and response', SentinelOneEdr: 'Threat protection on computers', Heimdal: 'Threat protection on computers',
    SophosEndpointSecurity: 'Threat protection on computers', ThreatLockerEndpointSecurity: 'Application control on computers',
    BitdefenderEndpointSecurity: 'Threat protection on computers', CrowdStrikeEndpointSecurity: 'Threat protection on computers',
    Cork: 'Cyber protection coverage', MicrosoftSecureScore: 'Microsoft 365 security settings', MicrosoftSecureScoreMultiTenant: 'Microsoft 365 security settings',
    KnowBe4: 'Staff security training', HuntressSat: 'Staff security training', BreachSecureNow: 'Staff security training', Phin: 'Staff security training',
    SymbolSecurity: 'Staff security training', Infima: 'Staff security training', DnsFilter: 'Web filtering', BackupRadar: 'Backups', ItGlue: 'Documentation',
    ControlMap: 'Compliance programme', Acronis: 'Backups',
  };

  function endpointLine(d) {
    const s = d.summary || {};
    const cov = d.coverage || d.device_coverage || {};
    const total = s.total_devices ?? cov.protection?.total_devices ?? cov.total_devices ?? cov.active_endpoints ?? s.active_endpoints;
    const ok = s.protected_devices ?? s.fully_protected_devices ?? cov.protection?.fully_protected_devices ?? cov.protected_devices ?? (isNum(cov.active_endpoints) && isNum(cov.stale_devices) ? cov.active_endpoints - cov.stale_devices - (cov.warning_devices || 0) : null);
    const threats = s.threats_found ?? s.threat_detections ?? s.endpoint_detections ?? d.detection_response?.threat_detections;
    const attention = s.needs_attention ?? s.critical_high_detections ?? s.critical_high_endpoint_detections ?? 0;
    const direct = s.protected_devices ?? s.fully_protected_devices ?? cov.protection?.fully_protected_devices ?? cov.protected_devices;
    const reporting = isNum(direct) ? null : cov.reporting_endpoints;
    const cp = isNum(direct) ? pct(direct, total) : pct(reporting, cov.active_endpoints ?? total);
    const text = [isNum(direct) && isNum(total) ? `${n0(direct)} of ${plural(total, 'device')} fully protected` : isNum(reporting) ? `${n0(reporting)} of ${plural(cov.active_endpoints ?? total, 'device')} reporting in` : '', isNum(threats) ? `${plural(threats, 'threat')} caught` : ''].filter(Boolean).join('; ');
    return { text: text || 'Reporting', value: cp != null ? p0(cp) : isNum(threats) ? n0(threats) : '', status: worst(byPct(cp, 97, 85), attention > 0 ? 'watch' : 'good'), note: attention > 0 ? `${plural(attention, 'item')} to review` : '' };
  }
  const HEADLINE = {
    Huntress: (d) => {
      const total = d.total_agents; const ok = isNum(total) ? total - (d.unresponsive_agents || 0) : null;
      const open = (d.incidents_reported || 0) - (d.incidents_resolved || 0);
      return { text: `${isNum(ok) ? n0(ok) + ' of ' + plural(total, 'computer') + ' monitored' : 'Monitoring'}; ${plural(d.incidents_reported || 0, 'incident')} this period, ${n0(d.incidents_resolved || 0)} resolved`, value: isNum(ok) ? p0(pct(ok, total)) : n0(d.incidents_reported), status: worst(open > 0 ? 'act' : 'good', byPct(pct(ok, total), 97, 85)), note: open > 0 ? open + ' still open' : '' };
    },
    Cork: (d) => {
      const c = d.hardware_asset_protection_coverage || {}; const e = d.compliance_events || {};
      const cp = pct(c.fully_protected_assets, c.total_unique_assets);
      return { text: `${n0(c.fully_protected_assets)} of ${plural(c.total_unique_assets, 'device')} fully protected; ${plural(e.at_risk || 0, 'issue')} still at risk`, value: p0(cp), status: worst(byPct(cp, 95, 80), (e.at_risk || 0) > 0 ? 'watch' : 'good') };
    },
    MicrosoftSecureScore: (d) => {
      const s = d.snapshot || {}; const m = d.mfa_status || {};
      const up = isNum(s.previous_percentage) ? s.score_percentage - s.previous_percentage : null;
      return { text: `Scored ${p0(s.score_percentage)} against Microsoft’s recommended settings${up != null ? (up >= 0 ? ', up ' : ', down ') + p0(Math.abs(up)).replace('%', ' points') : ''}${isNum(m.mfa_enabled_percent) ? `; ${p0(m.mfa_enabled_percent)} of users use multi-factor sign-in` : ''}`, value: p0(s.score_percentage), status: byPct(s.score_percentage, 70, 50) };
    },
    KnowBe4: (d) => {
      const t = d.last_training_campaign || {}; const ph = d.phishing_overview || {};
      return { text: `${p0(t.percent_complete)} of staff finished their training${isNum(ph.account_average_phish_prone_percent) ? `; ${p0(ph.account_average_phish_prone_percent)} were caught by a test phishing email` : ''}`, value: p0(t.percent_complete), status: worst(byPct(t.percent_complete, 90, 75), isNum(ph.account_average_phish_prone_percent) && ph.account_average_phish_prone_percent > 10 ? 'watch' : 'good') };
    },
    HuntressSat: (d) => {
      const done = pct(d.completed_assignments, (d.completed_assignments || 0) + (d.incomplete_assignments_in_period || 0)); const ph = d.phishing_summary || {};
      return { text: `${p0(done)} of training completed; ${p0(ph.compromised_rate)} of staff fell for a test phishing email`, value: p0(done), status: worst(byPct(done, 90, 70), isNum(ph.compromised_rate) && ph.compromised_rate > 5 ? 'watch' : 'good') };
    },
    BreachSecureNow: (d) => {
      const s = d.security_summary || {};
      return { text: `Employee security score ${n0(s.employee_secure_score?.value)} (${s.employee_secure_score?.status || '—'}); ${p0(s.phishing_fail_rate?.value)} failed a test phishing email${s.dark_web_breaches?.breached_employees ? `; ${plural(s.dark_web_breaches.breached_employees, 'employee')} found in breached data` : ''}`, value: n0(s.employee_secure_score?.value), status: s.employee_secure_score?.status === 'good' && !(s.dark_web_breaches?.breached_employees) ? 'good' : 'watch' };
    },
    Phin: (d) => ({ text: `${p0(d.training?.completion_percent)} of training completed; ${p0(d.phishing?.click_percent)} clicked a test phishing email`, value: p0(d.training?.completion_percent), status: worst(byPct(d.training?.completion_percent, 90, 75), (d.phishing?.click_percent || 0) > 5 ? 'watch' : 'good') }),
    SymbolSecurity: (d) => ({ text: `${p0(d.training?.completion_percent)} of training completed; ${p0(d.phishing?.click_percent)} clicked a test phishing email; ${plural(d.users_to_watch || 0, 'person', 'people')} to support`, value: p0(d.training?.completion_percent), status: worst(byPct(d.training?.completion_percent, 90, 75), (d.training?.overdue_users || 0) > 0 ? 'watch' : 'good') }),
    Infima: (d) => ({ text: `${p0(d.training?.on_track_percent)} of staff on track with training; ${p0(d.phishing?.click_percent)} clicked a test phishing email${d.dark_web?.users_exposed ? `; ${plural(d.dark_web.users_exposed, 'person', 'people')} found in breached data` : ''}`, value: p0(d.training?.on_track_percent), status: worst(byPct(d.training?.on_track_percent, 90, 75), d.dark_web?.unresolved?.critical ? 'act' : 'good') }),
    DnsFilter: (d) => {
      const s = d.summary || {}; const p = d.protection || {};
      return { text: `${n0(s.threats)} harmful websites blocked${isNum(p.roamingTotal) ? `; ${n0(p.roamingProtected)} of ${plural(p.roamingTotal, 'device')} protected away from the office` : ''}`, value: n0(s.threats), status: byPct(pct(p.roamingProtected, p.roamingTotal), 98, 90) };
    },
    BackupRadar: (d) => { const v = asPct(d.compliance?.percent); return { text: `${p0(v)} of backups are healthy; ${plural(d.totals?.out_of_compliance || 0, 'backup')} need attention`, value: p0(v), status: byPct(v, 95, 85) }; },
    ItGlue: (d) => {
      const due = (d.domains?.expiring || 0) + (d.ssl_certificate?.expiring || 0) + (d.asset?.expiring || 0);
      const gone = (d.domains?.expired || 0) + (d.ssl_certificate?.expired || 0) + (d.asset?.expired || 0);
      return { text: `${n0(d.asset?.total)} items documented; ${plural(due, 'item')} renewing soon, ${n0(gone)} expired`, value: n0(d.asset?.total), status: gone ? 'watch' : 'good' };
    },
    ControlMap: (d) => ({ text: `Compliance health ${n0(d.health?.overall_score)}${d.health?.overall_score <= 10 ? ' out of 10' : ''} (${d.health?.score_label || '—'}); ${plural(d.risk?.severe || 0, 'severe risk')}, ${plural(d.risk?.high || 0, 'high risk')}`, value: n0(d.health?.overall_score) + (d.health?.overall_score <= 10 ? '/10' : ''), status: (d.risk?.severe || 0) > 0 ? 'act' : (d.risk?.high || 0) > 0 ? 'watch' : 'good' }),
  };
  HEADLINE.MicrosoftSecureScoreMultiTenant = HEADLINE.MicrosoftSecureScore;
  ['SentinelOneEdr', 'Heimdal', 'SophosEndpointSecurity', 'ThreatLockerEndpointSecurity', 'BitdefenderEndpointSecurity', 'CrowdStrikeEndpointSecurity', 'Acronis'].forEach((k) => { HEADLINE[k] = endpointLine; });

  function headlineOf(comp) {
    const d = comp.output?.data;
    if (!d) return { text: 'No data at the last refresh', value: '', status: 'info' };
    try { if (HEADLINE[comp.component_key]) return HEADLINE[comp.component_key](d); } catch (_) { /* fall through */ }
    const nums = Object.entries(d.summary || d).filter(([k, v]) => isNum(v) && !/_id$|^id$/.test(k)).slice(0, 2);
    return { text: nums.map(([k, v]) => RB().humanize(k) + ': ' + n0(v)).join('; ') || 'Reporting', value: nums.length ? n0(nums[0][1]) : '', status: 'info' };
  }

  // ---------- digests: what each component says, in plain words ----------
  // { stats: [{ value, label, note }], status, glance: { value, text }, takeaways: [], feature: (E) => xml, detail: { title, columns, rows } }
  const DIGEST = {};
  DIGEST.Overview = (d) => {
    const s = d.summary || {};
    const team = (d.account_team?.members || []).slice(0, 6);
    return {
      stats: [{ value: n0(s.supported_users), label: 'People we support' }, { value: n0(s.total_assets), label: 'Devices we manage' }, { value: n0(s.active_goals), label: 'Business goals' }, { value: n0(s.open_initiatives), label: 'Projects planned' }],
      status: 'info', glance: { value: n0(s.supported_users), text: `${plural(s.supported_users, 'person', 'people')} and ${plural(s.total_assets, 'device')} looked after, working toward ${plural(s.active_goals, 'goal')}.` },
      takeaways: [`We are working on ${plural(s.open_initiatives, 'project')} linked to ${plural(s.active_goals, 'business goal')}.`, team.length ? `Your account team has ${plural(team.length, 'person', 'people')}; contact details are below.` : ''].filter(Boolean),
      detail: team.length ? { title: 'Your account team', columns: [{ label: 'Name', w: 2 }, { label: 'Role', w: 2 }, { label: 'Email', w: 2.6 }], rows: team.map((m) => [{ c: m.name || '', bold: true }, m.role || '', m.email || '']) } : null,
    };
  };
  DIGEST.Goals = (d) => {
    const goals = (d.goals || []);
    const counts = { good: 0, watch: 0, act: 0 };
    const st = (g) => (/complete|ontrack/i.test(g.status) ? 'good' : /atrisk/i.test(g.status) ? 'watch' : /offtrack|overdue/i.test(g.status) ? 'act' : 'info');
    goals.forEach((g) => { counts[st(g)] = (counts[st(g)] || 0) + 1; });
    return {
      stats: [{ value: n0(goals.length), label: 'Goals' }, { value: n0(counts.good), label: 'On track or done' }, { value: n0(counts.watch + counts.act), label: 'Need attention' }],
      status: counts.act ? 'act' : counts.watch ? 'watch' : 'good',
      glance: { value: `${n0(counts.good)}/${n0(goals.length)}`, text: `${plural(counts.good, 'goal')} on track or complete${counts.watch + counts.act ? `, ${n0(counts.watch + counts.act)} needing attention` : ''}.` },
      takeaways: goals.filter((g) => st(g) === 'act' || st(g) === 'watch').slice(0, 2).map((g) => `“${g.title}” is ${RB().enumText(g.status).toLowerCase()}; we will discuss what it needs.`),
      cards: goals.slice(0, 6).map((g) => ({ title: g.title, text: RB().proseText(g.description_json) || g.description || '', status: st(g), label: RB().enumText(g.status), meta: [g.target_period, plural(g.initiative_count ?? (g.initiatives || []).length, 'project')].filter(Boolean).join(' · ') })),
    };
  };
  DIGEST.Roadmap = (d) => {
    const r = (d.roadmap_reports || [])[0] || {};
    const items = r.initiatives || [];
    let one = 0; let monthly = 0; let cur = null;
    for (const i of items) { const b = i.budget || {}; cur = cur || (b.currency ? { code: b.currency.code_alpha, ratio: b.currency.subunit_ratio || 100 } : null); one += b.sum_one_time_subunits || 0; monthly += b.sum_recurring_fees?.sum_recurring_monthly_subunits || 0; }
    const q = (i) => (i.budget_quarter && i.is_scheduled !== false ? `Q${i.budget_quarter.quarter} ${i.budget_quarter.year}` : 'Later');
    const order = []; const cols = {};
    for (const i of items.slice().sort((a, b) => ((a.budget_quarter?.year || 9999) * 10 + (a.budget_quarter?.quarter || 9)) - ((b.budget_quarter?.year || 9999) * 10 + (b.budget_quarter?.quarter || 9)))) {
      const k = q(i); if (!cols[k]) { cols[k] = []; order.push(k); } cols[k].push(i);
    }
    const costOf = (i) => { const b = i.budget || {}; const c = b.currency ? { code: b.currency.code_alpha, ratio: b.currency.subunit_ratio || 100 } : cur; const parts = []; if (b.sum_one_time_subunits) parts.push(money(b.sum_one_time_subunits, c)); if (b.sum_recurring_fees?.sum_recurring_monthly_subunits) parts.push(money(b.sum_recurring_fees.sum_recurring_monthly_subunits, c) + '/mo'); return parts.join(' + '); };
    const proposed = items.filter((i) => /proposed|new/i.test(i.status));
    return {
      stats: [{ value: n0(items.length), label: 'Projects on the plan' }, { value: money(one, cur), label: 'One-time investment' }, monthly ? { value: money(monthly, cur) + '/mo', label: 'Ongoing cost' } : null, { value: n0(proposed.length), label: 'Awaiting your approval' }].filter(Boolean),
      status: proposed.length ? 'watch' : 'good',
      glance: { value: n0(items.length), text: `${plural(items.length, 'project')} planned over the coming quarters${proposed.length ? `; ${n0(proposed.length)} need your approval` : ''}.` },
      takeaways: [order[0] ? `Next up (${order[0]}): ${cols[order[0]].slice(0, 2).map((i) => i.name).join(' and ')}.` : '', proposed.length ? `${plural(proposed.length, 'project is', 'projects are')} waiting for a decision before we can schedule the work.` : ''].filter(Boolean),
      timeline: order.slice(0, 6).map((k) => ({ label: k, items: cols[k].slice(0, 5).map((i) => ({ title: i.name, cost: costOf(i), status: i.status })), more: Math.max(0, cols[k].length - 5) })),
    };
  };
  DIGEST.Budget = (d) => {
    const r = (d.budget_reports || [])[0] || {};
    const cur = RB().currencyOf(r, { code: 'USD', ratio: 100 });
    const periods = (r.period_columns || []).map((p) => p.key);
    const types = r.budget_forecast_type_summary || [];
    const per = periods.map((k) => types.reduce((n, t) => n + (Number(t.cost_subunits_by_column_name?.[k]) || 0), 0));
    const total = per.reduce((a, b) => a + b, 0);
    const overdue = types.reduce((n, t) => n + (Number(t.cost_subunits_by_column_name?.Overdue) || 0), 0);
    const peak = per.length ? periods[per.indexOf(Math.max(...per))] : '';
    const rows = (r.budget_forecasts_rows || []).map((x) => ({ x, t: Object.values(x.cost_subunits_by_column_name || {}).reduce((a, b) => a + (Number(b) || 0), 0) })).filter((y) => y.t > 0).sort((a, b) => b.t - a.t).slice(0, 5);
    return {
      stats: [{ value: money(total, cur), label: 'Planned spend', note: periods.length ? periods[0] + ' – ' + periods[periods.length - 1] : '' }, { value: money(per[0] || 0, cur), label: 'This quarter' }, overdue ? { value: money(overdue, cur), label: 'Overdue replacements' } : null].filter(Boolean),
      status: overdue ? 'watch' : 'good',
      glance: { value: money(total, cur), text: `Planned technology spend over ${plural(periods.length, 'quarter')}${peak ? `, highest in ${peak}` : ''}.` },
      takeaways: [peak ? `Spending peaks in ${peak}; that is when most planned projects land.` : '', overdue ? `${money(overdue, cur)} of equipment is already past its replacement date and is not yet scheduled.` : ''].filter(Boolean),
      chart: periods.length ? { type: 'stacked', categories: periods, series: types.map((t) => ({ name: t.type_label_display || t.type_label, values: periods.map((k) => (Number(t.cost_subunits_by_column_name?.[k]) || 0) / (cur.ratio || 100)) })), money: true, currencySymbol: cur.code === 'USD' ? '$' : '' } : null,
      detail: rows.length ? { title: 'Largest items', columns: [{ label: 'Item', w: 3 }, { label: 'Type', w: 1.2 }, { label: 'Amount', w: 1.1, align: 'right' }], rows: rows.map(({ x, t }) => [{ c: x.name || x.title || '—', bold: true }, x.budget_forecast_type === 'ItDebt' ? 'Replacement' : RB().enumText(x.budget_forecast_type), { c: money(t, cur), align: 'right' }]) } : null,
    };
  };
  DIGEST.Contracts = (d) => {
    const s = d.summary || {};
    const conv = (o) => (o ? money(o.amount_subunits, { code: o.currency_code, ratio: 100 }) : '—');
    const all = [...(d.services || []), ...(d.third_party_contracts || [])];
    const soon = all.filter((c) => c.is_expiring_soon || c.is_expired).sort((a, b) => String(a.end_at || a.billing?.next_due_at).localeCompare(String(b.end_at || b.billing?.next_due_at)));
    return {
      stats: [{ value: conv(s.annual_recurring_spend_converted || (s.annual_recurring_spend_by_currency || [])[0]), label: 'Yearly recurring spend' }, { value: n0(all.length), label: 'Agreements' }, { value: n0(s.expiring_soon_count || 0), label: 'Renewing soon' }, s.expired_count ? { value: n0(s.expired_count), label: 'Expired' } : null].filter(Boolean),
      status: s.expired_count ? 'act' : s.expiring_soon_count ? 'watch' : 'good',
      glance: { value: conv(s.annual_recurring_spend_converted || (s.annual_recurring_spend_by_currency || [])[0]), text: `Spent each year across ${plural(all.length, 'agreement')}${s.expiring_soon_count ? `; ${n0(s.expiring_soon_count)} renewing soon` : ''}.` },
      takeaways: soon.slice(0, 3).map((c) => `${c.title} ${c.is_expired ? 'has expired' : 'renews soon'}${c.end_at ? ' (' + RB().fmtDate(c.end_at) + ')' : ''}${c.billing?.is_auto_renew === false ? ' and does not renew on its own' : ''}.`),
      detail: soon.length ? { title: 'Renewals to plan for', columns: [{ label: 'Agreement', w: 3 }, { label: 'Ends', w: 1.2 }, { label: 'Status', w: 1.1 }], rows: soon.slice(0, 6).map((c) => [{ c: c.title, bold: true }, RB().fmtDate(c.end_at || c.billing?.next_due_at) || '—', { pill: c.is_expired ? ['Expired', ACT] : ['Renews soon', WATCH] }]) } : null,
    };
  };
  // Ratings, worst to best; anything else (Unknown, Not applicable) is left out of the counts.
  const RATING = { atrisk: 0, no: 0, unsatisfactory: 0, needsattention: 1, partial: 1, acceptablerisk: 2, acceptable: 2, satisfactory: 2, yes: 2 };
  const rk = (v) => { const k = String(v || '').replace(/[\s_-]/g, '').toLowerCase(); return k in RATING ? RATING[k] : null; };
  const RATING_TEXT = ['At risk', 'Needs attention', 'Satisfactory'];
  DIGEST.Assessments = (d) => {
    const reports = d.assessment_reports || [];
    const a = reports.find((r) => r.report_type === 'Comparison') || reports[0] || {};
    const others = reports.filter((r) => r !== a).length;
    const name = a.assessment_title || a.title || 'Assessment';
    const more = others ? `The appendix has ${plural(others, 'other assessment')} from this section.` : '';
    if (a.report_type === 'Comparison') {
      const was = a.previous_assessment || {}; const now = a.current_assessment || {};
      const day = (x) => (x.evaluated_at ? new Date(x.evaluated_at).toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' }) : '');
      const qs = (a.categories || []).flatMap((c) => (c.questions || []).map((q) => ({ ...q, category: c.title, before: rk(q.previous_rating ?? q.previous_selected_criterion), after: rk(q.current_rating ?? q.current_selected_criterion) })));
      const better = qs.filter((q) => q.before != null && q.after != null && q.after > q.before);
      const worse = qs.filter((q) => q.before != null && q.after != null && q.after < q.before);
      const open = qs.filter((q) => q.after != null && q.after < 2);
      const diff = isNum(a.score_difference) ? a.score_difference : (isNum(now.score) && isNum(was.score) ? now.score - was.score : null);
      const pts = (v) => (v >= 0 ? '+' : '−') + Math.round(Math.abs(v)) + ' pts';
      const cats = (a.categories || []).filter((c) => isNum(c.current_assessment?.score));
      const rows = [...worse, ...open.filter((q) => !worse.includes(q)), ...better.filter((q) => !open.includes(q))].slice(0, 6);
      return {
        stats: [{ value: p0(now.score), label: 'Score now', note: day(now) }, isNum(was.score) ? { value: p0(was.score), label: 'Last time', note: day(was) } : null, isNum(diff) ? { value: pts(diff), label: 'Change' } : null, { value: n0(open.length), label: 'Still to improve' }].filter(Boolean),
        status: worse.length ? 'watch' : byPct(now.score, 85, 65),
        glance: { value: p0(now.score), text: `${name} score${isNum(diff) ? `, ${diff >= 0 ? 'up' : 'down'} ${Math.round(Math.abs(diff))} points since ${day(was) || 'last time'}` : ''}; ${plural(open.length, 'area')} still to improve.` },
        takeaways: [
          better.length ? `${plural(better.length, 'area')} improved since ${day(was) || 'the last assessment'}${better[0] ? `, including “${clip(better[0].title.replace(/\?$/, ''), 80)}”` : ''}.` : '',
          worse.length ? `${plural(worse.length, 'area')} slipped back and need a look.` : '',
          open.length ? `${plural(open.length, 'area is', 'areas are')} not yet where we want them; they are listed below.` : 'Every area is now in good shape.',
          more,
        ].filter(Boolean),
        chart: cats.length > 1 ? { type: 'column', categories: cats.map((c) => c.title), series: [{ name: day(was) || 'Last time', values: cats.map((c) => Math.round(c.previous_assessment?.score ?? 0)) }, { name: day(now) || 'Now', values: cats.map((c) => Math.round(c.current_assessment.score)) }], percent: true, max: 100, showValues: true } : null,
        detail: rows.length ? { title: 'What changed', columns: [{ label: 'Question', w: 3.4 }, { label: day(was) || 'Before', w: 1.15 }, { label: day(now) || 'Now', w: 1.15 }], rows: rows.map((q) => [{ c: clip(q.title, 110), bold: true }, q.before == null ? '—' : RATING_TEXT[q.before], { pill: [q.after == null ? '—' : RATING_TEXT[q.after], q.after === 2 ? GOOD : q.after === 1 ? WATCH : ACT] }]) } : null,
      };
    }
    const qs = (a.categories || []).flatMap((c) => (c.questions || []).map((q) => ({ ...q, category: c.title, r: rk(q.rating ?? q.selected_criterion) })));
    const weak = qs.filter((q) => q.r != null && q.r < 2);
    const strong = qs.filter((q) => q.r === 2);
    return {
      stats: [{ value: p0(a.score), label: 'Overall score' }, { value: n0(strong.length), label: 'In good shape' }, { value: n0(weak.length), label: 'Need attention' }],
      status: byPct(a.score, 85, 65),
      glance: { value: p0(a.score), text: `${name} score; ${plural(weak.length, 'area')} need attention.` },
      takeaways: [...weak.slice(0, 3).map((q) => q.title.replace(/\?$/, '') + ' — ' + (q.public_comment?.comment || 'needs attention')), more].filter(Boolean),
      twoLists: { left: { title: 'What is working', items: strong.slice(0, 6).map((q) => q.title) }, right: { title: 'What needs attention', items: weak.slice(0, 6).map((q) => q.title) } },
    };
  };
  DIGEST.MicrosoftSecureScore = (d) => {
    const sn = d.snapshot || {}; const m = d.mfa_status || {}; const act = d.action_summary || {};
    const up = isNum(sn.previous_percentage) && isNum(sn.score_percentage) ? sn.score_percentage - sn.previous_percentage : null;
    const hist = (d.history || []).filter((h) => isNum(h.score_percentage)).slice(-12);
    const todo = (d.improvements || []).filter((i) => !/complete|resolved|risk accepted/i.test(i.status || '')).sort((a, b) => (b.score_impact || 0) - (a.score_impact || 0)).slice(0, 6);
    const month = (t) => new Date(t + (String(t).length <= 10 ? 'T00:00:00Z' : '')).toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' });
    return {
      stats: [{ value: p0(sn.score_percentage), label: 'Microsoft Secure Score', note: up != null ? (up >= 0 ? 'up ' : 'down ') + (Math.round(Math.abs(up) * 10) / 10) + ' pts' : '' }, isNum(m.mfa_enabled_percent) ? { value: p0(m.mfa_enabled_percent), label: 'Use multi-factor sign-in' } : null, isNum(m.users_without_mfa) ? { value: n0(m.users_without_mfa), label: 'People without it' } : null, isNum(act.to_address) ? { value: n0(act.to_address), label: 'Settings to improve' } : null].filter(Boolean),
      status: byPct(sn.score_percentage, 70, 50),
      glance: { value: p0(sn.score_percentage), text: `against Microsoft’s recommended security settings${up != null ? `, ${up >= 0 ? 'up' : 'down'} ${Math.round(Math.abs(up) * 10) / 10} points` : ''}.` },
      takeaways: [
        `Microsoft scores how well your Microsoft 365 is protected. ${hist.length > 1 ? `It has moved from ${p0(hist[0].score_percentage)} to ${p0(hist[hist.length - 1].score_percentage)} since ${month(hist[0].date)}.` : ''}`,
        isNum(m.users_without_mfa) && m.users_without_mfa > 0 ? `${plural(m.users_without_mfa, 'person', 'people')} still sign in with only a password; turning on multi-factor sign-in for them is the quickest win.` : '',
        todo[0] ? `The biggest single improvement: ${clip(todo[0].title, 90)}.` : '',
      ].filter(Boolean),
      chart: hist.length > 2 ? { type: 'line', categories: hist.map((h) => month(h.date)), series: [{ name: 'Secure Score', values: hist.map((h) => Math.round(h.score_percentage * 10) / 10) }], percent: true, legend: false, showValues: false } : null,
      detail: todo.length ? { title: 'Most valuable improvements', columns: [{ label: 'Setting', w: 3.6 }, { label: 'Area', w: 1.2 }, { label: 'Points', w: 0.8, align: 'right' }], rows: todo.map((i) => [{ c: clip(i.title, 100), bold: true }, i.category || '—', { c: '+' + n0(i.score_impact ?? (i.max_score || 0) - (i.current_score || 0)), align: 'right' }]) } : null,
    };
  };
  DIGEST.MicrosoftSecureScoreMultiTenant = DIGEST.MicrosoftSecureScore;
  DIGEST.Assets = (d) => {
    const s = d.hardware_report_summary || {};
    const lc = d.hardware_age_distribution?.lifecycle_status_summary || {};
    const cur = { code: s.replacement_estimate_currency_code || 'USD', ratio: 100 };
    const old = (d.assets || []).slice().sort((a, b) => (b.asset_age_years || 0) - (a.asset_age_years || 0)).slice(0, 5);
    const duePct = pct(s.replacement_due, s.total_hardware_assets);
    return {
      stats: [{ value: n0(s.total_hardware_assets), label: 'Devices' }, { value: n0(s.replacement_due), label: 'Due for replacement' }, { value: n0(s.out_of_warranty), label: 'Out of warranty' }, isNum(s.replacement_estimate_amount_subunits) ? { value: money(s.replacement_estimate_amount_subunits, cur), label: 'Replacement estimate' } : null].filter(Boolean),
      status: duePct > 30 ? 'act' : duePct > 10 ? 'watch' : 'good',
      glance: { value: n0(s.replacement_due), text: `of ${plural(s.total_hardware_assets, 'device')} are due for replacement${isNum(s.replacement_estimate_amount_subunits) ? ` (about ${money(s.replacement_estimate_amount_subunits, cur)})` : ''}.` },
      takeaways: [duePct > 10 ? `About ${p0(duePct)} of devices are past the age we recommend replacing them. Older devices are slower, fail more often and may stop getting security updates.` : 'Most devices are within their recommended life.', s.out_of_warranty ? `${plural(s.out_of_warranty, 'device')} no longer have a manufacturer warranty, so repairs are paid for separately.` : ''].filter(Boolean),
      chart: Object.keys(lc).length ? { type: 'doughnut', categories: Object.keys(lc).filter((k) => lc[k]?.count).map((k) => RB().humanize(k)), series: [{ name: 'Devices', values: Object.keys(lc).filter((k) => lc[k]?.count).map((k) => lc[k].count) }], toneKeys: Object.keys(lc).filter((k) => lc[k]?.count) } : null,
      detail: old.length ? { title: 'Oldest devices', columns: [{ label: 'Device', w: 1.6 }, { label: 'Used by', w: 1.4 }, { label: 'Model', w: 2.2 }, { label: 'Age', w: 0.8, align: 'right' }], rows: old.map((a) => [{ c: a.name, bold: true }, a.last_login_user || '—', [a.manufacturer_name, a.model_display].filter(Boolean).join(' '), { c: isNum(a.asset_age_years) ? (Math.round(a.asset_age_years * 10) / 10) + ' yrs' : '—', align: 'right' }]) } : null,
    };
  };
  DIGEST.Software = (d) => {
    const s = d.summary || {}; const l = d.lifecycle || {};
    const risky = (d.products || []).filter((p) => (p.version_status_counts?.unsupported || 0) > 0).sort((a, b) => b.version_status_counts.unsupported - a.version_status_counts.unsupported).slice(0, 5);
    return {
      stats: [{ value: n0(s.total_software_assets), label: 'Installations tracked' }, { value: p0(l.supported?.percentage), label: 'Still supported' }, { value: n0(l.unsupported?.count), label: 'No longer supported' }],
      status: byPct(l.supported?.percentage, 95, 85),
      glance: { value: p0(l.supported?.percentage), text: `of software is on a version the maker still supports.` },
      takeaways: [(l.unsupported?.count || 0) > 0 ? `${plural(l.unsupported.count, 'installation')} run versions that no longer get security fixes; we will update or replace them.` : 'All tracked software is on supported versions.'],
      detail: risky.length ? { title: 'Software to update', columns: [{ label: 'Product', w: 2.4 }, { label: 'Publisher', w: 1.6 }, { label: 'Out of date', w: 1, align: 'right' }], rows: risky.map((p) => [{ c: p.product, bold: true }, p.publisher || '—', { c: n0(p.version_status_counts.unsupported), align: 'right' }]) } : null,
    };
  };
  DIGEST.Contacts = (d) => {
    const s = d.summary || {};
    const mfa = pct(s.mfa_enabled_users, (s.mfa_enabled_users || 0) + (s.without_mfa_users || 0));
    const people = (d.contacts || []).filter((c) => (c.needs_attention || []).length).slice(0, 6);
    return {
      stats: [{ value: n0(s.total_contacts), label: 'People' }, { value: p0(mfa), label: 'Use multi-factor sign-in' }, { value: n0(s.inactive_users), label: 'Inactive accounts' }],
      status: byPct(mfa, 95, 80),
      glance: { value: p0(mfa), text: `of people sign in with a second step (multi-factor), the single best protection for accounts.` },
      takeaways: [s.without_mfa_users ? `${plural(s.without_mfa_users, 'person', 'people')} still sign in with only a password.` : '', s.inactive_users ? `${plural(s.inactive_users, 'inactive account')} could be closed to reduce risk.` : ''].filter(Boolean),
      detail: people.length ? { title: 'People to follow up with', columns: [{ label: 'Name', w: 2 }, { label: 'Role', w: 1.6 }, { label: 'What to do', w: 2.4 }], rows: people.map((c) => [{ c: c.name, bold: true }, c.role || '—', c.needs_attention.join(', ')]) } : null,
    };
  };
  DIGEST.M365UsersLicensing = (d) => {
    const s = d.summary || {};
    const lic = (d.licenses || []).filter((l) => l.total > 0).sort((a, b) => b.available - a.available).slice(0, 6);
    return {
      stats: [{ value: n0(s.m365_users), label: 'Microsoft 365 users' }, { value: n0(s.licenses_utilized), label: 'Licences in use' }, { value: n0(s.licenses_available), label: 'Paid for, unused' }],
      status: (s.licenses_available || 0) > (s.licenses_utilized || 0) * 0.2 ? 'watch' : 'good',
      glance: { value: n0(s.licenses_available), text: `Microsoft 365 licences are paid for but not assigned; a possible saving.` },
      takeaways: [(s.licenses_available || 0) > 0 ? `${plural(s.licenses_available, 'licence')} are not in use. We can reduce them at the next renewal.` : 'Licences match the people using them.'],
      progress: lic.map((l) => ({ label: l.name, value: l.utilized, max: l.total })),
    };
  };
  DIGEST.SaasManagement = (d) => {
    const s = d.summary || {};
    const v = (k) => s[k]?.value;
    return {
      stats: [{ value: n0(v('total_apps_used')), label: 'Apps in use' }, { value: n0(v('ai_apps')), label: 'AI tools' }, { value: n0(v('unapproved_apps')), label: 'Not approved' }, { value: n0(v('risky_apps')), label: 'Flagged as risky' }],
      status: (v('risky_apps') || 0) > 0 ? 'watch' : 'good',
      glance: { value: n0(v('total_apps_used')), text: `online apps found in use, including ${plural(v('ai_apps') || 0, 'AI tool')}.` },
      takeaways: [(v('unapproved_apps') || 0) > 0 ? `${plural(v('unapproved_apps'), 'app')} in use have not been approved; we suggest agreeing which tools are allowed.` : '', (v('ai_apps') || 0) > 0 ? `Staff use ${plural(v('ai_apps'), 'AI tool')}. A short policy on what data can go into them keeps information safe.` : ''].filter(Boolean),
      detail: (d.top_apps || []).length ? { title: 'Most used apps', columns: [{ label: 'App', w: 2.4 }, { label: 'Category', w: 2 }, { label: 'Users', w: 0.9, align: 'right' }], rows: d.top_apps.slice(0, 5).map((a) => [{ c: a.name, bold: true }, a.category || '—', { c: n0(a.users), align: 'right' }]) } : null,
    };
  };
  DIGEST.ServiceDelivery = (d) => {
    const k = d.kpis || {}; const sla = d.sla_attainment || {};
    const buckets = d.ticket_volume_trend?.buckets || [];
    const closedQ = k.closed_previous_three_months?.value; const enteredQ = k.entered_previous_three_months?.value;
    return {
      stats: [{ value: p0(sla.overall_percent), label: 'Responded on time', note: isNum(sla.target_percent) ? 'target ' + p0(sla.target_percent) : '' }, { value: n0(enteredQ), label: 'Requests, last 3 months' }, { value: n0(closedQ), label: 'Resolved' }, d.response_resolution_times ? null : null].filter(Boolean),
      status: isNum(sla.overall_percent) && isNum(sla.target_percent) ? (sla.overall_percent >= sla.target_percent ? 'good' : sla.overall_percent >= sla.target_percent - 5 ? 'watch' : 'act') : 'info',
      glance: { value: p0(sla.overall_percent), text: `of requests got a response within the agreed time${isNum(sla.target_percent) ? ` (target ${p0(sla.target_percent)})` : ''}.` },
      takeaways: [isNum(enteredQ) ? `Your team raised ${plural(enteredQ, 'request')} in the last three months and we resolved ${n0(closedQ)}.` : '', isNum(sla.overall_percent) && sla.overall_percent < (sla.target_percent || 0) ? 'Response times were slightly behind target; we are adjusting staffing for busy periods.' : ''].filter(Boolean),
      chart: buckets.length > 2 ? { type: 'column', categories: buckets.map((b) => b.month || b.label), series: [{ name: 'Raised', values: buckets.map((b) => b.entered || 0) }, { name: 'Resolved', values: buckets.map((b) => b.closed || 0) }] } : null,
    };
  };
  DIGEST.ClientExperience = (d) => {
    const ms = d.metrics || [];
    const m = ms.find((x) => x.metric_key === d.primary_metric_key) || ms[0] || {};
    const score = (x) => (x.score_unit === 'Percent' ? p0(x.score) : n0(x.score));
    const quotes = (d.recent_responses || []).filter((r) => r.comment && /positive|promoter/i.test(r.rating_label || '')).slice(0, 2);
    const neg = (d.recent_responses || []).filter((r) => r.comment && /negative|detractor/i.test(r.rating_label || '')).slice(0, 1);
    return {
      stats: ms.slice(0, 3).map((x) => ({ value: score(x), label: x.score_label || x.label, note: x.response_count ? plural(x.response_count, 'response') : '' })),
      status: m.score_unit === 'Percent' ? byPct(m.score, 90, 80) : 'info',
      glance: { value: score(m), text: `${m.score_label || m.label || 'satisfaction'} from ${plural(m.response_count || 0, 'survey response')}.` },
      takeaways: [neg.length ? `Feedback we are acting on: “${clip(neg[0].comment, 110)}”` : ''].filter(Boolean),
      quotes: (quotes.length ? quotes : (d.recent_responses || []).filter((r) => r.comment).slice(0, 2)).map((r) => ({ text: r.comment, who: (r.metric_label || '') + (r.responded_at ? ' · ' + RB().fmtDate(r.responded_at) : '') })),
    };
  };
  ['SmileBack', 'CrewHu', 'Simplesat', 'LoyaltyLoop'].forEach((k) => { DIGEST[k] = DIGEST.ClientExperience; });
  DIGEST.BackupRadar = (d) => {
    const t = d.totals || {};
    const now = asPct(d.compliance?.percent); const before = asPct(d.compliance?.prior_percent);
    const ex = (d.exceptions || []).slice(0, 5);
    return {
      stats: [{ value: p0(now), label: 'Backups healthy', note: isNum(before) ? 'was ' + p0(before) : '' }, { value: n0(t.monitored), label: 'Backups monitored' }, { value: n0(t.out_of_compliance), label: 'Need attention' }, t.not_on_backup_plan ? { value: n0(t.not_on_backup_plan), label: 'Not backed up' } : null].filter(Boolean),
      status: byPct(now, 95, 85),
      glance: { value: p0(now), text: `of backups completed as planned${isNum(before) ? ` (${p0(before)} last period)` : ''}.` },
      takeaways: [(t.out_of_compliance || 0) > 0 ? `${plural(t.out_of_compliance, 'backup')} did not complete as planned; we are fixing these.` : 'Every monitored backup completed as planned.', t.not_on_backup_plan ? `${plural(t.not_on_backup_plan, 'system is', 'systems are')} not on a backup plan yet.` : ''].filter(Boolean),
      detail: ex.length ? { title: 'Backups we are fixing', columns: [{ label: 'System', w: 2 }, { label: 'Backup', w: 2.4 }, { label: 'Status', w: 1.2 }], rows: ex.map((e) => [{ c: e.device_name || '—', bold: true }, e.job_name || '—', /risk/i.test(e.status || '') ? { pill: ['At risk', WATCH] } : { pill: ['Being fixed', ACT] }]) } : null,
    };
  };

  DIGEST.ControlMap = (d) => {
    const h = d.health || {}; const k = d.risk || {}; const w = d.work_progress || {};
    const outOf10 = isNum(h.overall_score) && h.overall_score <= 10;
    const score = isNum(h.overall_score) ? (outOf10 ? (Math.round(h.overall_score * 10) / 10) + '/10' : n0(h.overall_score)) : '—';
    const fw = (d.frameworks || []).filter((x) => isNum(x.compliance_achieved_percentage));
    const serious = (k.severe || 0) + (k.high || 0);
    const top = (d.risks || []).filter((x) => /severe|high/i.test(x.current_risk_label || '')).sort((a, b) => (b.current_risk_score || 0) - (a.current_risk_score || 0)).slice(0, 5);
    const ai = w.action_items || {};
    return {
      stats: [{ value: score, label: 'Compliance health', note: [h.score_label, isNum(h.score_change_90_days) && h.score_change_90_days ? (h.score_change_90_days > 0 ? 'up ' : 'down ') + Math.abs(h.score_change_90_days) + ' in 90 days' : ''].filter(Boolean).join(' · ') }, ...fw.slice(0, 2).map((x) => ({ value: p0(x.compliance_achieved_percentage), label: x.name })), { value: n0(serious), label: 'Serious risks open' }],
      status: (k.severe || 0) > 0 ? 'act' : serious ? 'watch' : 'good',
      glance: { value: score, text: `compliance health${fw.length ? `; ${fw.map((x) => x.name + ' ' + p0(x.compliance_achieved_percentage)).join(', ')}` : ''}.` },
      takeaways: [serious ? `${plural(serious, 'serious risk')} (${n0(k.severe || 0)} severe) are open; the top ones are listed below with who owns them.` : 'No serious risks are open.', isNum(ai.completion_percentage) ? `${p0(ai.completion_percentage)} of the agreed compliance actions are finished; ${n0((ai.in_progress || 0) + (ai.not_started || 0))} are still to do.` : ''].filter(Boolean),
      progress: fw.length ? fw.slice(0, 5).map((x) => ({ label: x.name, value: x.compliance_achieved_percentage, max: 100, text: p0(x.compliance_achieved_percentage) + ' met' })) : null,
      detail: top.length ? { title: 'Top risks', columns: [{ label: 'Risk', w: 3.2 }, { label: 'Owner', w: 1.6 }, { label: 'Level', w: 0.9 }], rows: top.map((x) => [{ c: x.name, bold: true }, x.owner || '—', { pill: [x.current_risk_label, /severe/i.test(x.current_risk_label) ? ACT : WATCH] }]) } : null,
    };
  };
  DIGEST.ItGlue = (d) => {
    const due = (d.domains?.expiring || 0) + (d.ssl_certificate?.expiring || 0) + (d.asset?.expiring || 0);
    const gone = (d.domains?.expired || 0) + (d.ssl_certificate?.expired || 0) + (d.asset?.expired || 0);
    const now = Date.now();
    const ren = [...(d.domains?.details || []).map((x) => ({ ...x, kind: 'Web address' })), ...(d.ssl_certificate?.details || []).map((x) => ({ ...x, kind: 'Security certificate' }))].filter((x) => x.expiration_date).sort((a, b) => String(a.expiration_date).localeCompare(String(b.expiration_date))).slice(0, 6);
    const kinds = (d.asset?.details || []).filter((x) => x.count);
    return {
      stats: [{ value: n0(d.asset?.total), label: 'Items documented' }, isNum(d.password?.total) ? { value: n0(d.password.total), label: 'Passwords kept safe' } : null, { value: n0(due), label: 'Renewing soon' }, { value: n0(gone), label: 'Expired' }].filter(Boolean),
      status: gone ? 'watch' : 'good',
      glance: { value: n0(d.asset?.total), text: `items documented, so anyone on our team can help quickly${due + gone ? `; ${n0(due + gone)} renewals to handle` : ''}.` },
      takeaways: [`Your systems, passwords and settings are written down in one secure place, so support does not depend on one person’s memory.`, gone ? `${plural(gone, 'item')} expired and ${n0(due)} renew soon; we will renew or retire them.` : due ? `${plural(due, 'item')} renew soon; we will take care of them.` : ''].filter(Boolean),
      chart: kinds.length > 1 ? { type: 'doughnut', categories: kinds.map((x) => x.name), series: [{ name: 'Items', values: kinds.map((x) => x.count) }] } : null,
      detail: ren.length ? { title: 'Renewal dates', columns: [{ label: 'Item', w: 2.6 }, { label: 'Type', w: 1.6 }, { label: 'Renews', w: 1.1 }, { label: 'Status', w: 1 }], rows: ren.map((x) => { const t = Date.parse(x.expiration_date); const st = t < now ? ['Expired', ACT] : t < now + 90 * 864e5 ? ['Soon', WATCH] : ['OK', GOOD]; return [{ c: x.name, bold: true }, x.kind, RB().fmtDate(x.expiration_date), { pill: st }]; }) } : null,
    };
  };

  // At most three of one kind (roadmap approvals tend to crowd out the rest), best ranked first.
  function pickDecisions(list, max = 5) {
    const sorted = list.slice().sort((a, b) => a.rank - b.rank);
    const out = []; const per = {};
    for (const d of sorted) { const k = d.kind || 'other'; if ((per[k] || 0) >= 3) continue; per[k] = (per[k] || 0) + 1; out.push(d); if (out.length >= max) break; }
    return out;
  }

  // ---------- the document ----------
  function build({ deliverable, brand = {}, options = {}, meeting = {} }) {
    const R = root.ReportDocx;
    const D = R.createDocument({ page: options.page, fonts: { head: brand.fonts?.head || 'Georgia', body: brand.fonts?.body || 'Calibri' }, colors: brand.colors, margin: { left: 1200, right: 1200, top: 1250, bottom: 1150 } });
    const P = D.palette;
    const W = D.contentW;
    const run = D.run;
    const para = D.para;
    const H = (t, size, o = {}) => run(t, { head: true, size, color: o.color || P.primary, bold: o.bold !== false, ...o });
    const client = deliverable.client?.name || '';
    const title = deliverable.name || 'Business review';
    const dateText = options.date || new Date().toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
    const company = brand.company || '';
    const wanted = options.sectionIds ? new Set(options.sectionIds) : null;
    const sections = (deliverable.sections || []).slice().sort((a, b) => (a.display_order ?? 0) - (b.display_order ?? 0)).filter((s) => !wanted || wanted.has(s.id));

    // ----- small building blocks -----
    const kicker = (t, color) => para(run(t, { caps: true, bold: true, size: 8, spacing: 24, color: color || P.accent }), { after: 60, keepNext: true });
    const rule = (color, sz) => para('', { border: { bottom: { sz: sz || 4, color: color || P.rule, space: 1 } }, after: 160, line: 120 });
    const pillRun = (status, label) => { const s = STATUS[status] || STATUS.info; return s.color ? D.pill(label || s.text, s.color) : ''; };
    // Fit the figure to its column: about 0.6 em per character at the head font.
    const statSize = (v, cols) => {
      const colPt = (W / Math.max(1, cols) - 180) / 20;
      const fit = Math.floor(colPt / (Math.max(3, v.length) * 0.58));
      return Math.max(13, Math.min(26, fit));
    };
    const statBand = (stats) => {
      const list = (stats || []).filter((s) => s && s.value != null && s.value !== '—' && s.value !== '');
      if (!list.length) return '';
      return D.table({
        columns: list.map(() => ({ w: 1 })), banded: false, borders: 'none', cellMargin: { top: 40, bottom: 40, left: 0, right: 180 },
        rows: [list.map((s, i) => ({ c: [
          para(H(String(s.value), statSize(String(s.value), list.length), { bold: false, color: i === 0 ? P.primary : P.text }), { after: 0, line: 240 }),
          para(run(s.label, { caps: true, bold: true, size: 7, spacing: 10, color: P.muted }), { after: 0, line: 240, border: { top: { sz: 8, color: i === 0 ? P.accent : P.rule, space: 4 } } }),
          s.note ? para(run(s.note, { size: 7.5, color: P.muted }), { after: 0, line: 240 }) : '',
        ].join(''), vAlign: 'top' }))],
        after: 240,
      });
    };
    const takeawayBox = (status, items, heading) => {
      const list = (items || []).filter(Boolean).slice(0, 3);
      if (!list.length) return '';
      const id = D.newList(false);
      return [
        para([run((heading || 'What this means for you') + '  ', { caps: true, bold: true, size: 7.5, spacing: 14, color: P.primary }), pillRun(status)], { after: 100 }),
        ...list.map((t) => para(run(clip(t, 240), { size: 9.5 }), { numId: id, style: 'ListParagraph', after: 80, line: 264 })),
      ].join('');
    };
    const sidebar = (content) => ({ c: content, fill: P.lighter, vAlign: 'top', margin: 240 });
    const twoCol = (left, right, ratio = [1.7, 1]) => D.table({ columns: [{ w: ratio[0] }, { w: ratio[1] }], banded: false, borders: 'none', cellMargin: { top: 0, bottom: 0, left: 0, right: 0 }, rows: [[{ c: left || para(''), vAlign: 'top' }, typeof right === 'object' && right.c ? right : { c: right || para(''), vAlign: 'top' }]], allowSplit: true, after: 200 });
    const detailTable = (dt) => {
      if (!dt || !dt.rows?.length) return '';
      const rows = dt.rows.map((r) => r.map((c) => (c && c.pill ? { c: para(D.pill(c.pill[0], c.pill[1]), { after: 0 }) } : c)));
      return para(run(dt.title, { caps: true, bold: true, size: 7.5, spacing: 14, color: P.primary }), { keepNext: true, before: 120, after: 60 })
        + D.table({ columns: dt.columns.map((c) => ({ w: c.w, align: c.align })), header: dt.columns.map((c) => ({ c: c.label, align: c.align })), headerStyle: 'light', borders: 'rule', banded: false, rows, size: 9, cellMargin: { top: 80, bottom: 80, left: 60, right: 100 } });
    };
    const chartXml = (spec, w, h) => {
      if (!spec) return '';
      const colors = spec.toneKeys ? spec.toneKeys.map((k, i) => RB().toneColor(k, D) || D.series[i]) : undefined;
      return para(D.chart({ ...spec, colors, width: w, height: h || 3000, legendPos: spec.type === 'doughnut' ? 'r' : 'b' }), { after: 120, keepLines: true });
    };
    const opener = (num, name, standfirst, status) => [
      para([run(String(num).padStart(2, '0'), { head: true, size: 44, color: P.accent }), run('   '), H(name, 28)], { pageBreakBefore: true, after: 80, line: 240, keepNext: true }),
      standfirst ? para(run(clip(standfirst, 330), { size: 12.5, color: P.muted }), { after: 180, line: 300, keepNext: true }) : '',
      rule(P.primary, 8),
    ].join('');

    // ----- chapters (built first so the scorecard can use them) -----
    const chapters = [];
    const decisionsAuto = [];
    sections.forEach((s, idx) => {
      const comps = (s.components || []).slice().sort((a, b) => (a.display_order ?? 0) - (b.display_order ?? 0)).filter((c) => c.output?.data || c.presentation_manifest);
      const digestable = comps.filter((c) => DIGEST[c.component_key] && c.output?.data);
      const summary = RB().proseText(s.summary_json);
      let body = '';
      let glance = null;
      let status = 'info';
      // Several tools measuring the same thing (survey tools): one chapter led by the first, one figure per tool.
      const sameKind = digestable.length > 1 && new Set(digestable.map((c) => DIGEST[c.component_key])).size === 1;
      const main = sameKind ? [digestable[0]] : digestable;
      if (digestable.length && digestable.length >= comps.length - (comps.length > 2 ? 1 : 0) && main.length <= 2) {
        // One (or two) main components: the full chapter layout.
        const parts = [];
        for (const c of main) {
          const g = DIGEST[c.component_key](c.output.data);
          if (sameKind) {
            const all = digestable.map((x) => ({ x, g: DIGEST[x.component_key](x.output.data) }));
            g.stats = all.slice(0, 4).map(({ x, g: y }) => ({ value: y.glance.value, label: x.component_name || x.component_key, note: (y.stats[0] && y.stats[0].note) || '' }));
            g.quotes = ((arr, key) => arr.filter((x, i) => arr.findIndex((y) => key(y) === key(x)) === i))(all.flatMap(({ g: y }) => y.quotes || []), (q) => q.text).slice(0, 3);
            g.takeaways = [...new Set(all.flatMap(({ g: y }) => y.takeaways || []))].slice(0, 2);
            all.slice(1).forEach(({ g: y }) => { g.status = worst(g.status, y.status); });
          }
          status = worst(status, g.status);
          glance = glance || { ...g.glance, status: g.status };
          if (main.length > 1) parts.push(para(H(c.component_name || '', 15), { before: 200, after: 100, keepNext: true }));
          parts.push(statBand(g.stats));
          let feature = '';
          const half = Math.round(W * 0.6);
          if (g.cards) {
            const rows = [];
            for (let i = 0; i < g.cards.length; i += 2) rows.push(g.cards.slice(i, i + 2).concat(g.cards.length % 2 && i + 2 > g.cards.length ? [null] : []).map((cd) => (cd ? { c: [para(pillRun(cd.status, cd.label), { after: 60 }), para(H(cd.title, 12.5), { after: 60, line: 252 }), para(run(clip(cd.text, 150), { size: 8.5, color: P.muted }), { after: 60, line: 252 }), para(run(cd.meta, { size: 7.5, bold: true, color: P.muted, caps: true }), { after: 0 })].join(''), fill: P.lighter, vAlign: 'top', borderLeft: { color: (STATUS[cd.status] || {}).color || P.primary, sz: 24 } } : { c: '', fill: 'FFFFFF' })));
            feature = D.table({ columns: [{ w: 1 }, { w: 1 }], rows, banded: false, borders: 'gap', gap: 80, cellMargin: { top: 180, bottom: 180, left: 200, right: 160 } });
            parts.push(feature, takeawayBox(g.status, g.takeaways));
          } else if (g.timeline) {
            const cols = g.timeline;
            feature = D.table({
              columns: cols.map(() => ({ w: 1 })), banded: false, borders: 'gap', gap: 40, cellMargin: { top: 120, bottom: 120, left: 120, right: 100 },
              header: cols.map((c) => ({ c: c.label })), headerFill: P.primary, rows: [cols.map((c) => ({ vAlign: 'top', fill: P.lighter, c: c.items.map((it) => para(run(clip(it.title, 70), { bold: true, size: 8.5 }), { after: 10, line: 240 }) + (it.cost ? para(run(it.cost, { size: 7.5, color: P.muted }), { after: 10, line: 240 }) : '') + (it.status && /proposed|new/i.test(it.status) ? para(run('● Awaiting approval', { size: 7, bold: true, color: WATCH }), { after: 0, line: 240 }) : '') + para('', { after: 0, line: 120 })).join('') + (c.more ? para(run('+ ' + c.more + ' more', { size: 7.5, italic: true, color: P.muted }), { after: 0 }) : '') }))],
              size: 8.5,
            });
            parts.push(feature, takeawayBox(g.status, g.takeaways));
          } else if (g.twoLists) {
            const list = (l, color) => [para(run(l.title, { caps: true, bold: true, size: 7.5, spacing: 14, color }), { after: 80 }), ...l.items.map((t) => para([run(color === GOOD ? '✓  ' : '!  ', { bold: true, color }), run(clip(t, 110), { size: 9 })], { after: 60, line: 252, indent: { left: 240, hanging: 240 } }))].join('');
            parts.push(D.table({ columns: [{ w: 1 }, { w: 1 }], banded: false, borders: 'none', cellMargin: { top: 0, bottom: 0, left: 0, right: 240 }, rows: [[{ c: list(g.twoLists.left, GOOD), vAlign: 'top' }, { c: list(g.twoLists.right, ACT), vAlign: 'top' }]] }), takeawayBox(g.status, g.takeaways));
          } else if (g.quotes) {
            const q = g.quotes.map((x) => para(run('“' + clip(x.text, 200) + '”', { head: true, italic: true, size: 14, color: P.primary }), { after: 40, line: 300, border: { left: { sz: 24, color: P.accent, space: 10 } }, indent: { left: 200 } }) + para(run(x.who, { size: 7.5, caps: true, bold: true, color: P.muted }), { indent: { left: 200 }, after: 220 })).join('');
            parts.push(twoCol(q, sidebar(takeawayBox(g.status, g.takeaways.length ? g.takeaways : ['Keep the feedback coming; every response is read.']))));
          } else if (g.progress) {
            const B = RB().makeBlocks(D, { rowLimit: 6, tableSize: 8.5, currency: { code: 'USD', ratio: 100 } });
            parts.push(twoCol(B.progress(g.progress.map((p) => ({ ...p, text: p.text || `${n0(p.value)} of ${n0(p.max)} used` })), half), sidebar(takeawayBox(g.status, g.takeaways))));
          } else if (g.chart) {
            parts.push(twoCol(chartXml(g.chart, half, g.chart.type === 'doughnut' ? 2700 : 3000), sidebar(takeawayBox(g.status, g.takeaways))));
          } else {
            parts.push(takeawayBox(g.status, g.takeaways));
          }
          parts.push(detailTable(g.detail));
          if (c.component_key === 'Roadmap') (g.timeline || []).forEach((col) => col.items.filter((it) => /proposed/i.test(it.status)).forEach((it) => decisionsAuto.push({ text: `Approve “${it.title}”`, detail: [col.label, it.cost].filter(Boolean).join(' · '), rank: 1, kind: 'roadmap' })));
          if (c.component_key === 'Contracts') (c.output.data.services || []).concat(c.output.data.third_party_contracts || []).filter((x) => x.is_expiring_soon && x.billing?.is_auto_renew === false).forEach((x) => decisionsAuto.push({ text: `Decide on renewing “${x.title}”`, detail: x.end_at ? 'Ends ' + RB().fmtDate(x.end_at) : '', rank: 2, kind: 'contract' }));
          if (/^MicrosoftSecureScore/.test(c.component_key) && c.output.data.mfa_status?.users_without_mfa > 0) decisionsAuto.push({ text: `Agree to turn on multi-factor sign-in for ${plural(c.output.data.mfa_status.users_without_mfa, 'person', 'people')}`, detail: 'The quickest way to raise the Microsoft Secure Score and protect accounts', rank: 2, kind: 'fix' });
          if (c.component_key === 'Assets' && c.output.data.hardware_report_summary?.replacement_due) decisionsAuto.push({ text: `Agree a replacement plan for ${plural(c.output.data.hardware_report_summary.replacement_due, 'device')}`, detail: 'Spread over the coming quarters to even out the cost', rank: 3, kind: 'assets' });
        }
        body = parts.join('');
      } else {
        // Many tools in one section (security, documentation): a checklist, one line per tool.
        const lines = comps.map((c) => ({ c, area: SECURITY_AREAS[c.component_key] || c.component_name, ...headlineOf(c) }));
        const rank = { act: 0, watch: 1, info: 2, good: 3 };
        lines.sort((a, b) => rank[a.status] - rank[b.status]);
        status = worst(...lines.map((l) => l.status));
        const good = lines.filter((l) => l.status === 'good').length;
        const attention = lines.filter((l) => l.status === 'act' || l.status === 'watch');
        glance = { value: `${good}/${lines.length}`, text: `${s.name} checks in good shape${attention.length ? `; ${n0(attention.length)} to improve` : ''}.`, status };
        const shown = lines.slice(0, 11);
        body = statBand([{ value: `${good} of ${lines.length}`, label: 'Areas in good shape' }, { value: n0(attention.length), label: 'Areas to improve' }, { value: n0(lines.filter((l) => l.status === 'act').length), label: 'Need action now' }])
          + D.table({
            columns: [{ w: 2 }, { w: 3.4 }, { w: 0.9 }], header: [{ c: 'Area' }, { c: 'What we found' }, { c: 'Status' }], headerStyle: 'light', borders: 'rule', banded: false, size: 9, cellMargin: { top: 90, bottom: 90, left: 60, right: 100 },
            rows: shown.map((l) => [{ c: para(run(l.area, { bold: true, size: 9 }), { after: 0, line: 240 }) + para(run(l.c.component_name || '', { size: 7.5, color: P.muted }), { after: 0, line: 240 }) }, { c: para(run(clip(l.text, 170), { size: 9 }), { after: 0, line: 252 }) + (l.note ? para(run(l.note, { size: 7.5, color: P.muted }), { after: 0 }) : '') }, { c: para(pillRun(l.status), { after: 0 }) }]),
          })
          + (lines.length > shown.length ? para(run(`${lines.length - shown.length} more areas are in good shape; see the appendix for the detail.`, { size: 8, color: P.muted, italic: true }), { after: 160 }) : '')
          + takeawayBox(status, attention.length ? attention.slice(0, 3).map((l) => `${l.area}: ${clip(l.text, 140)}.`) : ['Every area we monitor is in good shape.'], 'Where to focus');
        attention.filter((l) => l.status === 'act').slice(0, 2).forEach((l) => decisionsAuto.push({ text: `Improve ${l.area.charAt(0).toLowerCase() + l.area.slice(1)}`.replace(/^Improve microsoft/, 'Improve Microsoft'), detail: clip(l.text, 90), rank: 2, kind: 'fix' }));
      }
      const standfirst = summary || (glance ? (glance.value && !/^\d+\/\d+$/.test(glance.value) && /^of |^items |^compliance |^Spent|^Planned|^Microsoft|^online|^\w+ from/.test(glance.text) ? glance.value + ' ' + glance.text : glance.text) : '');
      chapters.push({ name: s.name, num: idx + 1, xml: opener(idx + 1, s.name, standfirst, status) + body, glance, status });
    });

    // ----- cover: full-bleed colour, title low in the panel -----
    const bandH = Math.round(D.page.h * 0.6);
    const onP = P.onPrimary;
    const cover = [
      para([D.panel({ x: 0, y: 0, w: D.page.w, h: bandH, color: P.primary }), D.panel({ x: 0, y: bandH, w: D.page.w, h: 140, color: P.accent })], { after: 0, line: 240 }),
      para(run((options.kicker || 'Business review').toUpperCase(), { bold: true, size: 9, spacing: 40, color: onP === 'FFFFFF' ? D.tint(P.accent, 0.25) : P.primary }), { before: Math.max(1200, bandH - 1250 - 4300), after: 240 }),
      para(run(title, { head: true, size: 40, color: onP }), { after: 200, line: 228 }),
      para(run(client, { size: 17, color: onP }), { after: 120 }),
      para(run(dateText, { size: 11, color: onP === 'FFFFFF' ? 'D8DEE6' : P.muted }), { after: 0 }),
      para('', { before: 1700, after: 0 }),
      brand.logo ? para(D.image(brand.logo, 2600, 900), { after: 300 }) : (company ? para(H(company, 15), { after: 300 }) : ''),
      D.table({
        columns: [{ w: 1 }, { w: 1 }, { w: 1 }], banded: false, borders: 'none', cellMargin: { top: 30, bottom: 30, left: 0, right: 200 },
        rows: [['Prepared for', 'Prepared by', meeting.when ? 'Meeting' : 'Date'].map((k) => ({ c: para(run(k, { caps: true, bold: true, size: 7, spacing: 14, color: P.muted }), { after: 0 }) })),
          [client, brand.preparedBy || company, meeting.when || dateText].map((v) => ({ c: para(run(v || '—', { bold: true, size: 10.5 }), { after: 0 }) }))],
        noTrailing: true,
      }),
    ];
    D.add(cover.join(''));

    // ----- agenda and recap -----
    // The meeting pages are part of the template: when ScalePad CS has nothing, a standard agenda and
    // placeholders are written for the operator to edit in Word.
    const fill = (t) => run(t, { italic: true, color: P.muted, size: 9.5 });
    let agenda = String(meeting.agenda || '').split(/\r?\n/).map((x) => x.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').trim()).filter(Boolean);
    if (!agenda.length) agenda = ['Welcome and introductions', 'Since we last met', 'The quarter in brief', 'Roadmap and budget', 'Decisions we need from you', 'Next steps'];
    const recap = String(meeting.recap || '').trim();
    const actions = meeting.actions || [];
    if (options.meetingPages !== false) {
      const pg = [];
      pg.push(para(run(meeting.when ? 'Our meeting  ·  ' + meeting.when : 'Our meeting', { caps: true, bold: true, size: 8, spacing: 24, color: P.accent }), { pageBreakBefore: true, after: 60, keepNext: true }));
      pg.push(para(H('Today’s agenda', 30), { after: 120 }));
      if (meeting.attendees) pg.push(para(run(meeting.attendees, { size: 9, color: P.muted }), { after: 200 }));
      pg.push(rule(P.primary, 8));
      if (agenda.length) {
        pg.push(D.table({ columns: [{ w: 0.5 }, { w: 6 }], banded: false, borders: 'rule', cellMargin: { top: 110, bottom: 110, left: 0, right: 120 },
          rows: agenda.slice(0, 9).map((a, i) => [{ c: para(run(String(i + 1).padStart(2, '0'), { head: true, size: 16, color: P.accent }), { after: 0 }), vAlign: 'top' }, { c: para(run(clip(a, 160), { size: 12 }), { after: 0, line: 276 }), vAlign: 'center' }]) }));
      }
      {
        const left = [para(run('Since we last met', { caps: true, bold: true, size: 8, spacing: 24, color: P.accent }), { after: 60 }),
          meeting.previousTitle ? para(H(meeting.previousTitle, 14), { after: 40 }) : '',
          meeting.previousWhen ? para(run(meeting.previousWhen, { size: 8.5, color: P.muted }), { after: 120 }) : '',
          ...(recap ? recap.split(/\n{1,}/).filter(Boolean).slice(0, 4).map((t) => para(run(clip(t, 360), { size: 9.5 }), { after: 100, line: 276 })) : [para(fill('Add a short recap of what was discussed and agreed at the last meeting.'), { after: 100, line: 276 })])].join('');
        const right = actions.length ? [para(run('Actions from last time', { caps: true, bold: true, size: 7.5, spacing: 14, color: P.primary }), { after: 100 }),
          ...actions.slice(0, 7).map((a) => para([run(a.done ? '✓  ' : '○  ', { bold: true, color: a.done ? GOOD : WATCH }), run(clip(a.title, 90), { size: 9, bold: !a.done }), a.who || a.due ? run('\n' + [a.who, a.due].filter(Boolean).join(' · '), { size: 7.5, color: P.muted }) : ''], { after: 90, line: 252, indent: { left: 260, hanging: 260 } }))].join('') : [para(run('Actions from last time', { caps: true, bold: true, size: 7.5, spacing: 14, color: P.primary }), { after: 100 }), para([run('○  ', { bold: true, color: WATCH }), fill('Add the follow-ups agreed last time')], { after: 90, line: 252, indent: { left: 260, hanging: 260 } })].join('');
        pg.push(para('', { before: 200, after: 0 }));
        pg.push(right ? twoCol(left, sidebar(right), [1.5, 1]) : left);
      }
      D.add(pg.join(''));
    }

    // ----- at a glance and decisions -----
    if (options.execSummary !== false && chapters.length) {
      const g = [];
      g.push(para(run('At a glance', { caps: true, bold: true, size: 8, spacing: 24, color: P.accent }), { pageBreakBefore: true, after: 60, keepNext: true }));
      g.push(para(H(options.glanceTitle || 'The quarter in brief', 30), { after: 120 }));
      g.push(para(run(clip(options.intro || `A short view of where ${client || 'things'} stand${options.kicker ? '' : ''}, what is going well, and where we recommend acting next.`, 260), { size: 12.5, color: P.muted }), { after: 180, line: 300 }));
      g.push(rule(P.primary, 8));
      const cards = chapters.filter((c) => c.glance).slice(0, 8);
      const rows = [];
      for (let i = 0; i < cards.length; i += 2) {
        const pair = cards.slice(i, i + 2);
        while (pair.length < 2) pair.push(null);
        rows.push(pair.map((c) => (c ? { vAlign: 'top', fill: P.lighter, borderLeft: { color: (STATUS[c.glance.status] || {}).color || P.primary, sz: 24 }, c: [
          para([run(c.name + '  ', { caps: true, bold: true, size: 7.5, spacing: 14, color: P.primary }), pillRun(c.glance.status)], { after: 60 }),
          para(H(c.glance.value || '—', 22, { bold: false }), { after: 20, line: 240 }),
          para(run(clip(c.glance.text, 130), { size: 8.5, color: P.muted }), { after: 0, line: 252 }),
        ].join('') } : { c: '', fill: 'FFFFFF' })));
      }
      if (rows.length) g.push(D.table({ columns: [{ w: 1 }, { w: 1 }], rows, banded: false, borders: 'gap', gap: 80, cellMargin: { top: 150, bottom: 150, left: 200, right: 160 } }));
      const decisions = options.decisions && options.decisions.length ? options.decisions.slice(0, 5).map((t) => { const m = /^(.*?)\s*\(([^()]*)\)\s*$/.exec(t); return m ? { text: m[1], detail: m[2] } : { text: t }; }) : pickDecisions(decisionsAuto);
      if (decisions.length) {
        g.push(para(H('Decisions we need from you', 16), { before: 200, after: 120, keepNext: true }));
        g.push(D.table({ columns: [{ w: 0.45 }, { w: 6 }], banded: false, borders: 'rule', cellMargin: { top: 90, bottom: 90, left: 0, right: 100 },
          rows: decisions.map((d, i) => [{ c: para(run(String(i + 1), { head: true, size: 15, color: P.accent }), { after: 0 }), vAlign: 'top' }, { c: para(run(d.text, { bold: true, size: 10.5 }), { after: d.detail ? 0 : 0, line: 252 }) + (d.detail ? para(run(d.detail, { size: 8.5, color: P.muted }), { after: 0 }) : '') }]) }));
      }
      D.add(g.join(''));
    }

    D.add(...chapters.map((c) => c.xml));

    // ----- next steps -----
    const steps = (options.nextSteps || []).map((l) => String(l).split('|').map((x) => x.trim())).filter((x) => x[0]);
    const ns = [];
    ns.push(para(run('What happens next', { caps: true, bold: true, size: 8, spacing: 24, color: P.accent }), { pageBreakBefore: true, after: 60, keepNext: true }));
    ns.push(para(H('Next steps', 30), { after: 200 }), rule(P.primary, 8));
    {
      const rowsNs = steps.length ? steps.slice(0, 10).map((s) => [{ c: s[0], bold: true }, s[1] || '—', s[2] || '—']) : [1, 2, 3].map(() => [{ c: para(fill('Add an action'), { after: 0 }) }, { c: para(fill('Owner'), { after: 0 }) }, { c: para(fill('Date'), { after: 0 }) }]);
      ns.push(D.table({ columns: [{ w: 3.6 }, { w: 1.4 }, { w: 1.1 }], header: [{ c: 'Action' }, { c: 'Owner' }, { c: 'By' }], headerStyle: 'light', borders: 'rule', banded: false, size: 10, cellMargin: { top: 110, bottom: 110, left: 60, right: 100 },
        rows: rowsNs }));
    }
    ns.push(para([run('Our next meeting  ', { caps: true, bold: true, size: 7.5, spacing: 14, color: P.primary }), meeting.next ? run(meeting.next, { bold: true, size: 11 }) : fill('Date and time to be confirmed')], { before: 160, after: 240 }));
    ns.push(para(run(brand.closing || `Thank you for your time. Questions about anything in this report? ${company || 'We'} ${company ? 'is' : 'are'} here to help.`, { size: 11, color: P.text }), { before: 200, after: 120, line: 300 }));
    if (brand.preparedBy || company) ns.push(para(run([brand.preparedBy, company].filter((x, i, a) => x && a.indexOf(x) === i).join(' · '), { bold: true, size: 10, color: P.primary }), { after: 0 }));
    D.add(ns.join(''));

    // ----- appendix: the full detail, for the technical reader -----
    if (options.appendix) {
      const B = RB().makeBlocks(D, { rowLimit: 15, tableSize: 8, currency: { code: 'USD', ratio: 100 }, warnings: [], highlight() {} });
      const ctx = { currency: { code: 'USD', ratio: 100 }, warnings: [], fullTables: false, rowLimit: 15, tableSize: 8, highlights: [], highlight() {} };
      const ap = [para(run('Appendix', { caps: true, bold: true, size: 8, spacing: 24, color: P.accent }), { pageBreakBefore: true, after: 60, keepNext: true }), para(H('The detail', 30), { after: 120 }), para(run('The figures behind each chapter, for anyone who wants to look closer.', { size: 12, color: P.muted }), { after: 200 }), rule(P.primary, 8)];
      for (const s of sections) {
        ap.push(para(H(s.name, 18), { before: 360, after: 120, keepNext: true, border: { bottom: { sz: 4, color: P.rule, space: 3 } } }));
        for (const c of s.components || []) {
          const parts = RB().renderComponent(D, B, ctx, c).filter(Boolean);
          if (!parts.length) continue;
          if ((s.components || []).length > 1) ap.push(para(run(c.component_name || '', { bold: true, size: 11, color: P.primary }), { before: 200, after: 80, keepNext: true }));
          ap.push(...parts);
        }
      }
      D.add(ap.join(''));
    }

    const bytes = D.toBytes({
      title: `${title}${client ? ' – ' + client : ''}`, subject: 'Business review', author: company,
      header: { logo: brand.logo || null, company, right: brand.headerText || [client, title].filter(Boolean).join('  ·  ') },
      footer: { left: brand.footerText || [company, dateText].filter(Boolean).join('  ·  '), note: brand.confidentiality || '', cover: '' },
    });
    return { bytes, warnings: [], sections: chapters.length, decisions: decisionsAuto };
  }

  // Suggested decisions, for the panel to pre-fill (one per line).
  function suggestDecisions(deliverable) {
    try {
      const out = build({ deliverable, brand: {}, options: { execSummary: false } });
      return pickDecisions(out.decisions).map((d) => d.text + (d.detail ? ' (' + d.detail + ')' : ''));
    } catch (_) { return []; }
  }

  root.ReportEditorial = { build, suggestDecisions, headlineOf };
})(typeof self !== 'undefined' ? self : globalThis);
