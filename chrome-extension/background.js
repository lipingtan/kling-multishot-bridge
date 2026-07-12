/**
 * Kling Multi-Shot Bridge - Background Service Worker
 *
 * Maintains a WebSocket connection to the local Python client.
 * Receives commands and forwards them to the content script on kling.ai.
 */

// ============================================================
// WebSocket connection to Python client
// ============================================================

let ws = null;
let reconnectTimeout = null;
let isConnecting = false;
const WS_URL = 'ws://localhost:8765';

function connectWebSocket() {
  // Prevent overlapping connection attempts
  if (isConnecting) {
    console.log('[Kling Bridge BG] Already connecting, skipping...');
    return;
  }
  // Close any existing connection before creating a new one
  if (ws) {
    try { ws.onclose = null; ws.close(); } catch(e) {}
    ws = null;
  }

  isConnecting = true;
  console.log('[Kling Bridge BG] Connecting to', WS_URL);

  ws = new WebSocket(WS_URL);

  ws.onopen = () => {
    isConnecting = false;
    console.log('[Kling Bridge BG] WebSocket connected');
    // Cancel any pending reconnect
    if (reconnectTimeout) {
      clearTimeout(reconnectTimeout);
      reconnectTimeout = null;
    }
    // Send hello
    ws.send(JSON.stringify({
      type: 'hello',
      source: 'kling-bridge-extension',
      timestamp: Date.now()
    }));
    updateBadge('connected');
  };

  ws.onmessage = async (event) => {
    try {
      const message = JSON.parse(event.data);
      console.log('[Kling Bridge BG] Received:', message.type);

      const response = await handleCommand(message);
      // Use the current ws reference (in case of reconnection)
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({
          type: 'response',
          requestId: message.requestId,
          ...response
        }));
      }
    } catch (e) {
      console.error('[Kling Bridge BG] Error:', e);
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({
          type: 'response',
          requestId: message.requestId,
          success: false,
          error: e.message
        }));
      }
    }
  };

  ws.onclose = () => {
    isConnecting = false;
    console.log('[Kling Bridge BG] WebSocket closed, will reconnect in 3s...');
    updateBadge('disconnected');
    // Use setTimeout (one-shot) instead of setInterval (recurring) to prevent stacking
    if (!reconnectTimeout) {
      reconnectTimeout = setTimeout(() => {
        reconnectTimeout = null;
        connectWebSocket();
      }, 3000);
    }
  };

  ws.onerror = () => {
    isConnecting = false;
    // onclose will fire after onerror, which handles reconnection
  };
}

// ============================================================
// Command handler
// ============================================================

async function handleCommand(message) {
  switch (message.type) {
    case 'ping':
      return { success: true, data: { status: 'ok', time: Date.now() } };

    case 'capture_start': {
      const tab = await getKlingTab();
      if (!tab) {
        return { success: false, error: 'No kling.ai tab found.' };
      }
      try {
        // Must inject into MAIN world to hook the page's real XHR/fetch.
        // ISOLATED world has separate XHR/fetch that won't catch kling.ai's requests.
        await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          world: 'MAIN',
          func: captureHookFn,
        });
        return { success: true, data: { message: 'Capture mode activated (MAIN world).' } };
      } catch (e) {
        return { success: false, error: 'Failed to inject capture: ' + e.message };
      }
    }

    case 'capture_dump': {
      const tab = await getKlingTab();
      if (!tab) {
        return { success: false, error: 'No kling.ai tab found.' };
      }
      try {
        const results = await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          world: 'MAIN',
          func: () => {
            return {
              active: window.__klingCaptureActive || false,
              count: window.__klingCaptures ? window.__klingCaptures.length : 0,
              captures: window.__klingCaptures || [],
            };
          },
        });
        return { success: true, data: results[0].result };
      } catch (e) {
        return { success: false, error: 'Failed to dump captures: ' + e.message };
      }
    }

    case 'api_call': {
      const tab = await getKlingTab();
      if (!tab) {
        return { success: false, error: 'No kling.ai tab found. Please open https://kling.ai and log in.' };
      }

      try {
        const result = await executeAPIInMainWorld(tab.id, message.payload);
        return { success: true, data: result };
      } catch (e) {
        return { success: false, error: 'API call failed: ' + e.message };
      }
    }

    case 'ui_action': {
      const tab = await getKlingTab();
      if (!tab) {
        return { success: false, error: 'No kling.ai tab found. Please open https://kling.ai.' };
      }
      if (!(await ensureContentScript(tab.id))) {
        return { success: false, error: 'Content script could not be loaded. Please refresh the kling.ai tab (F5).' };
      }

      try {
        const response = await chrome.tabs.sendMessage(tab.id, {
          type: 'EXECUTE_UI',
          payload: message.payload
        });
        return response;
      } catch (e) {
        return { success: false, error: 'UI action failed: ' + e.message + '. Try refreshing the kling.ai tab.' };
      }
    }

    case 'get_state': {
      const tab = await getKlingTab();
      if (!tab) return { success: false, error: 'No kling.ai tab found. Please open https://kling.ai.' };
      if (!(await ensureContentScript(tab.id))) {
        return { success: false, error: 'Content script could not be loaded. Please refresh the kling.ai tab (F5).' };
      }

      try {
        const response = await chrome.tabs.sendMessage(tab.id, {
          type: 'EXECUTE_UI',
          payload: { action: 'get_page_state' }
        });
        return response;
      } catch (e) {
        return { success: false, error: e.message + '. Try refreshing the kling.ai tab.' };
      }
    }

    default:
      return { success: false, error: 'Unknown command type: ' + message.type };
  }
}

// ============================================================
// Helpers
// ============================================================

async function getKlingTab() {
  const tabs = await chrome.tabs.query({ url: 'https://kling.ai/*' });
  return tabs.length > 0 ? tabs[0] : null;
}

// ============================================================
// Execute API call directly in page's MAIN world (bypasses CSP)
// ============================================================

/**
 * This function is serialized and injected into kling.ai's MAIN world.
 * It hooks XHR and fetch to capture all /api/ requests.
 * Must be self-contained (no external references).
 */
function captureHookFn() {
  if (window.__klingCaptureActive) {
    console.log('[CAPTURE] Already active, re-initializing...');
    window.__klingCaptures = [];
  }
  window.__klingCaptureActive = true;
  window.__klingCaptures = [];

  console.log('%c[CAPTURE] 🎬 Request capture ACTIVATED (MAIN world)', 'color:#00ff00;font-weight:bold');
  console.log('[CAPTURE] Now use kling.ai normally. All /api/ requests will be recorded.');

  // Hook XMLHttpRequest
  const origXHROpen = XMLHttpRequest.prototype.open;
  const origXHRSetHeader = XMLHttpRequest.prototype.setRequestHeader;
  const origXHRSend = XMLHttpRequest.prototype.send;

  XMLHttpRequest.prototype.open = function (method, url) {
    this.__cap = { method, url, headers: {}, ts: Date.now(), type: 'xhr' };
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
      cap.body = body ? (typeof body === 'string' ? body.substring(0, 2000) : '[non-string]') : null;

      const origOnReady = this.onreadystatechange;
      const self = this;
      this.onreadystatechange = function () {
        if (self.readyState === 4) {
          cap.status = self.status;
          try {
            cap.response = self.responseText.substring(0, 3000);
          } catch (e) {
            cap.response = '[unreadable]';
          }
          window.__klingCaptures.push(cap);
          console.log('%c[CAPTURE] XHR ' + cap.method + ' ' + cap.url + ' → ' + cap.status, 'color:#00ff00');
        }
        if (origOnReady) return origOnReady.apply(self, arguments);
      };
    }
    return origXHRSend.apply(this, arguments);
  };

  // Hook fetch
  const origFetch = window.fetch;
  window.fetch = async function (input, init) {
    const url = typeof input === 'string' ? input : input?.url;
    const method = init?.method || 'GET';

    if (url && url.includes('/api/')) {
      const cap = { method, url, headers: {}, body: null, ts: Date.now(), type: 'fetch' };

      if (init?.headers) {
        if (init.headers instanceof Headers) {
          init.headers.forEach((v, k) => cap.headers[k] = v);
        } else if (Array.isArray(init.headers)) {
          init.headers.forEach(([k, v]) => cap.headers[k] = v);
        } else {
          Object.assign(cap.headers, init.headers);
        }
      }

      if (init?.body) {
        cap.body = typeof init.body === 'string' ? init.body.substring(0, 2000) : '[non-string]';
      }

      const response = await origFetch.apply(this, arguments);

      try {
        const clone = response.clone();
        const text = await clone.text();
        cap.status = response.status;
        cap.response = text.substring(0, 3000);
      } catch (e) {
        cap.response = '[unreadable]';
      }

      window.__klingCaptures.push(cap);
      console.log('%c[CAPTURE] FETCH ' + cap.method + ' ' + cap.url + ' → ' + cap.status, 'color:#00ff00');

      return response;
    }

    return origFetch.apply(this, arguments);
  };

  console.log('%c[CAPTURE] ✅ Hooks installed for XHR and fetch', 'color:#00ff00');
}

async function executeAPIInMainWorld(tabId, payload) {
  const { method, path, body } = payload;

  const results = await chrome.scripting.executeScript({
    target: { tabId },
    world: 'MAIN',
    func: async (method, path, body) => {
      // This function runs inside kling.ai's page context
      // where window.kwpsec and axios interceptors are available
      return new Promise((resolve) => {
        var xhr = new XMLHttpRequest();
        xhr.open(method, path, true);
        xhr.setRequestHeader('Accept', 'application/json, text/plain, */*');
        if (method === 'POST' && body) {
          xhr.setRequestHeader('Content-Type', 'application/json');
        }

        // Get kwpsec signing data (kww header) — only available in MAIN world
        if (window.kwpsec && window.kwpsec.getData) {
          try {
            var kww = window.kwpsec.getData();
            if (kww) xhr.setRequestHeader('kww', kww);
          } catch(e) {
            console.warn('[Kling Bridge] kwpsec.getData() failed:', e);
          }
        }

        try { xhr.setRequestHeader('Accept-Language', 'en-001'); } catch(e) {}
        try { xhr.setRequestHeader('Time-Zone', 'Asia/Shanghai'); } catch(e) {}

        xhr.onload = function() {
          var result;
          try {
            result = JSON.parse(xhr.responseText);
          } catch(e) {
            result = { raw: xhr.responseText.substring(0, 2000) };
          }
          resolve({ status: xhr.status, data: result });
        };

        xhr.onerror = function() {
          resolve({ status: 0, data: { error: 'XHR network error' } });
        };

        xhr.ontimeout = function() {
          resolve({ status: 0, data: { error: 'XHR timeout' } });
        };

        xhr.timeout = 25000;

        if (method === 'POST' && body) {
          xhr.send(JSON.stringify(body));
        } else {
          xhr.send();
        }
      });
    },
    args: [method, path, body || null]
  });

  if (!results || !results[0]) {
    throw new Error('No result returned from page context');
  }

  return results[0].result;
}

// Check if content script is alive on a tab by sending a lightweight PING
async function isContentScriptAlive(tabId) {
  try {
    await chrome.tabs.sendMessage(tabId, { type: 'PING' });
    return true;
  } catch {
    return false;
  }
}

// Try to programmatically inject content script if it's missing
async function ensureContentScript(tabId) {
  if (await isContentScriptAlive(tabId)) return true;
  console.log('[Kling Bridge BG] Content script not found, injecting...');
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ['content.js']
    });
    // Give it a moment to initialize
    await new Promise(r => setTimeout(r, 500));
    return await isContentScriptAlive(tabId);
  } catch (e) {
    console.error('[Kling Bridge BG] Failed to inject content script:', e);
    return false;
  }
}

function updateBadge(status) {
  const badges = {
    connected: { text: 'ON', color: '#00C853' },
    disconnected: { text: 'OFF', color: '#F44336' },
  };
  const badge = badges[status] || badges.disconnected;
  chrome.action.setBadgeText({ text: badge.text });
  chrome.action.setBadgeBackgroundColor({ color: badge.color });
}

// ============================================================
// Lifecycle
// ============================================================

// Handle messages from content script (e.g. waitForResult polling)
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === 'EXECUTE_API') {
    const tab = sender.tab;
    const tabId = tab ? tab.id : null;
    if (!tabId) {
      sendResponse({ success: false, error: 'No tab context' });
      return false;
    }
    executeAPIInMainWorld(tabId, message.payload)
      .then(result => sendResponse({ success: true, data: result }))
      .catch(err => sendResponse({ success: false, error: err.message }));
    return true; // async response
  }
  return false;
});

chrome.runtime.onInstalled.addListener(() => {
  console.log('[Kling Bridge BG] Extension installed');
  connectWebSocket();
});

chrome.runtime.onStartup.addListener(() => {
  console.log('[Kling Bridge BG] Browser started');
  connectWebSocket();
});

// Start WebSocket on load
connectWebSocket();
