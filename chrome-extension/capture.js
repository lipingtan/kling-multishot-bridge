/**
 * Kling Multi-Shot Bridge - Request Capture Mode
 *
 * Injected into page MAIN world to hook all XHR and fetch requests.
 * Stores captures in window.__klingCaptures for retrieval.
 * Also logs to console with [CAPTURE] prefix.
 */
(function () {
  if (window.__klingCaptureActive) {
    console.log('[CAPTURE] Already active, skipping re-injection');
    return;
  }
  window.__klingCaptureActive = true;
  window.__klingCaptures = [];

  console.log('[CAPTURE] 🎬 Request capture mode ACTIVATED');
  console.log('[CAPTURE] Now go ahead and use kling.ai normally.');
  console.log('[CAPTURE] All /api/ requests will be recorded.');

  // ============================================================
  // Hook XMLHttpRequest
  // ============================================================
  const origXHROpen = XMLHttpRequest.prototype.open;
  const origXHRSetHeader = XMLHttpRequest.prototype.setRequestHeader;
  const origXHRSend = XMLHttpRequest.prototype.send;

  XMLHttpRequest.prototype.open = function (method, url) {
    this.__cap = { method, url, headers: {}, ts: Date.now() };
    return origXHROpen.apply(this, arguments);
  };

  XMLHttpRequest.prototype.setRequestHeader = function (name, value) {
    if (this.__cap) {
      this.__cap.headers[name] = value;
    }
    return origXHRSetHeader.apply(this, arguments);
  };

  XMLHttpRequest.prototype.send = function (body) {
    if (this.__cap && this.__cap.url && this.__cap.url.includes('/api/')) {
      const cap = this.__cap;
      cap.body = body ? (typeof body === 'string' ? body.substring(0, 2000) : '[non-string body]') : null;

      // Capture response too
      const origOnReady = this.onreadystatechange;
      this.onreadystatechange = function () {
        if (this.readyState === 4) {
          cap.status = this.status;
          try {
            cap.response = this.responseText.substring(0, 3000);
          } catch (e) {
            cap.response = '[could not read]';
          }
          window.__klingCaptures.push(cap);
          console.log('[CAPTURE] XHR', cap.method, cap.url, '→', cap.status);
        }
        if (origOnReady) return origOnReady.apply(this, arguments);
      };
    }
    return origXHRSend.apply(this, arguments);
  };

  // ============================================================
  // Hook fetch
  // ============================================================
  const origFetch = window.fetch;
  window.fetch = async function (input, init) {
    const url = typeof input === 'string' ? input : input?.url;
    const method = init?.method || 'GET';

    if (url && url.includes('/api/')) {
      const cap = {
        method,
        url,
        headers: {},
        body: null,
        ts: Date.now(),
        type: 'fetch',
      };

      // Extract headers
      if (init?.headers) {
        if (init.headers instanceof Headers) {
          init.headers.forEach((v, k) => (cap.headers[k] = v));
        } else if (Array.isArray(init.headers)) {
          init.headers.forEach(([k, v]) => (cap.headers[k] = v));
        } else {
          Object.assign(cap.headers, init.headers);
        }
      }

      if (init?.body) {
        cap.body = typeof init.body === 'string' ? init.body.substring(0, 2000) : '[non-string body]';
      }

      const response = await origFetch.apply(this, arguments);

      // Clone and capture response
      try {
        const clone = response.clone();
        const text = await clone.text();
        cap.status = response.status;
        cap.response = text.substring(0, 3000);
      } catch (e) {
        cap.response = '[could not read response]';
      }

      window.__klingCaptures.push(cap);
      console.log('[CAPTURE] FETCH', cap.method, cap.url, '→', cap.status);

      return response;
    }

    return origFetch.apply(this, arguments);
  };

  console.log('[CAPTURE] ✅ Hooks installed for XHR and fetch');
})();
