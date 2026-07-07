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
let reconnectInterval = null;
const WS_URL = 'ws://localhost:8765';

function connectWebSocket() {
  console.log('[Kling Bridge BG] Connecting to', WS_URL);

  ws = new WebSocket(WS_URL);

  ws.onopen = () => {
    console.log('[Kling Bridge BG] WebSocket connected');
    if (reconnectInterval) {
      clearInterval(reconnectInterval);
      reconnectInterval = null;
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
      ws.send(JSON.stringify({
        type: 'response',
        requestId: message.requestId,
        ...response
      }));
    } catch (e) {
      console.error('[Kling Bridge BG] Error:', e);
      ws.send(JSON.stringify({
        type: 'response',
        requestId: message.requestId,
        success: false,
        error: e.message
      }));
    }
  };

  ws.onclose = () => {
    console.log('[Kling Bridge BG] WebSocket closed, reconnecting...');
    updateBadge('disconnected');
    if (!reconnectInterval) {
      reconnectInterval = setInterval(connectWebSocket, 3000);
    }
  };

  ws.onerror = (err) => {
    console.error('[Kling Bridge BG] WebSocket error');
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
      // Forward API call to content script
      const tab = await getKlingTab();
      if (!tab) {
        return { success: false, error: 'No kling.ai tab found. Please open https://kling.ai and log in.' };
      }

      try {
        const response = await chrome.tabs.sendMessage(tab.id, {
          type: 'EXECUTE_API',
          payload: message.payload
        });
        return response;
      } catch (e) {
        return { success: false, error: 'Content script not responding: ' + e.message };
      }
    }

    case 'ui_action': {
      const tab = await getKlingTab();
      if (!tab) {
        return { success: false, error: 'No kling.ai tab found' };
      }

      try {
        const response = await chrome.tabs.sendMessage(tab.id, {
          type: 'EXECUTE_UI',
          payload: message.payload
        });
        return response;
      } catch (e) {
        return { success: false, error: 'UI action failed: ' + e.message };
      }
    }

    case 'get_state': {
      const tab = await getKlingTab();
      if (!tab) return { success: false, error: 'No kling.ai tab found' };

      try {
        const response = await chrome.tabs.sendMessage(tab.id, {
          type: 'EXECUTE_UI',
          payload: { action: 'get_page_state' }
        });
        return response;
      } catch (e) {
        return { success: false, error: e.message };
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
