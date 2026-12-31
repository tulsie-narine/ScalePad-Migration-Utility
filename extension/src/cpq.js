/*
 * ConnectWise CPQ → Quoter and ScalePad CS: the writing half (service worker).
 *
 * Reading CPQ, mapping, client matching and the dry-run preview happen in the side panel
 * (cpq-panel.js), which sends the records to write here a few at a time. The loaders are the
 * CPQ migrator's own (cpq-lib.js, ported from cpq-to-scalepad-migrator by tools/port-cpq.mjs):
 *   open quotes → Quoter draft quotes      templates → Quoter drafts named "TEMPLATE: …"
 *   products    → Quoter catalog items     past quotes → ScalePad CS initiatives (internal)
 *
 * Every finished step is written to the ledger (chrome.storage.local `cpqMigrationLedger`), so a
 * stopped or repeated run never creates a record twice and Retry only fills in what is missing.
 * The ledger is part of the utility's backup.
 */

const CPQ_LEDGER_KEY = 'cpqMigrationLedger';
const CPQ_TAB_URLS = ['https://*.quosalsell.com/*'];

let cpqLedgerCache = null;
let cpqLedgerWrites = Promise.resolve();

async function cpqLedgerLoad() {
  if (!cpqLedgerCache) cpqLedgerCache = (await chrome.storage.local.get(CPQ_LEDGER_KEY))[CPQ_LEDGER_KEY] || {};
  return cpqLedgerCache;
}

/** The loaders' Ledger interface over chrome.storage.local. Writes are queued in order. */
const cpqLedger = {
  async get(key) { return (await cpqLedgerLoad())[key]; },
  async put(key, value) {
    const all = await cpqLedgerLoad();
    all[key] = value;
    cpqLedgerWrites = cpqLedgerWrites.then(() => chrome.storage.local.set({ [CPQ_LEDGER_KEY]: all })).catch(() => {});
    return cpqLedgerWrites;
  },
  async all() { return { ...(await cpqLedgerLoad()) }; },
};

/** Re-read the ledger from storage (a backup restore or another window may have changed it). */
async function cpqLedgerRefresh() {
  await cpqLedgerWrites;
  cpqLedgerCache = null;
  return cpqLedgerLoad();
}

// One client per API key, kept for the worker's life, so the rate limit (40 requests per 5 s)
// holds across the panel's chunks.
let cpqClients = null;
async function cpqApi() {
  const { apiKey } = await getConfig();
  if (!apiKey) throw new Error('Add and verify your ScalePad API key in Settings first.');
  if (cpqClients?.apiKey !== apiKey) {
    const L = self.CpqLib;
    cpqClients = { apiKey, quoter: L.createQuoterClient({ apiKey }), lm: L.createLifecycleManagerClient({ apiKey }), items: new Map() };
  }
  return cpqClients;
}

/** The ScalePad clients (they are Quoter's clients too) and the Quoter quote templates. */
async function cpqLookups() {
  const L = self.CpqLib;
  const api = await cpqApi();
  let clients;
  try { clients = await api.lm.listClients(); } catch (err) { return { error: L.friendlyError(err, 'lm') }; }
  clients.sort((a, b) => a.name.localeCompare(b.name));
  let templates = [];
  let quoterError = null;
  try { templates = (await api.quoter.listTemplates()).map((t) => ({ id: t.id, title: t.title || t.name || t.id })); }
  catch (err) { quoterError = L.friendlyError(err, 'quoter'); }
  return { clients, templates, quoterError };
}

async function cpqFindTab() {
  const tabs = await chrome.tabs.query({ url: CPQ_TAB_URLS }).catch(() => []);
  tabs.sort((a, b) => (b.active - a.active) || ((b.lastAccessed || 0) - (a.lastAccessed || 0)));
  return tabs[0] || null;
}

/** A quote PDF, fetched inside the CPQ tab so the partner's CPQ session is used. */
async function cpqGetPdf(quote) {
  const L = self.CpqLib;
  if (quote.pdf?.dataBase64) return L.base64ToPdfBlob(quote.pdf.dataBase64);
  if (!quote.pdf?.url) throw new Error('CPQ gave no PDF for this quote');
  const tab = await cpqFindTab();
  if (!tab) throw new Error('no CPQ tab is open');
  const [{ result } = {}] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: L.fetchPdfInPage, args: [new URL(quote.pdf.url, tab.url).href] });
  if (!result?.ok) throw new Error(result?.error || 'the CPQ tab didn’t respond');
  return L.base64ToPdfBlob(result.base64);
}

const CPQ_SERVICE = { product: 'quoter', openquote: 'quoter', template: 'quoter', quote: 'lm' };

/** A loader result the panel can keep and show: errors become plain words, plans are dropped. */
function cpqPlainResult(type, r) {
  const L = self.CpqLib;
  const { error, warnings, plan, ...rest } = r;
  const out = {
    type,
    sourceId: r.productSourceId ?? r.quoteSourceId,
    outcome: rest.outcome,
    reason: rest.reason,
    notes: rest.notes,
    transient: !!(rest.transient ?? error?.transient),
    targetId: rest.quoterQuoteId ?? rest.initiativeId ?? rest.itemId ?? null,
    pdfAttached: rest.pdfAttached,
  };
  if (error) out.friendly = L.friendlyError(error, CPQ_SERVICE[type]);
  else if (warnings?.length) {
    const detail = warnings.map((w) => w.step + ': ' + (w.error?.message ?? w.error)).join('; ');
    out.friendly = type === 'quote'
      ? { title: 'Initiative created, but some details didn’t save', fix: 'The initiative is in ScalePad CS. Press Retry to fill in the missing details.', detail }
      : { title: 'Draft quote created, but some sections are missing line items', fix: 'The draft is in Quoter. Press Retry to add the missing line items. Nothing already added is duplicated.', detail };
  }
  return out;
}

/**
 * Writes one chunk of records of one kind. The panel sends chunks in order and handles
 * cool-downs between them; the loaders write the ledger as they go.
 */
async function cpqRun({ kind, records, ctx = {} }) {
  const L = self.CpqLib;
  const api = await cpqApi();
  const results = [];
  const onProgress = (r) => results.push(cpqPlainResult(kind, r));
  const common = { ledger: cpqLedger, dryRun: false, onProgress };
  const templateId = (q) => L.templateFor(q, { layoutTemplates: ctx.layoutTemplates || {}, defaultTemplateId: ctx.defaultTemplateId });

  if (kind === 'product') {
    // Quoter's catalog is read once per run, then kept up to date as items are added.
    let existing = api.items.get(ctx.runId);
    if (!existing) {
      try { existing = await api.quoter.listItems(); } catch (err) { return { error: L.friendlyError(err, 'quoter') }; }
      api.items.clear();
      api.items.set(ctx.runId, existing);
    }
    await L.migrateProducts({ products: records }, { ...common, quoter: api.quoter, existingItems: existing });
    for (const r of results) if (r.outcome === 'created' && r.targetId) existing.push({ id: r.targetId, name: records.find((p) => p.sourceId === r.sourceId)?.name, sku: records.find((p) => p.sourceId === r.sourceId)?.partNumber });
  } else if (kind === 'openquote') {
    await L.migrateOpenQuotes(records, { ...common, quoter: api.quoter, matches: ctx.matches || [], clientNames: ctx.clientNames || {}, templateId });
  } else if (kind === 'template') {
    await L.migrateTemplateDrafts(records, { ...common, quoter: api.quoter, clientId: ctx.clientId, clientName: ctx.clientName, contact: ctx.contact, defaultCountry: ctx.defaultCountry || 'US', templateId });
  } else if (kind === 'quote') {
    await L.migrateQuotes({ quotes: records }, { ...common, lm: api.lm, getPdf: cpqGetPdf, matches: ctx.matches || [], internal: ctx.internal !== false });
  } else {
    throw new Error('Unknown CPQ record type: ' + kind);
  }
  return { results };
}

/** Forget ledger entries (one kind, or everything) so those records are created again. */
async function cpqForget(prefixes) {
  const all = await cpqLedgerRefresh();
  let n = 0;
  for (const key of Object.keys(all)) if (!prefixes?.length || prefixes.some((p) => key.startsWith(p))) { delete all[key]; n++; }
  await chrome.storage.local.set({ [CPQ_LEDGER_KEY]: all });
  return n;
}

async function cpqHandle(message) {
  switch (message.type) {
    case 'CPQ_LOOKUPS': return cpqLookups();
    case 'CPQ_LEDGER': return cpqLedgerRefresh();
    case 'CPQ_RUN': return cpqRun(message);
    case 'CPQ_FORGET': return cpqForget(message.prefixes);
    default: return undefined;
  }
}

// Chrome adds "Origin: chrome-extension://…" to the extension's POST and PUT requests, and the
// CPQ migrator found Quoter's gateway refuses those with 403 (the same request without Origin
// works). Remove the header, only on this extension's own requests to Quoter's API, so no other
// tool's ScalePad requests and nothing in the browser's ScalePad tabs change.
const CPQ_ORIGIN_RULE_ID = 9101;
function cpqInstallOriginRule() {
  if (!chrome.declarativeNetRequest?.updateDynamicRules) return;
  chrome.declarativeNetRequest.updateDynamicRules({
    removeRuleIds: [CPQ_ORIGIN_RULE_ID],
    addRules: [{
      id: CPQ_ORIGIN_RULE_ID,
      priority: 1,
      action: { type: 'modifyHeaders', requestHeaders: [{ header: 'origin', operation: 'remove' }] },
      condition: { urlFilter: '|https://api.scalepad.com/quoter/', initiatorDomains: [chrome.runtime.id], resourceTypes: ['xmlhttprequest'] },
    }],
  }).catch((err) => console.info('CPQ: could not set the Origin rule:', err));
}
cpqInstallOriginRule();
chrome.runtime.onInstalled.addListener(cpqInstallOriginRule);
