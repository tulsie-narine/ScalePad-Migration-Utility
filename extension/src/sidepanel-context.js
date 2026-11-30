(() => {
  const clean = (value) => String(value || '').replace(/\s+/g, ' ').trim();
  let lastUrl = window.location.href;
  let timer = null;

  // The panel shows the page title and host, and nothing else, so nothing else is read.
  // This deliberately does not touch the page body, its headings or the user's selection.
  function readPageContext(reason = 'page-ready') {
    return {
      reason,
      url: window.location.href,
      title: clean(document.title) || window.location.hostname,
      host: window.location.hostname,
      capturedAt: new Date().toISOString(),
    };
  }

  function publish(reason) {
    const context = readPageContext(reason);
    lastUrl = context.url;
    chrome.runtime.sendMessage({ type: 'SIDE_PANEL_PAGE_CONTEXT', context }).catch(() => {});
  }

  function publishSoon(reason) {
    clearTimeout(timer);
    timer = setTimeout(() => publish(reason), 120);
  }

  function patchHistoryMethod(name) {
    const original = history[name];
    if (typeof original !== 'function') return;
    history[name] = function patchedHistoryMethod(...args) {
      const result = original.apply(this, args);
      if (window.location.href !== lastUrl) publishSoon(`history-${name}`);
      return result;
    };
  }

  patchHistoryMethod('pushState');
  patchHistoryMethod('replaceState');
  window.addEventListener('popstate', () => publishSoon('popstate'));
  window.addEventListener('hashchange', () => publishSoon('hashchange'));
  window.addEventListener('load', () => publishSoon('load'));

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message?.type !== 'SIDE_PANEL_GET_CONTEXT') return undefined;
    sendResponse({ ok: true, context: readPageContext('panel-request') });
    return true;
  });

  publish('page-ready');
})();
