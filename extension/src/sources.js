// Registry of migration sources (competitor platforms) and ScalePad utilities.
// To add a competitor: append an entry to MIGRATION_SOURCES. The rail, welcome
// screen, settings access list, and active-tab detection all read from here.
// Also add its origin to manifest.json `optional_host_permissions`.

window.MIGRATION_SOURCES = [
  {
    id: 'myitprocess',
    product: 'scalepad-cs', // destination ScalePad product
    task: 'migrate',
    name: 'MyITProcess',
    tagline: 'Templates, reviews and roadmaps into ScalePad CS',
    description: 'Create assessment templates from your review templates, then migrate each client’s Alignment reviews as assessments and Strategy recommendations as initiatives.',
    fallback: 'MI',
    logo: '../icons/myitprocess-logo.png',
    origins: ['https://new.live.myitprocess.com/*'],
    match: /^https:\/\/new\.live\.myitprocess\.com\//i,
    startUrl: 'https://new.live.myitprocess.com/alignment',
    status: 'ready', // ready | building | planned
    alwaysGranted: true,
  },
  {
    id: 'propel',
    product: 'scalepad-cs', // destination ScalePad product
    task: 'migrate',
    name: 'Propel Your MSP',
    tagline: 'Templates, assessments and roadmaps into ScalePad CS',
    description: 'Create assessment and initiative templates from your Propel account, then migrate client assessments and roadmaps into ScalePad CS.',
    fallback: 'PY',
    logo: 'https://www.propelyourmsp.com/wp-content/uploads/2018/12/cropped-Propel-Your-MSP-Icon-square.png',
    origins: ['https://*.propelyourmsp.com/*'],
    match: /\.propelyourmsp\.com\//i,
    startUrl: 'https://app.propelyourmsp.com/',
    status: 'ready',
  },
  {
    id: 'strategyoverview',
    product: 'scalepad-cs', // destination ScalePad product
    task: 'migrate',
    name: 'Strategy Overview',
    tagline: 'Templates, reports and roadmaps into ScalePad CS',
    description: 'Create assessment templates from your strategy templates, then migrate each client’s latest assessments, IT Plan and initiatives into ScalePad CS.',
    fallback: 'SO',
    logo: 'https://www.strategyoverview.com/wp-content/uploads/2026/08/so-symbol-white.svg',
    logoBg: '#0A1C2B',
    origins: ['https://*.strategyoverview.com/*'],
    match: /\.strategyoverview\.com\//i,
    startUrl: 'https://app.us.strategyoverview.com/',
    status: 'ready',
  },
  {
    id: 'lifecycleinsights',
    product: 'scalepad-cs', // destination ScalePad product
    task: 'migrate',
    name: 'Lifecycle Insights',
    tagline: 'Compare with, and migrate into, ScalePad CS',
    description: 'A read-only report, per client, of what exists in Lifecycle Insights and whether it reached ScalePad CS, and a migration that creates it there: business reviews with notes, recommendations, contracts, asset type lifecycle, assessments with their templates, and Report Builder reports as deliverables.',
    fallback: 'LI',
    logo: '../icons/lci-logo.png',
    // Reads LCI through the signed-in app.lifecycleinsights.io tab (lci.js). ScalePad CS is read with
    // the API key in Settings or, without one, through the signed-in lm.scalepad.com tab.
    origins: ['https://app.lifecycleinsights.io/*', 'https://lm.scalepad.com/*'],
    match: /^https:\/\/app\.lifecycleinsights\.io\//i,
    startUrl: 'https://app.lifecycleinsights.io/dashboard',
    status: 'ready',
  },
  {
    id: 'vciotoolbox',
    product: 'scalepad-cs', // destination ScalePad product
    task: 'migrate',
    name: 'vCIO Toolbox',
    tagline: 'vCIO planning and strategy into ScalePad CS',
    description: 'Capture vCIO planning, assessments, and client strategy data from vCIO Toolbox pages.',
    fallback: 'vC',
    logo: 'https://www.n-able.com/wp-content/uploads/2024/10/logo-vCiO-v1.png',
    origins: ['https://*.vciotoolbox.com/*'],
    match: /\.vciotoolbox\.com\//i,
    startUrl: 'https://vciotoolbox.com/',
    status: 'planned',
  },
  {
    id: 'connectwisecpq',
    product: 'quoter', // destination ScalePad product
    task: 'migrate',
    name: 'ConnectWise CPQ',
    tagline: 'Quotes, templates, products and history into Quoter and ScalePad CS',
    description: 'Recreate open quotes and templates as Quoter draft quotes, add your products to the Quoter catalog, and keep past quotes as ScalePad CS initiatives.',
    destination: 'Quoter',
    fallback: 'CW',
    logo: '../icons/connectwise-cpq-logo.png',
    origins: ['https://*.quosalsell.com/*'],
    match: /\.quosalsell\.com\//i,
    // Reads CPQ through the signed-in CPQ tab (cpq-panel.js), replaying CPQ's own calls; nothing is
    // written to CPQ. Writes go through the ScalePad API key in Settings (cpq.js, cpq-lib.js).
    startUrl: 'https://sellapp.quosalsell.com/',
    status: 'building', // ported from the CPQ migrator; not yet run against a live CPQ account
  },
  {
    id: 'vanta',
    product: 'controlmap', // destination ScalePad product
    task: 'migrate',
    name: 'Vanta',
    tagline: 'Compliance program into ControlMap',
    description: 'Move your Vanta controls, evidence and files, policies, risks and vendors into ControlMap.',
    destination: 'ControlMap',
    fallback: 'VA',
    logo: '../icons/vanta-logo.svg',
    // API-to-API: reads Vanta's Manage API with a read-only app the user creates (see vanta.js),
    // so access is to api.vanta.com rather than the Vanta web app. Gov tenants use api.vanta-gov.com.
    origins: ['https://api.vanta.com/*'],
    match: /^https:\/\/app\.vanta\.com\//i,
    startUrl: 'https://app.vanta.com/',
    status: 'building', // built from the API docs; not yet run against a live Vanta account
  },
  {
    id: 'drata',
    product: 'controlmap', // destination ScalePad product
    task: 'migrate',
    name: 'Drata',
    tagline: 'Compliance program into ControlMap',
    description: 'Move your Drata controls (with readiness), policies with their text, evidence and files, risks and vendors into ControlMap.',
    destination: 'ControlMap',
    fallback: 'DR',
    logo: '../icons/drata-logo.png',
    // API-to-API: reads Drata's Public API v2 with a read-only API key (see drata.js). EU and APAC
    // tenants use public-api.eu / public-api.apac.drata.com; files download from signed storage links.
    origins: ['https://public-api.drata.com/*'],
    match: /^https:\/\/app\.drata\.com\//i,
    startUrl: 'https://app.drata.com/',
    status: 'building', // built from the API docs; not yet run against a live Drata account
  },
];

// Which ScalePad product a utility belongs to. Accents are the canonical product accents:
// Lifecycle Manager = Atmosphere, ControlMap = Galaxy, Backup Radar = Radar, Quoter = Cosmos.
// The list is ordered, and that order is the order the groups appear in.
// `icon` is the product's official square icon from the ScalePad Brand Hub logo library (Frontify).
// ScalePad CS has no icon of its own (its logo is the ScalePad mark plus "CS"), so it uses the ScalePad icon;
// `iconPlate` sits that dark mark on a white tile so it lines up with the filled ControlMap and Quoter tiles.
// Backup Radar has no tools here yet; add its icon when it does.
window.SCALEPAD_PRODUCTS = [
  { id: 'scalepad-cs', name: 'ScalePad CS', accent: '#489D7E', icon: '../icons/scalepad-cs-icon.svg', iconPlate: true, tagline: 'Client success & account management' },
  { id: 'controlmap', name: 'ControlMap', accent: '#683568', icon: '../icons/controlmap-icon.svg', tagline: 'Compliance & workstreams' },
  { id: 'quoter', name: 'Quoter', accent: '#B71E74', icon: '../icons/quoter-icon.svg', tagline: 'Quoting' },
  { id: 'backup-radar', name: 'Backup Radar', accent: '#226093', icon: null, tagline: 'Backup monitoring' },
];

// The jobs an operator comes to do. Every source and utility names one; Welcome and the product pages group by them.
window.CATALOG_TASKS = [
  { id: 'migrate', name: 'Migrate from', start: 'Migrate from another platform', startSub: 'Bring data from MyITProcess, Vanta, Drata, Propel, Strategy Overview and other supported sources', icon: 'database' },
  { id: 'tenant', name: 'Move between tenants', start: 'Move between tenants', startSub: 'Copy data between ScalePad CS or ControlMap tenants', icon: 'swap' },
  { id: 'client-tools', name: 'Client tools', start: 'Manage client tools', startSub: 'Open client clean up, template response types, workstream sync, Send to Account Manager or Executive Report Studio', icon: 'wrench' },
];

window.SCALEPAD_UTILITIES = [
  {
    id: 'tenant-migration',
    task: 'tenant',
    shortName: 'Tenant migration', // as listed under its product
    product: 'scalepad-cs',
    name: 'ScalePad CS tenant migration',
    description: 'Copy account setup and client data from one ScalePad CS tenant into another.',
    icon: 'swap',
    status: 'ready',
  },
  {
    id: 'client-cleanup',
    task: 'client-tools',
    product: 'scalepad-cs',
    name: 'Client clean up',
    description: 'Remove client data by record type, or your own templates and tags.',
    icon: 'eraser',
    accent: '#BB4A26', // Red Alert: this one deletes, and should not look like the others
    status: 'ready',
  },
  {
    id: 'template-responses',
    task: 'client-tools',
    product: 'scalepad-cs',
    name: 'Template response types',
    description: 'Add a response type to an assessment template without losing its content or history.',
    icon: 'grid',
    status: 'ready',
  },
  {
    id: 'psa-send-to-am',
    task: 'client-tools',
    product: 'scalepad-cs',
    name: 'Send to Account Manager',
    description: 'Set up a PSA ticket button that turns a ticket into a ScalePad CS task for the client’s account team.',
    icon: 'external',
    status: 'ready',
  },
  {
    id: 'report-studio',
    task: 'client-tools',
    product: 'scalepad-cs',
    name: 'Executive Report Studio',
    description: 'Turn a client’s deliverable into a short, branded Word business review a non-technical reader can follow: agenda, recap, decisions and one-page chapters.',
    icon: 'doc',
    status: 'ready',
  },
  {
    id: 'controlmap-tenant',
    task: 'tenant',
    shortName: 'Tenant migration', // as listed under its product
    product: 'controlmap',
    name: 'ControlMap tenant migration',
    description: 'Copy a client’s controls, policies, procedures, governance and assessment answers into another ControlMap tenant.',
    icon: 'swap',
    status: 'ready',
  },
  {
    id: 'controlmap-sync',
    task: 'client-tools',
    product: 'controlmap',
    name: 'Workstream sync',
    description: 'Turn ControlMap risks and action items into initiatives on the client’s ScalePad CS roadmap.',
    icon: 'grid',
    status: 'ready',
  },
];

window.STATUS_LABELS = {
  ready: 'Ready',
  building: 'In progress',
  planned: 'Coming soon',
};
