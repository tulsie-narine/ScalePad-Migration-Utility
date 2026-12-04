/**
 * ScalePad CS web app session hook (MAIN world, document_start, lm.scalepad.com).
 *
 * The ScalePad CS web app signs in with Auth0 and keeps its access token in memory only. This
 * remembers the bearer token the app itself sends to its own API (app.scalepad.com/api), in page
 * memory only, so the Lifecycle Insights comparison report (also running in this page) can make
 * the same read-only calls. Nothing is stored, logged or sent anywhere else.
 */
(function () {
  if (window.__spcsLmHook) return;
  window.__spcsLmHook = true;
  const remember = (url, value) => {
    if (typeof value === 'string' && /^Bearer\s/.test(value) && /^https:\/\/app\.scalepad\.com\/api\//.test(String(url || ''))) {
      window.__spcsLmAuth = { value, at: Date.now() };
    }
  };

  const open = XMLHttpRequest.prototype.open;
  const setHeader = XMLHttpRequest.prototype.setRequestHeader;
  XMLHttpRequest.prototype.open = function (method, url) {
    this.__spcsUrl = url;
    return open.apply(this, arguments);
  };
  XMLHttpRequest.prototype.setRequestHeader = function (name, value) {
    if (/^authorization$/i.test(name)) remember(this.__spcsUrl, value);
    return setHeader.apply(this, arguments);
  };

  const fetchOriginal = window.fetch;
  window.fetch = function (input, init) {
    try {
      const url = typeof input === 'string' ? input : input && (input.url || String(input));
      const headers = (init && init.headers) || (input && input.headers);
      const value = headers && (typeof headers.get === 'function' ? headers.get('Authorization') : headers.Authorization || headers.authorization);
      remember(url, value);
    } catch (_e) { /* never interfere with the app's own requests */ }
    return fetchOriginal.apply(this, arguments);
  };
})();
