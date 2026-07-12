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

    case 'api_call': {
      const tab = await getKlingTab();
      if (!tab) {
        return { success: false, error: 'No kling.ai tab found. Please open https://kling.ai and log in.' };
      }
      if (!(await ensureContentScript(tab.id))) {
        return { success: false, error: 'Content script could not be loaded. Please refresh the kling.ai tab (F5).' };
      }

      try {
        const response = await chrome.tabs.sendMessage(tab.id, {
          type: 'EXECUTE_API',
          payload: message.payload
        });
        return response;
      } catch (e) {
        return { success: false, error: 'Content script error: ' + e.message + '. Try refreshing the kling.ai tab.' };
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
