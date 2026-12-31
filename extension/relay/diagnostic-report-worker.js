/**
 * ScalePad Migration Utility diagnostics relay.
 *
 * Production variables:
 *   MAILGUN_API_KEY  Secret; use a Mailgun sending key when possible.
 *   MAILGUN_BASE_URL Variable; e.g. https://api.mailgun.net
 *   MAILGUN_DOMAIN   Variable; the verified Mailgun sending domain.
 *   MAILGUN_FROM     Variable; the From header.
 *   SUPPORT_TO       Variable; the support recipient.
 *
 * Endpoint:
 *   POST /api/v1/diagnostic-reports
 */

const MAX_REPORT_BYTES = 900000;
const MAX_ARRAY = 3000;
const MAX_STRING_LENGTH = 12000;
const SECRET_KEY = /api[_-]?key|access[_-]?token|authorization|cookie|password|secret|credential|private[_-]?key|client[_-]?secret/i;
const IDENTIFIER_KEY = /email|user.?name|client.?name|record.?name|tenant.?id|client.?id|record.?id/i;
const SECRET_TEXT = /(Bearer|Basic)[ ]+[A-Za-z0-9._~+_=:\/-]+/gi;
const INLINE_SECRET = /((?:api[_-]?key|access[_-]?token|password|secret|authorization)[ ]*[:=][ ]*["']?)[^, ]+/gi;
const URL_TEXT = /https?:\/\/([^\s/?#]+)[^\s]*/gi;
const EMAIL_TEXT = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;

function corsHeaders(request) {
  const origin = request.headers.get('Origin') || '';
  const allowed = origin.indexOf('chrome-extension://') === 0;
  return {
    'Access-Control-Allow-Origin': allowed ? origin : 'null',
    'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin',
  };
}

function json(request, body, status) {
  return new Response(JSON.stringify(body), {
    status: status || 200,
    headers: Object.assign({ 'Content-Type': 'application/json; charset=utf-8' }, corsHeaders(request)),
  });
}

function cleanText(value, includeNames = true) {
  const text = String(value == null ? '' : value)
    .replace(SECRET_TEXT, '[REDACTED]')
    .replace(INLINE_SECRET, '[REDACTED]')
    .replace(URL_TEXT, '[URL REDACTED]')
    .slice(0, MAX_STRING_LENGTH);
  return includeNames ? text : text.replace(EMAIL_TEXT, '[EMAIL REDACTED]');
}

function sanitize(value, key, includeNames) {
  if (SECRET_KEY.test(String(key || ''))) return '[REDACTED]';
  if (typeof value === 'string') {
    if (!includeNames && IDENTIFIER_KEY.test(String(key || ''))) return '[REDACTED]';
    return cleanText(value, includeNames);
  }
  if (Array.isArray(value)) return value.slice(-MAX_ARRAY).map((item) => sanitize(item, '', includeNames));
  if (value && typeof value === 'object') {
    const output = {};
    for (const [childKey, childValue] of Object.entries(value).slice(0, 160)) output[childKey] = sanitize(childValue, childKey, includeNames);
    return output;
  }
  return value;
}

function makeReportId() {
  return 'SMU-' + new Date().toISOString().replace(/[^0-9]/g, '').slice(0, 14) + '-' + crypto.randomUUID().replace(/-/g, '').slice(0, 8).toUpperCase();
}

function hasConfig(env) {
  return !!(env.MAILGUN_API_KEY && env.MAILGUN_DOMAIN && env.MAILGUN_FROM && env.SUPPORT_TO);
}

async function sendMailgun(env, id, createdAt, report) {
  let base = String(env.MAILGUN_BASE_URL || 'https://api.mailgun.net');
  while (base.endsWith('/')) base = base.slice(0, -1);
  const domain = encodeURIComponent(String(env.MAILGUN_DOMAIN));
  const workflow = cleanText(report.workflow && (report.workflow.name || report.workflow.id) || report.workflowName || 'Unknown workflow');
  const status = cleanText(report.finalRunStatus || report.status || 'unknown');
  const subject = '[ScalePad Migration Utility] Report ' + id + ' - ' + workflow;
  const text = [
    'A diagnostics report was submitted from the ScalePad Migration Utility.',
    '',
    'Report ID: ' + id,
    'Created: ' + createdAt,
    'Workflow: ' + workflow,
    'Status: ' + status,
    'Reported by: ' + (report.reporter || '(not given)'),
    'Comment:',
    String(report.userComment || '(none)'),
    '',
    'The sanitized diagnostic report is attached as JSON.',
  ].join(String.fromCharCode(10));
  const attachment = JSON.stringify({ reportId: id, createdAt: createdAt, report: report }, null, 2);
  const form = new FormData();
  form.append('from', String(env.MAILGUN_FROM));
  form.append('to', String(env.SUPPORT_TO));
  form.append('subject', subject);
  form.append('text', text);
  // Replies go straight to the reporter when they gave an email address.
  const replyTo = String(report.reporter || '').match(EMAIL_TEXT);
  if (replyTo) form.append('h:Reply-To', replyTo[0]);
  form.append('attachment', new Blob([attachment], { type: 'application/json' }), 'diagnostic-' + id + '.json');
  const result = await fetch(base + '/v3/' + domain + '/messages', {
    method: 'POST',
    headers: { Authorization: 'Basic ' + btoa('api:' + String(env.MAILGUN_API_KEY)) },
    body: form,
  });
  if (!result.ok) {
    console.error('Mailgun rejected diagnostic report', id, result.status);
    throw new Error('Mail provider rejected the report.');
  }
}

async function handleReport(request, env) {
  const raw = await request.text();
  if (raw.length > MAX_REPORT_BYTES) return json(request, { ok: false, error: 'Report is too large.' }, 413);
  let incoming;
  try { incoming = JSON.parse(raw); } catch (_error) { return json(request, { ok: false, error: 'Request body must be valid JSON.' }, 400); }
  if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) return json(request, { ok: false, error: 'Report must be a JSON object.' }, 400);
  if (!String(incoming.userComment || '').trim()) return json(request, { ok: false, error: 'A user comment is required.' }, 400);
  if (!hasConfig(env)) return json(request, { ok: false, error: 'Support relay is not configured.' }, 503);
  const id = makeReportId();
  const createdAt = new Date().toISOString();
  const report = sanitize(incoming, 'report', incoming.includeIdentifiableRecordNames === true);
  // The reporter typed their own name or email so support can reply: kept as given (older versions send none).
  report.reporter = cleanText(incoming.reporter || '', true).replace(/[\r\n]+/g, ' ').trim().slice(0, 200);
  try {
    await sendMailgun(env, id, createdAt, report);
    return json(request, { ok: true, reportId: id, createdAt: createdAt }, 202);
  } catch (error) {
    console.error('Diagnostic report delivery failed', id, error && error.message || error);
    return json(request, { ok: false, error: 'The report could not be delivered. Download the diagnostic file and send it manually.' }, 502);
  }
}

// The latest published version of an extension in the Chrome Web Store, read from the same update
// service Chrome itself asks. The store sends no CORS headers, so the extension asks here instead of
// needing a new host permission. Answers are cached for 10 minutes.
async function handleLatestVersion(request, url) {
  const id = String(url.searchParams.get('id') || '');
  if (!/^[a-p]{32}$/.test(id)) return json(request, { ok: false, error: 'A valid extension id is required.' }, 400);
  const prod = /^[0-9]{2,3}(\.[0-9]+){0,3}$/.test(url.searchParams.get('prodversion') || '') ? url.searchParams.get('prodversion') : '140.0';
  const x = encodeURIComponent('id=' + id + '&v=0.0.0&installsource=ondemand&uc');
  const target = 'https://clients2.google.com/service/update2/crx?response=updatecheck&acceptformat=crx3&prodversion=' + prod + '&x=' + x;
  let xml = '';
  try {
    const res = await fetch(target, { cf: { cacheTtl: 600, cacheEverything: true } });
    if (!res.ok) return json(request, { ok: false, error: 'The Chrome Web Store answered ' + res.status + '.' }, 502);
    xml = await res.text();
  } catch (_error) {
    return json(request, { ok: false, error: 'The Chrome Web Store could not be reached.' }, 502);
  }
  const check = xml.match(/<updatecheck\b[^>]*>/);
  const version = check && check[0].match(/\bversion="([0-9.]+)"/);
  const status = check && check[0].match(/\bstatus="([a-z]+)"/i);
  if (!version) return json(request, { ok: true, id: id, version: null, status: status ? status[1] : 'unknown' });
  return json(request, { ok: true, id: id, version: version[1], status: 'ok' });
}

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders(request) });
    const url = new URL(request.url);
    if (request.method === 'GET' && url.pathname === '/health') return json(request, { ok: true, configured: hasConfig(env), service: 'scalepad-migration-support' });
    if (request.method === 'POST' && url.pathname === '/api/v1/diagnostic-reports') return handleReport(request, env);
    if (request.method === 'GET' && url.pathname === '/api/v1/latest-version') return handleLatestVersion(request, url);
    return json(request, { ok: true, service: 'scalepad-migration-support', endpoint: '/api/v1/diagnostic-reports' });
  },
};
