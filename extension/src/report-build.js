// Executive Report Studio: turns a ScalePad CS deliverable into a branded Word report.
// Input is the deliverable exactly as GET /cs/v1/deliverables/{id} returns it. Each component carries a
// snapshot of its data (output.data); a few also carry ScalePad's own layout (presentation_manifest),
// which is drawn as is. The core components have their own layouts; anything else gets a general one
// that turns figures into tiles, distributions into charts and lists into tables.
(function (root) {
  'use strict';

  const TONES = { success: '2E7D5B', positive: '2E7D5B', warning: 'C27C0E', caution: 'C27C0E', danger: 'B42318', critical: 'B42318', negative: 'B42318', info: null, neutral: '8A929C' };
  const UPPER = { mfa: 'MFA', sla: 'SLA', ai: 'AI', eol: 'EOL', saas: 'SaaS', csat: 'CSAT', nps: 'NPS', ces: 'CES', edr: 'EDR', os: 'OS', ram: 'RAM', cpu: 'CPU', ssl: 'SSL', dns: 'DNS', id: 'ID', it: 'IT', vm: 'VM', rmm: 'RMM', siem: 'SIEM', itdr: 'ITDR', m365: 'M365', sat: 'SAT', mdr: 'MDR', av: 'AV', url: 'URL', kpi: 'KPI', kpis: 'KPIs', pct: '%', usd: 'USD' };
  const SKIP_KEY = /^(display|display_options|displayOptions|display_columns|.*_settings|settings|excluded_.*|exclusion_rules|source_filters|sort|schema_version|configuration_index|id|.*_id|.*Id|.*_ids|drawer_contact_id|primary_metric_key|comparison_baselines|source_completeness|.*_json|board_filter|vendor|subunit_ratio|decimal_separator|thousand_separator|client_currency|currency|state|is_test|report_type|.*_key|links|actionable|action_aria_label|icon|availability)$/;
  const NAME_KEYS = ['name', 'title', 'label', 'device_name', 'display_name', 'product', 'category', 'type', 'priority', 'status', 'month', 'bucket'];
  const CAT_KEYS = ['month', 'bucket', 'label', 'date', 'start_date', 'period_start', 'week', 'period', 'name', 'status', 'category', 'priority'];

  // ---------- formatting ----------
  function humanize(key) {
    const s = String(key || '')
      .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
      .replace(/[_\-]+/g, ' ')
      .trim()
      .toLowerCase();
    const words = s.split(/\s+/).map((w) => UPPER[w] || w);
    if (!words.length) return '';
    const out = words.join(' ').replace(/ %/g, ' %');
    return out.charAt(0).toUpperCase() + out.slice(1);
  }
  function enumText(v) {
    const s = String(v);
    if (/^[A-Z][a-z]+([A-Z][a-z0-9]+)+$/.test(s)) return humanize(s); // OnTrack -> On track
    if (/^[A-Z0-9]+(_[A-Z0-9]+)+$/.test(s)) return humanize(s.toLowerCase());
    if (/^[a-z]+(-[a-z]+)+$/.test(s)) return humanize(s);
    if (/^[a-z]+(_[a-z]+)+$/.test(s)) return humanize(s);
    return s;
  }
  const ISO = /^\d{4}-\d{2}-\d{2}(T[\d:.]+Z?)?/;
  function fmtDate(v, long) {
    if (!v) return '';
    const d = new Date(String(v).length === 10 ? v + 'T12:00:00Z' : v);
    if (isNaN(d)) return String(v);
    return d.toLocaleDateString('en-US', { month: long ? 'long' : 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
  }
  function fmtNum(v, digits = 1) {
    if (typeof v !== 'number' || !isFinite(v)) return String(v ?? '');
    return v.toLocaleString('en-US', { maximumFractionDigits: Math.abs(v) >= 100 ? 0 : digits });
  }
  function fmtMoney(subunits, cur) {
    const ratio = cur?.ratio || 100;
    const code = cur?.code || 'USD';
    const v = (Number(subunits) || 0) / ratio;
    try {
      return v.toLocaleString('en-US', { style: 'currency', currency: code, maximumFractionDigits: Math.abs(v) >= 1000 || Number.isInteger(v) ? 0 : 2, minimumFractionDigits: 0 });
    } catch (_) {
      return code + ' ' + fmtNum(v, 2);
    }
  }
  function currencyOf(obj, fallback) {
    if (!obj || typeof obj !== 'object') return fallback;
    if (obj.client_currency?.currency_code) return { code: obj.client_currency.currency_code, ratio: obj.client_currency.subunit_ratio || 100 };
    if (obj.currency?.code_alpha) return { code: obj.currency.code_alpha, ratio: obj.currency.subunit_ratio || 100 };
    if (typeof obj.currency_code === 'string') return { code: obj.currency_code, ratio: fallback?.ratio || 100 };
    if (typeof obj.replacement_estimate_currency_code === 'string') return { code: obj.replacement_estimate_currency_code, ratio: 100 };
    return fallback;
  }
  function fmtValue(key, v, ctx, row) {
    const k = String(key || '').toLowerCase();
    if (v == null || v === '') return '—';
    if (typeof v === 'boolean') return v ? 'Yes' : 'No';
    if (typeof v === 'number') {
      if (/subunits|_cost$|^cost$|amount/.test(k)) return fmtMoney(v, currencyOf(row, ctx.currency));
      if (/change_pct|percent_change|trend$/.test(k)) return (v > 0 ? '+' : '') + fmtNum(v) + '%';
      if (/percent|percentage|_pct$|rate$|coverage$|compliance/.test(k)) return fmtNum(v) + '%';
      if (/bytes/.test(k)) return v >= 1e12 ? fmtNum(v / 1e12) + ' TB' : fmtNum(v / 1e9, 0) + ' GB';
      if (/years?$/.test(k)) return fmtNum(v) + ' yrs';
      return fmtNum(v);
    }
    if (typeof v === 'string') {
      if (ISO.test(v)) return fmtDate(v);
      if (/^\{\s*"type"\s*:\s*"doc"/.test(v)) return proseText(v);
      return enumText(v);
    }
    if (Array.isArray(v)) return v.map((x) => (typeof x === 'object' ? labelOf(x) : enumText(x))).filter(Boolean).join(', ') || '—';
    if (typeof v === 'object') return labelOf(v) || '—';
    return String(v);
  }
  function labelOf(o) {
    if (!o || typeof o !== 'object') return o == null ? '' : String(o);
    if (o.name && typeof o.name === 'object') return o.name.full || [o.name.first, o.name.last].filter(Boolean).join(' ');
    for (const k of ['full', 'name', 'title', 'label', 'text', 'display_label', 'email']) if (typeof o[k] === 'string' && o[k]) return o[k];
    if (o.first_name || o.last_name) return [o.first_name, o.last_name].filter(Boolean).join(' ');
    if (o.year && o.quarter) return 'Q' + o.quarter + ' ' + o.year;
    return '';
  }
  function toneColor(text, D) {
    const s = String(text || '').toLowerCase().replace(/[\s_-]+/g, '');
    if (!s) return null;
    if (/(complete|completed|ontrack|incompliance|healthy|satisfactory|good|withinlifecycle|withinwarranty|supported|approved|protected|active|resolved|closed|low|positive|promoter|success|enabled|yes|pass|compliant|implemented|responding)/.test(s) && !/not|un|non/.test(s.replace(/^unknown$/, ''))) return D.palette.success;
    if (/(atrisk|approaching|expiringsoon|unsupportedsoon|medium|warning|neutral|passive|nearthreshold|pending|inprogress|review|partially|moderate)/.test(s)) return TONES.warning;
    if (/(offtrack|overdue|outof|expired|replacementdue|unsupported|critical|high|severe|negative|detractor|danger|failed|declined|notcompliant|unresponsive|noresults|missing|disabled|risky|unapproved|notimplemented)/.test(s)) return TONES.danger;
    return null;
  }
  const isStatusKey = (k) => /(^|_)(status|severity|rating|state|risk_level|lifecycle_status|warranty_status|approval|priority|tone|health|label)$/.test(String(k)) || /status$/.test(String(k));

  // ---------- ProseMirror ----------
  function parseDoc(json) {
    if (!json) return null;
    if (typeof json === 'object') return json;
    try { return JSON.parse(json); } catch (_) { return null; }
  }
  function proseText(json) {
    const doc = parseDoc(json);
    if (!doc) return typeof json === 'string' && !json.trim().startsWith('{') ? json : '';
    const out = [];
    const walk = (n) => {
      if (!n) return;
      if (n.type === 'text') out.push(n.text || '');
      else if (n.type === 'hardBreak') out.push(' ');
      (n.content || []).forEach(walk);
      if (/paragraph|heading|listItem/.test(n.type)) out.push(' ');
    };
    walk(doc);
    return out.join('').replace(/\s+/g, ' ').trim();
  }
  function prose(D, json, opts = {}) {
    const doc = parseDoc(json);
    if (!doc) return typeof json === 'string' && json.trim() && !json.trim().startsWith('{') ? [D.para(json, { style: opts.style })] : [];
    const out = [];
    const inline = (nodes, base = {}) => (nodes || []).map((n) => {
      if (n.type === 'hardBreak') return '<w:r><w:br/></w:r>';
      if (n.type !== 'text') return inline(n.content, base);
      const o = { ...base };
      let href = null;
      for (const m of n.marks || []) {
        if (m.type === 'bold' || m.type === 'strong') o.bold = true;
        else if (m.type === 'italic' || m.type === 'em') o.italic = true;
        else if (m.type === 'underline') o.underline = true;
        else if (m.type === 'strike') o.strike = true;
        else if (m.type === 'link') href = m.attrs?.href;
        else if (m.type === 'textStyle' && m.attrs?.color && /^#?[0-9a-f]{6}$/i.test(m.attrs.color)) o.color = m.attrs.color.replace('#', '');
      }
      return href ? D.link(href, n.text, o) : D.run(n.text, o);
    }).join('');
    const block = (n, level, listId) => {
      if (!n) return;
      const align = n.attrs?.textAlign && n.attrs.textAlign !== 'left' ? n.attrs.textAlign : undefined;
      switch (n.type) {
        case 'doc': (n.content || []).forEach((c) => block(c, level, listId)); break;
        case 'paragraph': {
          const x = inline(n.content, opts.run);
          if (listId) out.push(D.para(x, { numId: listId, ilvl: level, after: 60, style: 'ListParagraph' }));
          else if (x) out.push(D.para(x, { style: opts.style, align: align === 'justify' ? 'both' : align }));
          break;
        }
        case 'heading': out.push(D.para(inline(n.content), { style: 'Heading3' })); break;
        case 'bulletList': case 'orderedList': {
          const lvl = listId ? level + 1 : 0;
          const id = D.newList(n.type === 'orderedList');
          (n.content || []).forEach((li) => (li.content || []).forEach((cn) => block(cn, lvl, /List$/.test(cn.type) ? listId || id : id)));
          break;
        }
        case 'listItem': (n.content || []).forEach((c) => block(c, level, listId)); break;
        case 'blockquote': (n.content || []).forEach((c) => out.push(D.para(inline(c.content, { italic: true }), { border: { left: { sz: 18, color: D.palette.accent, space: 8 } }, indent: { left: 200 } }))); break;
        case 'horizontalRule': out.push(D.para('', { border: { bottom: { sz: 6, color: D.palette.rule } } })); break;
        default: if (n.content) (n.content || []).forEach((c) => block(c, level, listId));
      }
    };
    block(doc, 0, null);
    return out;
  }

  // ---------- blocks ----------
  function makeBlocks(D, ctx) {
    const P = D.palette;
    const W = D.contentW;
    const B = {};
    B.h2 = (t) => D.para(D.run(t), { style: 'Heading2' });
    B.h3 = (t) => D.para(D.run(t), { style: 'Heading3' });
    B.muted = (t) => (t ? D.para(D.run(t), { style: 'Muted' }) : '');
    B.text = (t) => (t ? D.para(D.run(t)) : '');
    B.callout = (content, color) => D.para(typeof content === 'string' ? D.run(content, { color: P.text }) : content, {
      fill: D.tint(color || P.accent, 0.9), border: { left: { sz: 24, color: color || P.accent, space: 8 } }, indent: { left: 160, right: 160 }, before: 80, after: 200,
    });
    // Metric tiles: [{ value, label, sub, tone }]
    B.tiles = (items, perRow, width) => {
      const list = (items || []).filter((t) => t && t.value != null && t.value !== '');
      if (!list.length) return '';
      const n = perRow || (list.length <= 3 ? list.length : list.length === 4 ? 4 : list.length % 3 === 0 ? 3 : 4);
      const rows = [];
      for (let i = 0; i < list.length; i += n) {
        const slice = list.slice(i, i + n);
        while (slice.length < n) slice.push(null);
        rows.push(slice.map((t) => {
          if (!t) return { c: '', fill: 'FFFFFF' };
          const color = t.color || (t.tone ? TONES[t.tone] || toneColor(t.tone, D) : null) || P.primary;
          return {
            fill: P.lighter, vAlign: 'top', borderLeft: { color, sz: 24 },
            c: [
              D.para(D.run(String(t.value), { bold: true, size: String(t.value).length > 12 ? 14 : 19, color, head: true }), { after: 20, line: 240 }),
              D.para(D.run(t.label || '', { size: 8, color: P.muted, caps: true, spacing: 6, bold: true }), { after: t.sub ? 20 : 0, line: 240 }),
              t.sub ? D.para(D.run(t.sub, { size: 7.5, color: P.muted }), { after: 0, line: 240 }) : '',
            ].join(''),
          };
        }));
      }
      return D.table({ columns: Array.from({ length: n }, () => ({ w: 1 })), rows, banded: false, borders: 'gap', gap: 60, cellMargin: { top: 140, bottom: 140, left: 170, right: 120 }, width: width || W, after: 120 });
    };
    // Data table: columns [{ key, label, w, align, fmt(v,row), tone }], rows: objects
    B.dataTable = (columns, rows, opts = {}) => {
      const all = rows || [];
      if (!all.length) return opts.empty ? B.muted(opts.empty) : '';
      const limit = opts.limit ?? (ctx.fullTables ? 500 : ctx.rowLimit);
      const shown = all.slice(0, limit);
      const body = shown.map((r) => (r.__group ? r : columns.map((c) => {
        const raw = typeof c.get === 'function' ? c.get(r) : r[c.key];
        let text = c.fmt ? c.fmt(raw, r) : fmtValue(c.key, raw, ctx, r);
        const sub = c.sub ? c.sub(r) : '';
        const color = c.tone ? toneColor(c.tone === true ? text : c.tone(r), D) : null;
        if (c.tone && /^[a-z]/.test(text)) text = text.charAt(0).toUpperCase() + text.slice(1);
        if (sub) return { c: D.para(D.run(text, { bold: !!c.strong, size: ctx.tableSize }), { after: 0, line: 240 }) + D.para(D.run(sub, { size: 7.5, color: P.muted }), { after: 0, line: 240 }), align: c.align };
        return { c: text, align: c.align, color: color || undefined, bold: !!c.strong || !!color };
      })));
      const note = all.length > shown.length ? D.para(D.run(`Showing ${shown.length} of ${all.length}. ${opts.moreNote || 'Turn on full detail tables to include every row.'}`), { style: 'Muted', keepNext: true }) : '';
      return note + D.table({ columns: columns.map((c) => ({ w: c.w || 1, align: c.align })), header: columns.map((c) => ({ c: c.label, align: c.align })), rows: body, size: ctx.tableSize });
    };
    B.chart = (spec) => {
      const x = D.chart({ width: W, height: 3400, ...spec });
      return x ? D.para(x, { align: 'center', after: 160, keepLines: true }) : '';
    };
    // Place two blocks side by side (charts, tiles or tables built at half width).
    B.twoUp = (left, right) => {
      if (!left || !right) return (left || '') + (right || '');
      return D.table({ columns: [{ w: 1 }, { w: 1 }], rows: [[{ c: left, vAlign: 'top' }, { c: right, vAlign: 'top' }]], banded: false, borders: 'none', cellMargin: { top: 0, bottom: 0, left: 60, right: 60 } });
    };
    B.half = () => Math.round(W / 2) - 160;
    // Progress bars: [{ label, value, max, color, note }]
    B.progress = (items, width) => {
      const wTotal = width || W;
      const list = (items || []).filter((i) => i && i.max > 0);
      if (!list.length) return '';
      const barW = Math.round(wTotal * 0.55);
      const rows = list.map((i) => {
        const pct = Math.max(0, Math.min(1, (Number(i.value) || 0) / i.max));
        const filled = Math.round(barW * pct);
        const color = i.color || P.accent;
        const cells = [];
        if (filled > 60) cells.push({ c: '', fill: color });
        if (barW - filled > 60) cells.push({ c: '', fill: 'E8EBEF' });
        const widths = cells.length === 2 ? [filled, barW - filled] : [1];
        const bar = D.table({ columns: widths.map((w) => ({ w })), rows: [cells.length ? cells : [{ c: '', fill: 'E8EBEF' }]], width: barW, banded: false, borders: 'none', cellMargin: { top: 0, bottom: 0, left: 0, right: 0 }, rowHeight: 150, rowHeightRule: 'exact', noTrailing: true });
        return [
          { c: i.label, size: 9 },
          { c: bar, vAlign: 'center' },
          { c: i.text || `${fmtNum(i.value)} of ${fmtNum(i.max)} (${Math.round(pct * 100)}%)`, align: 'right', size: 8.5, color: P.muted },
        ];
      });
      return D.table({ columns: [{ w: 0.3 }, { w: 0.55 }, { w: 0.15 + 0.08 }], rows, width: wTotal, banded: false, borders: 'none', cellMargin: { top: 60, bottom: 60, left: 60, right: 60 } });
    };
    return B;
  }

  // ---------- general renderer (any component's output.data) ----------
  const isPlainObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
  const isNum = (v) => typeof v === 'number' && isFinite(v);
  const meaningful = (k, v) => !SKIP_KEY.test(k) && v != null && v !== '' && typeof v !== 'boolean' && !(Array.isArray(v) && !v.length);

  function periodText(d) {
    const p = d.reporting_period || d.reportingPeriod || d.period || d.reporting_periods?.configured_period;
    if (isPlainObj(p)) {
      const s = p.start_date || p.startDate || p.start;
      const e = p.end_date || p.endDate || p.end;
      if (p.label && !s) return 'Reporting period: ' + p.label;
      if (s && e && typeof s === 'string') return 'Reporting period: ' + fmtDate(s) + ' – ' + fmtDate(e) + (p.label ? ' (' + p.label + ')' : '');
    }
    if (typeof d.period_label === 'string') return 'Reporting period: ' + d.period_label;
    const asOf = d.as_of || d.as_of_utc || d.generated_at || d.snapshot?.snapshot_date;
    if (typeof asOf === 'string') return 'As of ' + fmtDate(asOf);
    return '';
  }

  function tableColumns(items) {
    const sample = items.slice(0, 25);
    const keys = [];
    for (const it of sample) for (const k of Object.keys(it || {})) if (!keys.includes(k)) keys.push(k);
    const cols = [];
    for (const k of keys) {
      if (SKIP_KEY.test(k) || /description_json|executive_summary$|^url$|_url$|href/.test(k)) continue;
      const vals = sample.map((it) => it?.[k]).filter((v) => v != null && v !== '' && !(Array.isArray(v) && !v.length));
      if (!vals.length) continue;
      const v = vals[0];
      if (typeof v === 'boolean' && vals.every((x) => x === vals[0]) && sample.length > 2) continue;
      let kind = typeof v;
      if (isPlainObj(v)) {
        if (labelOf(v)) kind = 'label';
        else if (Object.values(v).every(isNum)) kind = 'counts';
        else continue;
      }
      if (Array.isArray(v)) {
        if (v.every((x) => typeof x !== 'object') || v.every((x) => labelOf(x))) kind = 'list';
        else continue;
      }
      if (kind === 'string' && vals.every((x) => String(x).length > 140)) kind = 'long';
      cols.push({ key: k, kind });
    }
    // Names first, then statuses, then the rest; long text last.
    const rank = (c) => (NAME_KEYS.indexOf(c.key) >= 0 ? NAME_KEYS.indexOf(c.key) : 20) + (c.kind === 'long' ? 40 : 0) + (c.kind === 'counts' ? 30 : 0) + (/description|comment|summary/.test(c.key) ? 25 : 0);
    cols.sort((a, b) => rank(a) - rank(b));
    const picked = [];
    for (const c of cols) {
      if (picked.length >= 6) break;
      if (c.kind === 'long' && picked.length >= 4) continue;
      picked.push(c);
    }
    // A description column folds under the name instead of taking its own column.
    const first = picked[0];
    const desc = cols.find((c) => /^(description|summary|comment|secondary)$/.test(c.key) && c !== first);
    return { picked: picked.filter((c) => c !== desc), desc };
  }

  function genericTable(B, D, ctx, items, title) {
    const { picked, desc } = tableColumns(items);
    if (!picked.length) return '';
    const columns = picked.map((c, i) => {
      const numeric = c.kind === 'number';
      const col = {
        key: c.key, label: humanize(c.key), w: i === 0 ? 2.2 : c.kind === 'long' ? 2.6 : numeric ? 0.9 : 1.2, align: numeric ? 'right' : 'left',
        tone: isStatusKey(c.key) && c.kind === 'string' ? true : undefined, strong: i === 0,
      };
      if (c.kind === 'counts') col.fmt = (v) => (isPlainObj(v) ? Object.entries(v).filter(([, n]) => n).map(([k, n]) => humanize(k) + ' ' + fmtNum(n)).join(' · ') || '—' : '—');
      if (i === 0 && desc) col.sub = (r) => { const t = fmtValue(desc.key, r[desc.key], ctx, r); return t === '—' ? '' : t.length > 220 ? t.slice(0, 217) + '…' : t; };
      return col;
    });
    return (title ? B.h3(title) : '') + B.dataTable(columns, items);
  }

  function seriesFromItems(items) {
    const first = items[0] || {};
    const catKey = CAT_KEYS.find((k) => typeof first[k] === 'string' || isPlainObj(first[k]) && first[k].year);
    if (!catKey) return null;
    const numKeys = Object.keys(first).filter((k) => isNum(first[k]) && !SKIP_KEY.test(k) && !/count$/.test(k) || (isNum(first[k]) && /count$/.test(k) && Object.keys(first).filter((x) => isNum(first[x])).length === 1));
    let series = numKeys.slice(0, 5).map((k) => ({ name: humanize(k), values: items.map((it) => Number(it[k]) || 0), key: k }));
    const nested = Object.keys(first).find((k) => isPlainObj(first[k]) && Object.values(first[k]).length && Object.values(first[k]).every(isNum));
    if (!series.length && nested) {
      series = Object.keys(first[nested]).slice(0, 6).map((k) => ({ name: humanize(k), values: items.map((it) => Number(it[nested]?.[k]) || 0), key: k }));
    }
    if (!series.length) return null;
    const cats = items.map((it) => {
      const v = it[catKey];
      if (isPlainObj(v)) return labelOf(v);
      return ISO.test(v) ? new Date(v).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }) : enumText(v);
    });
    return { catKey, cats, series, nested };
  }

  function generic(D, B, ctx, data, depth = 0) {
    const out = [];
    if (!isPlainObj(data)) return out;
    if (depth === 0) {
      const pt = periodText(data);
      if (pt) out.push(B.muted(pt));
      const notice = data.notice;
      if (isPlainObj(notice) && notice.message) out.push(B.callout(notice.message, TONES[notice.tone] || undefined));
      ctx.currency = currencyOf(data, ctx.currency);
    }
    const topTiles = [];
    const flushTiles = () => { if (topTiles.length) { out.push(B.tiles(topTiles.splice(0, 8))); topTiles.length = 0; } };
    for (const [k, v] of Object.entries(data)) {
      if (!meaningful(k, v) || /^(reporting_period|reportingPeriod|period|reporting_periods|notice|as_of|as_of_utc|generated_at|period_label|heading)$/.test(k)) continue;
      if (isNum(v)) { topTiles.push({ value: fmtValue(k, v, ctx, data), label: humanize(k) }); continue; }
      if (typeof v === 'string') {
        if (/score_label|risk_level|status|label$/.test(k) && v.length < 40) topTiles.push({ value: enumText(v), label: humanize(k), tone: v });
        continue;
      }
      flushTiles();
      const title = humanize(k);
      if (isPlainObj(v)) {
        const vals = Object.values(v).filter((x) => x != null);
        // { a: { count, percentage } } -> doughnut
        if (vals.length >= 2 && vals.every((x) => isPlainObj(x) && isNum(x.count))) {
          const entries = Object.entries(v).filter(([, x]) => isPlainObj(x) && isNum(x.count));
          const total = entries.reduce((n, [, x]) => n + x.count, 0);
          if (total > 0) {
            const chart = D.chart({ type: 'doughnut', categories: entries.map(([kk]) => humanize(kk)), series: [{ name: title, values: entries.map(([, x]) => x.count) }], colors: entries.map(([kk], i) => toneColor(kk, D) || D.series[i]), width: B.half(), height: 2600 });
            const tiles = B.tiles(entries.map(([kk, x]) => ({ value: fmtNum(x.count), label: humanize(kk), sub: isNum(x.percentage) ? fmtNum(x.percentage) + '%' : '', color: toneColor(kk, D) || undefined })), 2, B.half());
            out.push(B.h3(title), B.twoUp(D.para(chart, { align: 'center', after: 0 }), tiles));
          }
          continue;
        }
        // { kpi: { value, ... } } -> tiles with change
        if (vals.length >= 1 && vals.every((x) => isPlainObj(x) && isNum(x.value))) {
          out.push(B.h3(title), B.tiles(Object.entries(v).map(([kk, x]) => {
            const ch = isNum(x.percent_change) ? x.percent_change : isNum(x.change_pct) ? x.change_pct : null;
            return { value: fmtValue(kk, x.value, ctx, x), label: humanize(kk), sub: ch != null ? (ch > 0 ? '+' : '') + fmtNum(ch) + '% vs prior period' : '' };
          })));
          continue;
        }
        // { labels: [...], seriesA: [...], seriesB: [...] } -> chart
        if (Array.isArray(v.labels) && v.labels.length && Object.entries(v).some(([kk, x]) => kk !== 'labels' && Array.isArray(x) && x.length && x.every((n) => n == null || isNum(n)))) {
          const series = Object.entries(v).filter(([kk, x]) => kk !== 'labels' && Array.isArray(x) && x.length && x.every((n) => n == null || isNum(n))).map(([kk, x]) => ({ name: humanize(kk), values: x.map((n) => n || 0) }));
          out.push(B.h3(title), B.chart({ type: v.labels.length > 6 ? 'line' : 'column', categories: v.labels.map(String), series, height: 3000 }));
          continue;
        }
        // all numbers -> tiles (or a chart when there are many)
        if (vals.length >= 2 && vals.every(isNum)) {
          const entries = Object.entries(v).filter(([kk]) => !SKIP_KEY.test(kk));
          if (entries.length > 8) {
            out.push(B.h3(title), B.chart({ type: 'bar', categories: entries.map(([kk]) => humanize(kk)), series: [{ name: title, values: entries.map(([, x]) => x) }], height: Math.min(5200, 600 + entries.length * 300), showValues: true, legend: false, hideValueAxis: true }));
          } else {
            out.push(B.h3(title), B.tiles(entries.map(([kk, x]) => ({ value: fmtValue(kk, x, ctx, v), label: humanize(kk), color: toneColor(kk, D) || undefined }))));
          }
          continue;
        }
        if (depth < 2) {
          const inner = generic(D, B, ctx, v, depth + 1);
          if (inner.some(Boolean)) out.push(depth === 0 ? B.h3(title) : D.para(D.run(title, { bold: true, color: D.palette.muted, size: 9.5 }), { keepNext: true, before: 120, after: 60 }), ...inner);
        }
        continue;
      }
      if (Array.isArray(v)) {
        if (v.every((x) => typeof x === 'string')) {
          const id = D.newList(false);
          out.push(B.h3(title), ...v.slice(0, 20).map((s) => D.para(D.run(enumText(s)), { numId: id, style: 'ListParagraph', after: 40 })));
          continue;
        }
        const items = v.filter(isPlainObj);
        if (!items.length) continue;
        const trendy = /trend|history|buckets|over_time|timeline/.test(k) || items.length >= 4 && ['month', 'bucket', 'date', 'period_start', 'start_date', 'week'].some((ck) => items[0][ck] != null);
        if (trendy && items.length >= 2) {
          const s = seriesFromItems(items);
          if (s) {
            out.push(B.h3(title), B.chart({ type: s.series.length > 1 && !s.nested ? 'line' : s.nested ? 'stacked' : 'column', categories: s.cats, series: s.series, height: 3000 }));
            continue;
          }
        }
        // short { label, value } lists -> chart
        const f = items[0];
        const labelKey = ['label', 'name', 'status', 'category', 'priority', 'type', 'source'].find((kk) => typeof f[kk] === 'string');
        const numKeys = Object.keys(f).filter((kk) => isNum(f[kk]) && !SKIP_KEY.test(kk));
        if (labelKey && numKeys.length === 1 && Object.keys(f).length <= 4 && items.length >= 2 && items.length <= 12) {
          out.push(B.h3(title), B.chart({ type: 'bar', categories: items.map((it) => enumText(it[labelKey])), series: [{ name: humanize(numKeys[0]), values: items.map((it) => it[numKeys[0]]) }], height: Math.min(4600, 700 + items.length * 330), showValues: true, legend: false, varyColors: false, hideValueAxis: true }));
          continue;
        }
        out.push(genericTable(B, D, ctx, items, title));
      }
    }
    flushTiles();
    return out;
  }

  // ---------- ScalePad's own layout (presentation_manifest) ----------
  function manifest(D, B, ctx, tree) {
    const out = [];
    const half = B.half();
    const badgeText = (b) => (b ? b.label || b.text || '' : '');
    const widget = (w, width) => {
      const v = w.view_data || {};
      const heading = v.heading?.title || w.title || '';
      const full = !width;
      const wd = width || D.contentW;
      const head = heading ? (full ? B.h3(heading) : D.para(D.run(heading, { bold: true, size: 10.5 }), { keepNext: true, after: 80 })) : '';
      switch (w.widget_type) {
        case 'metric': return B.tiles([{ value: v.value, label: v.label || w.title, tone: v.tone }], 1, wd);
        case 'list': {
          const rows = (v.rows || []).map((r) => ({ name: r.primary, desc: r.secondary, value: r.value, badge: badgeText(r.badge) }));
          const cols = [{ key: 'name', label: heading || 'Item', w: 3, strong: true, sub: (r) => (r.desc ? (r.desc.length > 220 ? r.desc.slice(0, 217) + '…' : r.desc) : '') }];
          if (rows.some((r) => r.value)) cols.push({ key: 'value', label: '', w: 0.8 });
          if (rows.some((r) => r.badge)) cols.push({ key: 'badge', label: 'Status', w: 1, tone: true });
          return B.dataTable(cols, rows, { empty: 'Nothing to show.' });
        }
        case 'board': {
          const rows = [];
          for (const col of v.columns || []) {
            if (!(col.cards || []).length) continue;
            rows.push({ __group: true, label: col.title + ' · ' + col.cards.length });
            for (const c of col.cards) rows.push({ title: c.title, value: c.value, status: badgeText((c.badges || [])[0]), priority: (c.badges || []).slice(1).map(badgeText).join(', '), goals: (c.links?.items || []).map((x) => x.label).join(', ') });
          }
          return head + B.dataTable([
            { key: 'title', label: 'Initiative', w: 2.6, strong: true, sub: (r) => r.goals || '' },
            { key: 'status', label: 'Status', w: 1, tone: true },
            { key: 'priority', label: 'Priority', w: 0.8 },
            { key: 'value', label: 'Investment', w: 1.4, align: 'right' },
          ], rows, { limit: ctx.fullTables ? 500 : Math.max(ctx.rowLimit, 40) });
        }
        case 'data-table': {
          const cols = (v.columns || []).map((c, i) => ({ key: c.key, label: c.label, w: i === 0 ? 2.4 : 1, align: c.align === 'end' ? 'right' : 'left', strong: i === 0, tone: /status|severity|risk/i.test(c.key) ? true : undefined }));
          const cell = (x) => (x == null ? '—' : typeof x === 'object' ? (x.badges ? x.badges.map((b) => b.text || b.label).join(', ') : x.text ?? x.label ?? '') : String(x));
          const rows = (v.rows || []).map((r) => Object.fromEntries(cols.map((c) => [c.key, cell(r.values?.[c.key])])));
          cols.forEach((c) => { c.fmt = (x) => x || '—'; });
          return head + B.dataTable(cols, rows, { empty: 'Nothing to show.' });
        }
        case 'funnel': {
          const rows = (v.rows || []).map((r) => ({ label: r.label, stages: (r.stages || []).map((s) => fmtNum(Number(s.value)) + ' ' + s.label).join('  →  '), badges: (r.badges || []).map(badgeText).join(', ') }));
          return head + B.dataTable([{ key: 'label', label: '', w: 1, strong: true }, { key: 'stages', label: 'Funnel', w: 3.4, fmt: (x) => x }, { key: 'badges', label: 'Findings', w: 1.4, fmt: (x) => x || '—' }], rows) + B.muted(v.subtitle);
        }
        case 'donut-chart': case 'distribution': {
          const segs = (v.segments || []).filter((s) => Number(s.value) > 0);
          const center = v.center_value ? `${v.center_value}${v.center_label ? ' · ' + v.center_label : ''}` : v.value ? `${v.value} ${v.label || ''}` : '';
          if (!segs.length) return head + B.muted(center || 'No data.');
          const ch = D.chart({ type: 'doughnut', categories: segs.map((s) => s.label), series: [{ name: heading || 'Share', values: segs.map((s) => Number(s.value)) }], colors: segs.map((s, i) => TONES[s.tone] || D.series[i]), width: Math.min(wd, half), height: 2500 });
          return head + D.para(ch, { align: 'center', after: 40 }) + (center ? D.para(D.run(center, { bold: true, color: D.palette.primary }), { align: 'center', after: 160 }) : '');
        }
        case 'progress':
          return head + B.progress((v.items || []).map((i) => ({ label: i.label, value: i.value, max: i.max, color: TONES[i.tone] || undefined })), wd) + B.muted(v.subtitle);
        default: return '';
      }
    };
    const walk = (node) => {
      if (!node || node.visible === false) return;
      const kids = (node.children || []).filter((c) => c.visible !== false);
      if (node.type === 'section' && node.title && kids.length && !(kids.length === 1 && kids[0].type === 'section' && !kids[0].title)) out.push(node.config?.evidencePanel ? D.para(D.run(node.title, { bold: true }), { keepNext: true }) : B.h3(node.title));
      // Lay out children by grid row: a full row of metrics becomes one tile strip; two half-width widgets share a row.
      let i = 0;
      while (i < kids.length) {
        const k = kids[i];
        if (k.type !== 'widget') { walk(k); i++; continue; }
        const row = k.config?.gridRow;
        const group = [k];
        while (i + group.length < kids.length && kids[i + group.length].type === 'widget' && row && kids[i + group.length].config?.gridRow === row) group.push(kids[i + group.length]);
        i += group.length;
        if (group.every((g) => g.widget_type === 'metric')) {
          out.push(B.tiles(group.map((g) => ({ value: g.view_data?.value, label: g.view_data?.label || g.title, tone: g.view_data?.tone }))));
        } else if (group.length === 2 && group.every((g) => (g.config?.colSpan || 12) <= 6)) {
          out.push(B.twoUp(widget(group[0], half), widget(group[1], half)));
        } else {
          for (const g of group) out.push(widget(g));
        }
      }
    };
    walk(tree);
    return out;
  }

  // ---------- dedicated layouts ----------
  const LAYOUTS = {};

  LAYOUTS.Budget = (D, B, ctx, data) => {
    const out = [];
    for (const r of data.budget_reports || []) {
      ctx.currency = currencyOf(r, ctx.currency);
      const money = (v) => fmtMoney(v, ctx.currency);
      const periods = (r.period_columns || []).map((p) => ({ key: p.key, label: p.display_label || p.key, sub: p.range_label }));
      const extra = (r.additional_columns || []).filter((c) => (c.id === 'Overdue' ? r.include_overdue_column !== false : c.id === 'NotScheduled' ? r.include_not_scheduled_column !== false : true)).map((c) => ({ key: c.display_label || c.id, label: c.display_label || c.id }));
      const cols = [...extra, ...periods];
      const types = r.budget_forecast_type_summary || [];
      const sumOf = (o, keys) => keys.reduce((n, k) => n + (Number(o?.[k]) || 0), 0);
      const periodTotal = types.reduce((n, t) => n + sumOf(t.cost_subunits_by_column_name, periods.map((p) => p.key)), 0);
      const overdue = types.reduce((n, t) => n + (Number(t.cost_subunits_by_column_name?.Overdue) || 0), 0);
      const firstFour = periods.slice(0, 4).map((p) => p.key);
      const next12 = types.reduce((n, t) => n + sumOf(t.cost_subunits_by_column_name, firstFour), 0);
      ctx.highlight('Planned budget', money(periodTotal), periods.length ? periods[0].label + ' – ' + periods[periods.length - 1].label : '');
      out.push(B.tiles([
        { value: money(periodTotal), label: 'Total planned', sub: periods.length ? periods[0].label + ' – ' + periods[periods.length - 1].label : '' },
        { value: money(next12), label: 'Next four quarters' },
        overdue ? { value: money(overdue), label: 'Overdue', tone: 'danger' } : null,
        r.third_party_agreement_cost_subunits ? { value: money(r.third_party_agreement_cost_subunits), label: 'Third-party agreements' } : null,
      ].filter(Boolean)));
      if (types.length && periods.length) {
        out.push(B.h3('Forecast by quarter'), B.chart({
          type: 'stacked', categories: periods.map((p) => p.label), money: true, currencySymbol: ctx.currency?.code === 'USD' ? '$' : '',
          series: types.map((t) => ({ name: t.type_label_display || t.type_label, values: periods.map((p) => (Number(t.cost_subunits_by_column_name?.[p.key]) || 0) / (ctx.currency?.ratio || 100)) })),
          height: 3400,
        }));
        const rows = types.map((t) => [{ c: t.type_label_display || t.type_label, bold: true }, ...cols.map((c) => ({ c: money(t.cost_subunits_by_column_name?.[c.key] || 0), align: 'right' })), { c: money(sumOf(t.cost_subunits_by_column_name, cols.map((c) => c.key))), align: 'right', bold: true }]);
        rows.push([{ c: 'Total', bold: true, fill: D.palette.light }, ...cols.map((c) => ({ c: money(types.reduce((n, t) => n + (Number(t.cost_subunits_by_column_name?.[c.key]) || 0), 0)), align: 'right', bold: true, fill: D.palette.light })), { c: money(types.reduce((n, t) => n + sumOf(t.cost_subunits_by_column_name, cols.map((c) => c.key)), 0)), align: 'right', bold: true, fill: D.palette.light }]);
        out.push(B.h3('Budget summary'), D.table({ columns: [{ w: 1.7 }, ...cols.map(() => ({ w: 1, align: 'right' })), { w: 1.1, align: 'right' }], header: [{ c: 'Category' }, ...cols.map((c) => ({ c: c.label, align: 'right' })), { c: 'Total', align: 'right' }], rows, size: cols.length > 6 ? 7.5 : 8.5 }));
      }
      const items = (r.budget_forecasts_rows || []).map((x) => ({ ...x, __total: sumOf(x.cost_subunits_by_column_name, cols.map((c) => c.key)) })).filter((x) => x.__total > 0).sort((a, b) => b.__total - a.__total);
      if (items.length) {
        out.push(B.h3('Largest budget items'), B.dataTable([
          { key: 'name', label: 'Item', w: 2.6, strong: true, get: (x) => x.name || x.title, sub: (x) => [x.category, x.model_display, x.location].filter(Boolean).join(' · ') },
          { key: 'budget_forecast_type', label: 'Type', w: 1, fmt: (v) => (v === 'ItDebt' ? 'Replacement' : enumText(v)) },
          { key: 'contract_status', label: 'Status', w: 0.9, tone: true, get: (x) => x.contract_status || x.initiative_status || x.lifecycle_status || (x.cost_subunits_by_column_name?.Overdue ? 'Overdue' : '') },
          { key: '__total', label: 'Total', w: 1.1, align: 'right', fmt: (v) => money(v) },
        ], items, { limit: ctx.fullTables ? 500 : 15 }));
      }
    }
    return out;
  };

  LAYOUTS.Contracts = (D, B, ctx, data) => {
    const out = [];
    const s = data.summary || {};
    const conv = (o) => (o ? fmtMoney(o.amount_subunits, { code: o.currency_code, ratio: 100 }) : null);
    const annual = conv(s.annual_recurring_spend_converted || (s.annual_recurring_spend_by_currency || [])[0]);
    if (annual) ctx.highlight('Annual recurring spend', annual, 'Agreements');
    out.push(B.tiles([
      annual ? { value: annual, label: 'Annual recurring spend' } : null,
      conv(s.monthly_recurring_spend_converted || (s.monthly_recurring_spend_by_currency || [])[0]) ? { value: conv(s.monthly_recurring_spend_converted || (s.monthly_recurring_spend_by_currency || [])[0]), label: 'Monthly recurring spend' } : null,
      isNum(s.expiring_soon_count) ? { value: fmtNum(s.expiring_soon_count), label: 'Expiring soon', tone: s.expiring_soon_count ? 'warning' : 'success' } : null,
      isNum(s.expired_count) ? { value: fmtNum(s.expired_count), label: 'Expired', tone: s.expired_count ? 'danger' : 'success' } : null,
    ].filter(Boolean)));
    const cols = [
      { key: 'title', label: 'Agreement', w: 2.4, strong: true, sub: (r) => [r.account, r.location].filter(Boolean).join(' · ') },
      { key: 'cycle', label: 'Billing', w: 0.9, get: (r) => r.billing?.cycle },
      { key: 'cost', label: 'Cost', w: 1, align: 'right', get: (r) => r.billing?.cost_subunits, fmt: (v, r) => (v == null ? '—' : fmtMoney(v, { code: r.billing?.currency_code || 'USD', ratio: ctx.currency?.ratio || 100 })) },
      { key: 'annual', label: 'Annual', w: 1, align: 'right', get: (r) => r.billing?.annual_spend_subunits, fmt: (v, r) => (v == null ? '—' : fmtMoney(v, { code: r.billing?.currency_code || 'USD', ratio: ctx.currency?.ratio || 100 })) },
      { key: 'end_at', label: 'Ends', w: 1, get: (r) => r.end_at || r.billing?.next_due_at },
      { key: 'state', label: 'Status', w: 0.95, get: (r) => (r.is_expired ? 'Expired' : r.is_expiring_soon ? 'Expiring soon' : r.billing?.is_auto_renew ? 'Auto-renews' : 'Active'), tone: true },
    ];
    if ((data.services || []).length) out.push(B.h3('Managed services'), B.dataTable(cols, data.services));
    if ((data.third_party_contracts || []).length) out.push(B.h3('Third-party agreements'), B.dataTable(cols, data.third_party_contracts));
    return out;
  };

  LAYOUTS.Assessments = (D, B, ctx, data) => {
    const out = [];
    for (const a of data.assessment_reports || []) {
      if ((data.assessment_reports || []).length > 1) out.push(B.h3(a.title || a.assessment_title));
      const who = a.assessor ? [a.assessor.first_name, a.assessor.last_name].filter(Boolean).join(' ') : '';
      out.push(B.muted([a.assessment_title && a.assessment_title !== a.title ? a.assessment_title : '', a.evaluated_at ? 'Evaluated ' + fmtDate(a.evaluated_at) : '', who ? 'by ' + who : ''].filter(Boolean).join(' · ')));
      if (isNum(a.score)) ctx.highlight('Assessment score', fmtNum(a.score) + '%', a.title || a.assessment_title);
      const counts = a.summary?.criterion_counts || [];
      const tiles = B.tiles([
        isNum(a.score) ? { value: fmtNum(a.score) + '%', label: 'Overall score', tone: a.score >= 80 ? 'success' : a.score >= 60 ? 'warning' : 'danger' } : null,
        isNum(a.question_count) ? { value: `${fmtNum(a.answered_count ?? a.question_count)} / ${fmtNum(a.question_count)}`, label: 'Questions answered' } : null,
        ...counts.map((c) => ({ value: fmtNum(c.count), label: enumText(c.rating || c.criterion), color: toneColor(c.rating, D) || undefined })),
      ].filter(Boolean), 2, B.half());
      const chart = counts.length > 1 ? D.para(D.chart({ type: 'doughnut', categories: counts.map((c) => enumText(c.rating || c.criterion)), series: [{ name: 'Responses', values: counts.map((c) => c.count) }], colors: counts.map((c, i) => toneColor(c.rating, D) || D.series[i]), width: B.half(), height: 2600 }), { align: 'center', after: 0 }) : '';
      out.push(chart ? B.twoUp(tiles, chart) : tiles);
      for (const cat of a.categories || []) {
        out.push(B.h3(cat.title + (isNum(cat.score) ? ' · ' + fmtNum(cat.score) + '%' : '')));
        if (cat.description) out.push(B.muted(cat.description));
        out.push(B.dataTable([
          { key: 'title', label: 'Question', w: 3, strong: true, sub: (q) => q.public_comment?.comment || '' },
          { key: 'rating', label: 'Rating', w: 1, tone: true, get: (q) => q.rating || q.selected_criterion },
        ], cat.questions || [], { limit: ctx.fullTables ? 500 : 60 }));
      }
    }
    return out;
  };

  LAYOUTS.Assets = (D, B, ctx, data) => {
    const out = [];
    const s = data.hardware_report_summary || {};
    const cur = { code: s.replacement_estimate_currency_code || ctx.currency?.code || 'USD', ratio: 100 };
    if (isNum(s.total_hardware_assets)) ctx.highlight('Hardware assets', fmtNum(s.total_hardware_assets), isNum(s.replacement_due) ? fmtNum(s.replacement_due) + ' due for replacement' : '');
    out.push(B.tiles([
      isNum(s.total_hardware_assets) ? { value: fmtNum(s.total_hardware_assets), label: 'Hardware assets' } : null,
      isNum(s.replacement_due) ? { value: fmtNum(s.replacement_due), label: 'Replacement due', tone: s.replacement_due ? 'danger' : 'success' } : null,
      isNum(s.out_of_warranty) ? { value: fmtNum(s.out_of_warranty), label: 'Out of warranty', tone: s.out_of_warranty ? 'warning' : 'success' } : null,
      isNum(s.replacement_estimate_amount_subunits) ? { value: fmtMoney(s.replacement_estimate_amount_subunits, cur), label: 'Replacement estimate' } : null,
    ].filter(Boolean)));
    const donut = (obj, title) => {
      const entries = Object.entries(obj || {}).filter(([, x]) => isPlainObj(x) && x.count > 0);
      if (!entries.length) return '';
      return D.para(D.run(title, { bold: true, size: 10.5 }), { keepNext: true, after: 40, align: 'center' }) + D.para(D.chart({ type: 'doughnut', categories: entries.map(([k]) => humanize(k)), series: [{ name: title, values: entries.map(([, x]) => x.count) }], colors: entries.map(([k], i) => toneColor(k, D) || D.series[i]), width: B.half(), height: 2500 }), { align: 'center', after: 0 });
    };
    const lc = donut(data.hardware_age_distribution?.lifecycle_status_summary, 'Lifecycle status');
    const wc = donut(data.warranty_coverage_overview?.warranty_status_summary, 'Warranty coverage');
    if (lc || wc) out.push(B.h3('Lifecycle and warranty'), B.twoUp(lc, wc));
    const cats = data.hardware_age_distribution?.hardware_category_lifecycles || [];
    if (cats.length) {
      const keys = [...new Set(cats.flatMap((c) => Object.keys(c.lifecycle_status_counts || {})))];
      out.push(B.dataTable([{ key: 'category', label: 'Category', w: 1.6, strong: true }, ...keys.map((k) => ({ key: k, label: humanize(k), w: 1, align: 'right', get: (c) => c.lifecycle_status_counts?.[k] ?? 0 }))], cats));
    }
    const order = { ReplacementDue: 0, ApproachingEol: 1, ApproachingEOL: 1 };
    const assets = (data.assets || []).slice().sort((a, b) => (order[a.lifecycle_status] ?? 5) - (order[b.lifecycle_status] ?? 5) || (b.asset_age_years || 0) - (a.asset_age_years || 0));
    if (assets.length) {
      out.push(B.h3('Assets needing attention first'), B.dataTable([
        { key: 'name', label: 'Asset', w: 1.7, strong: true, sub: (a) => [a.manufacturer_name, a.model_display].filter(Boolean).join(' ') },
        { key: 'asset_type', label: 'Type', w: 1 },
        { key: 'last_login_user', label: 'User', w: 1.2 },
        { key: 'asset_age_years', label: 'Age', w: 0.6, align: 'right' },
        { key: 'warranty_status', label: 'Warranty', w: 1, tone: true },
        { key: 'lifecycle_status', label: 'Lifecycle', w: 1.1, tone: true },
      ], assets, { limit: ctx.fullTables ? 1000 : 20 }));
    }
    return out;
  };

  // SmileBack, CrewHu, Simplesat, LoyaltyLoop share one shape.
  LAYOUTS.ClientExperience = (D, B, ctx, data) => {
    const out = [];
    const pt = periodText(data);
    if (pt) out.push(B.muted(pt));
    const metrics = data.metrics || [];
    const fmtScore = (m) => (m.score_unit === 'Percent' ? fmtNum(m.score) + '%' : fmtNum(m.score));
    const primary = metrics.find((m) => m.metric_key === data.primary_metric_key) || metrics[0];
    if (primary) ctx.highlight(primary.score_label || primary.label, fmtScore(primary), (data.vendor || '') + (primary.response_count ? ' · ' + fmtNum(primary.response_count) + ' responses' : ''));
    out.push(B.tiles(metrics.map((m) => ({ value: fmtScore(m), label: m.score_label || m.label, sub: m.response_count ? fmtNum(m.response_count) + ' responses' : '' }))));
    if (primary && (primary.segments || []).some((s) => s.count > 0)) {
      const segs = primary.segments.filter((s) => s.count > 0);
      const ch = D.para(D.chart({ type: 'doughnut', categories: segs.map((s) => s.label), series: [{ name: primary.label, values: segs.map((s) => s.count) }], colors: segs.map((s, i) => toneColor(s.label, D) || D.series[i]), width: B.half(), height: 2500 }), { align: 'center', after: 0 });
      const trend = (data.trend || []).filter((t) => t.metric_key === primary.metric_key && isNum(t.score));
      const line = trend.length > 2 ? D.para(D.chart({ type: 'line', categories: trend.map((t) => fmtDate(t.period_start).replace(/, \d{4}$/, '')), series: [{ name: primary.label, values: trend.map((t) => t.score) }], width: B.half(), height: 2500, legend: false }), { align: 'center', after: 0 }) : '';
      out.push(B.h3(primary.label + ' breakdown' + (line ? ' and trend' : '')), B.twoUp(ch, line) || ch);
    }
    const recent = (data.recent_responses || []).filter((r) => r.comment);
    if (recent.length) {
      out.push(B.h3('What clients said'), B.dataTable([
        { key: 'comment', label: 'Comment', w: 3.4, fmt: (v) => '“' + v + '”' },
        { key: 'rating_label', label: 'Rating', w: 0.9, tone: true },
        { key: 'responded_at', label: 'Date', w: 0.9 },
      ], recent, { limit: ctx.fullTables ? 200 : 8 }));
    }
    return out;
  };
  ['SmileBack', 'CrewHu', 'Simplesat', 'LoyaltyLoop'].forEach((k) => { LAYOUTS[k] = LAYOUTS.ClientExperience; });

  // Figures worth lifting into the executive summary from components drawn by the general layout.
  const HIGHLIGHTS = {
    ControlMap: (d) => (isNum(d.health?.overall_score) ? ['Compliance health', fmtNum(d.health.overall_score) + (d.health.overall_score <= 10 ? ' / 10' : ''), d.health.score_label || ''] : null),
    MicrosoftSecureScore: (d) => (isNum(d.snapshot?.score_percentage) ? ['Microsoft Secure Score', fmtNum(d.snapshot.score_percentage) + '%', isNum(d.snapshot.previous_percentage) ? 'was ' + fmtNum(d.snapshot.previous_percentage) + '%' : ''] : null),
    BackupRadar: (d) => (isNum(d.compliance?.percent) ? ['Backup compliance', fmtNum(d.compliance.percent) + '%', isNum(d.totals?.monitored) ? fmtNum(d.totals.monitored) + ' monitored' : ''] : null),
    ServiceDelivery: (d) => (isNum(d.sla_attainment?.overall_percent) ? ['SLA attainment', fmtNum(d.sla_attainment.overall_percent) + '%', isNum(d.sla_attainment.target_percent) ? 'target ' + fmtNum(d.sla_attainment.target_percent) + '%' : ''] : null),
    Huntress: (d) => (isNum(d.incidents_reported) ? ['Security incidents', fmtNum(d.incidents_reported), isNum(d.incidents_resolved) ? fmtNum(d.incidents_resolved) + ' resolved' : ''] : null),
    Overview: (d) => null,
  };

  function overviewHighlights(ctx, data) {
    const s = data?.summary;
    if (!s) return;
    if (isNum(s.supported_users)) ctx.highlight('Supported users', fmtNum(s.supported_users), '', 1);
    if (isNum(s.active_goals)) ctx.highlight('Active goals', fmtNum(s.active_goals), '', 1);
    if (isNum(s.open_initiatives)) ctx.highlight('Open initiatives', fmtNum(s.open_initiatives), '', 1);
  }

  function renderComponent(D, B, ctx, comp) {
    const data = comp.output?.data;
    const key = comp.component_key;
    if (key === 'Overview') overviewHighlights(ctx, data);
    if (data && HIGHLIGHTS[key]) { const h = HIGHLIGHTS[key](data); if (h) ctx.highlight(...h); }
    if (!data && !comp.presentation_manifest) {
      return [B.callout(comp.last_error_message ? 'This part could not be refreshed: ' + comp.last_error_message : 'This part had no data when the deliverable was last refreshed in ScalePad CS.', TONES.warning)];
    }
    try {
      if (LAYOUTS[key] && data) return LAYOUTS[key](D, B, ctx, data);
      if (comp.presentation_manifest?.tree) {
        const m = manifest(D, B, ctx, comp.presentation_manifest.tree);
        if (m.some(Boolean)) return m;
      }
      return generic(D, B, ctx, data || {});
    } catch (e) {
      ctx.warnings.push(`${comp.component_name || key}: drawn with the general layout (${e.message})`);
      try { return generic(D, B, ctx, data || {}); } catch (_) { return [B.muted('This part could not be drawn.')]; }
    }
  }

  // ---------- the report ----------
  function buildReport({ deliverable, brand = {}, options = {} }) {
    const R = root.ReportDocx;
    const D = R.createDocument({ page: options.page, fonts: brand.fonts, colors: brand.colors });
    const P = D.palette;
    const ctx = {
      currency: { code: 'USD', ratio: 100 }, warnings: [], fullTables: !!options.fullTables, rowLimit: options.rowLimit || 25, tableSize: 8.5,
      highlights: [],
      highlight(label, value, sub, rank) { if (value != null && value !== '' && !this.highlights.some((h) => h.label === label)) this.highlights.push({ label, value, sub, rank: rank || 2 }); },
    };
    const B = makeBlocks(D, ctx);
    const client = deliverable.client?.name || '';
    const title = deliverable.name || 'Business review';
    const dateText = options.date || new Date().toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
    const company = brand.company || '';
    const wanted = options.sectionIds ? new Set(options.sectionIds) : null;
    const sections = (deliverable.sections || []).slice().sort((a, b) => (a.display_order ?? 0) - (b.display_order ?? 0)).filter((s) => !wanted || wanted.has(s.id));

    // Sections first: the executive summary needs the figures they collect.
    const sectionXml = [];
    sections.forEach((s, i) => {
      const parts = [];
      parts.push(D.para(D.run(`Section ${String(i + 1).padStart(2, '0')}`), { style: 'Kicker', pageBreakBefore: true }));
      parts.push(D.para(D.run(s.name), { style: 'Heading1', border: { bottom: { sz: 18, color: P.accent, space: 6 } }, after: 240 }));
      const summary = prose(D, s.summary_json, { style: 'Lead' });
      if (summary.length) parts.push(...summary);
      const comps = (s.components || []).slice().sort((a, b) => (a.display_order ?? 0) - (b.display_order ?? 0));
      for (const c of comps) {
        const name = c.component_name || humanize(c.component_key);
        const showHead = comps.length > 1 || (name && name.toLowerCase() !== String(s.name).toLowerCase());
        const body = renderComponent(D, B, ctx, c).filter(Boolean);
        if (!body.length) continue;
        if (showHead) parts.push(B.h2(name));
        parts.push(...body);
      }
      sectionXml.push(parts.join('').replace(/(<w:p><w:pPr><w:spacing w:before="0" w:after="\d+" w:line="160" w:lineRule="auto"\/><\/w:pPr><\/w:p>)+$/, ''));
    });

    // ----- cover -----
    const cover = [];
    if (brand.logo) cover.push(D.para(D.image(brand.logo, 3200, 1100), { after: 0 }));
    else if (company) cover.push(D.para(D.run(company, { bold: true, size: 16, color: P.primary, head: true }), { after: 0 }));
    cover.push(D.para('', { before: brand.logo ? 1500 : 1900, after: 0 }));
    const onP = P.onPrimary;
    const kicker = options.kicker || (/review/i.test(title) ? 'Business review' : humanize(deliverable.kind || 'Report'));
    const band = [
      D.para(D.run(kicker, { caps: true, bold: true, spacing: 30, size: 9.5, color: D.tint(onP === 'FFFFFF' ? P.accent : P.primary, onP === 'FFFFFF' ? 0.35 : 0) }), { after: 200 }),
      D.para(D.run(title), { style: 'Title' }),
      D.para(D.run(client), { style: 'Subtitle', after: 360 }),
      D.para(D.run(dateText, { color: onP, size: 11 }), { after: 0 }),
    ].join('');
    cover.push(D.table({
      columns: [{ w: 1 }], rows: [[{ c: band, fill: P.primary, vAlign: 'bottom' }], [{ c: '', fill: P.accent }]],
      banded: false, borders: 'none', cellMargin: { top: 520, bottom: 520, left: 560, right: 560 }, noTrailing: true, rowHeights: [[5200, 'atLeast'], [130, 'exact']],
    }));
    cover.push(D.para('', { after: 360 }));
    const meta = [['Prepared for', client], ['Prepared by', brand.preparedBy || company], ['Date', dateText]].filter(([, v]) => v);
    cover.push(D.table({
      columns: meta.map(() => ({ w: 1 })), banded: false, borders: 'none', cellMargin: { top: 40, bottom: 40, left: 0, right: 200 },
      rows: [meta.map(([k]) => ({ c: D.para(D.run(k, { caps: true, bold: true, size: 7.5, spacing: 10, color: P.muted }), { after: 0 }) })), meta.map(([, v]) => ({ c: D.para(D.run(v, { bold: true, size: 11, color: P.text }), { after: 0 }) }))],
    }));
    D.add(cover.join(''));

    // ----- contents -----
    if (options.toc !== false) {
      const entries = [];
      if (options.execSummary !== false) entries.push('Executive summary');
      sections.forEach((s) => entries.push(s.name));
      D.add(
        D.para(D.run('Contents'), { style: 'TOCHeading', pageBreakBefore: true }),
        '<w:p><w:pPr><w:pStyle w:val="TOC1"/></w:pPr><w:r><w:fldChar w:fldCharType="begin" w:dirty="true"/></w:r><w:r><w:instrText xml:space="preserve"> TOC \\o "1-1" \\h \\z \\u </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>' + D.run(entries[0] || '') + '</w:p>',
        ...entries.slice(1).map((e) => D.para(D.run(e), { style: 'TOC1' })),
        '<w:p><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>',
        B.muted('Page numbers fill in when Word updates the table of contents (References › Update Table).'),
      );
    }

    // ----- executive summary -----
    if (options.execSummary !== false) {
      const ex = [];
      ex.push(D.para(D.run('At a glance'), { style: 'Kicker', pageBreakBefore: true }));
      ex.push(D.para(D.run('Executive summary'), { style: 'Heading1', border: { bottom: { sz: 18, color: P.accent, space: 6 } }, after: 240 }));
      const names = sections.map((s) => s.name);
      const list = names.length > 1 ? names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1] : names[0] || '';
      ex.push(D.para(D.run(options.intro || `This report brings together ${client ? client + '’s' : 'the'} technology position${list ? ' across ' + list.toLowerCase().replace(/\bm365\b/g, 'M365').replace(/\bsaas\b/g, 'SaaS') : ''}. It is designed to support our review conversation and the decisions that follow it.`), { style: 'Lead' }));
      const hl = ctx.highlights.slice().sort((a, b) => a.rank - b.rank).slice(0, 12);
      if (hl.length) ex.push(B.h2('Key figures'), B.tiles(hl.map((h) => ({ value: h.value, label: h.label, sub: h.sub })), hl.length % 3 === 0 && hl.length <= 9 ? 3 : 4));
      const withSummary = sections.filter((s) => proseText(s.summary_json));
      if (withSummary.length) {
        ex.push(B.h2('Highlights'));
        for (const s of withSummary) {
          ex.push(D.para(D.run(s.name, { bold: true, color: P.primary }), { keepNext: true, after: 40 }));
          ex.push(...prose(D, s.summary_json));
        }
      }
      D.add(ex.join(''));
    }

    D.add(...sectionXml);
    if (options.closing !== false && (brand.closing || company)) {
      D.add(
        D.para(D.run('Next steps'), { style: 'Heading2', before: 480 }),
        D.para(D.run(brand.closing || `Questions about anything in this report? ${company} is here to help. We will follow up on the items we agree in our review.`)),
      );
    }
    const bytes = D.toBytes({
      title: `${title}${client ? ' – ' + client : ''}`, subject: 'Business review', author: company, updateFields: options.toc !== false,
      header: { logo: brand.logo || null, company, right: brand.headerText || [client, title].filter(Boolean).join(' · ') },
      footer: { left: brand.footerText || [company, dateText].filter(Boolean).join(' · '), note: brand.confidentiality || '', cover: brand.confidentiality || '' },
    });
    // the confidentiality line also sits on the cover, where the normal footer is hidden
    return { bytes, warnings: ctx.warnings, sections: sections.length, highlights: ctx.highlights.length };
  }

  root.ReportBuild = { buildReport, humanize, fmtValue, proseText, prose, fmtNum, fmtMoney, fmtDate, enumText, labelOf, toneColor, currencyOf, periodText, makeBlocks, renderComponent, TONES };
})(typeof self !== 'undefined' ? self : globalThis);
