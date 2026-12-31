/* Shared diagnostics session, redaction, local backup, and download helpers. */
(function () {
  const root = globalThis;
  const MAX_EVENTS = 240;
  const MAX_ARRAY = 3000;
  const MAX_PENDING_BYTES = 900000;
  const SESSION_KEY = 'diagnosticSession';
  const PENDING_KEY = 'pendingDiagnosticReport';
  const SECRET_KEY = /(api[_-]?key|access[_-]?token|authorization|cookie|password|secret|credential|private[_-]?key|client[_-]?secret)/i;
  const SECRET_TEXT = /(Bearer|Basic)[ ]+[A-Za-z0-9._~+_=:\/-]+/gi;
  const INLINE_SECRET = /((?:api[_-]?key|access[_-]?token|password|secret|authorization)[ ]*[:=][ ]*["']?)[^, ]+/gi;
  const URL_TEXT = /https?:\/\/([^\s/?#]+)[^\s]*/gi;
  const EMAIL_TEXT = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi;

  let current = null;

  function store() {
    return chrome.storage?.session || chrome.storage?.local;
  }

  function timestamp() {
    return new Date().toISOString();
  }

  function redactText(value, includeNames = true) {
    const text = String(value == null ? '' : value)
      .replace(SECRET_TEXT, '[REDACTED]')
      .replace(INLINE_SECRET, '$1[REDACTED]')
      .replace(URL_TEXT, 'https://$1/[REDACTED]');
    return includeNames ? text : text.replace(EMAIL_TEXT, '[EMAIL REDACTED]');
  }

  function sanitize(value, key, includeNames) {
    if (SECRET_KEY.test(String(key || ''))) return '[REDACTED]';
    // The reporter typed their own name or email so support can reply: never redacted.
    if (key === 'reporter') return String(value == null ? '' : value).trim().slice(0, 200);
    if (typeof value === 'string') {
      if (!includeNames && /(^|[._])(email|userEmail|userName|clientName|recordName|tenantId|clientId|recordId|customerName)$/i.test(String(key || ''))) return '[REDACTED]';
      return redactText(value, includeNames).slice(0, 12000);
    }
    if (Array.isArray(value)) return value.slice(-MAX_ARRAY).map((item) => sanitize(item, '', includeNames));
    if (value && typeof value === 'object') {
      const output = {};
      for (const [childKey, childValue] of Object.entries(value).slice(0, 180)) output[childKey] = sanitize(childValue, childKey, includeNames);
      return output;
    }
    return value;
  }

  function saveSession() {
    if (!current) return Promise.resolve();
    try { return store().set({ [SESSION_KEY]: current }).catch(() => {}); } catch (_error) { return Promise.resolve(); }
  }

  async function restore() {
    try {
      const saved = await store().get(SESSION_KEY);
      current = saved[SESSION_KEY] || null;
    } catch (_error) { current = null; }
    return snapshot();
  }

  function ensure(context) {
    if (!current) start(context);
    return current;
  }

  function start(context = {}) {
    current = {
      sessionId: 'diag-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8),
      startedAt: timestamp(),
      endedAt: null,
      status: 'running',
      workflowId: context.workflowId || 'workspace',
      workflowName: context.workflowName || 'ScalePad Migration Utility',
      runTrigger: context.runTrigger || 'user',
      counters: { total: 0, completed: 0, failed: 0, skipped: 0, retries: 0 },
      events: [],
    };
    Object.assign(current, sanitize(context, 'context', true));
    saveSession();
    return current.sessionId;
  }

  function record(event = {}) {
    const session = ensure(event);
    const item = sanitize({
      timestamp: timestamp(),
      eventType: event.eventType || event.type || 'workspace_event',
      workflowId: event.workflowId || session.workflowId,
      stepName: event.stepName || event.label || '',
      severity: event.severity || 'info',
      message: event.message || event.detail || '',
      code: event.code || null,
      durationMs: event.durationMs ?? null,
      itemType: event.itemType || null,
      itemCount: event.itemCount ?? null,
      metadata: event.metadata || {},
    }, 'event', true);
    session.events.push(item);
    if (session.events.length > MAX_EVENTS) session.events.splice(0, session.events.length - MAX_EVENTS);
    if (typeof event.itemCount === 'number') session.counters.total = Math.max(session.counters.total, event.itemCount);
    if (event.eventType === 'record_completed') session.counters.completed++;
    if (event.eventType === 'record_failed') session.counters.failed++;
    if (event.eventType === 'record_skipped') session.counters.skipped++;
    if (event.eventType === 'retry_started') session.counters.retries++;
    saveSession();
    return item;
  }

  function finish(status = 'completed', summary = {}) {
    if (!current) return;
    const eventType = status === 'failed' ? 'workflow_failed' : status === 'partial' ? 'workflow_partial' : status === 'cancelled' ? 'user_cancelled' : 'workflow_completed';
    record({ eventType, stepName: current.workflowName, severity: status === 'completed' ? 'info' : 'warning', message: summary.message || 'Workflow ' + status + '.', metadata: summary });
    current.status = status;
    current.endedAt = timestamp();
    Object.assign(current.counters, summary.counters || {});
    saveSession();
  }

  function snapshot() {
    return current ? sanitize(current, 'session', true) : null;
  }

  function buildReport({ context = {}, reporter = '', userComment = '', whatTryingToDo = '', includeDiagnostics = true, includeIdentifiableRecordNames = false } = {}) {
    const session = snapshot();
    const manifest = chrome.runtime.getManifest();
    const report = {
      reportId: 'local-' + Date.now().toString(36),
      createdAt: timestamp(),
      reporter: String(reporter),
      userComment: String(userComment),
      whatTryingToDo: String(whatTryingToDo),
      includeIdentifiableRecordNames: !!includeIdentifiableRecordNames,
      workflow: context.workflow || { id: session?.workflowId || 'workspace', name: session?.workflowName || 'ScalePad Migration Utility' },
      sourceProduct: context.sourceProduct || null,
      destinationProduct: context.destinationProduct || null,
      sourceTenantIdentifier: context.sourceTenantIdentifier || null,
      destinationTenantIdentifier: context.destinationTenantIdentifier || null,
      extensionVersion: manifest.version,
      manifestVersion: manifest.version,
      browser: { userAgent: navigator.userAgent, platform: navigator.platform || null, language: navigator.language || null },
      locale: navigator.language || null,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || null,
      sidePanelWidth: document.documentElement?.clientWidth || null,
      activeTabHostname: context.activeTabHostname || null,
      sourcePageDetected: context.sourcePageDetected || null,
      sourcePageAccessStatus: context.sourcePageAccessStatus || null,
      currentPermissionState: context.currentPermissionState || null,
      permissionOutcomes: context.permissionOutcomes || [],
      permissionSnapshot: context.permissionSnapshot || null,
      sourceAccess: context.sourceAccess || [],
      runTrigger: context.runTrigger || session?.runTrigger || 'user',
      runStart: context.runStart || session?.startedAt || null,
      runEnd: context.runEnd || session?.endedAt || null,
      finalRunStatus: context.finalRunStatus || session?.status || 'unknown',
      runProgress: context.runProgress || null,
      totalRecords: context.totalRecords ?? session?.counters?.total ?? 0,
      completedRecords: context.completedRecords ?? session?.counters?.completed ?? 0,
      failedRecords: context.failedRecords ?? session?.counters?.failed ?? 0,
      skippedRecords: context.skippedRecords ?? session?.counters?.skipped ?? 0,
      retryCount: context.retryCount ?? session?.counters?.retries ?? 0,
      migrationNotes: context.migrationNotes || [],
      issueSummary: context.issueSummary || null,
      activityLog: context.activityLog || [],
      workspaceNotes: context.workspaceNotes || [],
      scalePadConnection: context.scalePadConnection || null,
      diagnosticEvents: includeDiagnostics ? (session?.events || []) : [],
      sanitizedErrorDetails: context.sanitizedErrorDetails || [],
      featureFlags: context.featureFlags || {},
    };
    return sanitize(report, 'report', !!includeIdentifiableRecordNames);
  }

  async function savePending(report) {
    const clean = sanitize(report, 'report', !!report?.includeIdentifiableRecordNames);
    const size = new TextEncoder().encode(JSON.stringify(clean)).length;
    if (size > MAX_PENDING_BYTES) throw new Error('The diagnostic report is too large to save locally.');
    await store().set({ [PENDING_KEY]: clean });
    return clean;
  }

  async function pending() {
    try { return (await store().get(PENDING_KEY))[PENDING_KEY] || null; } catch (_error) { return null; }
  }

  async function clearPending() {
    try { await store().remove(PENDING_KEY); } catch (_error) { /* best effort */ }
  }

  function download(report) {
    const blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'scalepad-diagnostic-' + String(report.reportId || Date.now()) + '.json';
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return blob.size;
  }

  function formatBytes(bytes) {
    if (bytes < 1024) return bytes + ' B';
    if (bytes < 1024 * 1024) return Math.ceil(bytes / 1024) + ' KB';
    return (bytes / (1024 * 1024)).toFixed(1) + ' MB';
  }

  root.ScalePadDiagnostics = { start, record, finish, restore, snapshot, buildReport, savePending, pending, clearPending, download, formatBytes };
})();
