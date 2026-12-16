const $ = (id) => document.getElementById(id);
const LAST_VIEW_KEY = 'sidePanelLastView';
const SOURCES = window.MIGRATION_SOURCES || [];
const UTILITIES = window.SCALEPAD_UTILITIES || [];
const STATUS_LABELS = window.STATUS_LABELS || {};
const PRODUCTS = window.SCALEPAD_PRODUCTS || [];
const productById = (id) => PRODUCTS.find((p) => p.id === id) || null;
const utilityAccent = (utility) => utility.accent || productById(utility.product)?.accent || '#7E8081';

const state = {
  view: 'home',
  sourceId: null,
  tab: null,
  data: { workspaceId: null, context: null, events: [], notes: [] },
  access: {},
  config: {},
  conn: { status: 'unknown', users: [], error: null }, // unknown | none | checking | ok | bad
  propel: { list: null, details: {}, selected: new Set(), open: new Set(['Production Questionnaires']), existing: new Map(), results: {}, loading: false, creating: false, error: null, tab: 'questionnaires' },
  propelProjects: { list: null, selected: new Set(), open: new Set(), existing: new Map(), results: {}, loading: false, creating: false, error: null },
};

let toastTimer = null;
let refreshInFlight = false;

// ---------- helpers ----------

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value == null || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key === 'text') el.textContent = value;
    else if (key.startsWith('on')) el.addEventListener(key.slice(2).toLowerCase(), value);
    else if (key === 'dataset') Object.assign(el.dataset, value);
    else el.setAttribute(key, value === true ? '' : value);
  }
  for (const child of children.flat()) {
    if (child == null || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return el;
}

function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('aria-hidden', 'true');
  const use = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  use.setAttribute('href', '#i-' + name);
  svg.appendChild(use);
  return svg;
}

function send(message) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(message, (response) => {
      if (chrome.runtime.lastError) return resolve({ ok: false, error: chrome.runtime.lastError.message });
      resolve(response || { ok: false, error: 'No response from the extension.' });
    });
  });
}

async function activeTab() {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  return tabs[0] || null;
}

function formatTime(value) {
  const date = new Date(value || '');
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

function formatDate(value) {
  const date = new Date(value || '');
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

function shorten(value, length) {
  const text = String(value || '').replace(/\s+/g, ' ').trim();
  return text.length > length ? text.slice(0, length - 1).trim() + '…' : text;
}

// ---------- guides (content in guides.js) ----------

const GUIDE_PROGRESS_KEY = 'guideProgress';
function guideProgress() { try { return JSON.parse(localStorage.getItem(GUIDE_PROGRESS_KEY) || '{}'); } catch { return {}; } }
function setGuideStep(id, i, done) {
  const all = guideProgress(); const set = new Set(all[id] || []);
  done ? set.add(i) : set.delete(i);
  all[id] = [...set];
  try { localStorage.setItem(GUIDE_PROGRESS_KEY, JSON.stringify(all)); } catch { /* private window */ }
}

async function copyText(text) {
  try { await navigator.clipboard.writeText(text); showToast('Copied “' + shorten(text, 40) + '”'); } catch { showToast('Copy failed. Select the text instead.'); }
}

function guidePath(path) {
  return h('div', { class: 'g-path', 'aria-label': 'Where: ' + path.join(' › ') },
    ...path.flatMap((p, i) => [i ? h('span', { class: 'g-sep', 'aria-hidden': 'true', text: '›' }) : '', h('span', { class: 'g-crumb', text: p })]));
}

// Only text the user types (marked 'copy') gets a copy button; settings to pick are shown plain.
function guideValues(values) {
  return h('dl', { class: 'g-values' }, ...values.flatMap(([label, value, copy]) => [
    h('dt', { text: label }),
    h('dd', {}, copy === 'copy'
      ? h('button', { class: 'g-copy', type: 'button', title: 'Copy', onclick: () => copyText(value) }, h('span', { text: value }), icon('copy'))
      : h('span', { class: 'g-val', text: value })),
  ]));
}

function guideMapping(m) {
  return h('div', { class: 'g-block' }, h('h3', { text: m.title }),
    h('table', { class: 'g-map' }, h('tbody', {}, ...m.rows.map(([a, b]) => h('tr', {}, h('th', { scope: 'row', text: a }), h('td', {}, h('span', { class: 'g-arrow', 'aria-hidden': 'true', text: '→' }), b))))));
}

function guideNote(kind, text) {
  return h('div', { class: 'g-note g-note-' + kind }, icon(kind === 'warn' ? 'alert' : 'bulb'), h('p', { text: text }));
}

function guideImage(img) {
  const src = chrome.runtime.getURL('guides/' + img.src);
  return h('button', { class: 'g-shot', type: 'button', title: 'Enlarge', onclick: () => openLightbox(src, img.alt) }, h('img', { src, alt: img.alt || '', loading: 'lazy' }));
}

function openLightbox(src, alt) {
  const close = () => box.remove();
  const box = h('div', { class: 'g-lightbox', role: 'dialog', 'aria-label': alt || 'Screenshot', onclick: close }, h('img', { src, alt: alt || '' }));
  box.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
  document.body.appendChild(box);
}

function guideStep(id, step, i, done, open, onToggle) {
  const body = h('div', { class: 'g-step-body' },
    step.path ? guidePath(step.path) : '',
    step.body ? h('p', { text: step.body }) : '',
    step.values ? guideValues(step.values) : '',
    step.img ? guideImage(step.img) : '',
    step.tip ? guideNote('tip', step.tip) : '',
    step.warn ? guideNote('warn', step.warn) : '',
    h('button', { class: 'g-done' + (done ? ' is-done' : ''), type: 'button', onclick: () => onToggle(i, !done) }, icon('check'), done ? 'Done · undo' : 'Mark done'));
  const head = h('button', { class: 'g-step-head', type: 'button', 'aria-expanded': String(open) },
    h('span', { class: 'g-num' + (done ? ' is-done' : '') }, done ? icon('check') : String(i + 1)),
    h('span', { class: 'g-step-title', text: step.t }),
    icon('chevron'));
  const item = h('li', { class: 'g-step' + (open ? ' is-open' : '') + (done ? ' is-done' : '') }, head, body);
  head.addEventListener('click', () => {
    const nowOpen = !item.classList.contains('is-open');
    // One step open at a time keeps a guide short.
    if (nowOpen) item.parentElement?.querySelectorAll('.g-step.is-open').forEach((o) => { o.classList.remove('is-open'); o.querySelector('.g-step-head')?.setAttribute('aria-expanded', 'false'); });
    item.classList.toggle('is-open', nowOpen);
    head.setAttribute('aria-expanded', String(nowOpen));
  });
  return item;
}

function guideExtras(g) {
  return [
    g.mapping ? guideMapping(g.mapping) : '',
    g.expect?.length ? h('div', { class: 'g-block' }, h('h3', { text: 'What to expect' }), h('ul', { class: 'g-list' }, ...g.expect.map((x) => h('li', { text: x })))) : '',
    ...(g.warn || []).map((w) => guideNote('warn', w)),
    g.trouble?.length ? h('div', { class: 'g-block' }, h('h3', { text: 'If something’s off' }),
      ...g.trouble.map(([q, a]) => h('details', { class: 'g-faq' }, h('summary', {}, icon('chevron'), h('span', { text: q })), h('p', { text: a })))) : '',
  ];
}

/** The steps of one guide; re-renders itself when a step is ticked. */
function guideBody(id) {
  const g = GUIDES[id];
  const wrap = h('div', { class: 'g-body' });
  const draw = (openIdx) => {
    const done = new Set(guideProgress()[id] || []);
    const first = g.steps ? g.steps.findIndex((_, i) => !done.has(i)) : -1;
    const open = openIdx ?? first;
    const onToggle = (i, val) => {
      setGuideStep(id, i, val);
      const next = val ? g.steps.findIndex((_, j) => j > i && !(guideProgress()[id] || []).includes(j)) : i;
      draw(next);
      wrap.dispatchEvent(new CustomEvent('guideprogress', { bubbles: true }));
    };
    wrap.replaceChildren(
      g.intro ? h('p', { class: 'g-intro', text: g.intro }) : '',
      g.steps ? h('ol', { class: 'g-steps' }, ...g.steps.map((s, i) => guideStep(id, s, i, done.has(i), i === open, onToggle))) : '',
      ...guideExtras(g));
  };
  draw();
  return wrap;
}

function guideMeta(g) {
  return [g.where, g.steps ? g.steps.length + ' steps' : '', g.minutes ? '~' + g.minutes + ' min' : ''].filter(Boolean).join(' · ');
}

function guideProgressPill(id) {
  const g = GUIDES[id];
  if (!g.steps) return '';
  const n = (guideProgress()[id] || []).filter((i) => i < g.steps.length).length;
  return h('span', { class: 'g-pill' + (n === g.steps.length ? ' is-complete' : ''), text: n === g.steps.length ? 'Done' : n + ' / ' + g.steps.length });
}

function guideDone(id) {
  const g = GUIDES[id];
  return !!g.steps && (guideProgress()[id] || []).filter((i) => i < g.steps.length).length >= g.steps.length;
}

/** The guide's marker: a start pin, a green pin with a tick when done, an info pin for articles. */
function guidePin(id) {
  const g = GUIDES[id];
  const kind = !g.steps ? 'info' : guideDone(id) ? 'done' : 'start';
  return h('span', { class: 'g-pin g-pin-' + kind, 'aria-hidden': 'true' }, icon('pin-' + kind));
}

const GUIDE_OPEN_KEY = 'guideOpen';
function guideOpenPref(id) { try { return JSON.parse(localStorage.getItem(GUIDE_OPEN_KEY) || '{}')[id]; } catch { return undefined; } }
function setGuideOpenPref(id, open) {
  try { const all = JSON.parse(localStorage.getItem(GUIDE_OPEN_KEY) || '{}'); all[id] = open; localStorage.setItem(GUIDE_OPEN_KEY, JSON.stringify(all)); } catch { /* private window */ }
}

/**
 * A collapsible guide card. Inline cards (remember) keep the open/closed state the user last chose;
 * every guide starts minimized. collapsed forces the starting state.
 */
function guideCard(id, { collapsed, remember = false } = {}) {
  const g = GUIDES[id];
  if (!g) return '';
  const pref = remember ? guideOpenPref(id) : undefined;
  const card = h('details', { class: 'card guide' });
  card.open = collapsed != null ? !collapsed : pref === true;
  const pillSlot = h('span', {}, guideProgressPill(id));
  const pinSlot = h('span', { class: 'g-pin-slot' }, guidePin(id));
  card.append(
    h('summary', { class: 'g-head' },
      pinSlot,
      h('span', { class: 'g-titles' }, h('span', { class: 'g-title', text: g.title }), h('span', { class: 'g-meta', text: guideMeta(g) })),
      pillSlot, icon('chevron')),
    guideBody(id));
  card.addEventListener('guideprogress', () => { pillSlot.replaceChildren(guideProgressPill(id)); pinSlot.replaceChildren(guidePin(id)); });
  if (remember) card.addEventListener('toggle', () => setGuideOpenPref(id, card.open));
  return card;
}

/** The guide that sits at the top of a tool, if it has one. */
function inlineGuide(topic) {
  // Lifecycle Insights shows the guide for the mode in use (Migrate is the default).
  const id = topic === 'lifecycleinsights' && (typeof lcirState !== 'function' || (lcirState().mode || 'migrate') === 'migrate') ? 'lci-migrate' : GUIDE_INLINE[topic];
  return id ? guideCard(id, { remember: true }) : '';
}

function helpButton(topic) {
  if (!GUIDE_TOPICS[topic]) return '';
  return h('button', { class: 'help-btn', type: 'button', title: 'Help and setup guides', 'aria-label': 'Help and setup guides', onclick: () => openHelp(topic) }, icon('help'));
}

/** Slide-over Help drawer: every guide for a tool, searchable. */
function openHelp(topic) {
  document.querySelector('.help-drawer')?.remove();
  const t = GUIDE_TOPICS[topic];
  const list = h('div', { class: 'help-list' });
  const search = h('input', { class: 'input', type: 'search', placeholder: 'Search these guides', 'aria-label': 'Search guides' });
  const text = (id) => { const g = GUIDES[id]; return JSON.stringify(g).toLowerCase(); };
  const draw = () => {
    const q = search.value.trim().toLowerCase();
    const groups = t.groups.map(([name, ids]) => [name, ids.filter((id) => GUIDES[id] && (!q || text(id).includes(q)))]).filter(([, ids]) => ids.length);
    list.replaceChildren(...(groups.length ? groups.flatMap(([name, ids]) => [
      h('h3', { class: 'help-group', text: name }),
      ...ids.map((id) => guideCard(id, { collapsed: !q })),
    ]) : [h('p', { class: 'muted', text: 'Nothing matches “' + search.value + '”.' })]));
  };
  search.addEventListener('input', draw);
  const close = () => { drawer.classList.remove('is-open'); setTimeout(() => drawer.remove(), 180); };
  const drawer = h('div', { class: 'help-drawer', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Help: ' + t.title },
    h('div', { class: 'help-scrim', onclick: close }),
    h('aside', { class: 'help-panel' },
      h('header', { class: 'help-head' },
        h('div', {}, h('span', { class: 'eyebrow', text: 'Help' }), h('h2', { text: t.title })),
        h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Close help', onclick: close }, icon('close'))),
      h('div', { class: 'help-search' }, search),
      list));
  drawer.addEventListener('keydown', (e) => { if (e.key === 'Escape') close(); });
  document.body.appendChild(drawer);
  draw();
  requestAnimationFrame(() => { drawer.classList.add('is-open'); search.focus(); });
}

function showToast(message) {
  const toast = $('toast');
  toast.textContent = message;
  toast.classList.add('is-visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('is-visible'), 3000);
}

function sourceById(id) {
  return SOURCES.find((source) => source.id === id) || null;
}

function detectedSource() {
  const url = state.tab?.url || '';
  return SOURCES.find((source) => source.match && source.match.test(url)) || null;
}

function statusChip(status) {
  const cls = status === 'ready' ? 'chip-success' : status === 'building' ? 'chip-warn' : 'chip-neutral';
  return h('span', { class: 'chip ' + cls, text: STATUS_LABELS[status] || status });
}

function makeLogo(source, size = '') {
  const logo = h('span', { class: 'logo' + (size ? ' ' + size : '') });
  if (source.logoBg) logo.style.background = source.logoBg;
  const img = h('img', { src: source.logo, alt: '' });
  img.addEventListener('error', () => {
    img.remove();
    logo.style.background = '';
    logo.textContent = source.fallback;
  });
  logo.appendChild(img);
  return logo;
}

function isConnected() {
  return state.conn.status === 'ok';
}

// ---------- navigation ----------

function setView(view, { sourceId } = {}) {
  state.view = view;
  if (view === 'source') state.sourceId = sourceId || state.sourceId;
  for (const section of document.querySelectorAll('.view')) {
    section.classList.toggle('is-visible', section.id === view + 'View');
  }
  for (const button of document.querySelectorAll('.rail-btn[data-go]')) {
    const active = button.dataset.go === view;
    button.classList.toggle('is-active', active);
    if (active) button.setAttribute('aria-current', 'page'); else button.removeAttribute('aria-current');
  }
  for (const button of document.querySelectorAll('.rail-source')) {
    const active = view === 'source' && button.dataset.source === state.sourceId;
    button.classList.toggle('is-active', active);
    if (active) button.setAttribute('aria-current', 'page'); else button.removeAttribute('aria-current');
  }
  clearActionBar();
  $('main').scrollTop = 0;
  if (view === 'home') renderHome();
  if (view === 'source') renderSource();
  if (view === 'utilities') renderUtilities();
  if (view === 'utility') renderUtility();
  if (view === 'issues') renderIssues();
  if (view === 'settings') renderSettings();
  try { chrome.storage.session?.set({ [LAST_VIEW_KEY]: { view, sourceId: state.sourceId } }); } catch (_e) { /* optional */ }
}

function clearActionBar() {
  document.querySelector('.action-bar')?.remove();
  $('main').classList.remove('has-actionbar');
  document.body.classList.remove('actionbar-open');
}

function mountActionBar(bar) {
  clearActionBar();
  $('main').appendChild(bar);
  $('main').classList.add('has-actionbar');
  document.body.classList.add('actionbar-open');
}

// ---------- rail + header ----------

function renderRail() {
  const rail = $('railSources');
  rail.replaceChildren();
  for (const source of visibleSources(orderedSources())) {
    const button = h('button', {
      class: 'rail-source',
      type: 'button',
      role: 'listitem',
      'aria-label': source.name + ' — ' + (STATUS_LABELS[source.status] || ''),
      'data-tip': source.name,
      dataset: { source: source.id },
      onclick: () => openSource(source.id),
    }, makeLogo(source));
    if (source.status === 'ready' || source.status === 'building') {
      button.appendChild(h('span', { class: 'rail-status ' + source.status }));
    }
    rail.appendChild(button);
  }
  $('settingsDot').hidden = isConnected() || state.conn.status === 'unknown' || state.conn.status === 'checking';
}

function renderContextBar() {
  const context = state.data.context;
  const title = context?.title || state.tab?.title || 'No active page';
  let host = context?.host || '';
  if (!host) { try { host = new URL(state.tab?.url || '').hostname; } catch (_e) { host = ''; } }
  $('pageTitle').textContent = shorten(title, 80);
  $('pageHost').textContent = host || '—';
  const source = detectedSource();
  const logo = $('ctxLogo');
  const badge = $('ctxBadge');
  logo.replaceChildren();
  if (source) {
    const img = h('img', { src: source.logo, alt: '' });
    if (source.logoBg) logo.style.background = source.logoBg;
    img.addEventListener('error', () => { img.remove(); logo.style.background = ''; logo.textContent = source.fallback; });
    logo.appendChild(img);
    badge.className = 'chip chip-success';
    badge.textContent = source.name;
  } else {
    logo.style.background = '';
    logo.appendChild(icon('globe'));
    badge.className = 'chip chip-neutral';
    badge.textContent = 'Not a source';
  }
}

function renderFooter() {
  const conn = $('connStatus');
  conn.classList.toggle('ok', state.conn.status === 'ok');
  conn.classList.toggle('bad', state.conn.status === 'bad' || state.conn.status === 'none');
  const labels = {
    unknown: 'Checking connection…',
    checking: 'Checking connection…',
    none: 'ScalePad CS not connected',
    ok: 'Connected to ScalePad CS',
    bad: 'Connection failed',
  };
  $('connLabel').textContent = labels[state.conn.status];
  $('versionLabel').textContent = 'v' + chrome.runtime.getManifest().version;
}

// ---------- home ----------

function renderHome() {
  const detected = detectedSource();

  // Setup: only surface what's missing, as one compact banner.
  const missing = [];
  if (!isConnected() && state.conn.status !== 'checking' && state.conn.status !== 'unknown') missing.push('connect ScalePad CS');
  if (isConnected() && !state.config.evaluateUserId) missing.push('choose an evaluating user');
  $('setupSteps').replaceChildren(missing.length
    ? h('div', { class: 'callout callout-warn setup-banner' }, icon('alert'),
      h('div', {}, h('strong', { text: 'Finish setup: ' }), missing.join(' and ') + '.'),
      h('button', { class: 'btn btn-secondary btn-sm', type: 'button', onclick: () => setView('settings') }, 'Settings'))
    : '');

  renderSourceCards(detected);
}

// ----- source order (a per-browser preference, included in backups) -----

const PREFS_KEY = 'uiPrefs';

async function loadPrefs() {
  try { state.prefs = (await chrome.storage.local.get(PREFS_KEY))[PREFS_KEY] || {}; } catch (_e) { state.prefs = {}; }
}
async function savePrefs() {
  try { await chrome.storage.local.set({ [PREFS_KEY]: state.prefs }); } catch (_e) { /* best effort */ }
}

/** Sources in the user's saved order; sources added since the order was saved keep their default place. */
function orderedSources() {
  const saved = state.prefs?.sourceOrder || [];
  if (!saved.length) return SOURCES;
  const rank = new Map(saved.map((id, i) => [id, i]));
  const defaultRank = new Map(SOURCES.map((s, i) => [s.id, i]));
  return [...SOURCES].sort((a, b) => {
    const ra = rank.has(a.id) ? rank.get(a.id) : saved.length + defaultRank.get(a.id);
    const rb = rank.has(b.id) ? rank.get(b.id) : saved.length + defaultRank.get(b.id);
    return ra - rb;
  });
}

async function setSourceOrder(ids) {
  state.prefs = { ...(state.prefs || {}), sourceOrder: ids };
  await savePrefs();
  renderRail();
  renderSourceCards(detectedSource());
}

function moveSource(id, delta) {
  const ids = orderedSources().map((s) => s.id);
  const from = ids.indexOf(id);
  const to = from + delta;
  if (from < 0 || to < 0 || to >= ids.length) return;
  ids.splice(to, 0, ids.splice(from, 1)[0]);
  setSourceOrder(ids).then(() => document.querySelector('[data-move="' + id + '"][data-dir="' + (delta < 0 ? 'up' : 'down') + '"]')?.focus());
}

function renderSourceCards(detected) {
  const reordering = !!state.reordering;
  const all = orderedSources();
  // Reordering always shows every source; otherwise only the ones the user picked (if any).
  const list = reordering ? all : visibleSources(all);

  // Header action: Reorder / Done, plus Reset while reordering.
  const head = document.querySelector('#sourcesHeading')?.parentElement;
  if (head) {
    head.querySelector('.reorder-actions')?.remove();
    head.appendChild(h('span', { class: 'reorder-actions' },
      reordering && state.prefs?.sourceOrder?.length
        ? h('button', { class: 'link-btn', type: 'button', onclick: async () => { state.prefs = { ...state.prefs, sourceOrder: [] }; await savePrefs(); renderRail(); renderSourceCards(detected); } }, 'Reset')
        : '',
      h('button', { class: 'link-btn', type: 'button', 'aria-pressed': String(reordering), onclick: () => { state.reordering = !reordering; renderSourceCards(detected); } }, reordering ? 'Done' : 'Reorder')));
  }

  if (!reordering) {
    const toggle = experienceToggle(list.length, all.length, () => renderSourceCards(detectedSource()));
    if (!list.length) {
      $('sourceCards').replaceChildren(h('p', { class: 'muted small exp-empty', text: 'You didn’t pick any migrations.' }), toggle);
      return;
    }
    $('sourceCards').replaceChildren(...list.map((source) => h('button', {
      class: 'source-card' + (detected?.id === source.id ? ' is-detected' : ''),
      type: 'button',
      onclick: () => openSource(source.id),
    },
    makeLogo(source),
    h('span', {}, h('strong', { text: source.name }), h('small', { text: source.tagline })),
    detected?.id === source.id ? h('span', { class: 'chip chip-success', text: 'Detected' }) : statusChip(source.status),
    )), toggle);
    return;
  }

  // Reorder mode: drag a card, or use the arrow buttons (keyboard friendly).
  $('sourceCards').replaceChildren(
    h('p', { class: 'muted small', style: 'margin:0 2px 6px', text: 'Drag a source, or use the arrows. The order is saved in this browser and included in backups.' }),
    ...list.map((source, i) => {
      const card = h('div', { class: 'source-card is-reordering', draggable: 'true', dataset: { id: source.id } },
        makeLogo(source),
        h('span', {}, h('strong', { text: source.name }), h('small', { text: source.tagline })),
        h('span', { class: 'reorder-btns' },
          h('button', { class: 'btn btn-secondary btn-sm', type: 'button', 'aria-label': 'Move ' + source.name + ' up', disabled: i === 0, dataset: { move: source.id, dir: 'up' }, onclick: () => moveSource(source.id, -1) }, '↑'),
          h('button', { class: 'btn btn-secondary btn-sm', type: 'button', 'aria-label': 'Move ' + source.name + ' down', disabled: i === list.length - 1, dataset: { move: source.id, dir: 'down' }, onclick: () => moveSource(source.id, 1) }, '↓')));
      card.addEventListener('dragstart', (e) => { state.dragSource = source.id; card.classList.add('is-dragging'); e.dataTransfer.effectAllowed = 'move'; });
      card.addEventListener('dragend', () => { state.dragSource = null; card.classList.remove('is-dragging'); });
      card.addEventListener('dragover', (e) => { if (state.dragSource && state.dragSource !== source.id) { e.preventDefault(); card.classList.add('is-drop-target'); } });
      card.addEventListener('dragleave', () => card.classList.remove('is-drop-target'));
      card.addEventListener('drop', (e) => {
        e.preventDefault();
        card.classList.remove('is-drop-target');
        const dragged = state.dragSource;
        if (!dragged || dragged === source.id) return;
        const ids = orderedSources().map((s) => s.id).filter((x) => x !== dragged);
        const at = ids.indexOf(source.id);
        // Dropping on the lower half of a card puts it after that card.
        const after = e.offsetY > card.offsetHeight / 2;
        ids.splice(after ? at + 1 : at, 0, dragged);
        setSourceOrder(ids);
      });
      return card;
    }));
}

function utilityIcon(utility) {
  const accent = utilityAccent(utility);
  const el = h('span', { class: 'util-icon' }, icon(utility.icon));
  el.style.background = accent + '1A';
  el.style.color = accent;
  return el;
}

// ---------- utilities ----------

function renderUtilities() {
  const card = (utility) => h('button', {
    class: 'utility-card', type: 'button', onclick: () => selectUtility(utility),
  },
  utilityIcon(utility),
  h('span', {},
    h('span', { class: 'top' }, h('strong', { text: utility.name }), statusChip(utility.status)),
    h('p', { text: utility.description })),
  );

  // Grouped by product, in the registry's order, so the list stays readable as it grows.
  // Anything without a product, or with one not in the registry, falls to the end under Other.
  const blocks = [];
  const placed = new Set();
  const shown = visibleUtilities(UTILITIES);
  for (const product of PRODUCTS) {
    const mine = shown.filter((u) => u.product === product.id);
    if (!mine.length) continue;
    for (const u of mine) placed.add(u.id);
    blocks.push(h('div', { class: 'util-group-head' },
      h('span', { class: 'util-group-dot', style: 'background:' + product.accent }),
      h('span', { text: product.name }),
      h('span', { class: 'util-group-count', text: String(mine.length) })));
    blocks.push(...mine.map(card));
  }
  const rest = shown.filter((u) => !placed.has(u.id));
  if (rest.length) {
    blocks.push(h('div', { class: 'util-group-head' }, h('span', { class: 'util-group-dot' }), h('span', { text: 'Other' })));
    blocks.push(...rest.map(card));
  }
  if (!shown.length) blocks.push(h('p', { class: 'muted small exp-empty', text: 'You didn’t pick any utilities.' }));
  blocks.push(experienceToggle(shown.length, UTILITIES.length, renderUtilities));
  $('utilityList').replaceChildren(...blocks);
}

// ---------- Outcome classification ----------
// Three tiers so a good run reads as a good run:
//  auto   = handled automatically, nothing to do (not counted as an issue)
//  review = copied, but worth a look
//  failed = a record or field did not get into ScalePad CS
const OUTCOME_RULES = [
  ['review', 'Text blocked by ScalePad’s API firewall was left out', /API firewall blocked/i],
  ['auto', 'Restored after being deleted in ScalePad CS', /created again/i],
  ['auto', 'Dates moved to the earliest quarter ScalePad CS allows', /earlier than ScalePad CS allows/i],
  ['auto', 'Default owner used (no matching ScalePad CS user)', /no matching ScalePad user|default user from Settings/i],
  ['auto', 'Script lines left out (full text stays in Propel)', /script line|firewall/i],
  ['auto', 'Text shortened to fit (full text stays in Propel)', /shortened|2,?500/i],
  ['auto', 'Billing cycle converted to monthly or yearly', /converted (from|to)/i],
  ['auto', 'Templates created along the way', /^Created (assessment|initiative) template/i],
  ['auto', 'No completed audits in the selected date range', /No (completed )?audits in the selected/i],
  ['auto', 'Left open because the audit is still in progress in Propel', /left open/i],
  ['review', 'Created without their template', /without their template|template .*(not found|no longer exist)/i],
  ['review', 'Answers without a matching template question', /no matching template question/i],
  ['review', 'Old assessments you may want to delete', /template was deleted, so a new assessment/i],
  ['review', 'Audits skipped (no template could be created)', /Audits skipped/i],
  ['failed', 'Fields that could not be set', /^Could not set|HTTP \d{3}|-> [45]\d\d/i],
  ['failed', 'Could not read from Propel', /^Propel (roadmap|audits)|session needs refreshing/i],
  ['failed', 'Not migrated', /failed|could not|error/i],
];

function classifyNote(text) {
  const t = String(text || '');
  const [subject, ...rest] = t.includes(' — ') ? t.split(' — ') : ['', t];
  const detail = rest.length ? rest.join(' — ') : t;
  const rule = OUTCOME_RULES.find(([, , re]) => re.test(detail) || re.test(t));
  return { tier: rule ? rule[0] : 'review', group: rule ? rule[1] : 'Other notes', subject: subject.trim(), detail };
}

/** { failed: [{group, entries}], review: [...], auto: [...] } with repeats folded into one group. */
function groupNotes(messages) {
  const out = { failed: new Map(), review: new Map(), auto: new Map() };
  for (const m of messages) {
    const c = classifyNote(m);
    const bucket = out[c.tier];
    if (!bucket.has(c.group)) bucket.set(c.group, []);
    bucket.get(c.group).push(c);
  }
  const list = (map) => [...map].map(([group, entries]) => ({ group, entries }));
  return { failed: list(out.failed), review: list(out.review), auto: list(out.auto) };
}

const noteCount = (groups) => groups.reduce((n, g) => n + g.entries.length, 0);

/** One readable line per group for the issues centre. */
function groupLine(g) {
  const names = [...new Set(g.entries.map((e) => e.subject || e.detail))].filter(Boolean);
  const shown = names.slice(0, 6).join(', ');
  return g.group + ' (' + g.entries.length + ')' + (shown ? ': ' + shown + (names.length > 6 ? ', and ' + (names.length - 6) + ' more' : '') : '');
}

// ---------- Migration issues centre ----------
// One persistent list of everything that didn't copy across cleanly. Each run replaces the
// issues for the items it touched, so a successful retry clears them automatically.

const ISSUES_KEY = 'migrationIssues';
const ISSUE_AREAS = {
  'propel-questionnaires': { label: 'Propel · Questionnaires', where: { view: 'source', sourceId: 'propel', propelTab: 'questionnaires', step: 'templates' } },
  'propel-projects': { label: 'Propel · Project templates', where: { view: 'source', sourceId: 'propel', propelTab: 'projects', step: 'templates' } },
  'propel-clients': { label: 'Propel · Client data', where: { view: 'source', sourceId: 'propel', step: 'clients' } },
  'myitprocess-questionnaires': { label: 'MyITProcess · Review templates', where: { view: 'source', sourceId: 'myitprocess', step: 'templates' } },
  'myitprocess-clients': { label: 'MyITProcess · Client data', where: { view: 'source', sourceId: 'myitprocess', step: 'clients' } },
  'strategyoverview-questionnaires': { label: 'Strategy Overview · Templates', where: { view: 'source', sourceId: 'strategyoverview', step: 'templates' } },
  'strategyoverview-clients': { label: 'Strategy Overview · Client data', where: { view: 'source', sourceId: 'strategyoverview', step: 'clients' } },
  controlmap: { label: 'ControlMap workstream sync', where: { view: 'utility', utilityId: 'controlmap-sync' } },
  tenant: { label: 'ScalePad CS tenant migration', where: { view: 'utility', utilityId: 'tenant-migration' } }, // qualified: ControlMap has one too
  cleanup: { label: 'Client clean up', where: { view: 'utility', utilityId: 'client-cleanup' } },
  vanta: { label: 'Vanta → ControlMap', where: { view: 'source', sourceId: 'vanta' } },
  drata: { label: 'Drata → ControlMap', where: { view: 'source', sourceId: 'drata' } },
};
const ISSUE_PLAIN = [
  [/^Not created:.*(firewall|403)/i, 'ScalePad CS refused some of this item’s text, so it was not created. Update the extension (newer versions leave the blocked line out) and create it again.'],
  [/^Not (created|deleted):/i, 'This item did not copy across. See the detail below, then try again.'],
  [/firewall|script line/i, 'The ScalePad CS API refused some text (usually a PowerShell snippet). That line was left out; the full text is still in Propel.'],
  [/not in a state that allows|template was deleted/i, 'This assessment can no longer be changed in ScalePad CS. The next run creates a fresh one.'],
  [/HTTP 40[34]|-> 40[34]/i, 'ScalePad CS would not let this record be changed. It may have been deleted or locked; the next run recreates it if it is gone.'],
  [/session needs refreshing/i, 'The Propel login expired during the run. Open Propel, click anywhere, then retry.'],
  [/2,?500|shortened|truncat/i, 'Text was longer than ScalePad CS allows, so it was shortened. The full text is still in Propel.'],
  [/template.*not (found|exist)|no longer exist/i, 'The item was created without its template, because the template could not be found.'],
  [/no matching (scalepad )?user|default user/i, 'No ScalePad CS user matched this person, so the default user from Settings was used.'],
  [/no matching template question|unmatched/i, 'Some answers had no matching question in the template. They are listed in the assessment\'s internal notes.'],
  [/in use|409/i, 'ScalePad CS refused because the item is still in use.'],
  [/-> 5\d\d|timed out|network/i, 'ScalePad CS had a temporary problem. Retrying usually fixes this.'],
];

function issueExplain(detail) {
  const hit = ISSUE_PLAIN.find(([re]) => re.test(detail || ''));
  return hit ? hit[1] : null;
}

async function loadIssues() {
  try {
    const { [ISSUES_KEY]: list } = await chrome.storage.local.get(ISSUES_KEY);
    state.issues = Array.isArray(list) ? list : [];
  } catch (_e) { state.issues = []; }
  renderIssuesBadge();
}

async function saveIssues() {
  state.issues = (state.issues || []).slice(-500);
  try { await chrome.storage.local.set({ [ISSUES_KEY]: state.issues }); } catch (_e) { /* best effort */ }
  renderIssuesBadge();
  if (state.view === 'issues') renderIssues();
}

/**
 * Replace the issues for one item in one area.
 * entries: [{ severity: 'error'|'warning', detail }]; an empty list marks the item clean.
 */
function setItemIssues(area, item, entries, where) {
  state.issues = (state.issues || []).filter((i) => !(i.area === area && i.item === item));
  const at = new Date().toISOString();
  for (const e of entries || []) {
    if (!e?.detail) continue;
    state.issues.push({ id: area + '|' + item + '|' + state.issues.length + '|' + at, area, item, severity: e.severity || 'warning', detail: String(e.detail), at, where: where || null });
  }
}

/** Small icon for a list row: amber = warnings, red = failed. Opens the issues centre. */
function issueIconFor(area, item) {
  const all = (state.issues || []).filter((i) => i.area === area && i.item === item);
  if (!all.length) return '';
  const list = all.filter((i) => i.severity !== 'info');
  if (!list.length) {
    return h('button', { class: 'row-issue is-info', type: 'button', 'aria-label': all.length + ' automatic adjustment(s) for ' + item, 'data-tip': all.length + ' handled automatically — view details',
      onclick: (e) => { e.preventDefault(); e.stopPropagation(); setView('issues'); } }, icon('check'), h('span', { text: String(all.length) }));
  }
  const errors = list.filter((i) => i.severity === 'error').length;
  const label = errors ? errors + ' failed' + (list.length > errors ? ', ' + (list.length - errors) + ' warning' + (list.length - errors === 1 ? '' : 's') : '')
    : list.length + ' warning' + (list.length === 1 ? '' : 's');
  return h('button', {
    class: 'row-issue' + (errors ? ' is-error' : ''), type: 'button',
    'aria-label': label + ' for ' + item + '. View in Migration issues.', 'data-tip': label + ' — view in Migration issues',
    onclick: (e) => { e.preventDefault(); e.stopPropagation(); state.issuesFilter = 'all'; setView('issues'); },
  }, icon('alert'), h('span', { text: String(list.length) }));
}

function renderIssuesBadge() {
  const badge = $('issuesBadge');
  if (!badge) return;
  const list = (state.issues || []).filter((i) => i.severity !== 'info');
  const errors = list.filter((i) => i.severity === 'error').length;
  badge.hidden = !list.length;
  badge.textContent = list.length > 99 ? '99+' : String(list.length);
  badge.classList.toggle('is-error', errors > 0);
  $('issuesBtn').setAttribute('aria-label', list.length ? 'Migration issues: ' + errors + ' errors, ' + (list.length - errors) + ' warnings' : 'Migration issues: none');
}

function goToIssue(area, where) {
  const w = { ...(ISSUE_AREAS[area]?.where || {}), ...(where || {}) };
  if (w.view === 'utility') { state.utilityId = w.utilityId; setView('utility'); return; }
  if (w.view === 'source') {
    useEngine(w.sourceId);
    if (w.propelTab) state.propel.tab = w.propelTab;
    if (w.step) {
      const open = propelStepsOpen();
      open[w.step] = true;
      if (w.step === 'templates') open.clients = open.clients ?? true;
      try { localStorage.setItem(PROPEL_STEPS_KEY, JSON.stringify(open)); } catch (_e) { /* optional */ }
    }
    setView('source', { sourceId: w.sourceId });
    return;
  }
  setView('home');
}

function formatWhen(iso) {
  const d = new Date(iso);
  const mins = Math.round((Date.now() - d.getTime()) / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return mins + ' min ago';
  if (mins < 1440) return Math.round(mins / 60) + ' h ago';
  return formatDate(iso);
}

function renderIssues() {
  const body = $('issuesBody');
  const all = state.issues || [];
  const list = all.filter((i) => i.severity !== 'info');
  const autoItems = all.filter((i) => i.severity === 'info');
  const filter = state.issuesFilter || 'all';
  const errors = list.filter((i) => i.severity === 'error').length;
  const warnings = list.length - errors;
  clearActionBar();
  const autoSection = autoItems.length ? h('details', { class: 'note-group tier-auto issues-auto' },
    h('summary', {}, h('span', { text: 'Handled automatically' }), h('span', { class: 'note-count', text: String(autoItems.length) })),
    h('p', { class: 'muted small', text: 'Nothing to do here: the tool adjusted these so they could be copied. Kept for your records.' }),
    ...[...new Set(autoItems.map((i) => i.area))].map((area) => h('div', { class: 'auto-group' },
      h('strong', { text: ISSUE_AREAS[area]?.label || area }),
      ...autoItems.filter((i) => i.area === area).map((i) => h('p', { text: i.item + ' — ' + i.detail }))))) : '';
  if (!list.length) {
    body.replaceChildren(h('div', { class: 'card issues-empty' },
      h('span', { class: 'state-icon ok' }, icon('check')),
      h('h2', { class: 'card-title', text: 'Nothing needs attention' }),
      h('p', { class: 'muted', text: autoItems.length ? 'Everything copied across. A few items were adjusted automatically; details are below.' : 'Warnings and failures from migrations and utilities appear here.' })), autoSection);
    return;
  }
  const shown = list.filter((i) => filter === 'all' || i.severity === filter);
  const groups = new Map();
  for (const i of shown.slice().reverse()) {
    if (!groups.has(i.area)) groups.set(i.area, new Map());
    const items = groups.get(i.area);
    if (!items.has(i.item)) items.set(i.item, []);
    items.get(i.item).push(i);
  }
  body.replaceChildren(
    h('div', { class: 'issues-summary' },
      h('span', { class: 'chip chip-danger', text: errors + ' failed' }),
      h('span', { class: 'chip chip-warn', text: warnings + ' worth a look' }),
      h('button', { class: 'link-btn', type: 'button', onclick: async () => { if (confirm('Clear all issues? This only clears this list; nothing in ScalePad CS changes.')) { state.issues = []; await saveIssues(); } } }, 'Clear all')),
    h('div', { class: 'seg seg-3', role: 'tablist', 'aria-label': 'Filter issues' },
      ...[['all', 'All · ' + list.length], ['error', 'Failed · ' + errors], ['warning', 'Worth a look · ' + warnings]].map(([id, label]) => h('button', {
        class: 'seg-btn' + (filter === id ? ' is-active' : ''), type: 'button', role: 'tab', 'aria-selected': String(filter === id),
        onclick: () => { state.issuesFilter = id; renderIssues(); },
      }, label))),
    ...[...groups].map(([area, items]) => h('section', { class: 'issue-group' },
      h('div', { class: 'issue-group-head' },
        h('h2', { text: ISSUE_AREAS[area]?.label || area }),
        h('button', { class: 'btn btn-secondary btn-sm', type: 'button', onclick: () => goToIssue(area) }, 'Go to', icon('chevron'))),
      ...[...items].map(([item, list]) => {
        const entries = list.slice().sort((a, b) => (a.severity === 'error' ? 0 : 1) - (b.severity === 'error' ? 0 : 1));
        const sev = entries.some((e) => e.severity === 'error') ? 'error' : 'warning';
        return h('article', { class: 'issue-card is-' + sev },
          h('div', { class: 'issue-top' },
            h('span', { class: 'issue-sev', 'aria-label': sev === 'error' ? 'Failed' : 'Warning' }, icon('alert')),
            h('strong', { text: item }),
            h('time', { text: formatWhen(entries[0].at), datetime: entries[0].at })),
          h('ul', { class: 'issue-lines' }, ...entries.map((e) => {
            const plain = /^[A-Z][^:]+ \(\d+\)/.test(e.detail) ? null : issueExplain(e.detail);
            return h('li', {}, plain ? h('span', { class: 'issue-plain', text: plain }) : '', h('span', { class: 'issue-detail', text: e.detail }));
          })),
          h('div', { class: 'issue-actions' },
            h('button', { class: 'link-btn', type: 'button', onclick: () => goToIssue(area, entries[0].where) }, 'Open in migration'),
            h('button', { class: 'link-btn muted-link', type: 'button', onclick: async () => { setItemIssues(area, item, []); await saveIssues(); } }, 'Dismiss')));
      }))),
    autoSection);
}

// ---------- utility detail views ----------

function utilityById(id) {
  return UTILITIES.find((u) => u.id === id) || null;
}

async function selectUtility(utility) {
  if (utility.status !== 'ready') {
    showToast(utility.name + ' is coming soon.');
    return;
  }
  state.utilityId = utility.id;
  setView('utility');
  await recordEvent('Opened utility', utility.name);
}

function renderUtility() {
  const utility = utilityById(state.utilityId);
  if (!utility) return setView('utilities');
  const head = [
    h('button', { class: 'back-btn', type: 'button', onclick: () => setView('utilities') }, icon('back'), 'Utilities'),
    h('div', { class: 'detail-head' },
      utilityIcon(utility),
      h('div', { class: 'title' },
        productById(utility.product) ? h('span', { class: 'eyebrow', text: productById(utility.product).name }) : '',
        h('h1', { id: 'utilityTitle', text: utility.name }),
        h('p', { text: utility.description })),
      helpButton(utility.id)),
  ];
  const body = isConnected() ? (UTILITY_RENDERERS[utility.id] || (() => ''))() : connectCallout();
  $('utilityDetail').replaceChildren(...head, isConnected() ? inlineGuide(utility.id) : '', body);
  if (!isConnected()) clearActionBar();
}

const UTILITY_RENDERERS = {
  'client-cleanup': renderCleanup,
  'controlmap-sync': renderControlMapSync,
  'tenant-migration': renderTenantMigration,
  'template-responses': renderTemplateResponses,
  'controlmap-tenant': renderControlMapTenant,
  'psa-send-to-am': renderPsaSendToAm,
};

// ----- Send to Account Manager (PSA ticket → ScalePad CS task) -----
// Sets up, in the customer's PSA, a ticket button that hands a ticket to the client's account team
// as a ScalePad CS task. Halo is built; Autotask and ConnectWise follow (they need a Cloudflare Worker).

const PSA_OPTIONS = [
  { id: 'halo', name: 'Halo PSA', badge: 'HA', logo: '../icons/halo-psa-logo.png', status: 'ready', how: 'Runs entirely inside Halo: a ticket button, an integration and a runbook.' },
  { id: 'autotask', name: 'Autotask PSA', badge: 'AT', logo: '../icons/autotask-logo.png', status: 'ready', how: 'Ticket fields and a webhook, relayed to ScalePad by a small Cloudflare Worker.' },
  { id: 'connectwise', name: 'ConnectWise PSA', badge: 'CW', logo: '../icons/connectwise-psa-logo.png', status: 'planned', how: 'Ticket custom fields and a callback, relayed to ScalePad by a small Cloudflare Worker.' },
];

function psaState() {
  if (!state.psaAm) {
    state.psaAm = { psa: null, status: null, loading: false, busy: false, error: null, url: '', clientId: '', scan: null, roles: null, types: null, workflows: null, plan: null, result: null, removed: null };
  }
  return state.psaAm;
}
const rerenderPsa = () => { if (state.view === 'utility' && state.utilityId === 'psa-send-to-am') renderUtility(); };

async function psaHaloInit() {
  const p = psaState();
  if (p.status || p.loading) return;
  p.loading = true;
  const res = await send({ type: 'HALO_SETUP_STATUS' });
  p.loading = false;
  p.status = res.ok ? res.data : { connected: false };
  rerenderPsa();
  if (p.status.connected) psaHaloScan();
}

async function psaHaloConnect() {
  const p = psaState();
  const url = ($('psaHaloUrl')?.value || '').trim();
  const clientId = ($('psaHaloId')?.value || '').trim();
  const clientSecret = ($('psaHaloSecret')?.value || '').trim();
  if (!url || !clientId || !clientSecret) { p.error = 'Fill in the Halo address, client ID and client secret.'; return rerenderPsa(); }
  let host;
  try { host = new URL(/^https?:\/\//i.test(url) ? url : 'https://' + url).hostname; } catch (_e) { p.error = 'That Halo address is not valid.'; return rerenderPsa(); }
  if (!/\.halopsa\.com$/i.test(host)) { p.error = 'Use your Halo cloud address, for example https://yourcompany.halopsa.com.'; return rerenderPsa(); }
  const granted = await chrome.permissions.request({ origins: ['https://' + host + '/*'] }).catch(() => false);
  if (!granted) { p.error = 'Chrome access to ' + host + ' is needed to set up Halo.'; return rerenderPsa(); }
  p.busy = true; p.error = null; p.url = url; p.clientId = clientId; rerenderPsa();
  const res = await send({ type: 'HALO_SETUP_CONNECT', payload: { url, clientId, clientSecret } });
  p.busy = false;
  if (!res.ok) { p.error = res.error; return rerenderPsa(); }
  p.status = res.data;
  await recordEvent('Connected Halo for Send to Account Manager', res.data.base);
  rerenderPsa();
  psaHaloScan();
}

async function psaHaloScan() {
  const p = psaState();
  p.busy = true; p.error = null; p.plan = null; p.phase = 'Reading Halo and ScalePad CS…'; rerenderPsa();
  const res = await send({ type: 'HALO_SETUP_SCAN' });
  p.busy = false; p.phase = '';
  if (!res.ok) { p.error = res.error; return rerenderPsa(); }
  const s = res.data;
  p.scan = s;
  // Defaults: every ScalePad CS role; ticket types that already carry the field (or Incident); their workflows.
  p.roles = new Set(s.existing.field?.values?.length ? s.roles.filter((r) => s.existing.field.values.includes(r)).concat(s.roles.filter((r) => !s.existing.field.values.includes(r))) : s.roles);
  const preset = s.ticketTypes.filter((t) => t.hasField);
  p.types = new Set((preset.length ? preset : s.ticketTypes.filter((t) => /^incident$/i.test(t.name))).map((t) => t.id));
  p.workflows = new Set(s.ticketTypes.filter((t) => p.types.has(t.id) && t.workflowId).map((t) => t.workflowId));
  rerenderPsa();
}

async function psaHaloRun(dryRun) {
  const p = psaState();
  const payload = { ticketTypeIds: [...p.types], workflowIds: [...p.workflows], roles: [...p.roles], dryRun };
  if (!dryRun && !confirm('Set up the Send to Account Manager button in ' + p.scan.base + '?\n\nThis changes Halo configuration: a ticket field, ' + payload.ticketTypeIds.length + ' ticket type(s), a ticket action, ' + payload.workflowIds.length + ' workflow(s), a custom integration and a runbook. Ticket types and workflows are saved first, and Uninstall removes what this creates.')) return;
  p.busy = true; p.error = null; p.phase = dryRun ? 'Working out the changes…' : 'Setting up Halo…'; rerenderPsa();
  const res = await send({ type: 'HALO_SETUP_RUN', payload });
  p.busy = false; p.phase = '';
  if (!res.ok) { p.error = res.error; return rerenderPsa(); }
  if (dryRun) p.plan = res.data; else {
    p.result = res.data; p.plan = null;
    await recordEvent('Set up Send to Account Manager in Halo', p.scan.base);
    await psaHaloScan();
  }
  rerenderPsa();
}

async function psaHaloUninstall() {
  const p = psaState();
  if (!confirm('Remove the Send to Account Manager setup this utility created in ' + p.scan.base + '?\n\nThe trigger, runbook, integration, button and role field it created are deleted, and the field and button are taken off the ticket types and workflows it changed. Tasks already created in ScalePad CS stay.')) return;
  p.busy = true; p.error = null; p.phase = 'Removing…'; rerenderPsa();
  const res = await send({ type: 'HALO_SETUP_UNINSTALL' });
  p.busy = false; p.phase = '';
  if (!res.ok) { p.error = res.error; return rerenderPsa(); }
  p.removed = res.data; p.result = null;
  await psaHaloScan();
}

// --- Autotask: three ticket fields + a Cloudflare Worker that registers its own webhook ---

function atState() {
  if (!state.psaAt) state.psaAt = { status: null, loading: false, busy: false, error: null, form: { webUrl: 'https://ww2.autotask.net', worker: 'scalepad-cs-autotask' }, scan: null, roles: null, plan: null, result: null, health: null, removed: null, phase: '' };
  return state.psaAt;
}

async function atInit() {
  const a = atState();
  if (a.status || a.loading) return;
  a.loading = true;
  const res = await send({ type: 'AT_SETUP_STATUS' });
  a.loading = false;
  a.status = res.ok ? res.data : { connected: false };
  rerenderPsa();
  if (a.status.connected) atScanRun();
}

async function atConnectRun() {
  const a = atState();
  const v = (id) => ($(id)?.value || '').trim();
  const payload = { username: v('atUser'), secret: v('atSecret'), integrationCode: v('atCode'), webUrl: v('atWeb') || 'https://ww2.autotask.net', cfAccount: v('cfAccount'), cfToken: v('cfToken'), worker: v('cfWorker') || 'scalepad-cs-autotask' };
  a.form = { ...a.form, username: payload.username, integrationCode: payload.integrationCode, webUrl: payload.webUrl, cfAccount: payload.cfAccount, worker: payload.worker };
  const granted = await chrome.permissions.request({ origins: ['https://*.autotask.net/*', 'https://api.cloudflare.com/*', 'https://*.workers.dev/*'] }).catch(() => false);
  if (!granted) { a.error = 'Chrome access to Autotask, Cloudflare and workers.dev is needed.'; return rerenderPsa(); }
  a.busy = true; a.error = null; a.phase = 'Checking Autotask and Cloudflare…'; rerenderPsa();
  const res = await send({ type: 'AT_SETUP_CONNECT', payload });
  a.busy = false; a.phase = '';
  if (!res.ok) { a.error = res.error; return rerenderPsa(); }
  a.status = res.data;
  await recordEvent('Connected Autotask for Send to Account Manager', res.data.zone);
  rerenderPsa();
  atScanRun();
}

async function atScanRun() {
  const a = atState();
  a.busy = true; a.error = null; a.plan = null; a.phase = 'Reading Autotask, Cloudflare and ScalePad CS…'; rerenderPsa();
  const res = await send({ type: 'AT_SETUP_SCAN' });
  a.busy = false; a.phase = '';
  if (!res.ok) { a.error = res.error; return rerenderPsa(); }
  a.scan = res.data;
  a.roles = new Set(res.data.roles);
  rerenderPsa();
}

async function atRun(dryRun) {
  const a = atState();
  if (!dryRun && !confirm('Set up Send to Account Manager for Autotask?\n\nThis creates up to three ticket fields in Autotask (Autotask cannot delete fields later, only switch them off), deploys the Worker "' + (a.form.worker || 'scalepad-cs-autotask') + '" to your Cloudflare account, and registers a ticket webhook.')) return;
  a.busy = true; a.error = null; a.phase = dryRun ? 'Working out the changes…' : 'Setting up… deploying the Worker can take a minute.'; rerenderPsa();
  const res = await send({ type: 'AT_SETUP_RUN', payload: { roles: [...a.roles], dryRun } });
  a.busy = false; a.phase = '';
  if (!res.ok) { a.error = res.error; return rerenderPsa(); }
  if (dryRun) a.plan = res.data; else { a.result = res.data; a.plan = null; await recordEvent('Set up Send to Account Manager in Autotask', res.data.workerUrl); await atScanRun(); }
  rerenderPsa();
}

async function atHealthRun() {
  const a = atState();
  a.busy = true; a.error = null; a.phase = 'Checking the Worker…'; rerenderPsa();
  const res = await send({ type: 'AT_SETUP_HEALTH' });
  a.busy = false; a.phase = '';
  if (!res.ok) a.error = res.error; else a.health = res.data;
  rerenderPsa();
}

async function atUninstallRun() {
  const a = atState();
  if (!confirm('Remove the Autotask setup this utility created?\n\nThe ticket webhook and the Cloudflare Worker are deleted. Autotask cannot delete ticket fields, so the fields it created are switched off instead. Tasks already in ScalePad CS stay.')) return;
  a.busy = true; a.error = null; a.phase = 'Removing…'; rerenderPsa();
  const res = await send({ type: 'AT_SETUP_UNINSTALL' });
  a.busy = false; a.phase = '';
  if (!res.ok) { a.error = res.error; return rerenderPsa(); }
  a.removed = res.data; a.result = null;
  atScanRun();
}

function renderPsaAutotask() {
  const a = atState();
  if (!a.status) queueMicrotask(atInit);
  const connected = !!a.status?.connected;
  const input = (id, label, type, value, placeholder, help) => h('div', { class: 'field' },
    h('label', { class: 'field-label', for: id, text: label }),
    h('input', { id, class: 'input', type, autocomplete: 'off', spellcheck: 'false', value: value || '', placeholder: placeholder || '' }),
    help ? h('span', { class: 'field-help', text: help }) : '');

  const before = guideCard('at-before', { remember: true });

  const connectCard = h('section', { class: 'card' },
    h('h2', { class: 'card-title', text: connected ? 'Autotask and Cloudflare connected' : 'Connect Autotask and Cloudflare' }),
    connected
      ? h('div', {}, h('p', { class: 'muted', text: 'Worker: ' + (a.scan?.workerUrl || a.status.workerUrl || a.status.worker) + ' · kept for this browser session only.' }),
        h('div', { class: 'btn-row' },
          h('button', { class: 'btn btn-secondary btn-sm', type: 'button', disabled: a.busy, onclick: atScanRun }, 'Check again'),
          h('button', { class: 'link-btn', type: 'button', onclick: async () => { await send({ type: 'AT_SETUP_DISCONNECT' }); state.psaAt = null; rerenderPsa(); } }, 'Disconnect')))
      : h('div', {},
        input('atUser', 'Autotask API username (key)', 'text', a.form.username),
        input('atSecret', 'Autotask API secret', 'password'),
        input('atCode', 'API tracking identifier', 'text', a.form.integrationCode, '', 'The Tracking Identifier, not the integration name.'),
        input('atWeb', 'Autotask web address', 'url', a.form.webUrl, 'https://ww2.autotask.net', 'Used for the link back to each ticket.'),
        input('cfAccount', 'Cloudflare account ID', 'text', a.form.cfAccount),
        input('cfToken', 'Cloudflare API token', 'password', '', '', 'Kept in memory for this browser session only.'),
        input('cfWorker', 'Worker name', 'text', a.form.worker, 'scalepad-cs-autotask'),
        h('button', { class: 'btn btn-primary btn-block', type: 'button', disabled: a.busy, onclick: atConnectRun }, a.busy ? 'Connecting…' : 'Connect')));

  const s = a.scan;
  const readiness = connected && s ? h('section', { class: 'card' },
    h('h2', { class: 'card-title', text: 'Readiness' }),
    h('p', { class: 'muted small', text: 'Each task is created on the ScalePad CS client with the same name as the ticket’s Autotask company (exact match, then ignoring capitals).' }),
    h('p', {}, h('strong', { text: s.pairing.paired + ' of ' + s.pairing.companies }), ' active Autotask companies match a ScalePad CS client.'),
    s.pairing.unpaired.length ? h('details', { class: 'q-weights' }, h('summary', {}, s.pairing.unpaired.length + ' with no ScalePad CS client of that name'), h('p', { class: 'muted small', text: s.pairing.unpaired.slice(0, 60).join(' · ') })) : '',
    h('p', { class: 'muted small', style: 'margin-top:8px', text: 'Already there: ' + ([s.existing.udfs.role && 'role field', s.existing.udfs.note && 'note field', s.existing.udfs.send && 'trigger field', s.existing.worker && 'Worker'].filter(Boolean).join(', ') || 'nothing yet') + '.' }),
    h('div', { class: 'field' }, h('span', { class: 'field-label', text: 'Roles in the dropdown' }),
      h('div', { class: 'type-grid' }, ...s.roles.map((r) => {
        const box = h('input', { type: 'checkbox' });
        box.checked = a.roles.has(r);
        box.addEventListener('change', () => { box.checked ? a.roles.add(r) : a.roles.delete(r); a.plan = null; });
        return h('label', { class: 'toggle-chip' }, box, r);
      })),
      h('span', { class: 'field-help', text: 'Your ScalePad CS account-team roles. Values already in an existing dropdown are kept.' })),
    h('div', { class: 'btn-row' },
      h('button', { class: 'btn btn-secondary', type: 'button', disabled: a.busy || !a.roles.size, onclick: () => atRun(true) }, 'Preview'),
      h('button', { class: 'btn btn-primary', type: 'button', disabled: a.busy || !a.plan, onclick: () => atRun(false) }, 'Set up'),
      s.existing.installedByUtility ? h('button', { class: 'btn btn-secondary', type: 'button', disabled: a.busy, onclick: atHealthRun }, 'Health check') : '',
      s.existing.installedByUtility ? h('button', { class: 'btn btn-secondary', type: 'button', disabled: a.busy, onclick: atUninstallRun }, 'Uninstall') : '')) : '';

  const box = (title, data) => h('div', { class: 'callout callout-info', style: 'display:block' }, icon('check'), h('div', {}, h('strong', { text: title }),
    h('ul', { class: 'run-warnings' }, ...data.plan.map((x) => h('li', { text: x.step + ': ' + x.what }))),
    ...(data.notes || []).map((n) => h('p', { class: 'muted small', text: n }))));
  const flag = (v) => (v === true ? '✓' : v === false ? '✗' : String(v));
  const healthBox = (hd) => hd ? h('div', { class: 'callout callout-info', style: 'display:block' }, h('strong', { text: 'Worker health' }),
    h('p', { class: 'muted small', text: 'Secrets loaded: ' + flag(Object.values(hd.secrets || {}).every(Boolean)) + ' · Autotask: ' + flag(hd.autotaskOk) + ' · ScalePad: ' + flag(hd.scalepadOk) + (hd.match !== undefined ? ' · Client match: ' + (hd.match ? hd.match.label : 'none') : '') })) : '';

  const after = a.result ? guideCard('at-finish', { remember: true }) : '';

  return h('div', {},
    before, connectCard, readiness,
    a.plan ? box('Preview: nothing has been changed yet', a.plan) : '',
    a.result ? box('Set up complete', a.result) : '',
    a.result ? healthBox(a.result.health) : '',
    a.result?.setup ? h('p', { class: 'muted small', text: 'Webhook ' + (a.result.setup.webhookId || '?') + (a.result.setup.created ? ' created' : ' reused') + ' · trigger subscribed: ' + flag(a.result.setup.udfSubscribed) + ' · active: ' + flag(a.result.setup.active) }) : '',
    healthBox(a.health),
    after,
    a.removed ? h('div', { class: 'callout callout-info', style: 'display:block' }, h('strong', { text: 'Removed' }), h('ul', { class: 'run-warnings' }, ...a.removed.done.map((d) => h('li', { text: d })), ...a.removed.errors.map((e) => h('li', { text: e })))) : '',
    a.busy && a.phase ? h('p', { class: 'muted small', 'aria-live': 'polite', text: a.phase }) : '',
    a.error ? h('div', { class: 'callout callout-warn' }, icon('alert'), h('div', { text: a.error })) : '');
}

function renderPsaSendToAm() {
  const p = psaState();
  const picker = h('section', { class: 'card' },
    h('h2', { class: 'card-title', text: 'Which PSA?' }),
    h('p', { class: 'muted', text: 'A technician clicks a button on a ticket, writes a note and picks a role. The ticket becomes a ScalePad CS task on the matching client, assigned to the person in that role on the client’s account team.' }),
    h('div', { class: 'client-list', style: 'margin-top:10px' }, ...PSA_OPTIONS.map((o) => h('button', {
      class: 'source-card' + (p.psa === o.id ? ' is-detected' : ''), type: 'button', disabled: o.status !== 'ready',
      onclick: () => { p.psa = o.id; rerenderPsa(); },
    }, makeLogo({ logo: o.logo, fallback: o.badge }),
    h('span', {}, h('strong', { text: o.name }), h('small', { text: o.how })),
    statusChip(o.status)))));
  if (p.psa === 'autotask') return h('div', {}, picker, renderPsaAutotask());
  if (p.psa !== 'halo') return h('div', {}, picker);
  if (!p.status) queueMicrotask(psaHaloInit);
  const connected = !!p.status?.connected;

  const connectCard = h('section', { class: 'card' },
    h('h2', { class: 'card-title', text: connected ? 'Halo connected' : 'Connect Halo' }),
    connected
      ? h('div', {}, h('p', { class: 'muted', text: p.status.base + ' · connection kept for this browser session only.' }),
        h('div', { class: 'btn-row' },
          h('button', { class: 'btn btn-secondary btn-sm', type: 'button', disabled: p.busy, onclick: psaHaloScan }, 'Check again'),
          h('button', { class: 'link-btn', type: 'button', onclick: async () => { await send({ type: 'HALO_SETUP_DISCONNECT' }); state.psaAm = null; rerenderPsa(); } }, 'Disconnect')))
      : h('div', {},
        h('div', { class: 'field' }, h('label', { class: 'field-label', for: 'psaHaloUrl', text: 'Halo address' }),
          h('input', { id: 'psaHaloUrl', class: 'input', type: 'url', placeholder: 'https://yourcompany.halopsa.com', value: p.url })),
        h('div', { class: 'field' }, h('label', { class: 'field-label', for: 'psaHaloId', text: 'Client ID' }),
          h('input', { id: 'psaHaloId', class: 'input', type: 'text', autocomplete: 'off', spellcheck: 'false', value: p.clientId })),
        h('div', { class: 'field' }, h('label', { class: 'field-label', for: 'psaHaloSecret', text: 'Client secret' }),
          h('input', { id: 'psaHaloSecret', class: 'input', type: 'password', autocomplete: 'off', spellcheck: 'false' }),
          h('span', { class: 'field-help', text: 'Kept in memory for this browser session only. The ScalePad API key in Settings is what Halo will use to create tasks, so it must belong to the ScalePad account that holds these clients.' })),
        h('button', { class: 'btn btn-primary btn-block', type: 'button', disabled: p.busy, onclick: psaHaloConnect }, p.busy ? 'Connecting…' : 'Connect Halo')));

  const s = p.scan;
  const chips = (items, set, label, onToggle) => h('div', { class: 'type-grid' }, ...items.map((it) => {
    const box = h('input', { type: 'checkbox' });
    box.checked = set.has(it.value);
    box.addEventListener('change', () => { box.checked ? set.add(it.value) : set.delete(it.value); p.plan = null; if (onToggle) onToggle(it, box.checked); rerenderPsa(); });
    return h('label', { class: 'toggle-chip', title: it.title || '' }, box, it.label);
  }));
  const readiness = connected && s ? h('section', { class: 'card' },
    h('h2', { class: 'card-title', text: 'Readiness' }),
    h('p', { class: 'muted small', text: 'Each task is created on the ScalePad CS client whose name matches the ticket’s Halo client exactly. This check uses the same lookup the button will.' }),
    h('p', {}, h('strong', { text: s.pairing.paired + ' of ' + (s.pairing.paired + s.pairing.nearMiss.length + s.pairing.unpaired.length) }), ' active Halo clients match a ScalePad CS client.'),
    s.pairing.nearMiss.length ? h('div', { class: 'callout callout-warn', style: 'display:block' }, h('strong', { text: 'Differ only in capitals or spacing (won’t pair until renamed): ' }),
      s.pairing.nearMiss.slice(0, 12).map((x) => x.halo + ' ↔ ' + x.scalepad).join(' · ')) : '',
    s.pairing.unpaired.length ? h('details', { class: 'q-weights' }, h('summary', {}, s.pairing.unpaired.length + ' Halo client(s) with no ScalePad CS client of that name'),
      h('p', { class: 'muted small', text: s.pairing.unpaired.join(' · ') })) : '',
    h('p', { class: 'muted small', style: 'margin-top:8px', text: 'Already in Halo: ' + [
      s.existing.field ? 'role field' : null, s.existing.action ? 'button' : null, s.existing.integration ? 'ScalePad API integration' : null, s.existing.runbook ? 'runbook' : null,
    ].filter(Boolean).join(', ') + (s.existing.field || s.existing.action || s.existing.integration || s.existing.runbook ? '. These are reused, not duplicated.' : 'nothing yet.') }),
    h('div', { class: 'field' }, h('span', { class: 'field-label', text: 'Roles in the dropdown' }),
      chips(s.roles.map((r) => ({ value: r, label: r })), p.roles),
      h('span', { class: 'field-help', text: 'Your ScalePad CS account-team roles, spelled exactly as ScalePad has them, so the runbook can find the person in each role.' })),
    h('div', { class: 'field' }, h('span', { class: 'field-label', text: 'Ticket types that get the button' }),
      chips(s.ticketTypes.map((t) => ({ value: t.id, label: t.name + (t.hasField ? ' ✓' : '') })), p.types, null, (it, on) => {
        const t = s.ticketTypes.find((x) => x.id === it.value);
        if (on && t?.workflowId) p.workflows.add(t.workflowId);
      }),
      h('span', { class: 'field-help', text: 'The role field is added to each of these. ✓ means it is already there.' })),
    h('div', { class: 'field' }, h('span', { class: 'field-label', text: 'Workflows that allow the button' }),
      chips(s.workflows.map((w) => ({ value: w.id, label: w.name })), p.workflows),
      h('span', { class: 'field-help', text: 'Picked from the ticket types above. The button is allowed on each workflow’s start step.' })),
    h('div', { class: 'btn-row' },
      h('button', { class: 'btn btn-secondary', type: 'button', disabled: p.busy || !p.types.size || !p.roles.size, onclick: () => psaHaloRun(true) }, 'Preview'),
      h('button', { class: 'btn btn-primary', type: 'button', disabled: p.busy || !p.plan, onclick: () => psaHaloRun(false) }, 'Set up'),
      s.existing.installedByUtility ? h('button', { class: 'btn btn-secondary', type: 'button', disabled: p.busy, onclick: psaHaloUninstall }, 'Uninstall') : '')) : '';

  const planBox = (title, data) => h('div', { class: 'callout callout-info', style: 'display:block' }, icon('check'),
    h('div', {}, h('strong', { text: title }),
      h('ul', { class: 'run-warnings' }, ...data.plan.map((x) => h('li', { text: x.step + ': ' + x.what }))),
      ...(data.notes || []).map((n) => h('p', { class: 'muted small', text: n }))));

  const testCard = p.result ? guideCard('halo-test', { remember: true }) : '';

  return h('div', {},
    picker,
    connected ? '' : guideCard('halo-connect', { remember: true }),
    connectCard,
    readiness,
    p.plan ? planBox('Preview: nothing has been changed yet', p.plan) : '',
    p.result ? planBox('Set up complete', p.result) : '',
    testCard,
    p.removed ? h('div', { class: 'callout callout-info', style: 'display:block' }, h('strong', { text: 'Removed' }),
      h('ul', { class: 'run-warnings' }, ...p.removed.done.map((d) => h('li', { text: d })), ...p.removed.errors.map((e) => h('li', { text: e })))) : '',
    p.busy && p.phase ? h('p', { class: 'muted small', 'aria-live': 'polite', text: p.phase }) : '',
    p.error ? h('div', { class: 'callout callout-warn' }, icon('alert'), h('div', { text: p.error })) : '');
}

// ----- ControlMap tenant migration -----
// Same two-key shape as the ScalePad CS tenant migration. What differs is that every ControlMap
// object is client-scoped, so the client pairing is the first step rather than an option, and
// that several things a record names — frameworks, users, control sets — cannot be created
// through the API, so the preflight exists to say so before anything is written.

const CMT_OBJECTS = {
  controls: 'Controls',
  policies: 'Policies',
  procedures: 'Procedures',
  governance: 'Governance',
  assessmentAnswers: 'Assessment answers',
};

function cmtState() {
  if (!state.cmTenant) {
    state.cmTenant = {
      keyed: false, clients: null, loading: false, error: null,
      sourceId: '', destId: '', objects: new Set(Object.keys(CMT_OBJECTS)),
      preflight: null, busy: false, phase: '', result: null, dryRun: null,
    };
  }
  return state.cmTenant;
}

const rerenderCmt = () => {
  if (state.view === 'utility' && state.utilityId === 'controlmap-tenant') renderUtility();
};

async function cmtSaveKey() {
  const input = $('cmtKeyInput');
  const apiKey = input?.value.trim();
  const t = cmtState();
  t.busy = true;
  t.error = null;
  rerenderCmt();
  const res = await send({ type: 'TENANT_SET_SOURCE_KEY', apiKey, probe: 'controlmap' });
  t.busy = false;
  if (!res.ok) { t.error = res.error || 'That key was not accepted for ControlMap.'; return rerenderCmt(); }
  t.keyed = true;
  if (res.data?.sameTenant) t.error = 'That is the same key as the destination — source and destination would be the same tenant.';
  t.clients = null;
  rerenderCmt();
  cmtLoadClients();
}

async function cmtLoadClients() {
  const t = cmtState();
  if (t.loading) return;
  t.loading = true;
  t.error = null;
  rerenderCmt();
  const res = await send({ type: 'CMT_CLIENTS' });
  t.loading = false;
  if (!res.ok) { t.error = res.error; return rerenderCmt(); }
  t.clients = res.data;
  // Offer the obvious pairing, which the user can override.
  if (!t.sourceId && t.clients.source?.length) t.sourceId = t.clients.source[0].id;
  cmtAutoMatch();
  rerenderCmt();
}

function cmtAutoMatch() {
  const t = cmtState();
  const src = (t.clients?.source || []).find((c) => c.id === t.sourceId);
  if (!src || t.destId) return;
  const hit = (t.clients?.dest || []).find((c) => window.Propel.normName(c.name) === window.Propel.normName(src.name));
  if (hit) t.destId = hit.id;
}

async function cmtRunPreflight() {
  const t = cmtState();
  if (!t.sourceId || !t.destId) { t.error = 'Choose a source client and a destination client first.'; return rerenderCmt(); }
  t.busy = true;
  t.error = null;
  t.preflight = null;
  t.result = null;
  rerenderCmt();
  const res = await send({ type: 'CMT_PREFLIGHT', payload: { sourceClientId: t.sourceId, destClientId: t.destId } });
  t.busy = false;
  if (!res.ok) t.error = res.error; else t.preflight = res.data;
  rerenderCmt();
}

async function cmtRun(dryRun) {
  const t = cmtState();
  const src = (t.clients?.source || []).find((c) => c.id === t.sourceId);
  const dst = (t.clients?.dest || []).find((c) => c.id === t.destId);
  if (!src || !dst || !t.objects.size) return;
  if (!dryRun && !confirm('Copy ' + [...t.objects].map((k) => CMT_OBJECTS[k]).join(', ') + '\n\nfrom "' + src.name + '" into "' + dst.name + '"?\n\nThis creates records in the destination ControlMap tenant.')) return;
  t.busy = true;
  t.error = null;
  t.phase = 'starting…';
  if (dryRun) t.dryRun = null; else t.result = null;
  rerenderCmt();
  const res = await send({ type: 'CMT_MIGRATE_CLIENT', payload: {
    source: { id: src.id, name: src.name }, dest: { id: dst.id, name: dst.name },
    objects: [...t.objects], dryRun: !!dryRun,
  } });
  t.busy = false;
  t.phase = '';
  if (!res.ok) { t.error = res.error; return rerenderCmt(); }
  if (dryRun) t.dryRun = res.data; else { t.result = res.data; await recordEvent('ControlMap tenant migration', src.name + ' → ' + dst.name); }
  rerenderCmt();
}

function cmtCountsBlock(title, data) {
  const rows = Object.entries(data.counts || {});
  return h('div', { class: 'callout callout-info', style: 'display:block' }, icon('check'),
    h('div', {},
      h('strong', { text: title }),
      rows.length
        ? h('div', { class: 'client-list', style: 'margin-top:6px' }, ...rows.map(([k, c]) => h('div', { class: 'review-item' },
          h('span', { class: 'review-main' }, h('strong', { text: CMT_OBJECTS[k] || k }),
            h('small', { text: c.created + ' created · ' + c.updated + ' updated · ' + c.skipped + ' skipped · ' + c.failed + ' failed' })))))
        : h('p', { class: 'muted small', text: 'Nothing matched the selected types.' }),
      ...(data.notes || []).map((n) => h('p', { class: 'muted small', text: n })),
      ...(data.errors || []).slice(0, 10).map((e) => h('p', { class: 'muted small', text: e })),
      (data.errors || []).length > 10 ? h('p', { class: 'muted small', text: '…and ' + (data.errors.length - 10) + ' more.' }) : ''));
}

function renderControlMapTenant() {
  const t = cmtState();
  const clientSelect = (which, value) => {
    const select = h('select', { class: 'input', 'aria-label': which === 'source' ? 'Source client' : 'Destination client' });
    select.appendChild(h('option', { value: '', text: 'Select a client…' }));
    for (const c of t.clients?.[which] || []) select.appendChild(h('option', { value: c.id, text: c.name }));
    select.value = value || '';
    select.addEventListener('change', () => {
      if (which === 'source') { t.sourceId = select.value; t.destId = ''; cmtAutoMatch(); } else t.destId = select.value;
      t.preflight = null; t.dryRun = null; t.result = null;
      rerenderCmt();
    });
    return select;
  };

  const keyInput = h('input', { id: 'cmtKeyInput', class: 'input', type: 'password', autocomplete: 'off', spellcheck: 'false', placeholder: 'Source tenant ControlMap API key' });

  return h('div', {},
    h('section', { class: 'card' },
      h('h2', { class: 'card-title', text: 'Source tenant' }),
      h('p', { class: 'muted', text: 'Paste the API key for the tenant you are copying from. It is kept for this browser session only. The destination is the tenant whose key is saved in Settings.' }),
      h('div', { class: 'field', style: 'margin-top:10px' }, keyInput),
      h('div', { class: 'btn-row' },
        h('button', { class: 'btn btn-primary', type: 'button', disabled: t.busy, onclick: cmtSaveKey }, t.busy ? 'Checking…' : 'Save & Test'),
        t.keyed ? h('button', { class: 'btn btn-secondary', type: 'button', disabled: t.busy, onclick: () => { t.clients = null; cmtLoadClients(); } }, 'Reload clients') : '')),

    t.clients ? h('section', { class: 'card' },
      h('h2', { class: 'card-title', text: 'Client pair' }),
      h('p', { class: 'muted', text: 'Every ControlMap record belongs to a client, so a run copies one client into one client.' }),
      h('div', { class: 'field', style: 'margin-top:10px' }, h('label', { class: 'field-label', text: 'From (source tenant)' }), clientSelect('source', t.sourceId)),
      h('div', { class: 'field' }, h('label', { class: 'field-label', text: 'Into (destination tenant)' }), clientSelect('dest', t.destId)),
      h('div', { style: 'margin-top:10px' }, ...Object.entries(CMT_OBJECTS).map(([key, label]) => {
        const box = h('input', { type: 'checkbox', disabled: t.busy });
        box.checked = t.objects.has(key);
        box.addEventListener('change', () => { box.checked ? t.objects.add(key) : t.objects.delete(key); rerenderCmt(); });
        return h('label', { class: 'toggle-chip' }, box, label);
      })),
      h('div', { class: 'btn-row' },
        h('button', { class: 'btn btn-secondary', type: 'button', disabled: t.busy || !t.sourceId || !t.destId, onclick: cmtRunPreflight }, t.busy ? 'Working…' : 'Check readiness'),
        h('button', { class: 'btn btn-secondary', type: 'button', disabled: t.busy || !t.preflight, onclick: () => cmtRun(true) }, 'Dry run'),
        h('button', { class: 'btn btn-primary', type: 'button', disabled: t.busy || !t.dryRun, onclick: () => cmtRun(false) }, 'Migrate'))) : '',

    t.preflight ? h('div', { class: 'callout callout-info', style: 'display:block' }, icon('alert'),
      h('div', {},
        h('strong', { text: 'In the source client' }),
        h('p', { class: 'muted small', text: Object.entries(t.preflight.counts).map(([k, n]) => n + ' ' + (CMT_OBJECTS[k] || k).toLowerCase()).join(' · ') }),
        t.preflight.missing.frameworks.length ? h('p', { class: 'muted small', text: 'Frameworks missing in the destination: ' + t.preflight.missing.frameworks.join(', ') }) : '',
        t.preflight.missing.controlSets.length ? h('p', { class: 'muted small', text: 'Control sets missing in the destination: ' + t.preflight.missing.controlSets.join(', ') }) : '',
        t.preflight.missing.controlFamilies.length ? h('p', { class: 'muted small', text: 'Control families missing in the destination: ' + t.preflight.missing.controlFamilies.join(', ') }) : '',
        ...(t.preflight.notes || []).map((n) => h('p', { class: 'muted small', text: n })))) : '',

    t.dryRun ? cmtCountsBlock('Dry run — nothing was written', t.dryRun) : '',
    t.result ? cmtCountsBlock('Migration complete', t.result) : '',
    t.busy && t.phase ? h('p', { class: 'muted small', text: t.phase }) : '',
    t.error ? h('div', { class: 'callout callout-warn' }, icon('alert'), h('div', { text: t.error })) : '');
}

// ----- Template response types -----
// Adds one response (criterion) to every question of an assessment template that lacks it.
// The payload is the template's own GET echoed back with ids intact, so nothing else moves
// and the answers already recorded against each criterion stay attached.

function templateResponseState() {
  if (!state.tplResponses) {
    state.tplResponses = {
      list: null, loading: false, templateId: '', template: null,
      label: '', choices: null, description: '', publicComment: '', internalComment: '',
      preview: null, busy: false, error: null, done: null, backedUp: false,
    };
  }
  return state.tplResponses;
}

const rerenderTemplateResponses = () => {
  if (state.view === 'utility' && state.utilityId === 'template-responses') renderUtility();
};

function currentResponseLabels(template) {
  // label -> { options, wordings }: a label can appear more than once per question with different wording.
  const counts = new Map();
  for (const category of template?.categories || []) {
    for (const question of category.questions || []) {
      for (const criterion of question.criteria || []) {
        const entry = counts.get(criterion.label_enum) || { options: 0, wordings: new Set() };
        entry.options++;
        entry.wordings.add(String(criterion.description || '').trim().toLowerCase());
        counts.set(criterion.label_enum, entry);
      }
    }
  }
  return [...counts.entries()].map(([name, e]) => [name, e.options, e.wordings.size]).sort((a, b) => b[1] - a[1]);
}

async function loadTemplateResponseTemplate(id) {
  const t = templateResponseState();
  t.templateId = id;
  t.template = null;
  t.preview = null;
  t.done = null;
  t.backedUp = false;
  t.error = null;
  if (!id) return rerenderTemplateResponses();
  t.busy = true;
  rerenderTemplateResponses();
  const res = await send({ type: 'TEMPLATE_GET', payload: { templateId: id } });
  t.busy = false;
  if (!res.ok) t.error = res.error;
  else { t.template = res.data.template; t.choices = res.data.choices; t.label = ''; }
  rerenderTemplateResponses();
}

function downloadTemplateBackup() {
  const t = templateResponseState();
  if (!t.template) return;
  const a = h('a', {
    href: URL.createObjectURL(new Blob([JSON.stringify(t.template, null, 2)], { type: 'application/json' })),
    download: 'assessment-template-' + t.templateId + '-' + new Date().toISOString().slice(0, 10) + '.json',
  });
  document.body.appendChild(a);
  a.click();
  a.remove();
  t.backedUp = true;
  rerenderTemplateResponses();
}

async function previewTemplateResponse() {
  const t = templateResponseState();
  if (!t.label.trim()) { t.error = 'Choose a response to add.'; return rerenderTemplateResponses(); }
  t.busy = true;
  t.error = null;
  t.done = null;
  rerenderTemplateResponses();
  const res = await send({ type: 'TEMPLATE_ADD_RESPONSE', payload: {
    templateId: t.templateId, labelEnum: t.label.trim(), description: t.description.trim(),
    defaultPublicComment: t.publicComment.trim(), defaultInternalComment: t.internalComment.trim(), apply: false,
  } });
  t.busy = false;
  if (!res.ok) t.error = res.error; else t.preview = res.data.stats;
  rerenderTemplateResponses();
}

async function applyTemplateResponse() {
  const t = templateResponseState();
  if (!t.preview?.added) return;
  if (!confirm('Add the response "' + t.label.trim() + '" to ' + t.preview.added + ' question(s) in "' + (t.template?.title || '') + '"?\n\n'
    + 'Existing questions, criteria and their ids are kept, so answers already recorded stay attached. This writes to ScalePad CS.')) return;
  t.busy = true;
  t.error = null;
  rerenderTemplateResponses();
  const res = await send({ type: 'TEMPLATE_ADD_RESPONSE', payload: {
    templateId: t.templateId, labelEnum: t.label.trim(), description: t.description.trim(),
    defaultPublicComment: t.publicComment.trim(), defaultInternalComment: t.internalComment.trim(), apply: true,
  } });
  t.busy = false;
  if (!res.ok) { t.error = res.error; return rerenderTemplateResponses(); }
  t.done = res.data.stats;
  t.preview = null;
  await recordEvent('Added a template response type', t.label.trim() + ' → ' + (t.template?.title || ''));
  showToast('Added "' + t.label.trim() + '" to ' + res.data.stats.added + ' question' + (res.data.stats.added === 1 ? '' : 's') + '.');
  await loadTemplateResponseTemplate(t.templateId);
}

/**
 * ScalePad's response labels are a closed vocabulary per label type, so this is a choice, not
 * free text. A question can carry the same label more than once (two Acceptable Risk options
 * with different wording), so labels already in the template stay selectable and are marked.
 */
function labelPicker(t) {
  const options = t.choices?.options || [];
  const select = h('select', { class: 'input', 'aria-label': 'Response to add' });
  select.appendChild(h('option', { value: '', text: options.length ? 'Select a response…' : 'No responses available' }));
  for (const option of options) {
    select.appendChild(h('option', {
      value: option.labelEnum,
      text: option.display + (option.alreadyUsed ? ' — in use, adds another option' : ''),
    }));
  }
  select.value = t.label;
  select.addEventListener('change', () => { t.label = select.value; t.preview = null; rerenderTemplateResponses(); });
  const picked = options.find((o) => o.labelEnum === t.label);
  return h('div', { class: 'field' },
    h('label', { class: 'field-label', text: 'Response to add' }), select,
    h('span', { class: 'field-help', text: !options.length
      ? 'Could not read the available responses from ScalePad.'
      : picked?.alreadyUsed
        ? 'This template already uses ' + picked.display + '. Give this one a different description and it’s added as an extra option next to the existing one.'
        : 'ScalePad defines these for the ' + (t.choices.labelTypes.join(', ') || 'default') + ' label set. A label already in use can be added again with different wording.' }));
}

function renderTemplateResponses() {
  const t = templateResponseState();
  if (!t.list && !t.loading) {
    t.loading = true;
    queueMicrotask(async () => {
      const res = await send({ type: 'LIST_TEMPLATE_TITLES' });
      t.loading = false;
      t.list = res.ok ? res.data : [];
      if (!res.ok) t.error = res.error;
      rerenderTemplateResponses();
    });
  }

  const select = h('select', { class: 'input', 'aria-label': 'Assessment template' });
  select.appendChild(h('option', { value: '', text: t.loading ? 'Loading templates…' : 'Select a template…' }));
  for (const tpl of t.list || []) select.appendChild(h('option', { value: tpl.id, text: tpl.title }));
  select.value = t.templateId;
  select.addEventListener('change', () => loadTemplateResponseTemplate(select.value));

  const field = (label, key, placeholder, help) => {
    const input = h('input', { class: 'input', type: 'text', value: t[key], placeholder, 'aria-label': label });
    input.addEventListener('input', () => { t[key] = input.value; });
    return h('div', { class: 'field' }, h('label', { class: 'field-label', text: label }), input,
      help ? h('span', { class: 'field-help', text: help }) : '');
  };

  const labels = t.template ? currentResponseLabels(t.template) : [];
  const questionCount = (t.template?.categories || []).reduce((n, c) => n + (c.questions || []).length, 0);

  return h('div', {},
    h('section', { class: 'card' },
      h('h2', { class: 'card-title', text: 'Choose a template' }),
      h('p', { class: 'muted', text: 'The response is added to every question that does not already have that exact response (same label and description), so different wording adds an extra option. Questions, categories, criteria and their ids are kept exactly as they are, so remediation tips, scoring instructions, default comments, weights, scope and tags survive, and answers already recorded stay attached to their response.' }),
      h('div', { class: 'field', style: 'margin-top:10px' }, select),
      t.template ? h('div', { style: 'margin-top:10px' },
        h('p', { class: 'muted small', text: (t.template.categories || []).length + ' categories · ' + questionCount + ' questions' }),
        h('p', { class: 'muted small', text: 'Response options in use: ' + (labels.length ? labels.map(([name, n, wordings]) => name + ' (' + n + (wordings > 1 ? ', ' + wordings + ' wordings' : '') + ')').join(', ') : 'none') }),
        h('button', { class: 'link-btn', type: 'button', onclick: downloadTemplateBackup },
          t.backedUp ? 'Backup downloaded — download again' : 'Download a backup of this template first')) : ''),

    t.template ? h('section', { class: 'card' },
      h('h2', { class: 'card-title', text: 'New response type' }),
      labelPicker(t),
      field('Description', 'description', 'Needs attention', 'Shown with the response on every question.'),
      field('Default public comment', 'publicComment', 'Optional', 'Inserted into the client-facing comment when this response is chosen.'),
      field('Default internal comment', 'internalComment', 'Optional', 'Internal equivalent, never shown to the client.'),
      h('div', { class: 'btn-row' },
        h('button', { class: 'btn btn-secondary', type: 'button', disabled: t.busy, onclick: previewTemplateResponse }, t.busy ? 'Working…' : 'Preview'),
        h('button', { class: 'btn btn-primary', type: 'button', disabled: t.busy || !t.preview?.added, onclick: applyTemplateResponse }, 'Add response type'))) : '',

    t.preview ? h('div', { class: 'callout callout-info', style: 'display:block' }, icon('alert'),
      h('div', {},
        h('strong', { text: 'Would add "' + t.label.trim() + '" to ' + t.preview.added + ' of ' + t.preview.questions + ' questions' }),
        t.preview.addedAlongside ? h('p', { class: 'muted small', text: t.preview.addedAlongside + ' of these already have a "' + t.label.trim() + '" option with different wording; this one is added next to it.' }) : '',
        h('p', { class: 'muted small', text: t.preview.alreadyPresent + ' question(s) already have this exact response (same label and description) and are left alone. Label types in this template: ' + (t.preview.labelTypes.join(', ') || 'none') + '.' }),
        t.backedUp ? '' : h('p', { class: 'muted small', text: 'No backup downloaded yet.' }))) : '',

    t.done ? h('div', { class: 'callout callout-info', style: 'display:block' }, icon('check'),
      h('div', {}, h('strong', { text: 'Added to ' + t.done.added + ' question' + (t.done.added === 1 ? '' : 's') }),
        h('p', { class: 'muted small', text: 'Check one question in ScalePad CS, then confirm an older assessment still shows its original answers.' }))) : '',

    t.error ? h('div', { class: 'callout callout-warn' }, icon('alert'), h('div', { text: t.error })) : '');
}

// ----- Tenant migration (v1) -----

const TENANT_OBJECTS = {
  initiatives: 'Initiatives', goals: 'Goals', notes: 'Notes', assessments: 'Assessments',
  meetings: 'Meetings', tasks: 'Tasks', agreements: 'Agreements', deliverables: 'Deliverables',
  extras: 'Initiative tags, links & files', clientTags: 'Client tags', clientTeam: 'Client team',
};
// Account-wide setup, copied once per run (cross-tenant only) and matched by name.
const TENANT_ACCOUNT = {
  tags: 'Tags', statuses: 'Initiative statuses', outcomes: 'Goal outcomes', meetingTypes: 'Meeting types',
  meetingTemplates: 'Meeting templates', taskTemplates: 'Task templates', initiativeTemplates: 'Initiative templates',
  goalTemplates: 'Goal templates', roadmapTemplates: 'Roadmap templates', agreementTemplates: 'Agreement templates',
  deliverableTemplates: 'Deliverable templates',
};

function tenantState() {
  if (!state.tenant) {
    state.tenant = {
      status: null, clients: null, loading: false, error: null, search: '', limit: 40,
      mapping: {}, selected: new Set(), objects: new Set(Object.keys(TENANT_OBJECTS)), account: new Set(Object.keys(TENANT_ACCOUNT)), ownerId: null,
      users: null, usersLoading: false, usersError: null, usersAll: false,
      run: { running: false, items: [], done: 0, phase: '' },
    };
  }
  return state.tenant;
}
function rerenderTenant() {
  if (state.view === 'utility' && state.utilityId === 'tenant-migration') renderUtility();
}

async function loadTenantStatus() {
  const t = tenantState();
  t.loading = true;
  rerenderTenant();
  const res = await send({ type: 'TENANT_STATUS' });
  t.status = res.ok ? res.data : { hasSourceKey: false };
  t.loading = false;
  if (t.status.hasSourceKey) await loadTenantClients();
  else rerenderTenant();
}

async function loadTenantClients() {
  const t = tenantState();
  t.loading = true;
  t.error = null;
  rerenderTenant();
  const res = await send({ type: 'TENANT_CLIENTS' });
  t.loading = false;
  if (res.ok) t.clients = res.data;
  else t.error = res.error;
  rerenderTenant();
  if (res.ok && !t.status?.sameTenant) await loadTenantUserMatch();
}

async function loadTenantUserMatch() {
  const t = tenantState();
  t.usersLoading = true;
  t.usersError = null;
  rerenderTenant();
  const res = await send({ type: 'TENANT_USER_MATCH' });
  t.usersLoading = false;
  if (res.ok) t.users = res.data;
  else t.usersError = res.error;
  rerenderTenant();
}

function tenantUserMap() {
  const t = tenantState();
  const map = { byId: {}, byEmail: {} };
  for (const r of t.users?.rows || []) {
    if (!r.destId) continue;
    map.byId[r.sourceId] = r.destId;
    if (r.sourceEmail) map.byEmail[r.sourceEmail] = r.destId;
  }
  return map;
}

function renderTenantUserMatch() {
  const t = tenantState();
  if (t.status?.sameTenant) return '';
  const card = h('section', { class: 'card' },
    h('h2', { class: 'card-title', text: 'Owner matching check' }),
    h('p', { class: 'field-help', text: 'Source users are paired with destination users by email, then by exact name. Owners and evaluators without a pair fall back to the destination user above. Fix a row by picking the right user.' }));
  if (t.usersLoading) { card.appendChild(h('p', { class: 'muted', text: 'Comparing users in both tenants…' })); return card; }
  if (t.usersError) {
    card.appendChild(h('div', { class: 'callout callout-warn' }, icon('alert'), h('div', { text: t.usersError })));
    card.appendChild(h('button', { class: 'link-btn', type: 'button', onclick: loadTenantUserMatch }, 'Try again'));
    return card;
  }
  if (!t.users) return card;
  const rows = t.users.rows;
  const unmatched = rows.filter((r) => !r.destId).length;
  card.appendChild(h('div', { class: 'callout ' + (unmatched ? 'callout-warn' : 'callout-info'), style: 'margin:8px 0' }, icon('alert'),
    h('div', { text: (rows.length - unmatched) + ' of ' + rows.length + ' source users matched' + (unmatched ? ' · ' + unmatched + ' will fall back to the default user' : '') })));
  const label = { email: ['Email', 'chip-success'], name: ['Name – verify', 'chip-warn'], manual: ['Manual', 'chip-info'], none: ['Not found', 'chip-danger'] };
  const shown = t.usersAll ? rows : rows.filter((r) => r.matchedBy !== 'email');
  for (const r of shown) {
    const pick = h('select', { class: 'input range-select', 'aria-label': 'Destination user for ' + r.sourceName });
    pick.appendChild(h('option', { value: '', text: 'No match – use default user' }));
    for (const u of t.users.destUsers) pick.appendChild(h('option', { value: u.id, text: u.name + (u.email ? ' (' + u.email + ')' : '') }));
    pick.value = r.destId || '';
    pick.addEventListener('change', () => { r.destId = pick.value || null; r.matchedBy = pick.value ? 'manual' : 'none'; rerenderTenant(); });
    const [text, tone] = label[r.matchedBy];
    card.appendChild(h('div', { class: 'review-item' },
      h('div', { class: 'cleanup-row' }, h('strong', { text: r.sourceName }), h('span', { class: 'chip ' + tone, text })),
      r.sourceEmail ? h('span', { class: 'field-help', text: r.sourceEmail }) : '',
      h('div', { class: 'client-range' }, pick)));
  }
  card.appendChild(h('div', {},
    h('button', { class: 'link-btn', type: 'button', onclick: () => { t.usersAll = !t.usersAll; rerenderTenant(); } }, t.usersAll ? 'Hide email matches' : 'Show all users (' + rows.length + ')'),
    ' · ',
    h('button', { class: 'link-btn', type: 'button', onclick: loadTenantUserMatch }, 'Re-check')));
  return card;
}

async function connectTenantSource() {
  const t = tenantState();
  const input = document.getElementById('tenantSourceKey');
  const key = input?.value.trim();
  if (!key) return showToast('Paste the source tenant API key.');
  t.loading = true;
  t.error = null;
  rerenderTenant();
  const res = await send({ type: 'TENANT_SET_SOURCE_KEY', apiKey: key });
  t.loading = false;
  if (!res.ok) { t.error = 'Source key rejected: ' + res.error; rerenderTenant(); return; }
  t.status = { hasSourceKey: true, sameTenant: res.data.sameTenant };
  await loadTenantClients();
}

function tenantTarget(src) {
  const t = tenantState();
  if (src.id in t.mapping) return t.mapping[src.id] ? t.clients.dest.find((d) => d.id === t.mapping[src.id]) || null : null;
  if (t.status?.sameTenant) return null; // cloning inside one tenant: always pick the destination explicitly
  const n = window.Propel.normName(src.name);
  const hits = t.clients.dest.filter((d) => window.Propel.normName(d.name) === n);
  return hits.length === 1 ? hits[0] : null;
}

function renderTenantMigration() {
  const t = tenantState();
  if (!t.status) { if (!t.loading) queueMicrotask(loadTenantStatus); clearActionBar(); return h('p', { class: 'muted', text: 'Loading…' }); }
  if (!t.status.hasSourceKey) {
    clearActionBar();
    return h('section', { class: 'card' },
      h('h2', { class: 'card-title', text: 'Connect the source tenant' }),
      h('p', { class: 'muted', text: 'Data is copied FROM the tenant this key belongs to, INTO the tenant connected in Settings. The key is kept in memory only and cleared when the browser closes.' }),
      h('div', { class: 'field' }, h('label', { class: 'field-label', for: 'tenantSourceKey', text: 'Source tenant API key' }),
        h('input', { id: 'tenantSourceKey', class: 'input', type: 'password', autocomplete: 'off', placeholder: 'Paste the source ScalePad API key' })),
      t.error ? h('div', { class: 'callout callout-warn' }, icon('alert'), h('div', { text: t.error })) : '',
      h('button', { class: 'btn btn-primary btn-block', type: 'button', disabled: t.loading, onclick: connectTenantSource }, t.loading ? 'Checking…' : 'Connect Source'));
  }
  if (!t.clients) { clearActionBar(); return h('div', {}, h('p', { class: 'muted', text: t.loading ? 'Loading clients from both tenants…' : '' }), t.error ? h('div', { class: 'callout callout-warn' }, icon('alert'), h('div', { text: t.error })) : ''); }
  return t.run.running || t.run.items.length ? renderTenantRun() : renderTenantSetup();
}

function renderTenantSetup() {
  const t = tenantState();
  const q = window.Propel.normName(t.search);
  const rows = t.clients.source.filter((c) => !q || window.Propel.normName(c.name).includes(q));
  const search = h('input', { class: 'input', type: 'search', placeholder: 'Search source clients…', 'aria-label': 'Search source clients', value: t.search });
  search.addEventListener('input', () => { t.search = search.value; t.limit = 40; rerenderTenant(); const a = document.querySelector('.tenant-search input'); if (a) { a.focus(); a.setSelectionRange(a.value.length, a.value.length); } });
  const owner = h('select', { class: 'input', 'aria-label': 'Destination owner and evaluator' });
  owner.appendChild(h('option', { value: '', text: 'Choose a destination user…' }));
  for (const u of state.conn.users || []) owner.appendChild(h('option', { value: u.user_id, text: ((u.first_name || '') + ' ' + (u.last_name || '')).trim() + ' (' + u.email + ')' }));
  owner.value = t.ownerId || state.config.evaluateUserId || '';
  if (!t.ownerId && owner.value) t.ownerId = owner.value;
  owner.addEventListener('change', () => { t.ownerId = owner.value || null; mountTenantBar(); });

  mountTenantBar();
  return h('div', {},
    h('div', { class: 'callout ' + (t.status.sameTenant ? 'callout-warn' : 'callout-info'), style: 'margin:0 0 12px' }, icon('alert'),
      h('div', { text: t.status.sameTenant
        ? 'Source and destination are the same tenant: this clones client data. Pick each destination client explicitly.'
        : 'Copying from the source tenant into the tenant connected in Settings. Re-runs skip anything already copied.' })),
    t.status.sameTenant ? '' : h('section', { class: 'card' },
      h('h2', { class: 'card-title', text: 'Account setup' }),
      h('p', { class: 'field-help', text: 'Copied once per run. Items that already exist in the destination with the same name are reused, never duplicated. Built-in ScalePad templates are matched, not copied.' }),
      tenantChips(TENANT_ACCOUNT, t.account)),
    t.status.sameTenant ? '' : renderTenantTemplates(),
    h('section', { class: 'card' },
      h('h2', { class: 'card-title', text: 'Client data to copy' }),
      tenantChips(TENANT_OBJECTS, t.objects),
      h('div', { class: 'field' }, h('span', { class: 'field-label', text: 'Default assigned user' }), owner,
        h('span', { class: 'field-help', text: t.status.sameTenant
          ? 'Owners, assignees and evaluators are kept as-is; this user is used only when a record has none.'
          : 'Each record keeps its source owner, assignee, creator or evaluator, matched to a destination user below. This user is used only when there is no match.' })),
      h('p', { class: 'field-help', style: 'margin-top:10px', text: 'PSA-synced agreements, contacts, hardware and tickets come from the destination’s own integrations, so they aren’t copied. Deliverables are rebuilt from their template.' })),
    renderTenantUserMatch(),
    h('div', { class: 'review-toolbar' }, h('h2', { text: 'Clients' }), h('span', { class: 'muted small', text: t.selected.size + ' selected of ' + t.clients.source.length })),
    h('div', { class: 'tenant-search client-search' }, search),
    h('div', { class: 'client-list' }, ...rows.slice(0, t.limit).map(renderTenantRow)),
    rows.length > t.limit ? h('button', { class: 'btn btn-ghost btn-block', type: 'button', onclick: () => { t.limit += 40; rerenderTenant(); } }, 'Show more') : '',
    h('button', { class: 'link-btn', type: 'button', style: 'margin-top:8px', onclick: async () => { await send({ type: 'TENANT_SET_SOURCE_KEY', apiKey: '' }); state.tenant = null; rerenderTenant(); } }, 'Disconnect source tenant'));
}

// ----- Tenant migration: assessment templates (account-wide, matched by title) -----
function tenantTplState() {
  const t = tenantState();
  if (!t.tpl) t.tpl = { list: null, loading: false, error: null, selected: new Set(), mode: 'skip', results: {}, running: false };
  return t.tpl;
}

async function loadTenantTemplates() {
  const tp = tenantTplState();
  tp.loading = true; tp.error = null;
  rerenderTenant();
  const res = await send({ type: 'TENANT_TEMPLATE_LIST' });
  tp.loading = false;
  if (res.ok) tp.list = res.data; else tp.error = res.error;
  rerenderTenant();
}

const tenantTplSelectable = (x, tp) => !x.builtIn && tp.results[x.id]?.status !== 'running' && !(x.destId && tp.mode === 'skip');

async function copyTenantTemplates() {
  const tp = tenantTplState();
  const items = tp.list.filter((x) => tp.selected.has(x.id) && tenantTplSelectable(x, tp));
  if (!items.length) return;
  const updates = items.filter((x) => x.destId).length;
  if (updates && !confirm('Update ' + updates + ' template' + (updates === 1 ? '' : 's') + ' that already exist in the destination?\n\n'
    + 'Matching categories, questions and responses are updated in place, so answers on existing assessments stay attached. '
    + 'Anything only the destination has is kept. A backup of each template is offered for download afterwards.')) return;
  tp.running = true;
  for (const x of items) {
    tp.results[x.id] = { status: 'running' };
    rerenderTenant();
    const res = await send({ type: 'TENANT_TEMPLATE_COPY', payload: { templateId: x.id, mode: tp.mode } });
    if (!res.ok) tp.results[x.id] = { status: 'failed', error: res.error };
    else {
      tp.results[x.id] = { status: res.data.action, ...res.data };
      if (res.data.templateId) x.destId = res.data.templateId;
      tp.selected.delete(x.id);
    }
  }
  tp.running = false;
  rerenderTenant();
}

function downloadTenantTemplateBackups() {
  const tp = tenantTplState();
  const backups = Object.values(tp.results).filter((r) => r.backup).map((r) => r.backup);
  if (!backups.length) return;
  const a = h('a', { href: URL.createObjectURL(new Blob([JSON.stringify(backups, null, 2)], { type: 'application/json' })),
    download: 'destination-assessment-templates-before-update-' + new Date().toISOString().slice(0, 10) + '.json' });
  document.body.appendChild(a); a.click(); a.remove();
}

function renderTenantTemplates() {
  const tp = tenantTplState();
  const head = h('div', { class: 'review-toolbar', style: 'margin-top:0' },
    h('h2', { class: 'card-title', text: 'Assessment templates' }),
    tp.list ? h('button', { class: 'link-btn', type: 'button', disabled: tp.loading || tp.running, onclick: loadTenantTemplates }, tp.loading ? 'Loading…' : 'Reload') : '');
  const intro = h('p', { class: 'field-help', text: 'Copy templates from the source tenant on their own, with question tags (matched by tag name; missing tags are created). Templates are matched by title.' });
  if (!tp.list) {
    return h('section', { class: 'card' }, head, intro,
      tp.error ? h('div', { class: 'callout callout-warn', style: 'margin-bottom:10px' }, icon('alert'), h('div', { text: tp.error })) : '',
      h('button', { class: 'btn btn-secondary btn-block', type: 'button', disabled: tp.loading, onclick: loadTenantTemplates },
        icon('scan'), tp.loading ? 'Reading templates from both tenants…' : 'Load assessment templates'));
  }
  const modeSel = h('select', { class: 'input', 'aria-label': 'When the destination already has a template with the same title', disabled: tp.running },
    h('option', { value: 'skip', text: 'Skip templates the destination already has' }),
    h('option', { value: 'update', text: 'Update them to match the source' }));
  modeSel.value = tp.mode;
  modeSel.addEventListener('change', () => { tp.mode = modeSel.value; rerenderTenant(); });
  const selectable = tp.list.filter((x) => tenantTplSelectable(x, tp));
  const allOn = selectable.length && selectable.every((x) => tp.selected.has(x.id));
  const picked = selectable.filter((x) => tp.selected.has(x.id)).length;
  const backups = Object.values(tp.results).filter((r) => r.backup).length;
  const row = (x) => {
    const r = tp.results[x.id];
    const locked = !tenantTplSelectable(x, tp) || tp.running;
    const box = h('input', { type: 'checkbox', 'aria-label': 'Select ' + x.title, disabled: locked });
    box.checked = tp.selected.has(x.id) && !locked;
    box.addEventListener('change', () => { box.checked ? tp.selected.add(x.id) : tp.selected.delete(x.id); rerenderTenant(); });
    let chip;
    if (r?.status === 'running') chip = h('span', { class: 'chip chip-info', text: 'Copying…' });
    else if (r?.status === 'created') chip = h('span', { class: 'chip chip-success', text: 'Created' });
    else if (r?.status === 'updated') chip = h('span', { class: 'chip chip-success', text: 'Updated' });
    else if (r?.status === 'skipped') chip = h('span', { class: 'chip chip-neutral', text: 'Skipped' });
    else if (r?.status === 'failed') chip = h('span', { class: 'chip chip-danger', title: r.error, text: 'Failed' });
    else if (x.builtIn) chip = h('span', { class: 'chip chip-neutral', title: 'Built-in ScalePad template: every account has it.', text: 'Built-in' });
    else if (x.destId) chip = h('span', { class: 'chip chip-neutral', title: 'The destination has a template with this title.', text: 'In destination' });
    else chip = h('span', { class: 'chip chip-info', text: 'New' });
    const notes = [];
    if (r?.questions != null) notes.push(r.questions + ' questions, ' + r.tagged + ' tagged' + (r.tagsCreated ? ', ' + r.tagsCreated + ' new tag' + (r.tagsCreated === 1 ? '' : 's') : ''));
    if (r?.kept?.length) notes.push('Kept ' + r.kept.length + ' item' + (r.kept.length === 1 ? '' : 's') + ' only the destination has');
    return h('div', { class: 'review-item q-item' + (box.checked ? ' is-selected' : '') },
      h('div', { class: 'review-top' }, box,
        h('span', { class: 'review-main' }, h('strong', { text: x.title }),
          notes.length ? h('small', { text: notes.join(' · '), title: (r.kept || []).join('\n') }) : '',
          r?.status === 'failed' ? h('small', { class: 'muted', text: 'Failed: ' + r.error }) : '',
          ...(r?.warnings || []).map((w) => h('small', { class: 'muted', text: w }))),
        h('span', { class: 'row-end' }, chip)));
  };
  return h('section', { class: 'card' }, head, intro,
    tp.error ? h('div', { class: 'callout callout-warn', style: 'margin-bottom:10px' }, icon('alert'), h('div', { text: tp.error })) : '',
    h('div', { class: 'field' }, h('span', { class: 'field-label', text: 'Already in the destination' }), modeSel,
      tp.mode === 'update' ? h('span', { class: 'field-help', text: 'Categories, questions and responses are matched by title and updated in place, so answers on existing assessments stay attached. Anything only the destination has is kept, not deleted.' }) : ''),
    !tp.list.length ? h('p', { class: 'muted small', text: 'The source tenant has no assessment templates.' }) : '',
    h('div', { style: 'display:flex;justify-content:space-between;align-items:center;margin:6px 0' },
      h('span', { class: 'muted small', text: picked + ' selected of ' + tp.list.length }),
      selectable.length ? h('button', { class: 'link-btn', type: 'button', disabled: tp.running,
        onclick: () => { for (const x of selectable) allOn ? tp.selected.delete(x.id) : tp.selected.add(x.id); rerenderTenant(); } }, allOn ? 'Clear all' : 'Select all') : ''),
    h('div', { class: 'q-list' }, ...tp.list.map(row)),
    h('div', { class: 'picker-actions', style: 'margin-top:10px' },
      h('button', { class: 'btn btn-primary btn-block', type: 'button', disabled: tp.running || !picked, onclick: copyTenantTemplates },
        icon('swap'), tp.running ? 'Copying…' : 'Copy ' + picked + ' template' + (picked === 1 ? '' : 's'))),
    backups ? h('button', { class: 'link-btn', type: 'button', style: 'margin-top:8px', onclick: downloadTenantTemplateBackups },
      'Download the ' + backups + ' destination template' + (backups === 1 ? '' : 's') + ' as they were before the update') : '');
}

function tenantChips(defs, set) {
  return h('div', { class: 'type-grid' }, ...Object.entries(defs).map(([k, label]) => {
    const box = h('input', { type: 'checkbox' });
    box.checked = set.has(k);
    box.addEventListener('change', () => { box.checked ? set.add(k) : set.delete(k); mountTenantBar(); });
    return h('label', { class: 'toggle-chip' }, box, label);
  }));
}

function renderTenantRow(src) {
  const t = tenantState();
  const target = tenantTarget(src);
  const box = h('input', { type: 'checkbox', 'aria-label': 'Select ' + src.name, disabled: !target });
  box.checked = t.selected.has(src.id) && !!target;
  box.addEventListener('change', () => { box.checked ? t.selected.add(src.id) : t.selected.delete(src.id); rerenderTenant(); });
  const pick = h('select', { class: 'input range-select', 'aria-label': 'Destination client for ' + src.name });
  pick.appendChild(h('option', { value: '', text: target ? '→ ' + target.name : 'Choose destination client…' }));
  for (const d of t.clients.dest) pick.appendChild(h('option', { value: d.id, text: d.name }));
  pick.addEventListener('change', () => { if (pick.value) t.mapping[src.id] = pick.value; rerenderTenant(); });
  return h('div', { class: 'review-item' + (box.checked ? ' is-selected' : '') },
    h('label', { class: 'cleanup-row' }, box, h('strong', { text: src.name })),
    h('div', { class: 'client-range' }, h('span', { class: 'field-help', text: target ? 'Destination' : 'No match' }), pick));
}

function mountTenantBar() {
  const t = tenantState();
  const ready = t.selected.size && t.objects.size && (!['assessments', 'initiatives', 'tasks'].some((k) => t.objects.has(k)) || t.ownerId);
  mountActionBar(h('div', { class: 'action-bar' },
    h('span', { class: 'count' }, h('strong', { text: String(t.selected.size) }), ' clients'),
    h('button', { class: 'btn btn-primary', type: 'button', disabled: !ready, title: ready ? '' : 'Select clients, what to copy, and a destination user', onclick: runTenantMigration },
      'Migrate ' + (t.selected.size || '') + ' Client' + (t.selected.size === 1 ? '' : 's'))));
}

async function runTenantMigration() {
  const t = tenantState();
  const items = [...t.selected].map((id) => {
    const src = t.clients.source.find((c) => c.id === id);
    const dst = tenantTarget(src);
    return { src, dst, status: 'queued', counts: {}, warnings: [], errors: [] };
  }).filter((i) => i.dst);
  const objs = [...t.objects].map((o) => TENANT_OBJECTS[o].toLowerCase()).join(', ');
  const cross = !t.status?.sameTenant;
  const account = cross ? [...t.account] : [];
  const setupLine = account.length ? '\nAccount setup: ' + account.map((a) => TENANT_ACCOUNT[a].toLowerCase()).join(', ') + '.\n' : '';
  if (!confirm('Copy ' + objs + ' for ' + items.length + ' client(s) into the destination tenant?\n' + setupLine + '\nThis creates records in ScalePad CS. Already-copied records are skipped.')) return;
  // Account setup runs first (even with nothing selected) so client records can map tags, statuses, meeting types and templates.
  const setup = cross ? { src: { name: 'Account setup' }, dst: { name: 'destination tenant' }, status: 'queued', counts: {}, warnings: [], errors: [], account: true } : null;
  t.run = { running: true, items: setup ? [setup, ...items] : items, done: 0, phase: '' };
  rerenderTenant();
  if (setup) {
    setup.status = 'running';
    t.run.phase = account.length ? 'Copying account setup…' : 'Matching account setup…';
    rerenderTenant();
    const res = await send({ type: 'TENANT_ACCOUNT_SETUP', payload: { types: account, userMap: tenantUserMap() } });
    if (res.ok) Object.assign(setup, res.data); else setup.errors.push(res.error);
    setup.status = setup.errors.length ? (Object.values(setup.counts).some((c) => c.created) ? 'partial' : 'failed') : setup.warnings.length ? 'warning' : 'done';
    setItemIssues('tenant', 'Account setup', [...setup.errors.map((e) => ({ severity: 'error', detail: e })), ...setup.warnings.map((w) => ({ severity: 'warning', detail: w }))]);
    await saveIssues();
    t.run.done++;
    rerenderTenant();
  }
  for (const item of items) {
    item.status = 'running';
    t.run.phase = 'Copying ' + item.src.name + ' → ' + item.dst.name + '…';
    rerenderTenant();
    const res = await send({ type: 'TENANT_MIGRATE_CLIENT', payload: {
      src: item.src, dst: item.dst, objects: Object.fromEntries([...t.objects].map((o) => [o, true])), primaryUserId: t.ownerId, userMap: tenantUserMap(),
    } });
    if (res.ok) Object.assign(item, res.data);
    else item.errors.push(res.error);
    item.status = item.errors.length ? (Object.values(item.counts).some((c) => c.created) ? 'partial' : 'failed') : item.warnings.length ? 'warning' : 'done';
    setItemIssues('tenant', item.src.name + ' → ' + item.dst.name, [
      ...item.errors.map((e) => ({ severity: 'error', detail: e })),
      ...item.warnings.map((w) => ({ severity: 'warning', detail: w })),
    ]);
    await saveIssues();
    t.run.done++;
    rerenderTenant();
  }
  t.run.running = false;
  rerenderTenant();
  await recordEvent('Tenant migration', items.length + ' client(s) copied');
  showToast('Tenant migration finished.');
}

function renderTenantRun() {
  const t = tenantState();
  const run = t.run;
  const pct = run.items.length ? Math.round((run.done / run.items.length) * 100) : 0;
  const tone = { queued: 'chip-neutral', running: 'chip-info', done: 'chip-success', warning: 'chip-warn', partial: 'chip-warn', failed: 'chip-danger' };
  if (!run.running) {
    mountActionBar(h('div', { class: 'action-bar' }, h('span', { class: 'count' }, 'Finished'),
      h('button', { class: 'btn btn-primary', type: 'button', onclick: () => { run.items = []; t.selected.clear(); rerenderTenant(); } }, 'New Migration')));
  } else clearActionBar();
  return h('section', { class: 'run-panel' },
    h('div', { class: 'review-toolbar', style: 'margin-top:0' }, h('h2', { text: run.running ? 'Migrating…' : 'Migration finished' }), h('span', { class: 'muted small', text: run.done + ' of ' + run.items.length })),
    h('div', { class: 'progress', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(pct) }, h('span', { style: 'width:' + pct + '%' })),
    run.running ? h('p', { class: 'muted small', 'aria-live': 'polite', text: run.phase }) : '',
    h('div', { class: 'run-list' }, ...run.items.map((i) => h('div', { class: 'run-item' },
      h('span', { class: 'review-main' }, h('strong', { text: i.src.name + ' → ' + i.dst.name }),
        h('small', { text: Object.entries(i.counts).map(([k, c]) => c.created + ' ' + k + (c.skipped ? ' (+' + c.skipped + ' already)' : '') + (c.failed ? ', ' + c.failed + ' failed' : '')).join(' · ') || (i.status === 'queued' ? 'Queued' : '') })),
      h('span', { class: 'chip ' + tone[i.status], text: i.status[0].toUpperCase() + i.status.slice(1) }),
      (i.errors.length || i.warnings.length) ? h('details', { class: 'q-weights' }, h('summary', {}, (i.errors.length + i.warnings.length) + ' note(s)'),
        h('ul', { class: 'run-warnings' }, ...i.errors.map((e) => h('li', { text: e })), ...i.warnings.slice(0, 40).map((w) => h('li', { class: 'is-info', text: w })))) : ''))));
}

// ----- ControlMap workstream sync -----

function cmState() {
  if (!state.cm) {
    state.cm = {
      portfolio: null, spClients: null, loading: false, error: null, search: '',
      clientId: null, items: null, itemsLoading: false, tab: 'risks', selected: new Set(),
      horizon: 6, mapping: {}, preview: null, running: false, result: null,
    };
  }
  return state.cm;
}
function rerenderCm() {
  if (state.view === 'utility' && state.utilityId === 'controlmap-sync') renderUtility();
}

async function loadCmPortfolio() {
  const s = cmState();
  s.loading = true;
  s.error = null;
  rerenderCm();
  const [p, sp] = await Promise.all([send({ type: 'CM_PORTFOLIO' }), send({ type: 'LIST_SP_CLIENTS' })]);
  s.loading = false;
  if (!p.ok) s.error = p.error || 'Could not load ControlMap clients.';
  else {
    s.portfolio = p.data.sort((a, b) => b.severe - a.severe || b.high - a.high || a.name.localeCompare(b.name));
    s.spClients = sp.ok ? sp.data : [];
  }
  rerenderCm();
}

/** ControlMap client → ScalePad CS client: same id, then name, then a manual pick. */
function cmTarget(client) {
  const s = cmState();
  if (s.mapping[client.id]) return { ...s.mapping[client.id], method: 'manual' };
  const byId = s.spClients.find((c) => c.id === client.id);
  if (byId) return { id: byId.id, name: byId.name, method: 'id' };
  const n = window.Propel.normName(client.name);
  const byName = s.spClients.filter((c) => window.Propel.normName(c.name) === n);
  return byName.length === 1 ? { id: byName[0].id, name: byName[0].name, method: 'name' } : null;
}

function renderControlMapSync() {
  const s = cmState();
  if (!s.portfolio) {
    if (!s.loading && !s.error) queueMicrotask(loadCmPortfolio);
    clearActionBar();
    return h('div', {},
      s.loading ? h('p', { class: 'muted', text: 'Loading ControlMap clients…' }) : '',
      s.error ? h('div', { class: 'callout callout-warn' }, icon('alert'), h('div', { text: s.error })) : '');
  }
  return s.clientId ? renderCmClient() : renderCmPortfolio();
}

function renderCmPortfolio() {
  const s = cmState();
  clearActionBar();
  const q = window.Propel.normName(s.search);
  const rows = s.portfolio.filter((c) => !q || window.Propel.normName(c.name).includes(q));
  const totals = s.portfolio.reduce((t, c) => ({ severe: t.severe + c.severe, high: t.high + c.high, withSevere: t.withSevere + (c.severe ? 1 : 0) }), { severe: 0, high: 0, withSevere: 0 });
  const search = h('input', { class: 'input', type: 'search', placeholder: 'Search ControlMap clients…', 'aria-label': 'Search ControlMap clients', value: s.search });
  search.addEventListener('input', () => { s.search = search.value; rerenderCm(); const a = document.querySelector('.cm-search input'); if (a) { a.focus(); a.setSelectionRange(a.value.length, a.value.length); } });
  return h('div', {},
    h('div', { class: 'stat-row' },
      h('div', { class: 'stat' }, h('strong', { text: String(s.portfolio.length) }), h('small', { text: 'clients' })),
      h('div', { class: 'stat' }, h('strong', { text: String(totals.withSevere) }), h('small', { text: 'with severe risk' })),
      h('div', { class: 'stat' }, h('strong', { text: String(totals.severe + totals.high) }), h('small', { text: 'severe + high' }))),
    h('div', { class: 'cm-search client-search' }, search),
    h('div', { class: 'client-list' }, ...rows.map((c) => h('button', { class: 'review-item cm-client', type: 'button', onclick: () => openCmClient(c.id) },
      h('span', { class: 'review-main' }, h('strong', { text: c.name }),
        h('small', { text: [c.compliance != null ? 'Compliance ' + c.compliance + '%' : null, c.actionItemsPct != null ? 'Action items ' + Math.round(c.actionItemsPct) + '% done' : null].filter(Boolean).join(' · ') || ' ' })),
      h('span', { class: 'cm-risk' },
        c.severe ? h('span', { class: 'chip chip-danger', text: c.severe + ' severe' }) : '',
        c.high ? h('span', { class: 'chip chip-warn', text: c.high + ' high' }) : '',
        !c.severe && !c.high ? h('span', { class: 'chip chip-neutral', text: c.riskLevel || 'No risks' }) : '')))));
}

async function openCmClient(id) {
  const s = cmState();
  s.clientId = id;
  s.items = null;
  s.selected = new Set();
  s.preview = null;
  s.result = null;
  s.itemsLoading = true;
  rerenderCm();
  const res = await send({ type: 'CM_CLIENT_ITEMS', clientId: id });
  s.itemsLoading = false;
  s.items = res.ok ? res.data : { risks: [], actionItems: [], error: res.error };
  rerenderCm();
}

function cmItemRow(item, type) {
  const s = cmState();
  const box = h('input', { type: 'checkbox', 'aria-label': 'Select ' + (item.code || item.id) });
  box.checked = s.selected.has(item.id);
  box.addEventListener('change', () => { box.checked ? s.selected.add(item.id) : s.selected.delete(item.id); s.preview = null; s.result = null; rerenderCm(); });
  const label = type === 'risks' ? item.current_risk_label : item.priority;
  const tone = /severe|critical/i.test(label) ? 'chip-danger' : /high/i.test(label) ? 'chip-warn' : 'chip-neutral';
  return h('label', { class: 'review-item cm-item' + (box.checked ? ' is-selected' : '') },
    box,
    h('span', { class: 'review-main' },
      h('strong', { text: (item.code ? item.code + ' · ' : '') + (item.weakness_name || item.name || 'Untitled') }),
      h('small', { text: [item.status, type === 'risks' ? item.risk_category : item.responsible_department, item.planned_completion_date ? 'Due ' + String(item.planned_completion_date).slice(0, 10) : null].filter(Boolean).join(' · ') })),
    label ? h('span', { class: 'chip ' + tone, text: label }) : '');
}

function renderCmClient() {
  const s = cmState();
  const client = s.portfolio.find((c) => c.id === s.clientId);
  const target = cmTarget(client);
  const back = h('button', { class: 'link-btn', type: 'button', onclick: () => { s.clientId = null; rerenderCm(); } }, '← All ControlMap clients');
  if (!s.items) { clearActionBar(); return h('div', {}, back, h('p', { class: 'muted', text: 'Loading risks and action items…' })); }

  const list = s.tab === 'risks' ? s.items.risks : s.items.actionItems;
  const picker = h('select', { class: 'input', 'aria-label': 'ScalePad CS client for ' + client.name });
  picker.appendChild(h('option', { value: '', text: target ? 'Matched: ' + target.name : 'Choose a ScalePad CS client…' }));
  for (const c of s.spClients) picker.appendChild(h('option', { value: c.id, text: c.name }));
  picker.addEventListener('change', () => {
    const c = s.spClients.find((x) => x.id === picker.value);
    if (c) s.mapping[client.id] = { id: c.id, name: c.name };
    s.preview = null;
    rerenderCm();
  });
  const horizon = h('select', { class: 'input range-select', 'aria-label': 'Default horizon' });
  for (const m of [3, 6, 12]) horizon.appendChild(h('option', { value: String(m), text: m + ' months' }));
  horizon.value = String(s.horizon);
  horizon.addEventListener('change', () => { s.horizon = Number(horizon.value); s.preview = null; rerenderCm(); });

  const allOn = list.length && list.every((i) => s.selected.has(i.id));
  mountCmBar(target);
  return h('div', {},
    back,
    h('h2', { class: 'card-title', style: 'margin:10px 0 8px', text: client.name }),
    h('section', { class: 'card' },
      h('div', { class: 'field', style: 'margin-top:0' }, h('span', { class: 'field-label', text: 'Sync into ScalePad CS client' }), picker,
        h('span', { class: 'field-help', text: target ? 'Matched by ' + ({ id: 'client ID', name: 'name', manual: 'you' }[target.method]) + '.' : 'No automatic match — choose the client.' })),
      h('div', { class: 'client-range' }, h('span', { class: 'field-help', text: 'Schedule items without dates' }), horizon)),
    h('div', { class: 'seg', role: 'tablist', style: 'margin-top:14px' },
      ...[['risks', 'Risks', s.items.risks.length], ['action_items', 'Action items', s.items.actionItems.length]].map(([id, label, n]) => h('button', {
        class: 'seg-btn' + (s.tab === id ? ' is-active' : ''), type: 'button', role: 'tab', 'aria-selected': String(s.tab === id),
        onclick: () => { s.tab = id; s.selected = new Set(); s.preview = null; s.result = null; rerenderCm(); },
      }, label + ' · ' + n))),
    s.items.error ? h('div', { class: 'callout callout-warn' }, icon('alert'), h('div', {},
      h('div', { text: s.items.error }),
      h('button', { class: 'link-btn', type: 'button', style: 'margin-top:4px', onclick: () => openCmClient(s.clientId) }, 'Try again'))) : '',
    list.length ? h('div', { class: 'review-toolbar', style: 'margin-top:0' },
      h('span', { class: 'muted small', text: s.selected.size + ' of ' + list.length + ' selected' }),
      h('button', { class: 'link-btn', type: 'button', onclick: () => { s.selected = allOn ? new Set() : new Set(list.map((i) => i.id)); s.preview = null; rerenderCm(); } }, allOn ? 'Clear' : 'Select all')) : '',
    s.preview ? cmSummaryCard('Preview (no changes made)', s.preview) : '',
    s.result ? cmSummaryCard('Sync finished', s.result) : '',
    list.length ? h('div', { class: 'client-list' }, ...list.map((i) => cmItemRow(i, s.tab))) : h('p', { class: 'empty', text: 'Nothing here.' }));
}

function cmSummaryCard(title, r) {
  return h('section', { class: 'card', style: 'margin-bottom:12px' },
    h('h2', { class: 'card-title', text: title }),
    h('p', { class: 'muted', text: r.created + ' to create · ' + r.updated + ' to update · ' + r.unchanged + ' unchanged' + (r.skipped ? ' · ' + r.skipped + ' skipped (Not Applicable)' : '') }),
    r.errors?.length ? h('ul', { class: 'run-warnings' }, ...r.errors.slice(0, 20).map((e) => h('li', { text: e }))) : '');
}

function mountCmBar(target) {
  const s = cmState();
  const count = s.selected.size;
  const ready = count && target && !s.running;
  let button;
  if (!s.preview) {
    button = h('button', { class: 'btn btn-secondary', type: 'button', disabled: !ready, onclick: () => runCmSync(true) }, s.running ? 'Checking…' : 'Preview Sync');
  } else {
    button = h('button', { class: 'btn btn-primary', type: 'button', disabled: !ready, onclick: () => runCmSync(false) }, s.running ? 'Syncing…' : 'Sync ' + count + ' to ScalePad CS');
  }
  mountActionBar(h('div', { class: 'action-bar' }, h('span', { class: 'count' }, h('strong', { text: String(count) }), ' selected'), button));
}

async function runCmSync(dryRun) {
  const s = cmState();
  const client = s.portfolio.find((c) => c.id === s.clientId);
  const target = cmTarget(client);
  const list = s.tab === 'risks' ? s.items.risks : s.items.actionItems;
  s.running = true;
  rerenderCm();
  const res = await send({ type: 'CM_SYNC', payload: {
    cmClientId: client.id, lmClient: { id: target.id, name: target.name }, sourceType: s.tab,
    items: list.filter((i) => s.selected.has(i.id)), horizonMonths: s.horizon, dryRun,
  } });
  s.running = false;
  const summary = res.ok ? res.data : { created: 0, updated: 0, unchanged: 0, skipped: 0, errors: [res.error] };
  if (dryRun) s.preview = summary;
  else {
    s.result = summary;
    s.preview = null;
    setItemIssues('controlmap', client.name + ' · ' + (s.tab === 'risks' ? 'Risks' : 'Action items'), (summary.errors || []).map((e) => ({ severity: 'error', detail: e })));
    await saveIssues();
    await recordEvent('ControlMap sync', client.name + ': ' + summary.created + ' created, ' + summary.updated + ' updated');
    showToast('ControlMap sync finished.');
  }
  rerenderCm();
}

// ----- Client Clean Up -----
// ----- Client Clean Up: Templates & tags mode -----

const ACCOUNT_TYPES = {
  'assessment-templates': 'Assessment', 'initiative-templates': 'Initiative', 'roadmap-templates': 'Roadmap',
  'goal-templates': 'Goal', 'task-templates': 'Task', 'deliverable-templates': 'Deliverable',
  'agreement-templates': 'Agreement', tags: 'Tags',
};

function tplState() {
  const c = cleanupState();
  if (!c.tpl) c.tpl = { types: new Set(['assessment-templates', 'initiative-templates']), items: null, loading: false, error: null, search: '', selected: new Set(), confirm: { ack: false, typed: '' }, stage: 'select', results: null, running: false };
  return c.tpl;
}

async function loadAccountItems() {
  const t = tplState();
  t.loading = true;
  t.error = null;
  t.items = null;
  t.selected = new Set();
  rerenderCleanup();
  const res = await send({ type: 'CLEANUP_LIST_ACCOUNT_ITEMS', types: [...t.types] });
  t.loading = false;
  if (res.ok) t.items = res.data.sort((a, b) => a.label.localeCompare(b.label) || a.name.localeCompare(b.name));
  else t.error = res.error;
  rerenderCleanup();
}

const tplKey = (i) => i.type + ':' + i.id;

function renderTemplateCleanup() {
  const t = tplState();
  if (t.stage === 'done') return renderTemplateResults();
  const typeChips = h('div', { class: 'type-grid' }, ...Object.entries(ACCOUNT_TYPES).map(([type, label]) => {
    const box = h('input', { type: 'checkbox', disabled: t.stage === 'confirm' });
    box.checked = t.types.has(type);
    box.addEventListener('change', () => { box.checked ? t.types.add(type) : t.types.delete(type); t.items = null; rerenderCleanup(); });
    return h('label', { class: 'toggle-chip' }, box, label);
  }));
  const parts = [
    h('section', { class: 'card' },
      h('h2', { class: 'card-title', text: 'Types' }),
      h('p', { class: 'muted small', text: 'Only your account\'s own templates are listed. ScalePad-provided templates are never shown or deleted.' }),
      typeChips,
      !t.items ? h('button', { class: 'btn btn-secondary btn-block', type: 'button', disabled: !t.types.size || t.loading, onclick: loadAccountItems }, icon('scan'), t.loading ? 'Loading…' : 'Load Items') : ''),
    t.error ? h('div', { class: 'callout callout-warn' }, icon('alert'), h('div', { text: t.error })) : '',
  ];
  if (t.items) {
    const q = window.Propel.normName(t.search);
    const shown = t.items.filter((i) => !q || window.Propel.normName(i.name).includes(q));
    const allOn = shown.length && shown.every((i) => t.selected.has(tplKey(i)));
    const search = h('input', { class: 'input', type: 'search', placeholder: 'Search by name…', 'aria-label': 'Search templates and tags', value: t.search });
    search.addEventListener('input', () => { t.search = search.value; rerenderCleanup(); const a = document.querySelector('.tpl-search input'); if (a) { a.focus(); a.setSelectionRange(a.value.length, a.value.length); } });
    parts.push(
      h('div', { class: 'review-toolbar' },
        h('h2', { text: t.items.length + ' items' }),
        h('button', { class: 'link-btn', type: 'button', disabled: t.stage === 'confirm', onclick: () => { for (const i of shown) allOn ? t.selected.delete(tplKey(i)) : t.selected.add(tplKey(i)); rerenderCleanup(); } }, allOn ? 'Clear shown' : 'Select all shown')),
      h('div', { class: 'tpl-search client-search' }, search),
      h('div', { class: 'client-list' }, ...shown.map((i) => {
        const box = h('input', { type: 'checkbox', 'aria-label': 'Select ' + i.name, disabled: t.stage === 'confirm' });
        box.checked = t.selected.has(tplKey(i));
        box.addEventListener('change', () => { box.checked ? t.selected.add(tplKey(i)) : t.selected.delete(tplKey(i)); rerenderCleanup(); });
        return h('label', { class: 'review-item cm-item' + (box.checked ? ' is-selected' : '') }, box,
          h('span', { class: 'review-main' }, h('strong', { text: i.name }), i.detail ? h('small', { text: i.detail }) : ''),
          h('span', { class: 'chip chip-neutral', text: i.label }));
      })));
  }
  if (t.stage === 'confirm') {
    const ack = h('input', { type: 'checkbox' });
    ack.checked = t.confirm.ack;
    ack.addEventListener('change', () => { t.confirm.ack = ack.checked; mountTemplateBar(); });
    const typed = h('input', { class: 'input', type: 'text', placeholder: 'Type DELETE', 'aria-label': 'Type DELETE to confirm', value: t.confirm.typed, autocomplete: 'off' });
    typed.addEventListener('input', () => { t.confirm.typed = typed.value; mountTemplateBar(); });
    parts.unshift(h('section', { class: 'card', style: 'margin-bottom:12px' },
      h('h2', { class: 'card-title', text: 'Confirm deletion of ' + t.selected.size + ' item(s)' }),
      h('p', { class: 'muted small', text: 'Templates already used by assessments or initiatives may be refused by ScalePad; those are reported, not forced.' }),
      h('label', { class: 'confirm-row' }, ack, 'I understand these templates and tags will be permanently deleted from this account.'),
      h('div', { class: 'field' }, h('label', { class: 'field-label', text: 'Type DELETE to confirm' }), typed),
      h('button', { class: 'link-btn', type: 'button', style: 'margin-top:8px', onclick: () => { t.stage = 'select'; rerenderCleanup(); } }, 'Back to selection')));
  }
  mountTemplateBar();
  return h('div', {}, ...parts);
}

function mountTemplateBar() {
  const t = tplState();
  let button;
  if (t.stage === 'confirm') {
    const ready = t.confirm.ack && t.confirm.typed.trim() === 'DELETE' && !t.running;
    button = h('button', { class: 'btn btn-danger', type: 'button', disabled: !ready, onclick: runTemplateCleanup }, t.running ? 'Deleting…' : 'Delete Permanently');
  } else {
    button = h('button', { class: 'btn btn-primary', type: 'button', disabled: !t.selected.size, onclick: () => { t.stage = 'confirm'; t.confirm = { ack: false, typed: '' }; rerenderCleanup(); } }, 'Review ' + (t.selected.size || '') + ' Selected');
  }
  mountActionBar(h('div', { class: 'action-bar' }, h('span', { class: 'count' }, h('strong', { text: String(t.selected.size) }), ' selected'), button));
}

async function runTemplateCleanup() {
  const t = tplState();
  const items = t.items.filter((i) => t.selected.has(tplKey(i)));
  t.running = true;
  mountTemplateBar();
  const res = await send({ type: 'CLEANUP_DELETE_ACCOUNT_ITEMS', items });
  t.running = false;
  t.results = res.ok ? res.data : items.map((i) => ({ ...i, ok: false, detail: res.error }));
  t.stage = 'done';
  for (const r of t.results) setItemIssues('cleanup', r.label + ': ' + r.name, r.ok ? [] : [{ severity: 'error', detail: 'Not deleted: ' + r.detail }]);
  await saveIssues();
  const ok = t.results.filter((r) => r.ok).length;
  await recordEvent('Template clean up', ok + ' of ' + items.length + ' deleted');
  showToast(ok + ' of ' + items.length + ' deleted.');
  rerenderCleanup();
}

function renderTemplateResults() {
  const t = tplState();
  const ok = t.results.filter((r) => r.ok).length;
  mountActionBar(h('div', { class: 'action-bar' }, h('span', { class: 'count' }, 'Finished'),
    h('button', { class: 'btn btn-primary', type: 'button', onclick: () => { t.stage = 'select'; t.results = null; loadAccountItems(); } }, 'Done')));
  return h('section', { class: 'run-panel' },
    h('div', { class: 'review-toolbar', style: 'margin-top:0' }, h('h2', { text: 'Clean up finished' }), h('span', { class: 'muted small', text: ok + ' deleted · ' + (t.results.length - ok) + ' refused' })),
    h('div', { class: 'run-list' }, ...t.results.map((r) => h('div', { class: 'run-item' },
      h('span', { class: 'review-main' }, h('strong', { text: r.name }), h('small', { text: r.label + (r.ok ? '' : ' — ' + r.detail) })),
      h('span', { class: 'chip ' + (r.ok ? 'chip-success' : 'chip-danger'), text: r.ok ? 'Deleted' : 'Refused' })))));
}


const CLEANUP_TYPE_LABELS = {
  'action-items': 'Action items', notes: 'Notes', assessments: 'Assessments', deliverables: 'Deliverables',
  meetings: 'Meetings', contracts: 'Contracts', goals: 'Goals', initiatives: 'Initiatives',
};
const CLEANUP_PAGE = 40;

function cleanupState() {
  if (!state.cleanup) {
    state.cleanup = {
      clients: null, loading: false, error: null, search: '', limit: CLEANUP_PAGE,
      selected: new Set(), types: new Set(Object.keys(CLEANUP_TYPE_LABELS)),
      preview: null, previewing: false, confirm: { ack: false, typed: '' },
      run: { running: false, paused: false, items: [], done: 0, phase: '' },
    };
  }
  return state.cleanup;
}

function rerenderCleanup() {
  if (state.view === 'utility' && state.utilityId === 'client-cleanup') renderUtility();
}

async function loadCleanupClients() {
  const c = cleanupState();
  c.loading = true;
  c.error = null;
  rerenderCleanup();
  const res = await send({ type: 'LIST_LMX_CLIENTS' });
  c.loading = false;
  if (res.ok) c.clients = (res.data || []).map((x) => ({ id: x.id, name: x.label || x.name || x.id })).sort((a, b) => a.name.localeCompare(b.name));
  else c.error = res.error || 'Could not load clients.';
  rerenderCleanup();
}

function renderCleanup() {
  const c = cleanupState();
  if (!c.clients) {
    if (!c.loading && !c.error) queueMicrotask(loadCleanupClients);
    clearActionBar();
    return h('div', {},
      c.loading ? h('p', { class: 'muted', text: 'Loading ScalePad CS clients…' }) : '',
      c.error ? h('div', { class: 'callout callout-warn' }, icon('alert'), h('div', { text: c.error })) : '');
  }
  const run = c.run;
  const busy = run.running || c.tpl?.running;
  const mode = c.mode || 'clients';
  const modes = h('div', { class: 'seg', role: 'tablist', 'aria-label': 'Clean up mode' },
    ...[['clients', 'Client data'], ['templates', 'Templates & tags']].map(([id, label]) => h('button', {
      class: 'seg-btn' + (mode === id ? ' is-active' : ''), type: 'button', role: 'tab', 'aria-selected': String(mode === id), disabled: busy,
      onclick: () => { c.mode = id; rerenderCleanup(); },
    }, label)));
  const banner = h('div', { class: 'callout callout-danger', style: 'margin:0 0 14px' }, icon('alert'),
    h('div', {}, h('strong', { text: 'Permanent deletion. ' }), 'Items removed here cannot be restored.'));
  if (mode === 'templates') return h('div', {}, modes, banner, renderTemplateCleanup());
  const stage = run.running || run.items.length ? 'run' : c.preview ? 'confirm' : 'select';
  const out = h('div', {}, modes, banner,
    stage === 'run' ? renderCleanupRun() : stage === 'confirm' ? renderCleanupConfirm() : renderCleanupSelect());
  mountCleanupBar(stage);
  return out;
}

function renderCleanupSelect() {
  const c = cleanupState();
  const q = window.Propel.normName(c.search);
  const rows = c.clients.filter((x) => !q || window.Propel.normName(x.name).includes(q));
  const search = h('input', { class: 'input', type: 'search', placeholder: 'Search clients…', 'aria-label': 'Search clients', value: c.search });
  search.addEventListener('input', () => {
    c.search = search.value;
    c.limit = CLEANUP_PAGE;
    rerenderCleanup();
    const again = document.querySelector('.cleanup-search input');
    if (again) { again.focus(); again.setSelectionRange(again.value.length, again.value.length); }
  });
  return h('div', {},
    h('section', { class: 'card' },
      h('h2', { class: 'card-title', text: 'Record types' }),
      h('div', { class: 'type-grid' }, ...Object.entries(CLEANUP_TYPE_LABELS).map(([type, label]) => {
        const box = h('input', { type: 'checkbox' });
        box.checked = c.types.has(type);
        box.addEventListener('change', () => { box.checked ? c.types.add(type) : c.types.delete(type); rerenderCleanup(); });
        return h('label', { class: 'toggle-chip' }, box, label);
      }))),
    h('div', { class: 'review-toolbar' },
      h('h2', { text: 'Clients' }),
      h('span', { class: 'muted small', text: c.selected.size + ' selected of ' + c.clients.length }),
      // Applies to every client the search matches (all of them with no search), not just the rows on screen.
      rows.length ? (() => {
        const allOn = rows.every((x) => c.selected.has(x.id));
        return h('button', { class: 'link-btn', type: 'button', onclick: () => { for (const x of rows) allOn ? c.selected.delete(x.id) : c.selected.add(x.id); rerenderCleanup(); } },
          allOn ? (q ? 'Clear matching' : 'Clear all') : (q ? 'Select all ' + rows.length + ' matching' : 'Select all ' + rows.length));
      })() : ''),
    h('div', { class: 'cleanup-search client-search' }, search),
    h('div', { class: 'client-list' }, ...rows.slice(0, c.limit).map((client) => {
      const box = h('input', { type: 'checkbox', 'aria-label': 'Select ' + client.name });
      box.checked = c.selected.has(client.id);
      box.addEventListener('change', () => { box.checked ? c.selected.add(client.id) : c.selected.delete(client.id); rerenderCleanup(); });
      return h('label', { class: 'review-item cleanup-row' + (box.checked ? ' is-selected' : '') }, box, h('strong', { text: client.name }));
    })),
    rows.length > c.limit ? h('button', { class: 'btn btn-ghost btn-block', type: 'button', onclick: () => { c.limit += CLEANUP_PAGE; rerenderCleanup(); } },
      'Show ' + Math.min(CLEANUP_PAGE, rows.length - c.limit) + ' more of ' + (rows.length - c.limit)) : '');
}

async function previewCleanup() {
  const c = cleanupState();
  c.previewing = true;
  c.preview = null;
  rerenderCleanup();
  const preview = [];
  for (const id of c.selected) {
    const client = c.clients.find((x) => x.id === id);
    const res = await send({ type: 'CLEANUP_PREVIEW', payload: { clientId: id, types: [...c.types] } });
    preview.push({ id, name: client?.name || id, counts: res.ok ? res.data : {}, error: res.ok ? null : res.error });
  }
  c.previewing = false;
  c.preview = preview;
  c.confirm = { ack: false, typed: '' };
  rerenderCleanup();
}

function previewTotal(entry) {
  return Object.values(entry.counts).reduce((n, v) => n + (typeof v === 'number' ? v : 0), 0);
}

function renderCleanupConfirm() {
  const c = cleanupState();
  const grand = c.preview.reduce((n, e) => n + previewTotal(e), 0);
  const ack = h('input', { type: 'checkbox' });
  ack.checked = c.confirm.ack;
  ack.addEventListener('change', () => { c.confirm.ack = ack.checked; mountCleanupBar('confirm'); });
  const typed = h('input', { class: 'input', type: 'text', placeholder: 'Type DELETE', 'aria-label': 'Type DELETE to confirm', value: c.confirm.typed, autocomplete: 'off' });
  typed.addEventListener('input', () => { c.confirm.typed = typed.value; mountCleanupBar('confirm'); });
  return h('div', {},
    h('div', { class: 'review-toolbar', style: 'margin-top:0' },
      h('h2', { text: 'Preview' }),
      h('button', { class: 'link-btn', type: 'button', onclick: () => { c.preview = null; rerenderCleanup(); } }, 'Back to selection')),
    h('div', { class: 'client-list' }, ...c.preview.map((e) => h('div', { class: 'review-item' },
      h('div', { class: 'client-top' }, h('strong', { text: e.name }), h('span', { class: 'chip ' + (previewTotal(e) ? 'chip-danger' : 'chip-neutral'), text: previewTotal(e) + ' records' })),
      e.error ? h('p', { class: 'q-error', text: e.error }) : h('p', { class: 'muted small', text: Object.entries(e.counts)
        .map(([t, v]) => CLEANUP_TYPE_LABELS[t] + ' ' + (typeof v === 'number' ? v : 'error')).join(' · ') })))),
    h('section', { class: 'card', style: 'margin-top:14px' },
      h('h2', { class: 'card-title', text: 'Confirm deletion of ' + grand + ' records' }),
      h('label', { class: 'confirm-row' }, ack, 'I understand these records will be permanently deleted from ScalePad CS.'),
      h('div', { class: 'field' }, h('label', { class: 'field-label', text: 'Type DELETE to confirm' }), typed)));
}

function renderCleanupRun() {
  const run = cleanupState().run;
  const pct = run.items.length ? Math.round((run.done / run.items.length) * 100) : 0;
  const totals = run.items.reduce((t, i) => { for (const r of Object.values(i.results)) { t.deleted += r.deleted || 0; t.failed += (r.failures || []).length; } return t; }, { deleted: 0, failed: 0 });
  return h('section', { class: 'run-panel' },
    h('div', { class: 'review-toolbar', style: 'margin-top:0' },
      h('h2', { text: run.running ? (run.paused ? 'Paused' : 'Deleting…') : 'Clean up finished' }),
      h('span', { class: 'muted small', text: totals.deleted + ' deleted · ' + totals.failed + ' failed' })),
    h('div', { class: 'progress', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(pct) }, h('span', { style: 'width:' + pct + '%' })),
    run.running ? h('p', { class: 'muted small', 'aria-live': 'polite', text: run.paused ? 'Paused after the current record type.' : run.phase }) : '',
    h('div', { class: 'run-list' }, ...run.items.map((i) => h('div', { class: 'run-item' },
      h('span', { class: 'review-main' }, h('strong', { text: i.name }),
        h('small', { text: Object.entries(i.results).map(([t, r]) => CLEANUP_TYPE_LABELS[t] + ' ' + (r.error ? 'failed' : r.deleted + '/' + r.total)).join(' · ') || 'Queued' })),
      h('span', { class: 'chip ' + ({ queued: 'chip-neutral', running: 'chip-info', done: 'chip-success', partial: 'chip-warn', failed: 'chip-danger' }[i.status]), text: i.status[0].toUpperCase() + i.status.slice(1) })))));
}

function mountCleanupBar(stage) {
  const c = cleanupState();
  const run = c.run;
  let left;
  let button;
  if (stage === 'select') {
    left = h('span', { class: 'count' }, h('strong', { text: String(c.selected.size) }), ' clients · ', h('strong', { text: String(c.types.size) }), ' types');
    button = h('button', { class: 'btn btn-primary', type: 'button', disabled: !c.selected.size || !c.types.size || c.previewing, onclick: previewCleanup }, c.previewing ? 'Counting…' : 'Preview Counts');
  } else if (stage === 'confirm') {
    const ready = c.confirm.ack && c.confirm.typed.trim() === 'DELETE' && c.preview.some((e) => previewTotal(e) > 0);
    left = h('span', { class: 'count' }, h('strong', { text: String(c.preview.reduce((n, e) => n + previewTotal(e), 0)) }), ' records');
    button = h('button', { class: 'btn btn-danger', type: 'button', disabled: !ready, onclick: runCleanup }, 'Delete Permanently');
  } else if (run.running) {
    left = h('span', { class: 'count' }, h('strong', { text: run.done + ' / ' + run.items.length }), ' clients done');
    button = h('button', { class: 'btn btn-secondary', type: 'button', onclick: () => { run.paused = !run.paused; rerenderCleanup(); } }, run.paused ? 'Resume' : 'Pause');
  } else {
    left = h('span', { class: 'count' }, 'Finished');
    button = h('div', { class: 'btn-row', style: 'margin:0' },
      h('button', { class: 'btn btn-secondary', type: 'button', onclick: exportCleanupCsv }, 'Export CSV'),
      h('button', { class: 'btn btn-primary', type: 'button', onclick: () => { run.items = []; c.preview = null; c.selected.clear(); rerenderCleanup(); } }, 'New Clean Up'));
  }
  mountActionBar(h('div', { class: 'action-bar' }, left, button));
}

async function runCleanup() {
  const c = cleanupState();
  const run = c.run;
  const types = Object.keys(CLEANUP_TYPE_LABELS).filter((t) => c.types.has(t)); // children-first order
  run.items = c.preview.filter((e) => previewTotal(e) > 0).map((e) => ({ id: e.id, name: e.name, status: 'queued', results: {} }));
  run.done = 0;
  run.running = true;
  run.paused = false;
  rerenderCleanup();
  for (const item of run.items) {
    item.status = 'running';
    for (const type of types) {
      while (run.paused) await new Promise((r) => setTimeout(r, 400));
      run.phase = item.name + ': deleting ' + CLEANUP_TYPE_LABELS[type].toLowerCase() + '…';
      rerenderCleanup();
      const res = await send({ type: 'CLEANUP_DELETE_TYPE', payload: { clientId: item.id, type } });
      item.results[type] = res.ok ? res.data : { total: 0, deleted: 0, failures: [], error: res.error };
    }
    const results = Object.values(item.results);
    const failed = results.some((r) => r.error || r.failures?.length);
    const deletedAny = results.some((r) => r.deleted);
    item.status = !failed ? 'done' : deletedAny ? 'partial' : 'failed';
    setItemIssues('cleanup', item.name, Object.entries(item.results).flatMap(([type, r]) => (r.error
      ? [{ severity: 'error', detail: CLEANUP_TYPE_LABELS[type] + ': ' + r.error }]
      : (r.failures || []).map((f) => ({ severity: 'error', detail: CLEANUP_TYPE_LABELS[type] + ' record ' + f.id + ' not deleted: ' + f.detail })))));
    await saveIssues();
    run.done++;
    rerenderCleanup();
  }
  run.running = false;
  run.phase = '';
  rerenderCleanup();
  const deleted = run.items.reduce((n, i) => n + Object.values(i.results).reduce((m, r) => m + (r.deleted || 0), 0), 0);
  await recordEvent('Client clean up', deleted + ' records deleted across ' + run.items.length + ' client(s)');
  showToast('Clean up finished: ' + deleted + ' records deleted.');
}

function exportCleanupCsv() {
  const rows = [['client', 'record_type', 'total', 'deleted', 'failed_record_id', 'detail']];
  for (const i of cleanupState().run.items) {
    for (const [type, r] of Object.entries(i.results)) {
      if (r.failures?.length) for (const f of r.failures) rows.push([i.name, type, r.total, r.deleted, f.id, f.detail]);
      else rows.push([i.name, type, r.total, r.deleted, '', r.error || '']);
    }
  }
  const csv = rows.map((row) => row.map((v) => '"' + String(v ?? '').replace(/"/g, '""') + '"').join(',')).join('\n');
  const a = h('a', { href: URL.createObjectURL(new Blob([csv], { type: 'text/csv' })), download: 'client-cleanup-' + new Date().toISOString().slice(0, 10) + '.csv' });
  document.body.appendChild(a);
  a.click();
  a.remove();
}

// ---------- settings ----------

function renderSettings() {
  const body = $('settingsBody');
  const hasKey = !!state.config.apiKey;
  const status = state.conn.status;
  const ok = status === 'ok';

  // API connection card
  const keyInput = h('input', {
    id: 'apiKeyInput', class: 'input', type: 'password', autocomplete: 'off', spellcheck: 'false',
    placeholder: hasKey ? '•••••••••••••••• (saved)' : 'Paste your ScalePad API key',
  });
  const toggle = h('button', {
    class: 'icon-btn', type: 'button', 'aria-label': 'Show or hide API key', 'data-tip': 'Show / hide',
    onclick: () => { keyInput.type = keyInput.type === 'password' ? 'text' : 'password'; },
  }, icon('eye'));
  const stateText = {
    ok: ['Connected', 'API key verified · ' + state.conn.users.length + ' active user(s) found'],
    bad: ['Connection failed', state.conn.error || 'The saved key was rejected.'],
    none: ['Not connected', 'Add an API key to enable migrations.'],
    checking: ['Checking…', 'Verifying the saved API key.'],
    unknown: ['Checking…', 'Verifying the saved API key.'],
  }[status];

  const apiCard = h('section', { class: 'card', 'aria-labelledby': 'apiCardTitle' },
    h('div', { class: 'status-row' },
      h('span', { class: 'state-icon ' + (ok ? 'ok' : (status === 'bad' || status === 'none') ? 'bad' : '') }, icon(ok ? 'check' : 'key')),
      h('div', {}, h('strong', { id: 'apiCardTitle', text: 'ScalePad CS API · ' + stateText[0] }), h('small', { text: stateText[1] })),
    ),
    h('div', { class: 'field' },
      h('label', { class: 'field-label', for: 'apiKeyInput', text: hasKey ? 'Replace API key' : 'API key' }),
      h('div', { class: 'input-group' }, keyInput, toggle),
      h('span', { class: 'field-help', text: 'Stored locally in this browser profile. Requests go to api.scalepad.com only.' }),
    ),
    h('div', { class: 'btn-row' },
      h('button', { class: 'btn btn-primary', type: 'button', onclick: saveApiKey }, ok && !hasKey ? 'Save' : 'Save & Test'),
      hasKey ? h('button', { class: 'btn btn-secondary', type: 'button', onclick: () => verifyConnection(true) }, 'Test') : '',
    ),
    hasKey ? h('button', { class: 'btn btn-danger-ghost btn-block', type: 'button', onclick: removeApiKey }, 'Remove API Key') : '',
  );

  // defaults
  const evaluator = h('select', { id: 'evaluatorSelect', class: 'input', disabled: !ok });
  fillEvaluatorSelect(evaluator);
  evaluator.addEventListener('change', async () => {
    state.config.evaluateUserId = evaluator.value;
    await send({ type: 'SET_EVALUATE_USER', evaluateUserId: evaluator.value });
    showToast('Default assigned user saved.');
    renderRail();
  });
  const defaultsCard = h('section', { class: 'card', 'aria-labelledby': 'defaultsTitle' },
    h('h2', { id: 'defaultsTitle', class: 'card-title', text: 'Migration defaults' }),
    h('p', { class: 'muted', text: 'Each migrated item keeps its owner: the person who owns, created or evaluated it in the source is matched to a ScalePad user: by full name for page migrations, by email then name for tenant migrations.' }),
    h('div', { class: 'field' },
      h('label', { class: 'field-label', for: 'evaluatorSelect', text: 'Default assigned user' }),
      evaluator,
      h('span', { class: 'field-help', text: ok ? 'Used only when the source person can’t be matched to a ScalePad user, for owners, assignees and assessment evaluators.' : 'Connect the API to load users.' }),
    ),
  );

  // source access
  const accessCard = h('section', { class: 'card', 'aria-labelledby': 'accessTitle' },
    h('h2', { id: 'accessTitle', class: 'card-title', text: 'Source page access' }),
    h('p', { class: 'muted', text: 'The utility reads pages on these sites only after you allow it.' }),
    // Only sources that are actually built: nothing else should be able to ask for a host.
    h('div', { style: 'margin-top:8px' }, ...SOURCES.filter((source) => source.status !== 'planned').map((source) => {
      const granted = !!state.access[source.id];
      return h('div', { class: 'access-row' },
        makeLogo(source),
        h('span', {}, h('strong', { text: source.name }), h('small', { text: source.origins[0].replace('https://', '').replace('/*', '') })),
        granted
          ? h('span', { class: 'chip chip-success', text: 'Allowed' })
          : h('button', { class: 'btn btn-secondary btn-sm', type: 'button', onclick: () => requestAccess(source) }, 'Allow'),
      );
    })),
  );

  // backup: settings + every migration record (the ledgers that stop a second run duplicating the first)
  const ledgerCard = h('section', { class: 'card', 'aria-labelledby': 'ledgerTitle' },
    h('h2', { id: 'ledgerTitle', class: 'card-title', text: 'Backup' }),
    h('p', { class: 'muted', text: 'Your settings and everything this browser has already migrated, in one file. Import it on another computer or Chrome profile to pick up where you left off without creating anything twice.' }),
    h('ul', { class: 'muted small', style: 'padding-left:18px;margin:8px 0 0' },
      h('li', { text: 'Settings: default assigned user, source order, saved client matches.' }),
      h('li', { text: 'Migration records: ' + Object.values(BACKUP_LABELS).join(', ') + '.' }),
      h('li', { text: 'Not included: API keys, Vanta and Drata credentials, and other secrets.' })),
    h('div', { class: 'picker-actions', style: 'margin-top:10px' },
      h('button', { class: 'btn btn-secondary btn-sm', type: 'button', onclick: exportLedger }, 'Export backup'),
      h('button', { class: 'btn btn-secondary btn-sm', type: 'button', onclick: importLedger }, 'Import backup')),
    h('span', { class: 'field-help', style: 'margin-top:8px', text: 'Importing merges records (entries already in this browser win) and asks before applying settings. Files from the older “Export record” still import.' }),
  );

  body.replaceChildren(inlineGuide('settings'), apiCard, defaultsCard, experienceCard(), accessCard, ledgerCard);
  const settingsHead = document.querySelector('#settingsView .page-head');
  if (settingsHead && !settingsHead.querySelector('.help-btn')) { settingsHead.classList.add('has-help'); settingsHead.appendChild(helpButton('settings')); }
}

const BACKUP_LABELS = {
  propelMigrationLedger: 'Propel, MyITProcess and Strategy Overview',
  controlmapTenantLedger: 'ControlMap tenant migration',
  tenantMigrationLedger: 'ScalePad CS tenant migration',
  controlmapSyncItems: 'ControlMap workstream sync',
  vantaMigrationLedger: 'Vanta → ControlMap',
  drataMigrationLedger: 'Drata → ControlMap',
};

async function exportLedger() {
  const res = await send({ type: 'EXPORT_BACKUP' });
  if (!res.ok) { showToast('Could not read the settings and records.'); return; }
  const a = h('a', {
    href: URL.createObjectURL(new Blob([JSON.stringify(res.data, null, 2)], { type: 'application/json' })),
    download: 'scalepad-migration-utility-backup-' + new Date().toISOString().slice(0, 10) + '.json',
  });
  document.body.appendChild(a);
  a.click();
  a.remove();
  const entries = Object.values(res.data.summary || {}).reduce((n, x) => n + x, 0);
  showToast('Exported your settings and ' + entries + ' migration record entr' + (entries === 1 ? 'y' : 'ies') + '. No API keys are included.');
}

function importLedger() {
  const picker = h('input', { type: 'file', accept: 'application/json,.json', style: 'display:none' });
  picker.addEventListener('change', async () => {
    const file = picker.files?.[0];
    picker.remove();
    if (!file) return;
    let parsed;
    try { parsed = JSON.parse(await file.text()); } catch (_e) { showToast('That file is not valid JSON.'); return; }
    const s = parsed?.settings || {};
    const parts = [
      s.evaluateUserId ? 'default assigned user' : null,
      s.uiPrefs?.sourceOrder?.length ? 'source order' : null,
      s.uiPrefs?.experience?.done && !s.uiPrefs.experience.all ? 'your picked tools' : null,
      Object.keys(s).some((k) => k.startsWith('propelClientMap')) ? 'saved client matches' : null,
    ].filter(Boolean);
    const applySettings = parts.length
      ? confirm('Migration records in this file will be merged into this browser’s records.\n\nAlso apply its settings (' + parts.join(', ') + ')?\n\nOK applies them; Cancel imports the records only.')
      : false;
    const res = await send({ type: 'IMPORT_BACKUP', payload: { file: parsed, applySettings } });
    if (!res.ok) { showToast(res.error || 'Could not import that file.'); return; }
    const added = Object.values(res.data.added || {}).reduce((n, x) => n + x, 0);
    if (res.data.settingsApplied.length) {
      await loadPrefs();
      const cfg = await send({ type: 'GET_CONFIG' });
      if (cfg.ok) state.config = cfg.data || state.config;
      renderRail();
      if (state.view === 'settings') renderSettings(); else renderHome();
    }
    showToast('Added ' + added + ' new record entr' + (added === 1 ? 'y' : 'ies') + (res.data.settingsApplied.length ? ' and applied the settings.' : '.'));
  });
  document.body.appendChild(picker);
  picker.click();
}

function fillEvaluatorSelect(select) {
  select.replaceChildren();
  if (!state.conn.users.length) {
    select.appendChild(h('option', { value: '', text: isConnected() ? 'No active users found' : 'Not connected' }));
    return;
  }
  select.appendChild(h('option', { value: '', text: 'Select a user…' }));
  for (const user of state.conn.users) {
    const name = ((user.first_name || '') + ' ' + (user.last_name || '')).trim();
    select.appendChild(h('option', { value: user.user_id, text: name + ' (' + user.email + ')' }));
  }
  select.value = state.config.evaluateUserId || '';
}

async function saveApiKey() {
  const input = $('apiKeyInput');
  const apiKey = input?.value.trim();
  if (!apiKey) {
    showToast('Paste an API key first.');
    input?.focus();
    return;
  }
  await send({ type: 'SET_API_KEY', apiKey });
  state.config.apiKey = apiKey;
  await verifyConnection(true);
  if (isConnected()) await recordEvent('Connected ScalePad CS', 'API key verified');
}

async function removeApiKey() {
  if (!confirm('Remove the saved ScalePad CS API key from this browser?')) return;
  await send({ type: 'SET_API_KEY', apiKey: null });
  state.config.apiKey = null;
  state.conn = { status: 'none', users: [], error: null };
  showToast('API key removed.');
  refreshChrome();
}

async function verifyConnection(announce = false) {
  if (!state.config.apiKey) {
    state.conn = { status: 'none', users: [], error: null };
    refreshChrome();
    return;
  }
  state.conn.status = 'checking';
  refreshChrome();
  const response = await send({ type: 'RECENT_EVALUATORS' });
  if (response.ok) {
    state.conn = { status: 'ok', users: response.data || [], error: null };
    if (announce) showToast('Connected to ScalePad CS.');
  } else {
    state.conn = { status: 'bad', users: [], error: response.error };
    if (announce) showToast('Connection failed: ' + (response.error || 'unknown error'));
  }
  refreshChrome();
}

function refreshChrome() {
  renderRail();
  renderFooter();
  if (state.view === 'settings') renderSettings();
  if (state.view === 'home') renderHome();
  if (state.view === 'source') renderSource();
  setRailActive();
}

function setRailActive() {
  for (const button of document.querySelectorAll('.rail-source')) {
    button.classList.toggle('is-active', state.view === 'source' && button.dataset.source === state.sourceId);
  }
}

// ---------- state + context ----------

async function loadState() {
  state.tab = await activeTab();
  const response = await send({ type: 'GET_SIDE_PANEL_STATE', tabId: state.tab?.id });
  if (response.ok && response.data) state.data = response.data;
  renderContextBar();
}

async function refreshContext({ silent = false } = {}) {
  if (refreshInFlight) return;
  state.tab = await activeTab();
  if (!state.tab?.id) {
    renderContextBar();
    if (!silent) showToast('No active tab is available.');
    return;
  }
  refreshInFlight = true;
  $('refreshContextBtn').disabled = true;
  const response = await send({ type: 'GET_SIDE_PANEL_CONTEXT', tabId: state.tab.id });
  refreshInFlight = false;
  $('refreshContextBtn').disabled = false;
  if (response.ok) state.data = response.data;
  renderContextBar();
  if (state.view === 'home') renderHome();
  if (!silent) showToast(response.ok ? 'Page refreshed.' : (response.error || 'This page cannot be read.'));
}

async function recordEvent(label, detail) {
  const response = await send({ type: 'RECORD_SIDE_PANEL_EVENT', tabId: state.tab?.id, event: { label, detail } });
  if (response.ok) {
    state.data = response.data;
  }
}

async function loadAccess() {
  for (const source of SOURCES) {
    // A source that isn't built has no host permission in the manifest, so there is nothing to check.
    if (source.status === 'planned') { state.access[source.id] = false; continue; }
    if (source.alwaysGranted) { state.access[source.id] = true; continue; }
    const response = await send({ type: 'GET_VENDOR_ACCESS', origins: source.origins });
    state.access[source.id] = !!response.data?.granted;
  }
}

async function requestAccess(source) {
  const granted = await new Promise((resolve) => {
    if (!chrome.permissions?.request) return resolve(false);
    chrome.permissions.request({ origins: source.origins }, (result) => resolve(!chrome.runtime.lastError && !!result));
  });
  if (!granted) {
    showToast('Page access was not granted for ' + source.name + '.');
    return false;
  }
  state.access[source.id] = true;
  showToast(source.name + ' page access allowed.');
  if (state.view === 'settings') renderSettings();
  if (state.view === 'source') renderSource();
  return true;
}

async function openSourceInActiveTab(source) {
  state.tab = await activeTab();
  if (!state.tab?.id) {
    showToast('No active tab is available.');
    return;
  }
  await chrome.tabs.update(state.tab.id, { url: source.startUrl });
  await recordEvent('Opened ' + source.name, source.startUrl);
}

// ---------- source detail ----------

async function openSource(sourceId) {
  const source = sourceById(sourceId);
  if (!source) return;
  setView('source', { sourceId });
  await recordEvent('Opened source', source.name);
  if (ENGINES[source.id]) { useEngine(source.id); await loadPropelList(); }
}

function renderSource() {
  const source = sourceById(state.sourceId);
  if (!source) return setView('home');
  if (ENGINES[source.id]) { useEngine(source.id); renderPropel(source); }
  else if (GRC_SOURCES[source.id]) renderGrcSource(source);
  else if (source.id === 'lifecycleinsights') renderLciReport(source);
  else renderGenericSource(source);
}

// ----- GRC → ControlMap (Vanta, Drata) -----
// API-to-API migrations into one ControlMap client. Each source supplies its connect form and a
// few words; the flow is shared: connect → choose → check readiness → dry run → migrate. The run
// goes one record type at a time so the panel can show progress, and every type is recorded in a
// ledger so a re-run only fills gaps.

const GRC_OBJECTS = {
  controls: 'Controls',
  policies: 'Policies',
  evidence: 'Evidence & files',
  risks: 'Risks',
  vendors: 'Vendors',
};
const GRC_ORDER = ['controls', 'policies', 'evidence', 'risks', 'vendors'];

const GRC_SOURCES = {
  vanta: {
    msg: 'VANTA',
    regions: [['us', 'US, EU or AU (api.vanta.com)', 'https://api.vanta.com/*'], ['gov', 'Vanta for Government (api.vanta-gov.com)', 'https://api.vanta-gov.com/*']],
    fields: [['clientId', 'Client ID', 'text'], ['clientSecret', 'Client secret', 'password']],
    secretHelp: 'Kept in memory for this browser session only, never saved to disk. Vanta allows one active login per application, so don’t reuse an app another tool depends on.',
    connectedText: (s) => (s.frameworks ?? '?') + ' framework(s) available. The connection lasts for this browser session only.',
    library: ['Include Vanta’s standard controls', 'Off: only your custom controls. On: also the Vanta library controls in the chosen frameworks. Controls that already exist in ControlMap with the same code or name are matched, not duplicated.', true],
    status: ['Estimate control status from Vanta results', 'Vanta’s API has no control status. When on, a control whose tests and documents are all OK is set to Implemented, partly OK to Partially Implemented. Off: status is left for you to set.', false],
    statusPhase: 'Setting estimated control status…',
    rate: 'Vanta allows about 50 requests a minute, so a large account takes a few minutes.',
    untested: 'Built from Vanta’s API documentation and not yet run against a live Vanta account. Use Dry run first and check the results in ControlMap.',
  },
  drata: {
    msg: 'DRATA',
    regions: [['na', 'North America (public-api.drata.com)', 'https://public-api.drata.com/*'], ['eu', 'Europe (public-api.eu.drata.com)', 'https://public-api.eu.drata.com/*'], ['apac', 'Asia Pacific (public-api.apac.drata.com)', 'https://public-api.apac.drata.com/*']],
    fields: [['apiKey', 'API key', 'password']],
    secretHelp: 'Kept in memory for this browser session only, never saved to disk.',
    connectedText: (s) => (s.workspaces ?? '?') + ' workspace(s) available. The connection lasts for this browser session only.',
    // Evidence and policy files download from Drata's signed storage links.
    extraOrigins: ['https://*.amazonaws.com/*'],
    workspaces: true,
    library: ['Include controls outside the chosen frameworks', 'Off: only controls linked to the chosen frameworks. On: every active control in the workspace. Controls that already exist in ControlMap with the same code or name are matched, not duplicated.', false],
    status: ['Set control status from Drata readiness', 'Drata marks each control ready or not. Ready becomes Implemented; some passing tests or valid evidence becomes Partially Implemented; otherwise Not Implemented.', true],
    statusPhase: 'Setting control status from Drata…',
    rate: 'Drata allows about 500 requests a minute.',
    untested: 'Built from Drata’s API documentation and not yet run against a live Drata account. Use Dry run first and check the results in ControlMap.',
  },
};

function grcState(id) {
  state.grc = state.grc || {};
  if (!state.grc[id]) {
    const cfg = GRC_SOURCES[id];
    state.grc[id] = {
      status: null, frameworks: null, workspaces: null, workspaceId: '', cmClients: null, loading: false, busy: false, error: null,
      region: cfg.regions[0][0], form: {}, cmClientId: '', frameworkIds: new Set(), objects: new Set(GRC_ORDER),
      includeLibrary: cfg.library[2], deriveStatus: cfg.status[2], controlSet: '', controlFamily: '', lookups: null,
      preflight: null, dryRun: null, result: null, phase: '',
    };
  }
  return state.grc[id];
}
const rerenderGrc = (id) => { if (state.view === 'source' && state.sourceId === id) renderSource(); };
const grcSend = (id, type, payload) => send({ type: GRC_SOURCES[id].msg + '_' + type, ...(payload ? { payload } : {}) });

async function grcInit(id) {
  const g = grcState(id);
  if (g.status || g.loading) return;
  g.loading = true;
  const res = await grcSend(id, 'STATUS');
  g.loading = false;
  g.status = res.ok ? res.data : { connected: false };
  if (g.status.connected) await grcLoadBasics(id);
  rerenderGrc(id);
}

async function grcConnect(id) {
  const cfg = GRC_SOURCES[id];
  const g = grcState(id);
  const values = Object.fromEntries(cfg.fields.map(([key]) => [key, ($('grc-' + id + '-' + key)?.value || '').trim()]));
  if (cfg.fields.some(([key]) => !values[key])) { g.error = 'Fill in ' + cfg.fields.map(([, label]) => label.toLowerCase()).join(' and ') + '.'; return rerenderGrc(id); }
  // Host access is requested here, from the click, as Chrome requires.
  const origins = [cfg.regions.find(([r]) => r === g.region)[2], ...(cfg.extraOrigins || [])];
  const granted = await chrome.permissions.request({ origins }).catch(() => false);
  if (!granted) { g.error = 'Chrome access to ' + origins.map((o) => o.replace('/*', '')).join(' and ') + ' is needed.'; return rerenderGrc(id); }
  g.busy = true; g.error = null; rerenderGrc(id);
  const res = await grcSend(id, 'CONNECT', { ...values, region: g.region });
  g.busy = false;
  if (!res.ok) { g.error = res.error; return rerenderGrc(id); }
  g.status = res.data;
  for (const [key, , kind] of cfg.fields) if (kind !== 'password') g.form[key] = values[key];
  await grcLoadBasics(id);
  await recordEvent('Connected ' + sourceById(id).name, '');
  rerenderGrc(id);
}

async function grcDisconnect(id) {
  await grcSend(id, 'DISCONNECT');
  state.grc[id] = null;
  rerenderGrc(id);
}

async function grcLoadBasics(id) {
  const cfg = GRC_SOURCES[id];
  const g = grcState(id);
  if (cfg.workspaces && !g.workspaces) {
    const ws = await grcSend(id, 'WORKSPACES');
    if (ws.ok) { g.workspaces = ws.data; g.workspaceId = g.workspaceId || String((ws.data.find((w) => w.primary) || ws.data[0])?.id || ''); } else g.error = ws.error;
  }
  const [fw, cm] = await Promise.all([grcSend(id, 'FRAMEWORKS', { workspaceId: g.workspaceId }), g.cmClients ? null : grcSend(id, 'CM_CLIENTS')]);
  if (fw.ok) { g.frameworks = fw.data; g.frameworkIds = new Set(fw.data.map((f) => String(f.id))); } else g.error = fw.error;
  if (cm) { if (cm.ok) g.cmClients = cm.data; else g.error = cm.error; }
}

async function grcLoadLookups(id) {
  const g = grcState(id);
  g.lookups = null;
  if (!g.cmClientId) return rerenderGrc(id);
  const res = await grcSend(id, 'CM_LOOKUPS', { cmClientId: g.cmClientId });
  if (res.ok) {
    g.lookups = res.data;
    if (!g.lookups.controlSets.includes(g.controlSet)) g.controlSet = g.lookups.controlSets[0] || '';
    if (!g.lookups.controlFamilies.includes(g.controlFamily)) g.controlFamily = g.lookups.controlFamilies[0] || '';
  } else g.error = res.error;
  rerenderGrc(id);
}

function grcPayload(id, extra = {}) {
  const g = grcState(id);
  return {
    cmClientId: g.cmClientId, workspaceId: g.workspaceId, frameworkIds: [...g.frameworkIds], objects: GRC_ORDER.filter((k) => g.objects.has(k)),
    includeLibrary: g.includeLibrary, deriveStatus: g.deriveStatus, controlSet: g.controlSet, controlFamily: g.controlFamily, ...extra,
  };
}

async function grcPreflight(id) {
  const g = grcState(id);
  g.busy = true; g.error = null; g.preflight = null; g.dryRun = null; g.result = null;
  g.phase = 'Reading ' + sourceById(id).name + ' and ControlMap… ' + GRC_SOURCES[id].rate;
  rerenderGrc(id);
  const res = await grcSend(id, 'PREFLIGHT', grcPayload(id));
  g.busy = false; g.phase = '';
  if (!res.ok) g.error = res.error; else g.preflight = res.data;
  rerenderGrc(id);
}

async function grcRun(id, dryRun) {
  const cfg = GRC_SOURCES[id];
  const g = grcState(id);
  const name = sourceById(id).name;
  const client = (g.cmClients || []).find((c) => c.id === g.cmClientId);
  const types = GRC_ORDER.filter((k) => g.objects.has(k));
  if (!client || !types.length) return;
  if (!dryRun && !confirm('Migrate ' + types.map((k) => GRC_OBJECTS[k].toLowerCase()).join(', ') + ' from ' + name + ' into the ControlMap client "' + client.name + '"?\n\n'
    + 'This creates records in ControlMap. Records already migrated are skipped.')) return;
  g.busy = true; g.error = null;
  const out = { counts: {}, notes: [], errors: [] };
  if (dryRun) g.dryRun = null; else g.result = null;
  const run = async (type, phase) => {
    g.phase = phase;
    rerenderGrc(id);
    const res = await grcSend(id, 'MIGRATE_STEP', grcPayload(id, { type, dryRun: !!dryRun }));
    if (!res.ok) { out.errors.push((GRC_OBJECTS[type] || type) + ': ' + res.error); return; }
    Object.assign(out.counts, res.data.counts);
    out.notes.push(...res.data.notes);
    out.errors.push(...res.data.errors);
  };
  for (const type of types) await run(type, (dryRun ? 'Checking ' : 'Migrating ') + GRC_OBJECTS[type].toLowerCase() + '…');
  if (!dryRun && g.deriveStatus && g.objects.has('controls')) await run('status', cfg.statusPhase);
  g.busy = false; g.phase = '';
  if (dryRun) g.dryRun = out; else {
    g.result = out;
    setItemIssues(id, name + ' → ' + client.name, [...out.errors.map((e) => ({ severity: 'error', detail: e })), ...out.notes.map((n) => ({ severity: 'warning', detail: n }))]);
    await saveIssues();
    await recordEvent(name + ' migration', client.name);
  }
  rerenderGrc(id);
}

function grcCounts(title, data) {
  const rows = Object.entries(data.counts || {});
  const label = (k) => ({ ...GRC_OBJECTS, files: 'Files', status: 'Control status' })[k] || k;
  return h('div', { class: 'callout callout-info', style: 'display:block' }, icon('check'),
    h('div', {},
      h('strong', { text: title }),
      rows.length ? h('div', { class: 'client-list', style: 'margin-top:6px' }, ...rows.map(([k, c]) => h('div', { class: 'review-item' },
        h('span', { class: 'review-main' }, h('strong', { text: label(k) }),
          h('small', { text: c.created + ' created · ' + c.updated + ' matched/updated · ' + c.skipped + ' skipped · ' + c.failed + ' failed' })))))
        : h('p', { class: 'muted small', text: 'Nothing to migrate for the selected types.' }),
      ...[...new Set(data.notes || [])].slice(0, 12).map((n) => h('p', { class: 'muted small', text: n })),
      ...(data.errors || []).slice(0, 10).map((e) => h('p', { class: 'muted small', text: e })),
      (data.errors || []).length > 10 ? h('p', { class: 'muted small', text: '…and ' + (data.errors.length - 10) + ' more. See Results.' }) : ''));
}

function renderGrcSource(source) {
  const id = source.id;
  const cfg = GRC_SOURCES[id];
  const g = grcState(id);
  if (!g.status) queueMicrotask(() => grcInit(id));
  const connected = !!g.status?.connected;
  const stepNames = ['Connect ' + source.name, 'Choose what to migrate', 'Check and preview', 'Migrate to ControlMap'];
  const current = !connected ? 0 : !g.preflight ? 1 : !g.dryRun ? 2 : 3;

  const region = h('select', { class: 'input', 'aria-label': source.name + ' region', disabled: connected || g.busy });
  for (const [value, text] of cfg.regions) region.appendChild(h('option', { value, text }));
  region.value = g.region;
  region.addEventListener('change', () => { g.region = region.value; });

  const connectCard = h('section', { class: 'card' },
    h('h2', { class: 'card-title', text: connected ? source.name + ' connected' : 'Connect ' + source.name }),
    connected
      ? h('div', {},
        h('p', { class: 'muted', text: cfg.connectedText(g.status) }),
        h('button', { class: 'link-btn', type: 'button', onclick: () => grcDisconnect(id) }, 'Disconnect ' + source.name))
      : h('div', {},
        h('div', { class: 'field' }, h('label', { class: 'field-label', text: 'Region' }), region),
        ...cfg.fields.map(([key, label, kind], i) => h('div', { class: 'field' },
          h('label', { class: 'field-label', for: 'grc-' + id + '-' + key, text: label }),
          h('input', { id: 'grc-' + id + '-' + key, class: 'input', type: kind, autocomplete: 'off', spellcheck: 'false', value: kind === 'password' ? '' : g.form[key] || '' }),
          i === cfg.fields.length - 1 ? h('span', { class: 'field-help', text: cfg.secretHelp }) : '')),
        h('button', { class: 'btn btn-primary btn-block', type: 'button', disabled: g.busy || !isConnected(), onclick: () => grcConnect(id) }, g.busy ? 'Connecting…' : 'Connect ' + source.name)));

  const chooseCard = connected ? (() => {
    const reset = () => { g.preflight = null; g.dryRun = null; g.result = null; };
    const client = h('select', { class: 'input', 'aria-label': 'ControlMap client' });
    client.appendChild(h('option', { value: '', text: g.cmClients ? 'Select a ControlMap client…' : 'Loading clients…' }));
    for (const c of g.cmClients || []) client.appendChild(h('option', { value: c.id, text: c.name }));
    client.value = g.cmClientId;
    client.addEventListener('change', () => { g.cmClientId = client.value; reset(); grcLoadLookups(id); });

    let workspace = '';
    if (cfg.workspaces) {
      const ws = h('select', { class: 'input', 'aria-label': source.name + ' workspace' });
      for (const w of g.workspaces || []) ws.appendChild(h('option', { value: String(w.id), text: w.name + (w.primary ? ' (primary)' : '') }));
      ws.value = g.workspaceId;
      ws.addEventListener('change', async () => { g.workspaceId = ws.value; g.frameworks = null; reset(); rerenderGrc(id); await grcLoadBasics(id); rerenderGrc(id); });
      workspace = h('div', { class: 'field' }, h('label', { class: 'field-label', text: source.name + ' workspace' }), ws,
        h('span', { class: 'field-help', text: 'Frameworks, controls and evidence come from this workspace. Policies, risks and vendors are account-wide.' }));
    }

    const pick = (label, key, options) => {
      const s = h('select', { class: 'input', 'aria-label': label });
      if (!options.length) s.appendChild(h('option', { value: '', text: g.lookups ? 'None in this client' : 'Choose a client first' }));
      for (const o of options) s.appendChild(h('option', { value: o, text: o }));
      s.value = g[key];
      s.addEventListener('change', () => { g[key] = s.value; g.dryRun = null; });
      return h('div', { class: 'field' }, h('label', { class: 'field-label', text: label }), s);
    };
    const check = ([label, help], key) => {
      const box = h('input', { type: 'checkbox' });
      box.checked = !!g[key];
      box.addEventListener('change', () => { g[key] = box.checked; reset(); rerenderGrc(id); });
      return h('div', { class: 'field' }, h('label', { class: 'toggle-chip' }, box, label), help ? h('span', { class: 'field-help', text: help }) : '');
    };
    return h('section', { class: 'card' },
      h('h2', { class: 'card-title', text: 'Choose what to migrate' }),
      h('div', { class: 'field' }, h('label', { class: 'field-label', text: 'Into ControlMap client' }), client),
      workspace,
      h('div', { class: 'field' }, h('span', { class: 'field-label', text: source.name + ' frameworks' }),
        g.frameworks
          ? h('div', { class: 'type-grid' }, ...g.frameworks.map((f) => {
            const box = h('input', { type: 'checkbox' });
            box.checked = g.frameworkIds.has(String(f.id));
            box.addEventListener('change', () => { box.checked ? g.frameworkIds.add(String(f.id)) : g.frameworkIds.delete(String(f.id)); reset(); });
            return h('label', { class: 'toggle-chip' }, box, f.name);
          }))
          : h('p', { class: 'muted small', text: 'Loading frameworks…' }),
        h('span', { class: 'field-help', text: 'Controls are linked to the matching ControlMap framework’s requirements. Frameworks must already be enabled on the ControlMap client.' })),
      h('div', { class: 'field' }, h('span', { class: 'field-label', text: 'Records' }),
        h('div', { class: 'type-grid' }, ...Object.entries(GRC_OBJECTS).map(([k, label]) => {
          const box = h('input', { type: 'checkbox' });
          box.checked = g.objects.has(k);
          box.addEventListener('change', () => { box.checked ? g.objects.add(k) : g.objects.delete(k); g.dryRun = null; });
          return h('label', { class: 'toggle-chip' }, box, label);
        }))),
      check(cfg.library, 'includeLibrary'),
      pick('Control set for new controls', 'controlSet', g.lookups?.controlSets || []),
      pick('Control family for new controls', 'controlFamily', g.lookups?.controlFamilies || []),
      check(cfg.status, 'deriveStatus'),
      h('div', { class: 'btn-row' },
        h('button', { class: 'btn btn-secondary', type: 'button', disabled: g.busy || !g.cmClientId, onclick: () => grcPreflight(id) }, g.busy && !g.preflight ? 'Checking…' : 'Check readiness'),
        h('button', { class: 'btn btn-secondary', type: 'button', disabled: g.busy || !g.preflight, onclick: () => grcRun(id, true) }, 'Dry run'),
        h('button', { class: 'btn btn-primary', type: 'button', disabled: g.busy || !g.dryRun, onclick: () => grcRun(id, false) }, 'Migrate')));
  })() : '';

  const p = g.preflight;
  const preflightBox = p ? h('div', { class: 'callout callout-info', style: 'display:block' }, icon('alert'),
    h('div', {},
      h('strong', { text: 'In ' + source.name }),
      h('p', { class: 'muted small', text: Object.entries(p.counts).map(([k, n]) => n + ' ' + (GRC_OBJECTS[k] || k).toLowerCase()).join(' · ') }),
      ...(p.frameworks || []).map((f) => h('p', { class: 'muted small', text: f.name + ': ' + (f.cmName ? 'matched to ' + f.cmName + ' · ' + f.requirementsMatched + ' of ' + f.requirements + ' requirements matched' : 'not enabled on this ControlMap client, so controls are created without framework links') })),
      p.controls ? h('p', { class: 'muted small', text: 'Controls: ' + p.controls.match + ' already in ControlMap (matched) · ' + p.controls.create + ' to create' }) : '',
      ...(p.notes || []).map((n) => h('p', { class: 'muted small', text: n })))) : '';

  const notice = h('div', { class: 'callout callout-info' }, icon('alert'), h('div', {}, h('strong', { text: 'In progress. ' }), cfg.untested));

  $('sourceDetail').replaceChildren(
    ...detailHeader(source),
    stepper(stepNames, current),
    isConnected() ? '' : connectCallout(),
    connected ? '' : guideCard(id + '-connect', { remember: true }),
    connectCard,
    chooseCard,
    preflightBox,
    g.dryRun ? grcCounts('Dry run: nothing was written', g.dryRun) : '',
    g.result ? grcCounts('Migration complete', g.result) : '',
    g.busy && g.phase ? h('p', { class: 'muted small', 'aria-live': 'polite', text: g.phase }) : '',
    g.error ? h('div', { class: 'callout callout-warn' }, icon('alert'), h('div', { text: g.error })) : '',
    notice,
  );
}

function detailHeader(source) {
  return [
    h('button', { class: 'back-btn', type: 'button', onclick: () => setView('home') }, icon('back'), 'Home'),
    h('div', { class: 'detail-head' },
      makeLogo(source, 'lg'),
      h('div', { class: 'title' }, h('h1', { id: 'sourceTitle', text: source.name }), h('p', { text: source.tagline })),
      statusChip(source.status),
      helpButton(source.id),
    ),
    inlineGuide(source.id),
  ];
}

function stepper(steps, current) {
  return h('div', { class: 'stepper', role: 'group', 'aria-label': 'Migration progress' },
    h('div', { class: 'stepper-label' },
      h('span', {}, 'Step ' + (current + 1) + ' of ' + steps.length + ': ', h('strong', { text: steps[current] })),
    ),
    h('div', { class: 'stepper-bar', 'aria-hidden': 'true' },
      ...steps.map((_s, i) => h('span', { class: i < current ? 'done' : i === current ? 'current' : '' }))),
  );
}

function connectCallout() {
  return h('div', { class: 'callout callout-warn' }, icon('alert'),
    h('div', {},
      h('strong', { text: 'Connect ScalePad CS first. ' }),
      'Migrations need a verified API key.',
      h('div', {}, h('button', { class: 'btn btn-secondary btn-sm', type: 'button', onclick: () => setView('settings') }, 'Open Settings')),
    ));
}

function renderGenericSource(source) {
  const granted = !!state.access[source.id];
  const onSource = detectedSource()?.id === source.id;
  // A source can describe its own workflow (e.g. API-based ones) with plan.steps: [[title, text], …].
  const planSteps = source.plan?.steps || [
    ['Allow page access', 'Lets the utility read ' + source.name + ' pages you open.'],
    ['Open the source page', 'Navigate to the client or roadmap you want to bring over.'],
    ['Scan and review', 'We read the page and show the records we found.'],
    ['Push to ' + (source.destination || 'ScalePad CS'), 'Matched records are written through the ' + (source.destination || 'ScalePad CS') + ' API.'],
  ];
  const steps = source.plan?.steps ? planSteps.map(([title]) => title) : ['Allow page access', 'Open ' + source.name, 'Scan the page', 'Review and push'];
  const current = source.plan?.steps ? 0 : !granted ? 0 : !onSource ? 1 : 2;

  const card = h('section', { class: 'card' },
    h('h2', { class: 'card-title', text: 'How this migration works' }),
    h('p', { class: 'muted', text: source.description }),
    h('ol', { class: 'steps-preview' }, ...planSteps.map(([title, text]) => h('li', {}, h('span', {}, h('strong', { text: title }), text)))),
  );

  const actions = source.status === 'planned'
    ? h('section', { class: 'card' },
      h('h2', { class: 'card-title', text: 'Not built yet' }),
      h('p', { class: 'muted', text: source.plan?.notBuilt || 'This migration is still being built, so the utility does not read ' + source.origins[0].replace('https://', '').replace('/*', '') + ' and does not ask for access to it.' }))
    : h('section', { class: 'card' },
    !granted
      ? h('div', {},
        h('h2', { class: 'card-title', text: 'Allow page access' }),
        h('p', { class: 'muted', text: 'Chrome will ask before the utility can read ' + source.origins[0].replace('https://', '').replace('/*', '') + '.' }),
        h('button', { class: 'btn btn-primary btn-block', type: 'button', onclick: () => requestAccess(source) }, icon('lock'), 'Allow Page Access'))
      : h('div', {},
        h('h2', { class: 'card-title', text: onSource ? source.name + ' is open' : 'Open ' + source.name }),
        h('p', { class: 'muted', text: onSource ? 'Capture the page to keep its context with this workspace.' : 'Open the platform in this tab, then come back here.' }),
        onSource
          ? h('button', { class: 'btn btn-primary btn-block', type: 'button', onclick: () => captureSourcePage(source) }, icon('scan'), 'Scan This Page')
          : h('button', { class: 'btn btn-primary btn-block', type: 'button', onclick: () => openSourceInActiveTab(source) }, icon('external'), 'Open ' + source.name)),
  );

  const notice = source.status !== 'ready'
    ? h('div', { class: 'callout callout-info' }, icon('alert'), h('div', {},
      h('strong', { text: source.status === 'building' ? 'In progress. ' : 'Coming soon. ' }),
      source.status === 'building'
        ? 'Record extraction for ' + source.name + ' is being built. Page access and scanning work today.'
        : 'Migration from ' + source.name + ' is planned. Nothing is read from ' + source.name + ' until it is built.'))
    : '';

  $('sourceDetail').replaceChildren(
    ...detailHeader(source),
    stepper(steps, current),
    isConnected() ? '' : connectCallout(),
    actions,
    card,
    notice,
  );
}

async function captureSourcePage(source) {
  if (!state.access[source.id] && !(await requestAccess(source))) return;
  await refreshContext({ silent: true });
  if (!state.data.context) {
    showToast('No readable page context was returned.');
    return;
  }
  await recordEvent('Scanned ' + source.name + ' page', state.data.context.title || state.data.context.host);
  showToast(source.name + ' page captured.');
}

// ---------- Propel Your MSP ----------

// One migration engine, two sources. Each source supplies an in-page extractor that returns
// records in the same shapes, so Step 1 / Step 2, ledgers, outcomes and issues are shared.
const ENGINES = {
  propel: {
    id: 'propel', name: 'Propel', fullName: 'Propel Your MSP', host: 'app.propelyourmsp.com',
    extract: () => window.Propel.propelPageExtract,
    primaryCategory: 'Production Questionnaires', primaryLabel: 'production questionnaires',
    projectTemplates: true, keySuffix: '',
    company: 'company', companies: 'companies', audit: 'audit', audits: 'audits',
    questionnaires: 'questionnaires', questionnairesTitle: 'Audit questionnaires',
    weightsHint: 'Weights in ScalePad CS are set in proportion to Propel points.',
    matchHint: 'by ConnectWise ID and name', latestLabel: 'Latest per questionnaire',
  },
  myitprocess: {
    id: 'myitprocess', name: 'MyITProcess', fullName: 'MyITProcess', host: 'new.live.myitprocess.com',
    extract: () => window.MyItp.myItpPageExtract,
    primaryCategory: 'Review templates', primaryLabel: 'review templates',
    projectTemplates: false, keySuffix: ':myitprocess',
    company: 'client', companies: 'clients', audit: 'review', audits: 'reviews',
    questionnaires: 'review templates', questionnairesTitle: 'Review templates',
    weightsHint: 'Questions are weighted equally. Answers use the vCIO alignment rating (Aligned, Marginal, Vulnerable, N/A).',
    matchHint: 'by name', latestLabel: 'Latest review',
    adaptProjects: (projects) => window.MyItp.adaptProjects(projects),
  },
  strategyoverview: {
    id: 'strategyoverview', name: 'Strategy Overview', fullName: 'Strategy Overview', host: 'app.us.strategyoverview.com',
    extract: () => window.SoAdapter.soPageExtract, world: 'MAIN',
    primaryCategory: 'Strategy templates', primaryLabel: 'strategy templates',
    projectTemplates: false, keySuffix: ':strategyoverview',
    company: 'company', companies: 'companies', audit: 'report', audits: 'reports',
    questionnaires: 'strategy templates', questionnairesTitle: 'Strategy templates',
    weightsHint: 'Weights follow Strategy Overview health weights. Answers use the grade (Healthy, Warning, Danger, Not applicable).',
    matchHint: 'by name', latestLabel: 'Latest report',
    adaptProjects: (projects) => window.SoAdapter.adaptProjects(projects),
  },
};
const ENGINE_BAG_KEYS = ['propel', 'propelProjects', 'propelClients'];
const PROPEL_PRIMARY_CATEGORY = 'Production Questionnaires';

function eng() { return ENGINES[state.engineId || 'propel']; }
function engKey(base) { return base + eng().keySuffix; }
function engArea(kind) { return eng().id + '-' + kind; }
const cap = (t) => t.charAt(0).toUpperCase() + t.slice(1);

/** Swap the per-source state bags so each source keeps its own lists, picks and matches. */
function useEngine(id) {
  if (!ENGINES[id] || (state.engineId || 'propel') === id) return;
  state.engineBags = state.engineBags || {};
  state.engineBags[state.engineId || 'propel'] = Object.fromEntries(ENGINE_BAG_KEYS.map((k) => [k, state[k]]));
  const saved = state.engineBags[id];
  if (saved) for (const k of ENGINE_BAG_KEYS) state[k] = saved[k];
  else {
    state.propel = { list: null, details: {}, selected: new Set(), open: new Set([ENGINES[id].primaryCategory]), existing: new Map(), results: {}, loading: false, creating: false, error: null, tab: 'questionnaires' };
    state.propelProjects = { list: null, selected: new Set(), open: new Set(), existing: new Map(), results: {}, loading: false, creating: false, error: null };
    state.propelClients = null;
  }
  state.engineId = id;
}

function propelOnSource() {
  return detectedSource()?.id === eng().id;
}

async function runInPropel(args) {
  const first = await runInPropelOnce(args);
  if (first.ok || !/session needs refreshing/i.test(first.error || '')) return first;
  const tabId = state.propelRun?.running ? state.propelRun.tabId : state.tab?.id;
  if (!tabId) return first;
  try {
    await chrome.tabs.reload(tabId);
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 500));
      const t = await chrome.tabs.get(tabId);
      if (t.status === 'complete') break;
    }
    await new Promise((r) => setTimeout(r, 2500)); // let the app renew its session
  } catch (_e) { return first; }
  return runInPropelOnce(args);
}

async function runInPropelOnce(args) {
  // During a migration run, stay pinned to the Propel tab it started on, even if the user switches tabs.
  let tabId = state.propelRun?.running ? state.propelRun.tabId : null;
  if (!tabId) {
    state.tab = await activeTab();
    if (!state.tab?.id || !propelOnSource()) return { ok: false, error: 'Open ' + eng().fullName + ' in this tab first.' };
    tabId = state.tab.id;
  }
  const engine = state.propelRun?.running ? ENGINES[state.propelRun.engineId] || eng() : eng();
  try {
    const [result] = await chrome.scripting.executeScript({
      target: { tabId },
      func: engine.extract(),
      args: [args],
      // Strategy Overview's session token is only reachable from the page's own (MAIN) world.
      ...(engine.world ? { world: engine.world } : {}),
    });
    return result?.result || { ok: false, error: engine.name + ' did not return any data.' };
  } catch (error) {
    return { ok: false, error: error.message || String(error) };
  }
}

function propelCategoryOrder(a, b) {
  const rank = (c) => (c === eng().primaryCategory ? 0 : /^zz|archiv/i.test(c) ? 2 : 1);
  return rank(a) - rank(b) || a.localeCompare(b);
}

async function loadPropelExisting() {
  if (!isConnected()) return;
  const response = await send({ type: 'LIST_TEMPLATE_TITLES' });
  if (response.ok) {
    state.propel.existing = new Map(response.data.map((t) => [t.title.trim().toLowerCase(), t.id]));
  }
}

function propelExistingId(name) {
  return state.propel.existing.get(String(name || '').trim().toLowerCase()) || null;
}

async function loadPropelList() {
  const source = sourceById(eng().id);
  if (!state.access[eng().id] || !propelOnSource()) return;
  state.propel.loading = true;
  state.propel.error = null;
  if (state.view === 'source') renderPropel(source);
  const [list] = await Promise.all([runInPropel({ mode: 'list' }), loadPropelExisting()]);
  if (!list.ok) {
    state.propel.loading = false;
    state.propel.error = list.error;
    if (state.view === 'source' && state.sourceId === eng().id) renderPropel(source);
    return;
  }
  state.propel.list = list.questionnaires;
  // Pre-load details for the primary group so counts and weights show straight away.
  const primary = list.questionnaires.filter((q) => q.category === eng().primaryCategory).map((q) => q.id);
  await loadPropelDetails(primary);
  state.propel.loading = false;
  if (state.view === 'source' && state.sourceId === eng().id) renderPropel(source);
}

async function loadPropelDetails(ids) {
  const missing = ids.filter((id) => !state.propel.details[id]);
  if (!missing.length) return true;
  const response = await runInPropel({ mode: 'detail', ids: missing });
  if (!response.ok) {
    state.propel.error = response.error;
    return false;
  }
  for (const q of response.questionnaires) state.propel.details[q.id] = q;
  return true;
}

// Collapsible step sections on the Propel screen. Open/closed state is a per-viewer
// convenience, so it lives in localStorage (wrapped: storage can be unavailable).
const PROPEL_STEPS_KEY = 'propelStepsOpen';
function propelStepsOpen() {
  if (!state.propelSteps) {
    let saved = null;
    try { saved = JSON.parse(localStorage.getItem(PROPEL_STEPS_KEY) || 'null'); } catch (_e) { saved = null; }
    state.propelSteps = saved && typeof saved === 'object' ? saved : { templates: true, clients: true };
  }
  return state.propelSteps;
}
function togglePropelStep(id) {
  const open = propelStepsOpen();
  open[id] = !open[id];
  try { localStorage.setItem(PROPEL_STEPS_KEY, JSON.stringify(open)); } catch (_e) { /* optional */ }
  renderPropel(sourceById(eng().id));
}

function stepSection({ id, number, title, summary, done, badge, body }) {
  const open = propelStepsOpen()[id] !== false;
  return h('section', { class: 'step-section' + (open ? ' is-open' : '') + (done ? ' is-done' : '') },
    h('button', { class: 'step-head', type: 'button', 'aria-expanded': String(open), onclick: () => togglePropelStep(id) },
      h('span', { class: 'step-num' }, done ? icon('check') : String(number)),
      h('span', { class: 'step-title' }, h('strong', { text: title }), h('small', { text: summary })),
      badge || '',
      icon('chevron')),
    open ? h('div', { class: 'step-body' }, body) : '');
}

function templatesSummary() {
  const p = state.propel;
  const pt = state.propelProjects;
  const parts = [];
  if (p.list) {
    const prod = p.list.filter((q) => q.category === eng().primaryCategory);
    const base = prod.length ? prod : p.list;
    parts.push(base.filter((q) => propelExistingId(q.name)).length + ' of ' + base.length + ' ' + (prod.length ? eng().primaryLabel : eng().questionnaires));
  }
  if (eng().projectTemplates && pt.list) parts.push(pt.list.filter((t) => propelProjectExistingId(t)).length + ' of ' + pt.list.length + ' project templates');
  return parts.length ? parts.join(' · ') + ' in ScalePad CS' : 'Assessment and initiative templates';
}

function templatesDone() {
  const p = state.propel;
  const pt = state.propelProjects;
  const qDone = p.list && p.list.some((q) => propelExistingId(q.name));
  const tDone = !eng().projectTemplates || (pt.list && pt.list.some((t) => propelProjectExistingId(t)));
  return !!(qDone && tDone);
}

function renderPropel(source) {
  const p = state.propel;
  const pt = state.propelProjects;
  const tab = eng().projectTemplates ? (p.tab || 'questionnaires') : 'questionnaires';
  const granted = !!state.access[eng().id];
  const onSource = propelOnSource();
  const active = tab === 'projects' ? pt : p;
  const ready = granted && onSource;

  let body;
  if (!granted) {
    body = [stepper(['Allow page access', 'Open ' + eng().name], 0), h('section', { class: 'card' },
      h('h2', { class: 'card-title', text: 'Allow page access' }),
      h('p', { class: 'muted', text: 'Chrome will ask before the utility can read ' + eng().host + '. Nothing is changed in ' + eng().name + '.' }),
      h('button', { class: 'btn btn-primary btn-block', type: 'button', onclick: async () => { if (await requestAccess(source)) loadPropelList(); } }, icon('lock'), 'Allow Page Access'))];
  } else if (!onSource) {
    body = [stepper(['Allow page access', 'Open ' + eng().name], 1), h('section', { class: 'card' },
      h('h2', { class: 'card-title', text: 'Open ' + eng().fullName }),
      h('p', { class: 'muted', text: 'Sign in to ' + eng().name + ' in this tab. Any ' + eng().name + ' page works; data is read in the background, with no pop-ups.' }),
      h('button', { class: 'btn btn-primary btn-block', type: 'button', onclick: () => openSourceInActiveTab(source) }, icon('external'), 'Open ' + eng().name))];
  } else {
    // Load both lists up front so the Step 1 summary is accurate even when collapsed.
    if (!p.list && !p.loading && !p.error) queueMicrotask(loadPropelList);
    if (eng().projectTemplates && !pt.list && !pt.loading && !pt.error) queueMicrotask(loadProjectTemplates);

    const tabs = h('div', { class: 'seg', role: 'tablist', 'aria-label': 'Template type' },
      ...[['questionnaires', 'Questionnaires'], ['projects', 'Project templates']].map(([id, label]) => h('button', {
        class: 'seg-btn' + (tab === id ? ' is-active' : ''), type: 'button', role: 'tab', 'aria-selected': String(tab === id),
        onclick: () => { p.tab = id; renderPropel(source); },
      }, label)));

    const done = templatesDone();
    body = [
      stepSection({
        id: 'templates', number: 1, title: 'Create templates',
        summary: templatesSummary(), done,
        body: h('div', {},
          eng().projectTemplates ? tabs : '',
          tab === 'projects' && eng().projectTemplates ? renderProjectPicker() : renderPropelPicker(),
          active.error ? h('div', { class: 'callout callout-warn' }, icon('alert'), h('div', { text: active.error })) : ''),
      }),
      stepSection({
        id: 'clients', number: 2, title: 'Migrate client data',
        summary: clientStepSummary(),
        badge: clientState().companies ? '' : h('span', { class: 'chip chip-neutral', text: 'Next up' }),
        body: renderClientDataStep(done),
      }),
    ];
  }

  $('sourceDetail').replaceChildren(
    ...detailHeader(source),
    isConnected() ? '' : connectCallout(),
    ...body,
  );

  const steps = propelStepsOpen();
  // Only one action bar fits, so pick the step the user is actually working in.
  // Step 2 wins whenever a migration is running or clients are picked; otherwise Step 1
  // keeps the bar while it has a selection to act on. An expanded Step 1 can no longer
  // hide the Migrate button while the client list is on screen.
  const clientsBar = ready && steps.clients !== false && !!clientState().companies;
  const templatesBar = ready && steps.templates !== false && !!active.list;
  if (clientsBar && (runState().running || clientState().selected.size || !templatesBar || !active.selected.size)) {
    mountActionBar(clientActionBar());
  } else if (templatesBar) {
    const count = active.selected.size;
    const noun = tab === 'projects' ? 'Initiative Template' : 'Template';
    mountActionBar(h('div', { class: 'action-bar' },
      h('span', { class: 'count' }, h('strong', { text: String(count) }), ' selected'),
      h('button', {
        class: 'btn btn-primary', type: 'button',
        disabled: !count || !isConnected() || active.creating || active.loading,
        onclick: tab === 'projects' ? createInitiativeTemplates : createPropelTemplates,
      }, active.creating ? 'Creating…' : count ? 'Create ' + count + ' ' + noun + (count === 1 ? '' : 's') : 'Create ' + noun + 's'),
    ));
  } else {
    clearActionBar();
  }
}

// ----- Step 2: Propel companies → ScalePad CS clients -----

const CLIENT_MAP_KEY = 'propelClientMap';
const CLIENT_PAGE = 40;

function clientState() {
  if (!state.propelClients) {
    state.propelClients = {
      companies: null, spClients: null, matches: new Map(), saved: {},
      loading: false, error: null, filter: 'needs', search: '', limit: CLIENT_PAGE,
      selected: new Map(), picking: null,
    };
  }
  return state.propelClients;
}

async function loadPropelClients() {
  const c = clientState();
  if (c.loading || !state.access[eng().id] || !propelOnSource()) return;
  if (!isConnected()) { c.error = 'Connect ScalePad CS in Settings to match clients.'; renderPropel(sourceById(eng().id)); return; }
  c.loading = true;
  c.error = null;
  renderPropel(sourceById(eng().id));
  const [companies, sp, stored] = await Promise.all([
    runInPropel({ mode: 'companies' }),
    send({ type: 'LIST_SP_CLIENTS' }),
    chrome.storage.local.get(engKey(CLIENT_MAP_KEY)),
  ]);
  c.loading = false;
  if (!companies.ok) c.error = companies.error;
  else if (!sp.ok) c.error = sp.error || 'Could not load ScalePad CS clients.';
  else {
    c.companies = companies.companies;
    c.spClients = sp.data;
    c.saved = stored[engKey(CLIENT_MAP_KEY)] || {};
    rematchClients();
    // Start on the most useful filter.
    c.filter = clientCounts().needs ? 'needs' : 'matched';
  }
  renderPropel(sourceById(eng().id));
}

function rematchClients() {
  const c = clientState();
  c.matches = window.Propel.matchCompanies(c.companies, c.spClients, c.saved);
}

/** Companies worth showing: active in Propel or holding completed audits. */
const ROADMAP_COUNT_KEY = 'propelRoadmapCounts';
const DEFAULT_CLIENT_FILTERS = { activeOnly: true, lastAudit: 'any', roadmap: 'any', advisor: '', sort: 'recent', includeIncomplete: false };
const LAST_AUDIT_OPTIONS = [['any', 'Any time'], ['3', 'Last 3 months'], ['6', 'Last 6 months'], ['12', 'Last 12 months'], ['24', 'Last 2 years'], ['stale12', 'Not in 12+ months'], ['never', 'Never audited']];
const ROADMAP_OPTIONS = [['any', 'Any roadmap'], ['has', 'Has roadmap items'], ['empty', 'Roadmap empty']];
const SORT_OPTIONS = [['recent', 'Newest audit'], ['roadmap', 'Most roadmap items'], ['audits', 'Most audits'], ['name', 'Name']];

function clientFilters() {
  const c = clientState();
  if (!c.filters) c.filters = { ...DEFAULT_CLIENT_FILTERS };
  return c.filters;
}

function auditCount(co, f = clientFilters()) {
  return co.completedAudits + (f.includeIncomplete ? co.incompleteAudits || 0 : 0);
}

function lastAuditDate(co, f = clientFilters()) {
  return (f.includeIncomplete ? co.lastAuditActivity : null) || co.latestAudit || null;
}

/** Roadmap item count: scanned count when known, otherwise Propel's upcoming-spend hint (null = unknown). */
function roadmapCount(co) {
  const c = clientState();
  if (c.roadmapCounts && typeof c.roadmapCounts[co.id] === 'number') return c.roadmapCounts[co.id];
  return null;
}

function roadmapKnown(co) {
  const n = roadmapCount(co);
  if (n !== null) return n > 0;
  if (typeof co.roadmapSpend === 'number' && co.roadmapSpend > 0) return true;
  return null; // unknown until scanned
}

function monthsAgo(n) {
  const d = new Date();
  d.setMonth(d.getMonth() - n);
  return d.toISOString();
}

function passesClientFilters(co) {
  const f = clientFilters();
  if (f.activeOnly && !co.active) return false;
  const last = lastAuditDate(co, f);
  if (f.lastAudit === 'never' && last) return false;
  if (f.lastAudit === 'stale12' && (!last || last >= monthsAgo(12))) return false;
  if (/^\d+$/.test(f.lastAudit) && (!last || last < monthsAgo(Number(f.lastAudit)))) return false;
  if (f.roadmap !== 'any') {
    const has = roadmapKnown(co);
    if (f.roadmap === 'has' && has !== true) return false;
    if (f.roadmap === 'empty' && has !== false) return false;
  }
  if (f.advisor && (co.owners?.strategicAdvisor || '') !== f.advisor) return false;
  return true;
}

function relevantCompanies() {
  const c = clientState();
  return (c.companies || []).filter((co) => (co.active || co.completedAudits > 0 || co.incompleteAudits > 0) && passesClientFilters(co));
}

function sortCompanies(list) {
  const f = clientFilters();
  const by = {
    recent: (a, b) => String(lastAuditDate(b, f) || '').localeCompare(String(lastAuditDate(a, f) || '')),
    roadmap: (a, b) => (roadmapCount(b) ?? -1) - (roadmapCount(a) ?? -1),
    audits: (a, b) => auditCount(b, f) - auditCount(a, f),
    name: () => 0,
  }[f.sort] || (() => 0);
  return list.sort((a, b) => by(a, b) || a.name.localeCompare(b.name));
}

async function loadRoadmapCounts() {
  const c = clientState();
  if (c.roadmapCounts) return;
  const stored = (await chrome.storage.local.get(engKey(ROADMAP_COUNT_KEY)))[engKey(ROADMAP_COUNT_KEY)];
  c.roadmapCounts = stored?.counts || {};
  c.roadmapScannedAt = stored?.at || null;
}

async function scanRoadmaps() {
  const c = clientState();
  if (c.scanning) return;
  const f = clientFilters();
  // Scan everything that passes the other filters (the roadmap filter itself is ignored here).
  const saved = f.roadmap;
  f.roadmap = 'any';
  const ids = relevantCompanies().map((co) => co.id);
  f.roadmap = saved;
  c.scanning = { done: 0, total: ids.length };
  renderPropel(sourceById(eng().id));
  try {
    for (let i = 0; i < ids.length; i += 30) {
      const batch = ids.slice(i, i + 30);
      const res = await runInPropel({ mode: 'roadmapCounts', companyIds: batch });
      if (!res.ok) throw new Error(res.error);
      Object.assign(c.roadmapCounts, res.counts);
      c.scanning.done = Math.min(ids.length, i + batch.length);
      renderPropel(sourceById(eng().id));
    }
    c.roadmapScannedAt = new Date().toISOString();
    await chrome.storage.local.set({ [engKey(ROADMAP_COUNT_KEY)]: { counts: c.roadmapCounts, at: c.roadmapScannedAt } });
  } catch (e) {
    showToast('Roadmap scan stopped: ' + e.message);
  } finally {
    c.scanning = null;
    renderPropel(sourceById(eng().id));
  }
}

function filterSelect(options, value, onChange, label) {
  const select = h('select', { class: 'input filter-select', 'aria-label': label });
  for (const [v, text] of options) select.appendChild(h('option', { value: v, text }));
  select.value = value;
  select.addEventListener('change', () => onChange(select.value));
  return select;
}

function renderClientFilters() {
  const c = clientState();
  const f = clientFilters();
  const rerender = () => { c.limit = CLIENT_PAGE; renderPropel(sourceById(eng().id)); };
  const set = (key) => (v) => { f[key] = v; rerender(); };
  const advisors = [...new Set((c.companies || []).map((co) => co.owners?.strategicAdvisor).filter(Boolean))].sort();
  const active = Object.keys(DEFAULT_CLIENT_FILTERS).filter((k) => k !== 'sort' && k !== 'includeIncomplete' && f[k] !== DEFAULT_CLIENT_FILTERS[k]).length;
  const ready = f.activeOnly && f.lastAudit === '12' && f.roadmap === 'has';

  const activeBox = h('input', { type: 'checkbox' });
  activeBox.checked = f.activeOnly;
  activeBox.addEventListener('change', () => set('activeOnly')(activeBox.checked));
  const incBox = h('input', { type: 'checkbox' });
  incBox.checked = f.includeIncomplete;
  incBox.addEventListener('change', () => {
    f.includeIncomplete = incBox.checked;
    for (const [id, sel] of c.selected) c.selected.set(id, { ...sel, includeIncomplete: incBox.checked });
    rerender();
  });

  const scanned = c.roadmapScannedAt;
  const scanBtn = c.scanning
    ? h('span', { class: 'muted small', text: 'Counting roadmap items… ' + c.scanning.done + ' of ' + c.scanning.total })
    : h('button', { class: 'link-btn', type: 'button', onclick: scanRoadmaps, title: 'Reads each ' + eng().company + '\u2019s ' + eng().name + ' roadmap (about a minute for 900). Results are remembered.' },
      scanned ? 'Recount roadmap items' : 'Count roadmap items');

  return h('details', { class: 'client-filters', open: c.filtersOpen ? '' : null, ontoggle: (e) => { c.filtersOpen = e.target.open; } },
    h('summary', {},
      icon('filter'),
      h('span', { text: 'Filters' }),
      active ? h('span', { class: 'chip chip-neutral', text: active + ' on' }) : '',
      ready ? h('span', { class: 'chip chip-success', text: 'Ready to migrate' }) : ''),
    h('div', { class: 'filter-body' },
      h('div', { class: 'filter-presets' },
        h('button', { class: 'btn btn-secondary btn-sm' + (ready ? ' is-active' : ''), type: 'button',
          title: 'Active clients audited in the last 12 months with something on the roadmap',
          onclick: () => { Object.assign(f, { activeOnly: true, lastAudit: '12', roadmap: 'has' }); rerender(); } }, 'Ready to migrate'),
        h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: () => { Object.assign(f, { ...DEFAULT_CLIENT_FILTERS, includeIncomplete: f.includeIncomplete }); rerender(); } }, 'Reset')),
      h('label', { class: 'check-row' }, activeBox, h('span', { text: 'Active in ' + eng().name + ' only' })),
      h('label', { class: 'check-row' }, incBox, h('span', { text: 'Include incomplete ' + eng().audits }),
        h('span', { class: 'field-help', text: 'In-progress ' + eng().audits + ' come across with the answers so far; their assessments stay open.' })),
      h('div', { class: 'filter-grid' },
        h('label', { class: 'filter-field' }, h('span', { class: 'field-help', text: 'Last ' + eng().audit }), filterSelect(LAST_AUDIT_OPTIONS, f.lastAudit, set('lastAudit'), 'Last audit')),
        h('label', { class: 'filter-field' }, h('span', { class: 'field-help', text: 'Roadmap' }), filterSelect(ROADMAP_OPTIONS, f.roadmap, set('roadmap'), 'Roadmap')),
        advisors.length ? h('label', { class: 'filter-field' }, h('span', { class: 'field-help', text: 'Strategic Advisor' }),
          filterSelect([['', 'Anyone'], ...advisors.map((a) => [a, a])], f.advisor, set('advisor'), 'Strategic Advisor')) : '',
        h('label', { class: 'filter-field' }, h('span', { class: 'field-help', text: 'Sort by' }), filterSelect(SORT_OPTIONS, f.sort, set('sort'), 'Sort by'))),
      h('div', { class: 'filter-scan' }, scanBtn,
        !c.scanning ? h('span', { class: 'muted small', text: scanned
          ? 'Counted ' + new Date(scanned).toLocaleDateString()
          : f.roadmap !== 'any' ? 'Until counted, only clients with upcoming roadmap spend show as having items.' : '' }) : '')));
}

function clientCounts() {
  const c = clientState();
  const counts = { matched: 0, needs: 0, skipped: 0 };
  for (const co of relevantCompanies()) {
    const m = c.matches.get(co.id);
    if (!m) counts.needs++;
    else if (m.method === 'skip') counts.skipped++;
    else counts.matched++;
  }
  return counts;
}

async function saveClientChoice(companyId, choice) {
  const c = clientState();
  if (choice === undefined) delete c.saved[companyId];
  else c.saved[companyId] = choice;
  await chrome.storage.local.set({ [engKey(CLIENT_MAP_KEY)]: c.saved });
  c.picking = null;
  rematchClients();
  if (!choice?.clientId) c.selected.delete(companyId);
  renderPropel(sourceById(eng().id));
}

function renderClientDataStep(templatesReady) {
  const c = clientState();
  if (!c.companies) {
    if (!c.loading && !c.error) queueMicrotask(loadPropelClients);
    return h('div', {},
      h('p', { class: 'muted small', text: 'Reads your ' + eng().name + ' ' + eng().companies + ' and ScalePad CS clients, then matches them ' + eng().matchHint + '. Nothing is written yet.' }),
      c.loading ? h('p', { class: 'muted', text: 'Loading companies and clients…' }) : '',
      c.error ? h('div', { class: 'callout callout-warn' }, icon('alert'), h('div', { text: c.error })) : '',
      !c.loading ? h('button', { class: 'btn btn-secondary btn-block', type: 'button', onclick: () => { c.error = null; loadPropelClients(); } }, icon('scan'), 'Load ' + cap(eng().companies)) : '');
  }

  if (!c.roadmapCounts) { queueMicrotask(async () => { await loadRoadmapCounts(); renderPropel(sourceById(eng().id)); }); }
  const counts = clientCounts();
  const filters = [['needs', 'Needs match', counts.needs], ['matched', 'Matched', counts.matched], ['skipped', 'Skipped', counts.skipped]];
  const q = window.Propel.normName(c.search);
  const rows = relevantCompanies().filter((co) => {
    const m = c.matches.get(co.id);
    const bucket = !m ? 'needs' : m.method === 'skip' ? 'skipped' : 'matched';
    return bucket === c.filter && (!q || window.Propel.normName(co.name).includes(q));
  });
  sortCompanies(rows);
  const totalCompanies = (c.companies || []).length;

  const search = h('input', { class: 'input', type: 'search', placeholder: 'Search ' + eng().name + ' ' + eng().companies + '…', 'aria-label': 'Search ' + eng().name + ' ' + eng().companies, value: c.search });
  search.addEventListener('input', () => {
    c.search = search.value;
    c.limit = CLIENT_PAGE;
    renderPropel(sourceById(eng().id));
    const again = document.querySelector('.client-search input');
    if (again) { again.focus(); again.setSelectionRange(again.value.length, again.value.length); }
  });

  const matchedSelectable = relevantCompanies().filter((co) => c.matches.get(co.id)?.clientId);
  const allSelected = matchedSelectable.length && matchedSelectable.every((co) => c.selected.has(co.id));

  return h('div', {},
    renderRunPanel(),
    renderPreviewPanel(),
    !templatesReady ? h('div', { class: 'callout callout-info', style: 'margin:0 0 12px' }, icon('alert'),
      h('div', { text: 'Create the ' + (eng().projectTemplates ? 'questionnaire and project templates' : eng().questionnaires) + ' in Step 1 before migrating client data.' })) : '',
    h('div', { class: 'seg seg-3', role: 'tablist', 'aria-label': 'Match status' },
      ...filters.map(([id, label, n]) => h('button', {
        class: 'seg-btn' + (c.filter === id ? ' is-active' : ''), type: 'button', role: 'tab', 'aria-selected': String(c.filter === id),
        onclick: () => { c.filter = id; c.limit = CLIENT_PAGE; renderPropel(sourceById(eng().id)); },
      }, label + ' · ' + n))),
    renderClientFilters(),
    h('div', { class: 'client-search' }, search),
    h('p', { class: 'muted small filter-count', text: 'Showing ' + (counts.needs + counts.matched + counts.skipped) + ' of ' + totalCompanies + ' ' + eng().name + ' ' + eng().companies }),
    c.filter === 'matched' && matchedSelectable.length ? h('div', { class: 'review-toolbar', style: 'margin-top:4px' },
      h('span', { class: 'muted small', text: c.selected.size + ' of ' + matchedSelectable.length + ' matched clients selected' }),
      h('button', { class: 'link-btn', type: 'button', onclick: () => {
        if (allSelected) c.selected.clear();
        else for (const co of matchedSelectable) if (!c.selected.has(co.id)) c.selected.set(co.id, newSelection(co));
        renderPropel(sourceById(eng().id));
      } }, allSelected ? 'Clear' : 'Select all')) : '',
    c.filter === 'matched' && matchedSelectable.length ? h('div', { class: 'client-range default-range' },
      h('span', { class: 'field-help', text: 'Default ' + eng().audit + ' range' }),
      auditRangeSelect(c.defaultRange, (v) => {
        c.defaultRange = v;
        for (const [id, sel] of c.selected) if (sel.assessments) c.selected.set(id, { ...sel, auditRange: v });
        renderPropel(sourceById(eng().id));
      }, 'Default audit range for selected clients')) : '',
    rows.length ? h('div', { class: 'client-list' }, ...rows.slice(0, c.limit).map(renderClientRow))
      : h('p', { class: 'empty', text: c.search ? 'No companies match that search.' : 'Nothing here.' }),
    rows.length > c.limit ? h('button', { class: 'btn btn-ghost btn-block', type: 'button', onclick: () => { c.limit += CLIENT_PAGE; renderPropel(sourceById(eng().id)); } },
      'Show ' + Math.min(CLIENT_PAGE, rows.length - c.limit) + ' more of ' + (rows.length - c.limit)) : '',
    h('button', { class: 'link-btn', type: 'button', style: 'margin-top:8px', onclick: () => { c.companies = null; loadPropelClients(); } }, 'Reload ' + eng().name + ' ' + eng().companies + ' and ScalePad CS clients'));
}

function newSelection(co) {
  const c = clientState();
  const f = clientFilters();
  return { assessments: auditCount(co, f) > 0, roadmap: roadmapCount(co) !== 0, auditRange: c.defaultRange || 'latest', includeIncomplete: !!f.includeIncomplete };
}

const AUDIT_RANGES = [['latest', 'Latest per questionnaire'], ['1', 'Last 1 month'], ['3', 'Last 3 months'], ['6', 'Last 6 months'], ['9', 'Last 9 months'], ['12', 'Last 12 months'], ['all', 'All completed audits']];

function auditRangeSelect(value, onChange, label) {
  const select = h('select', { class: 'input range-select', 'aria-label': label });
  for (const [v, text] of AUDIT_RANGES) select.appendChild(h('option', { value: v, text: v === 'latest' ? eng().latestLabel : v === 'all' ? 'All completed ' + eng().audits : text }));
  select.value = value || 'latest';
  select.addEventListener('change', () => onChange(select.value));
  return select;
}

function renderClientRow(co) {
  const c = clientState();
  const m = c.matches.get(co.id);
  const f = clientFilters();
  const last = lastAuditDate(co, f);
  const rc = roadmapCount(co);
  const meta = [
    co.completedAudits ? co.completedAudits + ' completed ' + eng().audit + (co.completedAudits === 1 ? '' : 's') : 'No completed ' + eng().audits,
    co.incompleteAudits ? co.incompleteAudits + ' in progress' : null,
    last ? 'last ' + new Date(last).toLocaleDateString(undefined, { month: 'short', year: 'numeric' }) : null,
    rc !== null ? (rc ? rc + ' roadmap item' + (rc === 1 ? '' : 's') : 'Empty roadmap') : null,
    co.externalId ? 'CW #' + co.externalId : null,
    co.active ? null : 'Not propelled',
  ].filter(Boolean).join(' · ');

  let chip;
  if (!m) chip = h('span', { class: 'chip chip-warn', text: 'Needs match' });
  else if (m.method === 'skip') chip = h('span', { class: 'chip chip-neutral', text: 'Skipped' });
  else chip = h('span', { class: 'chip chip-success', title: 'Matched by ' + ({ psa: 'ConnectWise ID', name: 'name', manual: 'you' }[m.method]), text: { psa: 'CW ID', name: 'Name', manual: 'Manual' }[m.method] });

  const sel = c.selected.get(co.id);
  const toggles = m?.clientId ? h('div', { class: 'client-toggles' },
    ...[['assessments', 'Assessments', auditCount(co) > 0], ['roadmap', 'Roadmap', rc !== 0]].map(([key, label, enabled]) => {
      const box = h('input', { type: 'checkbox', disabled: !enabled });
      box.checked = !!sel?.[key] && enabled;
      box.addEventListener('change', () => {
        const next = { ...(c.selected.get(co.id) || { ...newSelection(co), assessments: false, roadmap: false }), [key]: box.checked };
        if (next.assessments || next.roadmap) c.selected.set(co.id, next); else c.selected.delete(co.id);
        renderPropel(sourceById(eng().id));
      });
      return h('label', { class: 'toggle-chip' + (enabled ? '' : ' is-disabled') }, box, label);
    })) : '';

  const picking = c.picking === co.id || !m;
  return h('div', { class: 'review-item client-row' + (sel ? ' is-selected' : '') },
    h('div', { class: 'client-top' },
      h('span', { class: 'review-main' }, h('strong', { text: co.name }), h('small', { text: meta })),
      chip),
    m?.clientId && c.spClients?.find((x) => x.id === m.clientId)?.license === null
      ? h('div', { class: 'callout callout-warn', style: 'margin:8px 0 0' }, icon('alert'), h('div', { text: 'This ScalePad client has no ScalePad CS or Lifecycle Manager licence, so ScalePad will refuse its initiatives. Assign a licence in ScalePad first, or skip it.' }))
      : '',
    m?.clientId ? h('div', { class: 'client-target' },
      icon('chevron'), h('span', { text: m.clientName }),
      h('button', { class: 'link-btn', type: 'button', onclick: () => { c.picking = c.picking === co.id ? null : co.id; renderPropel(sourceById(eng().id)); } }, c.picking === co.id ? 'Cancel' : 'Change')) : '',
    toggles,
    sel?.assessments ? h('div', { class: 'client-range' }, h('span', { class: 'field-help', text: 'Audits to migrate' }),
      auditRangeSelect(sel.auditRange, (v) => { c.selected.set(co.id, { ...c.selected.get(co.id), auditRange: v }); }, cap(eng().audits) + ' to migrate for ' + co.name)) : '',
    picking ? renderClientPicker(co, m) : '');
}

function renderClientPicker(co, m) {
  const c = clientState();
  const input = h('input', { class: 'input', type: 'search', placeholder: 'Search ScalePad CS clients…', 'aria-label': 'Search ScalePad CS clients for ' + co.name });
  const results = h('div', { class: 'match-results' });
  const show = (term) => {
    const q = window.Propel.normName(term || co.name);
    const scored = c.spClients
      .map((s) => ({ s, n: window.Propel.normName(s.name) }))
      .filter(({ n }) => q && (n.includes(q) || q.includes(n) || n.startsWith(q.slice(0, 4))))
      .slice(0, 6);
    results.replaceChildren(...(scored.length ? scored.map(({ s }) => h('button', {
      class: 'match-result', type: 'button', text: s.name,
      onclick: () => saveClientChoice(co.id, { clientId: s.id, clientName: s.name }),
    })) : [h('span', { class: 'field-help', text: 'No similar clients. Try another search.' })]));
  };
  input.addEventListener('input', () => show(input.value));
  show('');
  return h('div', { class: 'match-tools client-picker' }, input, results,
    h('div', { class: 'picker-actions' },
      m?.method === 'manual' ? h('button', { class: 'link-btn', type: 'button', onclick: () => saveClientChoice(co.id, undefined) }, 'Use automatic match') : '',
      m?.method !== 'skip' ? h('button', { class: 'link-btn', type: 'button', onclick: () => saveClientChoice(co.id, { clientId: null }) }, "Skip — don't migrate") :
        h('button', { class: 'link-btn', type: 'button', onclick: () => saveClientChoice(co.id, undefined) }, 'Un-skip')));
}

function clientStepSummary() {
  const c = clientState();
  if (!c.companies) return 'Map clients, then move assessments and roadmaps';
  const n = clientCounts();
  return n.matched + ' matched · ' + n.needs + ' need a match' + (c.selected.size ? ' · ' + c.selected.size + ' selected' : '');
}

// ----- Step 2 migration queue: one client at a time, roadmap first so findings can link -----

function runState() {
  if (!state.propelRun) state.propelRun = { running: false, paused: false, tabId: null, items: [], phase: '', done: 0 };
  return state.propelRun;
}

function clientActionBar() {
  const c = clientState();
  const run = runState();
  const picks = [...c.selected.values()];
  const assess = picks.filter((p) => p.assessments).length;
  const road = picks.filter((p) => p.roadmap).length;
  const failed = run.items.filter((i) => i.status === 'failed').length;
  let button;
  if (run.running) {
    button = h('button', { class: 'btn btn-secondary', type: 'button', onclick: () => { run.paused = !run.paused; renderPropel(sourceById(eng().id)); } },
      run.paused ? 'Resume' : 'Pause');
  } else if (!c.selected.size && failed) {
    button = h('button', { class: 'btn btn-primary', type: 'button', disabled: !isConnected(), onclick: retryFailedClients }, 'Retry ' + failed + ' Client' + (failed === 1 ? '' : 's'));
  } else {
    button = h('button', { class: 'btn btn-primary', type: 'button', disabled: !c.selected.size || !isConnected(), onclick: startClientMigration },
      c.selected.size ? 'Migrate ' + c.selected.size + ' Client' + (c.selected.size === 1 ? '' : 's') : 'Migrate Clients');
  }
  // A rehearsal before the one-way part: same reads, no writes.
  const preview = previewState();
  const dryRun = !run.running && c.selected.size
    ? h('button', { class: 'btn btn-secondary', type: 'button', disabled: !isConnected() || preview.running, onclick: previewClientMigration },
      preview.running ? 'Checking…' : 'Dry run')
    : '';
  return h('div', { class: 'action-bar' },
    h('span', { class: 'count' },
      run.running ? h('strong', { text: run.done + ' / ' + run.items.length }) : h('strong', { text: String(c.selected.size) }),
      run.running ? ' clients done' : ' clients',
      run.running ? h('small', { class: 'bar-sub', text: run.paused ? 'Paused' : run.phase })
        : c.selected.size ? h('small', { class: 'bar-sub', text: assess + ' assessments · ' + road + ' roadmaps' }) : ''),
    dryRun ? h('div', { style: 'display:flex; gap:8px' }, dryRun, button) : button);
}

function renderRunPanel() {
  const run = runState();
  if (!run.items.length) return '';
  if (run.engineId && run.engineId !== eng().id) {
    return h('div', { class: 'callout callout-info', style: 'margin:0 0 12px' }, icon('alert'),
      h('div', { text: 'The last client migration ran from ' + ENGINES[run.engineId].name + (run.running ? ' and is still running' : '') + '. Its results are on the ' + ENGINES[run.engineId].name + ' page.' }));
  }
  const pct = run.items.length ? Math.round((run.done / run.items.length) * 100) : 0;
  const finished = run.items.filter((i) => i.outcome);
  const sum = finished.reduce((t, i) => ({
    ini: t.ini + i.outcome.ini.done, iniTotal: t.iniTotal + i.outcome.ini.total,
    asm: t.asm + i.outcome.asm.done, asmTotal: t.asmTotal + i.outcome.asm.total,
    failed: t.failed + noteCount(i.groups.failed) + (i.outcome.ini.total - i.outcome.ini.done),
    review: t.review + i.groups.review.length, auto: t.auto + noteCount(i.groups.auto),
  }), { ini: 0, iniTotal: 0, asm: 0, asmTotal: 0, failed: 0, review: 0, auto: 0 });

  const summary = !run.running && finished.length ? h('div', { class: 'run-summary' + (sum.failed ? ' has-failed' : '') },
    h('span', { class: 'run-summary-icon' }, icon(sum.failed ? 'alert' : 'check')),
    h('div', {},
      h('strong', { text: sum.failed ? 'Run complete — some items need attention' : 'Run complete' }),
      h('p', { text: finished.length + ' client' + (finished.length === 1 ? '' : 's') + ' · ' + sum.ini + ' of ' + sum.iniTotal + ' initiatives · ' + sum.asm + ' of ' + sum.asmTotal + ' assessments migrated' }),
      h('p', { class: 'run-summary-tiers' },
        h('span', { class: 'tier tier-failed', text: sum.failed + ' failed' }),
        h('span', { class: 'tier tier-review', text: sum.review + ' worth a look' }),
        h('span', { class: 'tier tier-auto', text: sum.auto + ' handled automatically' })))) : '';

  return h('section', { class: 'run-panel' },
    summary,
    run.running ? h('div', {},
      h('div', { class: 'review-toolbar', style: 'margin-top:0' }, h('h2', { text: run.paused ? 'Paused' : 'Migrating…' }), h('span', { class: 'muted small', text: run.done + ' of ' + run.items.length + ' clients' })),
      h('div', { class: 'progress', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(pct) }, h('span', { style: 'width:' + pct + '%' })),
      h('p', { class: 'muted small', 'aria-live': 'polite', text: run.paused ? 'Paused after the current item.' : run.phase })) : '',
    h('div', { class: 'run-list' }, ...run.items.map(renderOutcomeCard)));
}

const OUTCOME_CHIP = {
  queued: ['chip-neutral', 'Queued'], running: ['chip-info', 'Running'],
  done: ['chip-success', 'Done'], review: ['chip-warn', 'Worth a look'], failed: ['chip-danger', 'Needs attention'],
};

function renderOutcomeCard(i) {
  const [chipClass, chipText] = OUTCOME_CHIP[i.status] || OUTCOME_CHIP.queued;
  const o = i.outcome;
  const line = o ? [
    o.ini.total ? o.ini.done + ' of ' + o.ini.total + ' initiatives' : null,
    o.asm.total ? o.asm.done + ' of ' + o.asm.total + ' assessment' + (o.asm.total === 1 ? '' : 's') : null,
    o.linked ? o.linked + ' findings linked' : null,
  ].filter(Boolean).join(' · ') || 'Nothing to migrate' : (i.status === 'running' ? 'Working…' : 'Waiting');
  const g = i.groups || { failed: [], review: [], auto: [] };
  const groupBlock = (tier, groups, open) => groups.map((grp) => h('details', { class: 'note-group tier-' + tier, open: open || undefined },
    h('summary', {}, h('span', { text: grp.group }), h('span', { class: 'note-count', text: String(grp.entries.length) })),
    h('ul', {}, ...grp.entries.slice(0, 60).map((e) => h('li', { text: e.subject ? e.subject + (tier === 'auto' && /created again|earlier than/i.test(e.detail) ? '' : ' — ' + e.detail) : e.detail })),
      grp.entries.length > 60 ? h('li', { class: 'muted', text: '…and ' + (grp.entries.length - 60) + ' more' }) : '')));
  const autoCount = noteCount(g.auto);
  return h('div', { class: 'outcome-card is-' + i.status },
    h('div', { class: 'outcome-head' },
      h('span', { class: 'outcome-icon' }, icon(i.status === 'failed' ? 'alert' : i.status === 'done' || i.status === 'review' ? 'check' : 'dot')),
      h('span', { class: 'review-main' }, h('strong', { text: i.name }), h('small', { text: line })),
      h('span', { class: 'chip ' + chipClass, text: chipText })),
    ...groupBlock('failed', g.failed, true),
    ...groupBlock('review', g.review, false),
    autoCount ? h('details', { class: 'note-group tier-auto' },
      h('summary', {}, h('span', { text: 'Handled automatically' }), h('span', { class: 'note-count', text: String(autoCount) })),
      ...g.auto.map((grp) => h('div', { class: 'auto-group' }, h('strong', { text: grp.group + ' · ' + grp.entries.length }),
        h('p', { text: [...new Set(grp.entries.map((e) => e.subject || e.detail))].slice(0, 12).join(', ') + (grp.entries.length > 12 ? ', …' : '') })))) : '');
}

function previewState() {
  if (!state.propelPreview) state.propelPreview = { running: false, rows: [], done: 0, total: 0, error: null, engineId: null };
  return state.propelPreview;
}

/**
 * Read-only rehearsal of the selected clients: the same source reads the real run makes,
 * classified against the ledger and ScalePad, with nothing written. The selection is left
 * intact so Migrate can follow straight after.
 */
async function previewClientMigration() {
  const c = clientState();
  const picks = [...c.selected.entries()];
  if (!picks.length) return;
  const engine = eng();
  const source = sourceById(engine.id);
  const p = previewState();
  Object.assign(p, { running: true, rows: [], done: 0, total: picks.length, error: null, engineId: engine.id });
  renderPropel(source);

  const initTpls = await send({ type: 'LIST_INITIATIVE_TEMPLATE_NAMES' });
  const initTemplates = new Set((initTpls.data || []).map((t) => t.name.trim().toLowerCase()));
  try {
    for (const [companyId, sel] of picks) {
      const co = c.companies.find((x) => x.id === companyId);
      const m = c.matches.get(companyId);
      const row = { name: co?.name || companyId, client: m?.clientName || '', create: 0, update: 0, skip: 0, initiatives: 0, assessments: 0, notes: [] };
      if (!m?.clientId) {
        row.notes.push('No ScalePad CS client is matched, so this company would be skipped.');
        p.rows.push(row);
        p.done++;
        renderPropel(source);
        continue;
      }
      let projects = [];
      let audits = [];
      if (sel.roadmap) {
        const res = await runInPropel({ mode: 'companyProjects', companyId });
        if (!res.ok) row.notes.push('Roadmap could not be read: ' + res.error);
        else {
          projects = engine.adaptProjects ? await engine.adaptProjects(res.projects) : res.projects;
          const missing = [...new Set(projects.map((x) => x.templateName).filter(Boolean))].filter((n) => !initTemplates.has(n.trim().toLowerCase()));
          if (missing.length) row.notes.push(missing.length + ' initiative template' + (missing.length === 1 ? '' : 's') + ' would be created: ' + missing.slice(0, 3).join(', ') + (missing.length > 3 ? '…' : ''));
        }
      }
      if (sel.assessments) {
        const res = await runInPropel({ mode: 'companyAudits', companyId, includeIncomplete: !!sel.includeIncomplete });
        if (!res.ok) row.notes.push(cap(engine.audits) + ' could not be read: ' + res.error);
        else {
          audits = window.Propel.pickAuditsToMigrate(res.audits, sel.auditRange || 'latest');
          if (!audits.length) row.notes.push('No ' + engine.audits + ' in the selected date range.');
        }
      }
      const pf = await send({ type: 'PREFLIGHT_CLIENT', payload: {
        client: { id: m.clientId, name: m.clientName },
        projects: projects.map((x) => ({ id: x.id, name: x.name })),
        audits: audits.map((x) => ({ id: x.id, name: x.name })),
      } });
      if (!pf.ok) row.notes.push(pf.error || 'Could not check this client against ScalePad CS.');
      else {
        row.initiatives = pf.data.projects.length;
        row.assessments = pf.data.audits.length;
        for (const entry of [...pf.data.projects, ...pf.data.audits]) {
          if (entry.action === 'create') row.create++;
          else if (entry.action === 'skip') row.skip++;
          else row.update++;
        }
      }
      p.rows.push(row);
      p.done++;
      renderPropel(source);
    }
  } catch (error) {
    p.error = error.message;
  }
  p.running = false;
  renderPropel(source);
}

function previewTotals(rows) {
  return rows.reduce((t, r) => ({
    create: t.create + r.create, update: t.update + r.update, skip: t.skip + r.skip,
    initiatives: t.initiatives + r.initiatives, assessments: t.assessments + r.assessments,
  }), { create: 0, update: 0, skip: 0, initiatives: 0, assessments: 0 });
}

function renderPreviewPanel() {
  const p = previewState();
  if (!p.rows.length && !p.running && !p.error) return '';
  if (p.engineId && p.engineId !== eng().id) return '';
  const t = previewTotals(p.rows);
  const close = h('button', { class: 'link-btn', type: 'button', onclick: () => { state.propelPreview = null; renderPropel(sourceById(eng().id)); } }, 'Close');
  return h('div', { class: 'callout callout-info', style: 'margin:0 0 12px; display:block' },
    h('div', { class: 'review-toolbar' },
      h('h2', { text: p.running ? 'Checking ' + p.done + ' of ' + p.total + '…' : 'Dry run — nothing was written' }),
      p.running ? '' : close),
    h('p', { class: 'muted small', text: t.create + ' to create · ' + t.update + ' to update · ' + t.skip + ' already migrated (' + t.initiatives + ' initiatives, ' + t.assessments + ' assessments across ' + p.rows.length + ' client' + (p.rows.length === 1 ? '' : 's') + ')' }),
    p.error ? h('p', { class: 'muted small', text: p.error }) : '',
    h('div', { class: 'client-list', style: 'margin-top:8px' }, ...p.rows.map((r) => h('div', { class: 'review-item' },
      h('span', { class: 'review-main' },
        h('strong', { text: r.name }),
        h('small', { text: r.create + ' create · ' + r.update + ' update · ' + r.skip + ' skip' + (r.client ? ' → ' + r.client : '') })),
      ...r.notes.map((n) => h('small', { class: 'field-help', text: n }))))),
    p.running || !p.rows.length ? '' : h('button', { class: 'link-btn', type: 'button', style: 'margin-top:8px', onclick: exportPreviewCsv }, 'Export dry run as CSV'));
}

function exportPreviewCsv() {
  const p = previewState();
  const rows = [['Company', 'ScalePad CS client', 'Create', 'Update', 'Already migrated', 'Initiatives', 'Assessments', 'Notes'],
    ...p.rows.map((r) => [r.name, r.client, r.create, r.update, r.skip, r.initiatives, r.assessments, r.notes.join('; ')])];
  const csv = rows.map((row) => row.map((v) => '"' + String(v ?? '').replace(/"/g, '""') + '"').join(',')).join('\n');
  const a = h('a', {
    href: URL.createObjectURL(new Blob([csv], { type: 'text/csv' })),
    download: 'migration-dry-run-' + new Date().toISOString().slice(0, 10) + '.csv',
  });
  document.body.appendChild(a);
  a.click();
  a.remove();
}

async function startClientMigration() {
  const c = clientState();
  const picks = [...c.selected.entries()];
  if (!picks.length) return;
  const assess = picks.filter(([, p]) => p.assessments).length;
  const road = picks.filter(([, p]) => p.roadmap).length;
  if (!confirm('Migrate ' + picks.length + ' client(s) from ' + eng().name + ' into ScalePad CS?\n\n' + road + ' roadmap(s) → initiatives\n' + assess
    + ' client(s) → ' + eng().audits + ' as assessments\n\nThis creates records in ScalePad CS. Already-migrated items are skipped.')) return;
  const run = runState();
  run.engineId = eng().id;
  const tab = await activeTab();
  run.tabId = tab?.id;
  run.items = picks.map(([companyId, sel]) => {
    const co = c.companies.find((x) => x.id === companyId);
    const m = c.matches.get(companyId);
    return { companyId, name: co?.name || companyId, client: { id: m.clientId, name: m.clientName }, sel, status: 'queued', summary: '', warnings: [], info: [] };
  });
  c.selected.clear();
  await executeRun();
}

async function retryFailedClients() {
  const run = runState();
  if (run.engineId) useEngine(run.engineId);
  for (const i of run.items) if (i.status === 'failed' || i.status === 'warning' || i.status === 'review') { i.status = 'queued'; i.warnings = []; i.info = []; i.summary = ''; i.groups = null; i.outcome = null; }
  const tab = await activeTab();
  run.tabId = tab?.id;
  await executeRun();
}

async function waitWhilePaused(run) {
  while (run.paused && run.running) await new Promise((r) => setTimeout(r, 400));
}

async function executeRun() {
  const run = runState();
  const engine = ENGINES[run.engineId] || eng();
  const source = sourceById(engine.id);
  const clients = clientState();
  run.running = true;
  run.paused = false;
  run.done = run.items.filter((i) => !['queued', 'running'].includes(i.status)).length;
  const rerender = () => { if (state.view === 'source' && state.sourceId === engine.id && eng().id === engine.id) renderPropel(source); };

  // Lookups shared by every client.
  run.phase = 'Loading templates and users…';
  rerender();
  const [assessTpls, initTpls] = await Promise.all([send({ type: 'LIST_TEMPLATE_TITLES' }), send({ type: 'LIST_INITIATIVE_TEMPLATE_NAMES' })]);
  const assessTemplateId = new Map((assessTpls.data || []).map((t) => [t.title.trim().toLowerCase(), t.id]));
  const initTemplateMap = new Map((initTpls.data || []).map((t) => [t.name.trim().toLowerCase(), t.id]));
  let propelProjectTemplates = null;
  const createdTemplates = [];
  // Missing templates are created on the fly (from Propel's template, or rebuilt from the audit itself).
  const ensureInitiativeTemplate = async (name) => {
    const key = name.trim().toLowerCase();
    if (initTemplateMap.has(key)) return initTemplateMap.get(key);
    if (!propelProjectTemplates) {
      const res = await runInPropel({ mode: 'projectTemplates' });
      propelProjectTemplates = res.ok ? res.templates : [];
    }
    const tpl = propelProjectTemplates.find((t) => t.name.trim().toLowerCase() === key);
    if (!tpl) { initTemplateMap.set(key, null); return null; }
    const r = await send({ type: 'CREATE_INITIATIVE_TEMPLATE', template: tpl });
    const id = r.ok ? r.data.templateId : null;
    initTemplateMap.set(key, id);
    if (id) createdTemplates.push('initiative template "' + tpl.name + '"');
    return id;
  };
  const ensureAssessmentTemplate = async (audit, answers) => {
    const tplName = audit.templateName || audit.name;
    const key = tplName.trim().toLowerCase();
    if (assessTemplateId.get(key)) return assessTemplateId.get(key);
    // Rebuilt from the audit's own question copies: the source's current questionnaire may have changed
    // since the audit was taken, which would leave answers unmatched.
    const questionnaire = window.Propel.questionnaireFromAudit({ ...audit, name: tplName }, answers);
    if (engine.id !== 'propel') questionnaire.description = 'Built from the ' + engine.name + ' ' + engine.audit + ' "' + (audit.title || audit.name) + '".';
    const rebuilt = true;
    const r = await send({ type: 'CREATE_PROPEL_TEMPLATE', questionnaire, source: engine.id });
    if (!r.ok) throw new Error('Could not create assessment template "' + tplName + '": ' + r.error);
    assessTemplateId.set(key, r.data.templateId);
    assessTemplateId.set(questionnaire.name.trim().toLowerCase(), r.data.templateId);
    createdTemplates.push('assessment template "' + questionnaire.name + '"' + (rebuilt ? ' (built from ' + engine.audit + ')' : ''));
    return r.data.templateId;
  };
  const users = state.conn.users || [];
  const defaultEvaluator = state.config.evaluateUserId || users[0]?.user_id || null;

  for (const item of run.items) {
    if (item.status !== 'queued') continue;
    await waitWhilePaused(run);
    item.status = 'running';
    const counts = { initiatives: 0, assessments: 0, linked: 0, skipped: 0, repaired: 0, failed: 0 };
    const ini = { total: 0, done: 0 };
    const asm = { total: 0, done: 0 };
    const missingProjectTemplates = new Set();
    const missingAuditTemplates = new Set();
    const owners = clients.companies?.find((x) => x.id === item.companyId)?.owners || {};
    const advisorId = window.Propel.matchUser(owners.strategicAdvisor, users);
    const initiativeOwner = advisorId || defaultEvaluator;
    if (owners.strategicAdvisor && !advisorId) item.info.push('Strategic Advisor "' + owners.strategicAdvisor + '" has no matching ScalePad user — used the default user from Settings.');
    const createdBefore = createdTemplates.length;
    const setPhase = (t) => { run.phase = item.name + ': ' + t; rerender(); };
    try {
      if (item.sel.roadmap) {
        setPhase('reading roadmap…');
        const res = await runInPropel({ mode: 'companyProjects', companyId: item.companyId });
        if (!res.ok) throw new Error(engine.name + ' roadmap: ' + res.error);
        if (engine.adaptProjects) res.projects = await engine.adaptProjects(res.projects);
        for (const name of new Set(res.projects.map((p) => p.templateName).filter(Boolean))) {
          if (!initTemplateMap.has(name.trim().toLowerCase())) { setPhase('creating initiative template "' + name + '"…'); await ensureInitiativeTemplate(name); }
        }
        ini.total = res.projects.length;
        for (const [n, project] of res.projects.entries()) {
          await waitWhilePaused(run);
          setPhase('initiative ' + (n + 1) + ' of ' + res.projects.length);
          const r = await send({ type: 'MIGRATE_PROPEL_PROJECT', payload: { project, client: item.client, templateIdByName: [...initTemplateMap].filter(([, v]) => v), assignedUserId: initiativeOwner } });
          if (!r.ok) { counts.failed++; item.warnings.push(project.name + ': ' + r.error); continue; }
          ini.done++;
          if (r.data.repaired) counts.repaired++; else if (r.data.skipped) counts.skipped++; else counts.initiatives++;
          for (const w of r.data.warnings || []) item.warnings.push(project.name + ' — ' + w);
          for (const nt of r.data.notes || []) {
            if (nt.kind === 'template' && project.templateName) missingProjectTemplates.add(project.templateName);
            else if (nt.kind === 'firewall') item.warnings.push(project.name + ' — ' + nt.detail);
            else if (nt.kind === 'schedule' || nt.kind === 'recreated') item.info.push(project.name + ' — ' + nt.detail);
          }
        }
      }
      if (item.sel.assessments) {
        setPhase('reading audits…');
        const res = await runInPropel({ mode: 'companyAudits', companyId: item.companyId, includeIncomplete: !!item.sel.includeIncomplete });
        if (!res.ok) throw new Error(engine.name + ' ' + engine.audits + ': ' + res.error);
        const picked = window.Propel.pickAuditsToMigrate(res.audits, item.sel.auditRange || 'latest');
        if (!picked.length) item.info.push(item.sel.includeIncomplete ? 'No ' + engine.audits + ' in the selected date range.' : 'No completed ' + engine.audits + ' in the selected date range.');
        asm.total = picked.length;
        for (const audit of picked) {
          await waitWhilePaused(run);
          setPhase('audit "' + audit.name + '"');
          const ans = await runInPropel({ mode: 'auditAnswers', auditId: audit.id });
          if (!ans.ok) { counts.failed++; item.warnings.push(audit.name + ': ' + ans.error); continue; }
          if (ans.meta) Object.assign(audit, { templateName: ans.meta.templateName, summaryLines: ans.meta.summaryLines, auditor: ans.meta.auditor || audit.auditor, reviewer: ans.meta.reviewer || audit.reviewer });
          let templateId = null;
          try { templateId = await ensureAssessmentTemplate(audit, ans.answers); } catch (e) { item.warnings.push(e.message); }
          if (!templateId) { missingAuditTemplates.add(audit.name); continue; }
          const evaluatorId = window.Propel.matchUser(audit.auditor, users) || advisorId || defaultEvaluator;
          const r = await send({ type: 'MIGRATE_PROPEL_AUDIT', payload: { audit, answers: ans.answers, client: item.client, templateId, evaluatorId } });
          if (!r.ok) { counts.failed++; item.warnings.push(audit.name + ': ' + r.error); continue; }
          asm.done++;
          if (r.data.skipped) { counts.skipped++; continue; }
          if (r.data.repaired) counts.repaired++; else counts.assessments++;
          for (const w of r.data.warnings || []) item.warnings.push(audit.name + ' — ' + w);
          if (r.data.unmatched) item.warnings.push(audit.name + ' — ' + r.data.unmatched + ' answer(s) had no matching template question (listed in the assessment notes).');
          if (r.data.links?.length) {
            const l = await send({ type: 'LINK_PROPEL_FINDINGS', payload: { assessmentId: r.data.assessmentId, links: r.data.links } });
            if (l.ok) { counts.linked += l.data.linked; for (const w of l.data.warnings) item.warnings.push(audit.name + ' — ' + w); }
          }
        }
      }
      if (createdTemplates.length > createdBefore) item.info.push('Created ' + createdTemplates.slice(createdBefore).join(', ') + '.');
      for (const name of missingProjectTemplates) item.warnings.push(name + ' — Initiatives created without their template (it no longer exists in ' + engine.name + ')');
      if (missingAuditTemplates.size) item.warnings.push('Audits skipped — could not create an assessment template for: ' + [...missingAuditTemplates].join(', ') + '.');
    } catch (error) {
      item.warnings.unshift(error.message);
    }
    item.outcome = { ini, asm, linked: counts.linked, restored: (item.info || []).filter((m) => /created again/i.test(m)).length };
    item.groups = groupNotes([...item.warnings, ...(item.info || [])]);
    item.status = noteCount(item.groups.failed) || ini.total - ini.done ? 'failed' : noteCount(item.groups.review) || asm.total - asm.done ? 'review' : 'done';
    item.summary = [
      counts.initiatives && counts.initiatives + ' initiatives',
      counts.assessments && counts.assessments + ' assessments',
      counts.linked && counts.linked + ' findings linked',
      counts.repaired && counts.repaired + ' updated',
      counts.skipped && counts.skipped + ' already migrated',
      counts.failed && counts.failed + ' failed',
    ].filter(Boolean).join(' · ') || 'Nothing to migrate';
    setItemIssues(engine.id + '-clients', item.name, [
      ...item.groups.failed.map((g) => ({ severity: 'error', detail: groupLine(g) })),
      ...item.groups.review.map((g) => ({ severity: 'warning', detail: groupLine(g) })),
      ...item.groups.auto.map((g) => ({ severity: 'info', detail: groupLine(g) })),
    ]);
    await saveIssues();
    run.done++;
    rerender();
  }
  run.running = false;
  run.phase = '';
  rerender();
  const failedClients = run.items.filter((i) => i.status === 'failed').length;
  await recordEvent('Migrated ' + engine.name + ' clients', (run.items.length - failedClients) + ' of ' + run.items.length + ' clients migrated');
  showToast(failedClients ? failedClients + ' client(s) need attention — see the summary.' : 'All ' + run.items.length + ' client(s) migrated.');
}

// ----- Propel project templates → ScalePad CS initiative templates -----

async function loadProjectTemplates() {
  const pt = state.propelProjects;
  const source = sourceById(eng().id);
  if (!state.access[eng().id] || !propelOnSource()) return;
  pt.loading = true;
  pt.error = null;
  renderPropel(source);
  const [res, names] = await Promise.all([
    runInPropel({ mode: 'projectTemplates' }),
    isConnected() ? send({ type: 'LIST_INITIATIVE_TEMPLATE_NAMES' }) : Promise.resolve({ ok: true, data: [] }),
  ]);
  pt.loading = false;
  if (!res.ok) pt.error = res.error;
  else pt.list = res.templates;
  if (names.ok) pt.existing = new Map(names.data.map((t) => [t.name.trim().toLowerCase(), t.id]));
  if (state.view === 'source' && state.sourceId === eng().id) renderPropel(source);
}

function formatMoney(n) {
  return '$' + Math.round(n).toLocaleString();
}

function projectCostLine(t) {
  const totals = window.Propel.initiativeTotals(t);
  const parts = [];
  if (totals.oneTime > 0) parts.push(formatMoney(totals.oneTime) + ' one-time' + (totals.tbd ? ' + TBD' : ''));
  else if (totals.tbd) parts.push('One-time TBD');
  if (totals.monthly > 0) parts.push(formatMoney(totals.monthly) + '/mo');
  if (!parts.length) parts.push('No costs');
  return parts.join(' · ');
}

function renderProjectPicker() {
  const pt = state.propelProjects;
  if (!pt.list) {
    return h('section', { class: 'card' },
      h('h2', { class: 'card-title', text: 'Project templates' }),
      h('p', { class: 'muted', text: 'Each project template you pick becomes an initiative template in ScalePad CS, with its costs, business case, and category tag.' }),
      h('button', { class: 'btn btn-primary btn-block', type: 'button', disabled: pt.loading, onclick: loadProjectTemplates },
        icon('scan'), pt.loading ? 'Reading Project Templates…' : 'Load Project Templates'));
  }
  const groups = new Map();
  for (const t of pt.list) {
    if (!groups.has(t.category)) groups.set(t.category, []);
    groups.get(t.category).push(t);
  }
  const categories = [...groups.keys()].sort((a, b) => a.localeCompare(b));
  const selectable = (t) => !propelProjectExistingId(t) && pt.results[t.id]?.status !== 'created';

  return h('div', {},
    h('div', { class: 'review-toolbar' },
      h('h2', { text: pt.list.length + ' project templates' }),
      h('button', { class: 'link-btn', type: 'button', disabled: pt.loading, onclick: () => { pt.list = null; loadProjectTemplates(); } }, pt.loading ? 'Loading…' : 'Reload')),
    h('p', { class: 'muted small pick-hint', text: 'Internal vCIO instructions are not migrated. Category and priority become initiative tags.' }),
    ...categories.map((category) => {
      const items = groups.get(category);
      const open = pt.open.has(category);
      const allSel = items.filter(selectable);
      const allOn = allSel.length && allSel.every((t) => pt.selected.has(t.id));
      return h('section', { class: 'q-group' + (open ? ' is-open' : '') },
        h('div', { class: 'q-group-row' },
          h('button', {
            class: 'q-group-head', type: 'button', 'aria-expanded': String(open),
            onclick: () => { open ? pt.open.delete(category) : pt.open.add(category); renderPropel(sourceById(eng().id)); },
          }, icon('chevron'), h('span', { text: category }), h('span', { class: 'q-count', text: String(items.length) })),
          open && allSel.length ? h('button', {
            class: 'link-btn q-select-all', type: 'button', disabled: pt.creating,
            onclick: () => { for (const t of allSel) allOn ? pt.selected.delete(t.id) : pt.selected.add(t.id); renderPropel(sourceById(eng().id)); },
          }, allOn ? 'Clear' : 'Select all') : ''),
        open ? h('div', { class: 'q-list' }, ...items.map(renderProjectTemplateRow)) : '');
    }),
  );
}

function propelProjectExistingId(t) {
  return state.propelProjects.existing.get(t.name.trim().toLowerCase()) || null;
}

function renderProjectTemplateRow(t) {
  const pt = state.propelProjects;
  const existingId = propelProjectExistingId(t);
  const result = pt.results[t.id];
  const locked = !!existingId || result?.status === 'created';
  const checkbox = h('input', { type: 'checkbox', 'aria-label': 'Select ' + t.name, disabled: locked || pt.creating });
  checkbox.checked = pt.selected.has(t.id) && !locked;
  checkbox.addEventListener('change', () => {
    checkbox.checked ? pt.selected.add(t.id) : pt.selected.delete(t.id);
    renderPropel(sourceById(eng().id));
  });

  let chip = '';
  if (result?.status === 'creating') chip = h('span', { class: 'chip chip-info', text: 'Creating…' });
  else if (result?.status === 'created') chip = h('span', { class: 'chip chip-success', text: 'Created' });
  else if (result?.status === 'failed') chip = h('span', { class: 'chip chip-danger', title: result.error, text: 'Failed' });
  else if (existingId) chip = h('span', { class: 'chip chip-neutral', title: 'An initiative template with this name already exists in ScalePad CS.', text: 'In ScalePad CS' });
  else if (t.priority) chip = h('span', { class: 'chip ' + (t.priority === 'High' || t.priority === 'Critical' ? 'chip-warn' : 'chip-neutral'), text: t.priority });

  const extras = [];
  if (t.businessValue || t.executiveSummary) extras.push('business case');
  if (t.agreements.length) extras.push(t.agreements.length + ' agreement' + (t.agreements.length === 1 ? '' : 's'));
  if (t.durationInDays) extras.push(t.durationInDays + ' days');

  return h('div', { class: 'review-item q-item' + (pt.selected.has(t.id) && !locked ? ' is-selected' : '') },
    h('div', { class: 'review-top' },
      checkbox,
      h('span', { class: 'review-main' },
        h('strong', { text: t.name }),
        h('small', { text: projectCostLine(t) + (extras.length ? ' · ' + extras.join(', ') : '') })),
      h('span', { class: 'row-end' }, issueIconFor('propel-projects', t.name), chip)));
}

async function createInitiativeTemplates() {
  const pt = state.propelProjects;
  const source = sourceById(eng().id);
  const items = pt.list.filter((t) => pt.selected.has(t.id) && !propelProjectExistingId(t));
  if (!items.length) return;
  pt.creating = true;
  pt.error = null;
  let created = 0;
  for (const t of items) {
    pt.results[t.id] = { status: 'creating' };
    renderPropel(source);
    const response = await send({ type: 'CREATE_INITIATIVE_TEMPLATE', template: t });
    if (response.ok) {
      pt.results[t.id] = { status: 'created', templateId: response.data.templateId, notes: response.data.notes || [] };
      setItemIssues('propel-projects', t.name, (response.data.notes || []).filter((n) => n.kind === 'firewall' || n.kind === 'cycle')
        .map((n) => ({ severity: 'info', detail: n.kind === 'firewall' ? 'Script line left out (API firewall): ' + n.detail : n.detail })));
      pt.existing.set(t.name.trim().toLowerCase(), response.data.templateId);
      pt.selected.delete(t.id);
      created++;
    } else {
      pt.results[t.id] = { status: 'failed', error: response.error || 'Unknown error' };
      setItemIssues('propel-projects', t.name, [{ severity: 'error', detail: 'Not created: ' + (response.error || 'Unknown error') }]);
    }
    await saveIssues();
  }
  pt.creating = false;
  renderPropel(source);
  if (created) await recordEvent('Created initiative templates', created + ' from Propel project templates');
  showToast(created + ' of ' + items.length + ' initiative template' + (items.length === 1 ? '' : 's') + ' created in ScalePad CS.');
}

function renderPropelPicker() {
  const p = state.propel;
  if (!p.list) {
    return h('section', { class: 'card' },
      h('h2', { class: 'card-title', text: eng().questionnairesTitle }),
      h('p', { class: 'muted', text: 'Read the ' + eng().questionnaires + ' from your ' + eng().name + ' account. Each one you pick becomes an assessment template in ScalePad CS.' }),
      h('button', { class: 'btn btn-primary btn-block', type: 'button', disabled: p.loading, onclick: loadPropelList },
        icon('scan'), p.loading ? 'Reading ' + cap(eng().questionnaires) + '…' : 'Load ' + cap(eng().questionnaires)));
  }

  const groups = new Map();
  for (const q of p.list) {
    if (!groups.has(q.category)) groups.set(q.category, []);
    groups.get(q.category).push(q);
  }
  const categories = [...groups.keys()].sort(propelCategoryOrder);

  return h('div', {},
    h('div', { class: 'review-toolbar' },
      h('h2', { text: eng().questionnairesTitle }),
      h('button', { class: 'link-btn', type: 'button', disabled: p.loading, onclick: () => { p.list = null; p.details = {}; loadPropelList(); } }, p.loading ? 'Loading…' : 'Reload')),
    h('p', { class: 'muted small pick-hint', text: eng().weightsHint }),
    ...categories.map((category) => {
      const items = groups.get(category);
      const open = p.open.has(category);
      return h('section', { class: 'q-group' + (open ? ' is-open' : '') },
        h('button', {
          class: 'q-group-head', type: 'button', 'aria-expanded': String(open),
          onclick: () => { open ? p.open.delete(category) : p.open.add(category); renderPropel(sourceById(eng().id)); },
        }, icon('chevron'), h('span', { text: category }), h('span', { class: 'q-count', text: String(items.length) })),
        open ? h('div', { class: 'q-list' }, ...items.map(renderPropelQuestionnaire)) : '');
    }),
  );
}

function renderPropelQuestionnaire(q) {
  const p = state.propel;
  const detail = p.details[q.id];
  const stats = detail ? window.Propel.questionnaireStats(detail) : null;
  const existingId = propelExistingId(q.name);
  const result = p.results[q.id];
  const locked = !!existingId || result?.status === 'created';

  const checkbox = h('input', { type: 'checkbox', 'aria-label': 'Select ' + q.name, disabled: locked || p.creating });
  checkbox.checked = p.selected.has(q.id) && !locked;
  checkbox.addEventListener('change', async () => {
    if (checkbox.checked) {
      p.selected.add(q.id);
      if (!p.details[q.id]) {
        renderPropel(sourceById(eng().id));
        await loadPropelDetails([q.id]);
      }
    } else {
      p.selected.delete(q.id);
    }
    renderPropel(sourceById(eng().id));
  });

  let chip = '';
  if (result?.status === 'creating') chip = h('span', { class: 'chip chip-info', text: 'Creating…' });
  else if (result?.status === 'created') chip = h('span', { class: 'chip chip-success', text: 'Created' });
  else if (result?.status === 'failed') chip = h('span', { class: 'chip chip-danger', title: result.error, text: 'Failed' });
  else if (existingId) chip = h('span', { class: 'chip chip-neutral', title: 'A template with this name already exists in ScalePad CS.', text: 'In ScalePad CS' });

  const meta = stats
    ? stats.sections + ' categories · ' + stats.questions + ' questions' + (eng().id === 'propel' ? ' · ' + stats.points + ' pts' : '')
    : (q.passThreshold != null ? 'Pass at ' + q.passThreshold + '%' : q.description || 'Details load when selected');

  const row = h('div', { class: 'review-item q-item' + (p.selected.has(q.id) && !locked ? ' is-selected' : '') },
    h('div', { class: 'review-top' },
      checkbox,
      h('span', { class: 'review-main' }, h('strong', { text: q.name }), h('small', { text: meta })),
      h('span', { class: 'row-end' }, issueIconFor(engArea('questionnaires'), q.name), chip)),
    detail ? renderPropelWeights(detail) : '');
  return row;
}

function renderPropelWeights(detail) {
  const P = window.Propel;
  const sections = detail.sections.filter((s) => s.questions.length);
  const weights = P.distributeWeights(sections.map(P.sectionPoints));
  return h('details', { class: 'q-weights' },
    h('summary', {}, 'Preview categories and weights'),
    h('ol', {}, ...sections.map((s, i) => h('li', {},
      h('span', { class: 'w-name', text: s.name }),
      h('span', { class: 'w-meta', text: s.questions.length + ' q' + (eng().id === 'propel' ? ' · ' + P.sectionPoints(s) + ' pts' : '') }),
      h('span', { class: 'w-pct', text: weights[i] == null ? '—' : weights[i].toFixed(2) + '%' })))));
}

async function createPropelTemplates() {
  const p = state.propel;
  const source = sourceById(eng().id);
  const ids = [...p.selected].filter((id) => !propelExistingId(p.list.find((q) => q.id === id)?.name));
  if (!ids.length) return;
  p.creating = true;
  p.error = null;
  renderPropel(source);
  if (!(await loadPropelDetails(ids))) {
    p.creating = false;
    renderPropel(source);
    return;
  }
  let created = 0;
  for (const id of ids) {
    const detail = p.details[id];
    p.results[id] = { status: 'creating' };
    renderPropel(source);
    const response = await send({ type: 'CREATE_PROPEL_TEMPLATE', questionnaire: detail, source: eng().id });
    if (response.ok) {
      p.results[id] = { status: 'created', templateId: response.data.templateId, omissions: response.data.omissions || [] };
      const om = response.data.omissions || [];
      const fw = om.filter((o) => o.kind === 'firewall');
      const tr = om.filter((o) => o.kind === 'truncated');
      setItemIssues(engArea('questionnaires'), detail.name, [
        ...fw.map((o) => ({ severity: 'info', detail: 'Script line left out (API firewall) in "' + (o.question || o.category) + '"' })),
        ...tr.map((o) => ({ severity: 'info', detail: 'Instructions shortened to 2,500 characters in "' + o.question + '"' })),
      ]);
      p.existing.set(detail.name.trim().toLowerCase(), response.data.templateId);
      p.selected.delete(id);
      created++;
      await recordEvent('Created assessment template', detail.name + ' (from ' + eng().name + ')');
    } else {
      p.results[id] = { status: 'failed', error: response.error || 'Unknown error' };
      setItemIssues(engArea('questionnaires'), detail.name, [{ severity: 'error', detail: 'Not created: ' + (response.error || 'Unknown error') }]);
    }
    await saveIssues();
    renderPropel(source);
  }
  p.creating = false;
  renderPropel(source);
  showToast(created + ' of ' + ids.length + ' template' + (ids.length === 1 ? '' : 's') + ' created in ScalePad CS.');
}

// ---------- tooltips ----------

const tooltip = $('tooltip');
let tipTimer = null;
function showTip(target) {
  const text = target.getAttribute('data-tip');
  if (!text) return;
  clearTimeout(tipTimer);
  tipTimer = setTimeout(() => {
    tooltip.textContent = text;
    tooltip.hidden = false;
    const rect = target.getBoundingClientRect();
    const tipRect = tooltip.getBoundingClientRect();
    const inRail = !!target.closest('.rail');
    let left = inRail ? rect.left - tipRect.width - 10 : rect.left + rect.width / 2 - tipRect.width / 2;
    let top = inRail ? rect.top + rect.height / 2 - tipRect.height / 2 : rect.bottom + 8;
    left = Math.max(8, Math.min(left, window.innerWidth - tipRect.width - 8));
    tooltip.style.left = left + 'px';
    tooltip.style.top = top + 'px';
  }, 250);
}
function hideTip() {
  clearTimeout(tipTimer);
  tooltip.hidden = true;
}
document.addEventListener('mouseover', (e) => { const t = e.target.closest('[data-tip]'); if (t) showTip(t); });
document.addEventListener('mouseout', (e) => { if (e.target.closest('[data-tip]')) hideTip(); });
document.addEventListener('focusin', (e) => { const t = e.target.closest('[data-tip]'); if (t && t.matches(':focus-visible')) showTip(t); });
document.addEventListener('focusout', hideTip);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hideTip(); });

// ---------- wiring ----------

for (const button of document.querySelectorAll('[data-go]')) {
  button.addEventListener('click', () => setView(button.dataset.go));
}
$('homeLogoBtn').addEventListener('click', () => setView('home'));
$('issuesBtn').addEventListener('click', () => setView('issues'));
$('refreshContextBtn').addEventListener('click', () => refreshContext());

chrome.runtime.onMessage.addListener((message) => {
  if (!message) return;
  if (message.type === 'SIDE_PANEL_CONTEXT_UPDATED' && message.tabId === state.tab?.id) {
    state.data = message.data;
    renderContextBar();
    if (state.view === 'home') renderHome();
  }
  if (message.type === 'SIDE_PANEL_ACTIVE_TAB_CHANGED') {
    loadState().then(() => refreshContext({ silent: true })).then(() => { if (state.view === 'source') renderSource(); });
  }
  if (message.type === 'SIDE_PANEL_NAVIGATION' && message.tabId === state.tab?.id) {
    refreshContext({ silent: true }).then(() => { if (state.view === 'source') renderSource(); });
  }
});

(async function init() {
  await loadIssues();
  await loadPrefs();
  renderFooter();
  renderRail();
  setView('home');
  await loadState();
  const configResponse = await send({ type: 'GET_CONFIG' });
  state.config = configResponse.data || {};
  await loadAccess();
  renderHome();
  // First run: offer to personalize. Skipping shows everything, and the question isn't asked again.
  if (!state.prefs?.experience) openPersonalize();
  verifyConnection(false);
  await refreshContext({ silent: true });
})();
