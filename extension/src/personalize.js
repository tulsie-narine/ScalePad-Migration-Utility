// "Make it yours": a short, skippable wizard that picks which migrations and utilities the panel
// shows. Skipping (or never finishing) shows everything. The choice lives in uiPrefs.experience,
// so it travels with backups. Loaded before sidepanel.js; uses its helpers at call time.
//
// uiPrefs.experience = { done: true, all: boolean, goals: [], sources: [ids], utilities: [ids] }

const EXP_GOALS = [
  { id: 'migrate', icon: 'swap', accent: '#226093', title: 'Move from another platform', text: 'Bring templates, assessments, roadmaps or a compliance program into ScalePad.' },
  { id: 'cs', icon: 'grid', accent: '#489D7E', title: 'Look after ScalePad CS', text: 'Copy between tenants, clean up client data, adjust assessment templates.' },
  { id: 'psa', icon: 'external', accent: '#EBA900', title: 'Connect my PSA', text: 'A ticket button that sends work to the client’s account team.' },
  { id: 'cm', icon: 'lock', accent: '#683568', title: 'Run compliance in ControlMap', text: 'Copy clients between tenants and put security work on the roadmap.' },
];

// Which utilities each goal turns on.
const EXP_GOAL_UTILITIES = {
  cs: ['tenant-migration', 'client-cleanup', 'template-responses'],
  psa: ['psa-send-to-am'],
  cm: ['controlmap-tenant', 'controlmap-sync'],
  migrate: ['client-cleanup'], // handy after a test migration
};

function experience() { return state.prefs?.experience || null; }

/** True when the user picked a set of tools (and hasn't flipped to Show all for this session). */
function experienceFiltering() {
  const e = experience();
  return !!(e?.done && !e.all && !state.showAllTools);
}

function visibleSources(list) {
  if (!experienceFiltering()) return list;
  const keep = new Set(experience().sources || []);
  const detected = detectedSource()?.id;
  return list.filter((s) => keep.has(s.id) || s.id === detected); // the site you're on always shows
}

function visibleUtilities(list) {
  if (!experienceFiltering()) return list;
  const keep = new Set(experience().utilities || []);
  return list.filter((u) => keep.has(u.id));
}

async function saveExperience(exp) {
  state.prefs = { ...(state.prefs || {}), experience: exp };
  state.showAllTools = false;
  await savePrefs();
  renderRail();
  if (state.view === 'home') renderHome();
  if (state.view === 'utilities') renderUtilities();
  if (state.view === 'settings') renderSettings();
}

/** "Showing 3 of 7 · Show all" (or "Showing all · Just mine"), under a filtered list. */
function experienceToggle(shown, total, rerender) {
  const e = experience();
  if (!e?.done || e.all) return '';
  const filtering = experienceFiltering();
  if (filtering && shown === total) return '';
  return h('div', { class: 'exp-toggle' },
    h('span', { text: filtering ? 'Showing ' + shown + ' of ' + total : 'Showing everything' }),
    h('button', { class: 'link-btn', type: 'button', onclick: () => { state.showAllTools = filtering; renderRail(); rerender(); } }, filtering ? 'Show all' : 'Just mine'),
    h('span', { class: 'exp-dot', 'aria-hidden': 'true', text: '·' }),
    h('button', { class: 'link-btn', type: 'button', onclick: () => openPersonalize() }, 'Personalize'));
}

// ---------- wizard ----------

function expTile({ selected, onToggle, art, title, text, chip }) {
  const tile = h('button', { class: 'exp-tile' + (selected ? ' is-selected' : ''), type: 'button', 'aria-pressed': String(!!selected) },
    h('span', { class: 'exp-check', 'aria-hidden': 'true' }, icon('check')),
    art,
    h('span', { class: 'exp-tile-text' }, h('strong', { text: title }), text ? h('small', { text }) : '', chip || ''));
  tile.addEventListener('click', () => { onToggle(); });
  return tile;
}

function expArt(iconName, accent) {
  const el = h('span', { class: 'exp-art' }, icon(iconName));
  el.style.background = accent + '1F';
  el.style.color = accent;
  return el;
}

function openPersonalize() {
  document.querySelector('.exp-wizard')?.remove();
  const prev = experience();
  const pick = {
    goals: new Set(prev?.goals || []),
    sources: new Set(prev?.sources || []),
    utilities: new Set(prev?.utilities || []),
    utilitiesTouched: !!prev?.done && !prev?.all,
  };
  let step = 0;

  const steps = () => ['welcome', 'goals', ...(pick.goals.has('migrate') ? ['sources'] : []), 'tools', 'done'];
  const body = h('div', { class: 'exp-body' });
  const foot = h('div', { class: 'exp-foot' });
  const dots = h('div', { class: 'exp-dots', 'aria-hidden': 'true' });
  const skip = h('button', { class: 'link-btn exp-skip', type: 'button', onclick: () => finish(true) }, 'Skip, show everything');

  const close = () => { wiz.classList.remove('is-open'); setTimeout(() => wiz.remove(), 180); };
  async function finish(all) {
    const utilities = all ? [] : [...pick.utilities];
    await saveExperience(all
      ? { done: true, all: true, goals: [], sources: [], utilities: [] }
      : { done: true, all: false, goals: [...pick.goals], sources: [...pick.sources], utilities });
    close();
    showToast(all ? 'Showing every tool. Personalize any time in Settings.' : 'Done. Your tools are ready.');
  }

  // Utilities that follow from the chosen goals, unless the user already edited the list.
  const suggestUtilities = () => {
    if (pick.utilitiesTouched) return;
    pick.utilities = new Set([...pick.goals].flatMap((g) => EXP_GOAL_UTILITIES[g] || []));
  };

  function draw() {
    const list = steps();
    step = Math.min(step, list.length - 1);
    const name = list[step];
    dots.replaceChildren(...list.map((_, i) => h('span', { class: i === step ? 'is-on' : i < step ? 'is-past' : '' })));
    skip.hidden = name === 'done';

    if (name === 'welcome') {
      body.replaceChildren(
        h('div', { class: 'exp-hero' },
          h('div', { class: 'exp-hero-art', 'aria-hidden': 'true' },
            ...[['swap', '#226093'], ['grid', '#489D7E'], ['external', '#EBA900'], ['lock', '#683568'], ['eraser', '#BB4A26']].map(([i, c]) => expArt(i, c))),
          h('h2', { text: 'Make it yours' }),
          h('p', { text: 'Tell us what you work with and the panel shows just those tools. It takes a few seconds, and you can change it any time in Settings.' })));
    }

    if (name === 'goals') {
      body.replaceChildren(
        h('div', { class: 'exp-q' }, h('span', { class: 'eyebrow', text: 'Step 1' }), h('h2', { text: 'What brings you here?' }), h('p', { text: 'Pick all that apply.' })),
        h('div', { class: 'exp-grid' }, ...EXP_GOALS.map((g) => expTile({
          selected: pick.goals.has(g.id), art: expArt(g.icon, g.accent), title: g.title, text: g.text,
          onToggle: () => { pick.goals.has(g.id) ? pick.goals.delete(g.id) : pick.goals.add(g.id); suggestUtilities(); draw(); },
        }))));
    }

    if (name === 'sources') {
      const all = orderedSources();
      body.replaceChildren(
        h('div', { class: 'exp-q' }, h('span', { class: 'eyebrow', text: 'Step 2' }), h('h2', { text: 'Where are you coming from?' }), h('p', { text: 'Pick the platforms you’re moving off.' })),
        h('div', { class: 'exp-grid exp-grid-logos' }, ...all.map((s) => expTile({
          selected: pick.sources.has(s.id), art: makeLogo(s), title: s.name, text: s.destination ? 'Into ' + s.destination : 'Into ScalePad CS',
          chip: s.status !== 'ready' ? statusChip(s.status) : '',
          onToggle: () => { pick.sources.has(s.id) ? pick.sources.delete(s.id) : pick.sources.add(s.id); draw(); },
        }))),
        h('button', { class: 'link-btn exp-all', type: 'button', onclick: () => { const every = pick.sources.size === all.length; pick.sources = new Set(every ? [] : all.map((s) => s.id)); draw(); } },
          pick.sources.size === all.length ? 'Clear all' : 'Not sure yet? Pick all'));
    }

    if (name === 'tools') {
      const n = steps().indexOf('tools') + 0;
      body.replaceChildren(
        h('div', { class: 'exp-q' }, h('span', { class: 'eyebrow', text: 'Step ' + n }), h('h2', { text: 'Your utilities' }), h('p', { text: 'We picked these from your answers. Tap to add or remove.' })),
        ...PRODUCTS.filter((p) => UTILITIES.some((u) => u.product === p.id)).flatMap((p) => [
          h('div', { class: 'util-group-head' }, h('span', { class: 'util-group-dot', style: 'background:' + p.accent }), h('span', { text: p.name })),
          h('div', { class: 'exp-grid' }, ...UTILITIES.filter((u) => u.product === p.id).map((u) => expTile({
            selected: pick.utilities.has(u.id), art: utilityIcon(u), title: u.name, text: u.description,
            onToggle: () => { pick.utilitiesTouched = true; pick.utilities.has(u.id) ? pick.utilities.delete(u.id) : pick.utilities.add(u.id); draw(); },
          }))),
        ]));
    }

    if (name === 'done') {
      const srcs = orderedSources().filter((s) => pick.sources.has(s.id));
      const utils = UTILITIES.filter((u) => pick.utilities.has(u.id));
      const nothing = !srcs.length && !utils.length;
      body.replaceChildren(
        h('div', { class: 'exp-hero' },
          h('div', { class: 'exp-done-badge', 'aria-hidden': 'true' }, icon('check')),
          h('h2', { text: nothing ? 'Nothing picked yet' : 'You’re all set' }),
          h('p', { text: nothing
            ? 'You didn’t pick any tools, so the panel will show everything.'
            : 'The panel now shows ' + [srcs.length ? srcs.length + ' migration' + (srcs.length > 1 ? 's' : '') : '', utils.length ? utils.length + ' utilit' + (utils.length > 1 ? 'ies' : 'y') : ''].filter(Boolean).join(' and ') + '. Use Show all under any list to see everything, or change this in Settings.' })),
        nothing ? '' : h('div', { class: 'exp-summary' },
          ...srcs.map((s) => h('span', { class: 'exp-pill' }, makeLogo(s), s.name)),
          ...utils.map((u) => h('span', { class: 'exp-pill' }, utilityIcon(u), u.name))));
    }

    const last = name === 'done';
    foot.replaceChildren(
      step > 0 ? h('button', { class: 'btn btn-secondary', type: 'button', onclick: () => { step--; draw(); } }, 'Back') : h('span'),
      dots,
      last
        ? h('button', { class: 'btn btn-primary', type: 'button', onclick: () => finish(!pick.sources.size && !pick.utilities.size) }, 'Start')
        : h('button', { class: 'btn btn-primary', type: 'button', disabled: name === 'goals' && !pick.goals.size, onclick: () => { step++; draw(); } }, name === 'welcome' ? 'Personalize' : 'Next'));
    body.scrollTop = 0;
  }

  const wiz = h('div', { class: 'exp-wizard', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Personalize the Migration Utility' },
    h('div', { class: 'exp-panel' },
      h('header', { class: 'exp-head' },
        h('span', { class: 'exp-brand' }, icon('sliders'), 'Personalize'),
        skip),
      body, foot));
  wiz.addEventListener('keydown', (e) => { if (e.key === 'Escape') finish(true); });
  document.body.appendChild(wiz);
  draw();
  requestAnimationFrame(() => { wiz.classList.add('is-open'); wiz.querySelector('.exp-foot .btn-primary')?.focus(); });
}

/** Settings card: what's picked, with Change and Show everything. */
function experienceCard() {
  const e = experience();
  const picked = e?.done && !e.all;
  const srcs = picked ? SOURCES.filter((s) => (e.sources || []).includes(s.id)) : [];
  const utils = picked ? UTILITIES.filter((u) => (e.utilities || []).includes(u.id)) : [];
  return h('section', { class: 'card' },
    h('h2', { class: 'card-title', text: 'Personalize' }),
    h('p', { class: 'muted', text: picked
      ? 'Showing ' + srcs.length + ' of ' + SOURCES.length + ' migrations and ' + utils.length + ' of ' + UTILITIES.length + ' utilities.'
      : 'Every tool is shown. Pick the ones you use to keep the panel short.' }),
    picked && (srcs.length || utils.length) ? h('div', { class: 'exp-summary exp-summary-sm' },
      ...srcs.map((s) => h('span', { class: 'exp-pill' }, makeLogo(s), s.name)),
      ...utils.map((u) => h('span', { class: 'exp-pill' }, utilityIcon(u), u.name))) : '',
    h('div', { class: 'picker-actions', style: 'margin-top:10px' },
      h('button', { class: 'btn btn-secondary btn-sm', type: 'button', onclick: () => openPersonalize() }, picked ? 'Change' : 'Personalize'),
      picked ? h('button', { class: 'btn btn-secondary btn-sm', type: 'button', onclick: () => saveExperience({ done: true, all: true, goals: [], sources: [], utilities: [] }) }, 'Show everything') : ''));
}
