/**
 * Kling Multi-Shot Bridge - Content Script
 *
 * This script runs inside the kling.ai page context.
 * It has two roles:
 * 1. Communicate with the background worker (WebSocket commands from Python)
 * 2. Execute API calls inside the page context (where Kling's axios signing works)
 *
 * Key insight: We inject a <script> tag into the page's MAIN world to access
 * Kling's own XMLHttpRequest/fetch (which automatically get sig4 signing via
 * Kling's axios interceptors). Content scripts run in an isolated world and
 * cannot directly access the page's JS context.
 */

// ============================================================
// Message bus: background ↔ content script
// ============================================================

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === 'EXECUTE_API') {
    executePageAPI(message.payload)
      .then(result => sendResponse({ success: true, data: result }))
      .catch(err => sendResponse({ success: false, error: err.message }));
    return true; // async response
  }

  if (message.type === 'PING') {
    sendResponse({ success: true, data: { url: location.href, title: document.title } });
    return false;
  }

  if (message.type === 'EXECUTE_UI') {
    executeUIAction(message.payload)
      .then(result => sendResponse({ success: true, data: result }))
      .catch(err => sendResponse({ success: false, error: err.message }));
    return true;
  }
});

// ============================================================
// API Execution: inject into page's MAIN world
// ============================================================

/**
 * Execute an API call inside the page context.
 * We inject a <script> that creates an XHR request.
 * Kling's axios interceptors will automatically sign it.
 *
 * @param {Object} payload - { method, path, body }
 * @returns {Promise<Object>} - { status, data }
 */
async function executePageAPI(payload) {
  return new Promise((resolve, reject) => {
    // Create a unique callback ID
    const callbackId = 'kling_bridge_' + Date.now() + '_' + Math.random().toString(36).substr(2, 9);

    // Set up listener for the response
    const handler = (event) => {
      if (event.detail && event.detail.callbackId === callbackId) {
        window.removeEventListener('kling-bridge-response', handler);
        if (event.detail.error) {
          reject(new Error(event.detail.error));
        } else {
          resolve(event.detail.result);
        }
      }
    };
    window.addEventListener('kling-bridge-response', handler);

    // Inject the API call code into the page
    const code = `
      (function() {
        var callbackId = ${JSON.stringify(callbackId)};
        var method = ${JSON.stringify(payload.method)};
        var path = ${JSON.stringify(payload.path)};
        var body = ${JSON.stringify(payload.body || null)};

        var xhr = new XMLHttpRequest();
        xhr.open(method, path);

        // Set headers that Kling's interceptor expects
        xhr.setRequestHeader('Accept', 'application/json, text/plain, */*');
        if (method === 'POST' && body) {
          xhr.setRequestHeader('Content-Type', 'application/json');
        }

        // Get kwpsec signing data (kww header)
        if (window.kwpsec && window.kwpsec.getData) {
          try {
            xhr.setRequestHeader('kww', window.kwpsec.getData());
          } catch(e) {}
        }

        // Set additional headers to match Kling's pattern
        xhr.setRequestHeader('Accept-Language', 'en-001');
        try { xhr.setRequestHeader('Time-Zone', 'Asia/Shanghai'); } catch(e) {}

        xhr.onload = function() {
          var result;
          try {
            result = JSON.parse(xhr.responseText);
          } catch(e) {
            result = { raw: xhr.responseText.substring(0, 2000) };
          }
          window.dispatchEvent(new CustomEvent('kling-bridge-response', {
            detail: { callbackId: callbackId, result: { status: xhr.status, data: result } }
          }));
        };

        xhr.onerror = function() {
          window.dispatchEvent(new CustomEvent('kling-bridge-response', {
            detail: { callbackId: callbackId, error: 'XHR network error' }
          }));
        };

        if (method === 'POST' && body) {
          xhr.send(JSON.stringify(body));
        } else {
          xhr.send();
        }
      })();
    `;

    injectScript(code);

    // Timeout after 30 seconds
    setTimeout(() => {
      window.removeEventListener('kling-bridge-response', handler);
      reject(new Error('API call timed out (30s)'));
    }, 30000);
  });
}

/**
 * Inject code into the page's MAIN world (page context, not isolated content script world).
 * This is critical: only in the page context can we access Kling's window.kwpsec
 * and have XHR requests automatically signed by Kling's interceptors.
 */
function injectScript(code) {
  const script = document.createElement('script');
  script.textContent = code;
  (document.head || document.documentElement).appendChild(script);
  script.remove();
}

// ============================================================
// UI Actions: simulate user interactions
// ============================================================

/**
 * Execute a UI action on the Kling page.
 * Used for element binding and other interactions that can't be done via API alone.
 *
 * Supported actions:
 * - click_multishot: Click Multi-Shot or Custom Multi-Shot button
 * - input_prompt: Type text into the prompt editor
 * - click_generate: Click the Generate button
 * - upload_element: Upload an element reference image (via URL)
 * - get_page_state: Get current page state (model, settings, prompt)
 *
 * @param {Object} action - { action: string, ...params }
 */
async function executeUIAction(action) {
  switch (action.action) {
    case 'diagnose':
      return diagnosePage();

    case 'click_multishot':
      return clickMultiShot(action.custom || false);

    case 'input_prompt':
      return inputPrompt(action.text);

    case 'click_generate':
      return clickGenerate();

    case 'get_page_state':
      return getPageState();

    case 'wait_for_result':
      return waitForResult(action.taskId, action.maxWait || 600);

    case 'set_settings':
      return setSettings(action.settings || {});

    default:
      throw new Error('Unknown UI action: ' + action.action);
  }
}

async function clickMultiShot(custom) {
  const btnText = custom ? 'Custom Multi-Shot' : 'Multi-Shot';
  const btn = document.querySelector(
    custom
      ? '.storyboard-btn-group .feature-btn:not(.storyboard-btn)'
      : '.storyboard-btn-group .feature-btn.storyboard-btn'
  );
  if (!btn) throw new Error(btnText + ' button not found');
  btn.click();
  await sleep(2000);
  return { clicked: btnText };
}

async function inputPrompt(text) {
  const editor = document.querySelector('.tiptap.ProseMirror');
  if (!editor) throw new Error('Prompt editor not found');
  editor.focus();
  // Select all + delete
  document.execCommand('selectAll', false, null);
  document.execCommand('delete', false, null);
  // Type new text
  document.execCommand('insertText', false, text);
  await sleep(500);
  return { typed: text.substring(0, 50) };
}

async function clickGenerate() {
  const btn = document.querySelector('button.generic-button.critical');
  if (!btn) throw new Error('Generate button not found');

  // Set up response capture
  const result = await new Promise((resolve) => {
    const origSend = XMLHttpRequest.prototype.send;
    const origOpen = XMLHttpRequest.prototype.open;

    let capturedTask = null;

    XMLHttpRequest.prototype.open = function(method, url) {
      this.__bridgeUrl = url;
      this.__bridgeMethod = method;
      return origOpen.apply(this, arguments);
    };

    XMLHttpRequest.prototype.send = function(body) {
      if (this.__bridgeUrl && this.__bridgeUrl.indexOf('/api/task/submit') !== -1) {
        var self = this;
        var origOnReady = this.onreadystatechange;
        this.onreadystatechange = function() {
          if (self.readyState === 4) {
            try {
              var data = JSON.parse(self.responseText);
              if (data.data && data.data.task && data.data.task.id) {
                capturedTask = data.data.task.id;
              }
            } catch(e) {}
          }
          if (origOnReady) return origOnReady.apply(self, arguments);
        };
      }
      return origSend.call(this, body);
    };

    btn.click();

    // Wait for task ID
    const checkInterval = setInterval(() => {
      if (capturedTask) {
        clearInterval(checkInterval);
        clearTimeout(timeout);
        XMLHttpRequest.prototype.open = origOpen;
        XMLHttpRequest.prototype.send = origSend;
        resolve({ taskId: capturedTask });
      }
    }, 200);

    const timeout = setTimeout(() => {
      clearInterval(checkInterval);
      XMLHttpRequest.prototype.open = origOpen;
      XMLHttpRequest.prototype.send = origSend;
      resolve({ taskId: null, error: 'No task ID captured (30s timeout)' });
    }, 30000);
  });

  return result;
}

async function getPageState() {
  const modelSelect = document.querySelector('.ai-web-select-model-version');
  const promptEditor = document.querySelector('.tiptap.ProseMirror');
  const settingSelect = document.querySelector('.setting-select');
  const genBtn = document.querySelector('button.generic-button.critical');

  // Check for sign-in button (use text search, not invalid :has-text selector)
  let needsSignIn = false;
  const allButtons = document.querySelectorAll('button');
  for (const btn of allButtons) {
    if (btn.textContent.trim() === 'Sign In') {
      needsSignIn = true;
      break;
    }
  }

  return {
    url: location.href,
    title: document.title,
    model: modelSelect ? modelSelect.textContent.trim().substring(0, 50) : null,
    prompt: promptEditor ? promptEditor.textContent.trim().substring(0, 200) : null,
    settings: settingSelect ? settingSelect.textContent.trim() : null,
    generateEnabled: genBtn ? !genBtn.disabled : false,
    needsSignIn: needsSignIn,
  };
}

async function setSettings(settings) {
  const results = {};

  // Open settings panel
  const settingSelect = document.querySelector('.setting-select');
  if (!settingSelect) throw new Error('Settings panel not found');
  settingSelect.click();
  await sleep(500);

  // Resolution
  if (settings.resolution) {
    const tab = document.querySelector(`.option-tab-item.model_mode:nth-child(...)`);
    // More robust: find by text
    const tabs = document.querySelectorAll('.option-tab-item.model_mode');
    for (const tab of tabs) {
      if (tab.textContent.trim() === settings.resolution) {
        tab.click();
        results.resolution = settings.resolution;
        break;
      }
    }
    await sleep(300);
  }

  // Aspect ratio
  if (settings.aspectRatio) {
    const tabs = document.querySelectorAll('.option-tab.aspect_ratio .option-tab-item');
    for (const tab of tabs) {
      if (tab.textContent.trim() === settings.aspectRatio) {
        tab.click();
        results.aspectRatio = settings.aspectRatio;
        break;
      }
    }
    await sleep(300);
  }

  // Close settings
  document.body.click();
  await sleep(300);

  return results;
}

async function waitForResult(taskId, maxWait) {
  const startTime = Date.now();

  while (Date.now() - startTime < maxWait * 1000) {
    try {
      const result = await executePageAPI({
        method: 'GET',
        path: `/api/task/status?taskId=${taskId}`
      });

      if (result.data && result.data.data) {
        const task = result.data.data.task || result.data.data;
        const status = task.status;

        // status: 100=queuing, 200=processing, 400=success, 500=failed
        if (status === 400) {
          // Get the video URL
          const videos = task.taskInfo?.videos || task.videos || [];
          if (videos.length > 0 && videos[0].url) {
            return { status: 'success', videoUrl: videos[0].url, taskId };
          }
          return { status: 'success', taskId, raw: task };
        }

        if (status === 500) {
          return { status: 'failed', taskId, raw: task };
        }

        // Still processing
        const elapsed = Math.floor((Date.now() - startTime) / 1000);
        console.log(`Waiting... ${elapsed}s elapsed, status=${status}`);
      }
    } catch (e) {
      console.error('Status check error:', e);
    }

    await sleep(5000);
  }

  return { status: 'timeout', taskId, elapsed: maxWait };
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// ============================================================
// Diagnostics: dump page DOM structure for selector debugging
// ============================================================

async function diagnosePage() {
  const result = {
    url: location.href,
    title: document.title,
    elements: {},
    candidates: {}
  };

  // 1. Check if we're on the editor page
  const isEditor = location.pathname.includes('video-generator') ||
                   location.pathname.includes('video') ||
                   !!document.querySelector('.tiptap, .ProseMirror, [contenteditable]');

  result.isEditorPage = isEditor;

  // 2. Known selectors (only relevant on editor page)
  const knownSelectors = [
    '.tiptap.ProseMirror',
    '.tiptap',
    '.ProseMirror',
    'div[contenteditable="true"]',
    'textarea',
    '.ai-web-select-model-version',
    '.setting-select',
    'button.generic-button.critical',
    '.storyboard-btn-group',
    '.storyboard-btn-group .feature-btn',
    '.storyboard-btn-group .feature-btn.storyboard-btn',
  ];

  for (const sel of knownSelectors) {
    const els = document.querySelectorAll(sel);
    result.elements[sel] = {
      found: els.length,
      samples: Array.from(els).slice(0, 3).map(e => ({
        tag: e.tagName,
        class: e.className,
        id: e.id,
        text: (e.textContent || '').trim().substring(0, 100),
        placeholder: e.placeholder || null,
        contentEditable: e.contentEditable,
      }))
    };
  }

  // 3. Candidates
  result.candidates.editables = Array.from(
    document.querySelectorAll('[contenteditable="true"], [contenteditable="plaintext-only"]')
  ).map(e => ({
    tag: e.tagName,
    class: e.className,
    parentClass: e.parentElement?.className,
    text: (e.textContent || '').trim().substring(0, 100),
  }));

  result.candidates.textareas = Array.from(
    document.querySelectorAll('textarea')
  ).map(e => ({
    class: e.className,
    placeholder: e.placeholder,
    name: e.name,
  }));

  result.candidates.buttons = Array.from(
    document.querySelectorAll('button')
  ).filter(b => b.textContent.trim().length > 0 && b.textContent.trim().length < 50)
   .map(b => ({
     class: b.className,
     text: b.textContent.trim(),
     disabled: b.disabled,
   }));

  result.candidates.modelSelectors = Array.from(
    document.querySelectorAll('[class*="model"], [class*="version"], [data-model]')
  ).slice(0, 10).map(e => ({
    tag: e.tagName,
    class: e.className,
    text: (e.textContent || '').trim().substring(0, 80),
  }));

  result.candidates.generateButtons = Array.from(
    document.querySelectorAll('button')
  ).filter(b => {
    const t = b.textContent.trim().toLowerCase();
    return t.includes('generate') || t.includes('创建') || t.includes('creat');
  }).map(b => ({
    class: b.className,
    text: b.textContent.trim(),
    disabled: b.disabled,
  }));

  // 4. ★ Key: Probe kling.ai APIs to discover endpoints (works on ANY kling.ai page)
  result.apiProbe = await probeKlingAPIs();

  // 5. Check page globals available for signing
  result.globals = {
    kwpsec: typeof window.kwpsec !== 'undefined',
    kwpsecHasGetData: window.kwpsec && typeof window.kwpsec.getData === 'function',
    axios: typeof window.axios !== 'undefined',
  };

  // 6. ★ Deep inspect kwpsec object
  result.kwpsecInspect = inspectKwpsec();

  // 7. ★ Capture kling.ai's own axios interceptors / request headers
  result.headerCapture = await captureRealRequestHeaders();

  return result;
}

/**
 * Probe kling.ai API endpoints to understand the video generation API.
 * These calls run in the page's MAIN world context.
 */
async function probeKlingAPIs() {
  const endpoints = [
    { method: 'GET', path: '/api/user/profile_and_features', label: 'user_profile' },
    { method: 'GET', path: '/api/task/price?model=VIDEO_3', label: 'price_video3' },
    { method: 'GET', path: '/api/task/price?model=VIDEO_30', label: 'price_video30' },
    { method: 'GET', path: '/api/model/list', label: 'model_list' },
    { method: 'GET', path: '/api/task/config', label: 'task_config' },
    { method: 'GET', path: '/api/task/list?page=1&pageSize=1', label: 'task_list' },
    { method: 'GET', path: '/api/storyboard/config', label: 'storyboard_config' },
    { method: 'GET', path: '/api/storyboard/modes', label: 'storyboard_modes' },
    { method: 'GET', path: '/api/multishot/config', label: 'multishot_config' },
  ];

  const results = {};

  for (const ep of endpoints) {
    try {
      const data = await makePageXHR(ep.method, ep.path);
      results[ep.label] = {
        path: ep.path,
        status: data.status,
        data: JSON.stringify(data.data).substring(0, 500),
      };
    } catch(e) {
      results[ep.label] = { path: ep.path, error: e.message };
    }
  }

  return results;
}

/**
 * Deep inspect window.kwpsec to understand its structure and methods.
 */
function inspectKwpsec() {
  const result = { exists: false };

  if (typeof window.kwpsec === 'undefined') return result;
  result.exists = true;

  // List all properties and methods
  const keys = [];
  for (const key in window.kwpsec) {
    keys.push(key);
  }
  result.keys = keys;

  // Inspect each key
  result.properties = {};
  for (const key of keys) {
    try {
      const val = window.kwpsec[key];
      const type = typeof val;
      if (type === 'function') {
        // Try calling getData() with different args
        if (key === 'getData') {
          try {
            const data = window.kwpsec.getData();
            result.properties[key] = { type, sample: String(data).substring(0, 200) };
          } catch(e) {
            result.properties[key] = { type, error: e.message };
          }
        } else {
          result.properties[key] = { type, length: val.length };
        }
      } else if (type === 'string') {
        result.properties[key] = { type, value: val.substring(0, 200) };
      } else if (type === 'object' && val !== null) {
        result.properties[key] = { type, keys: Object.keys(val).slice(0, 20) };
      } else {
        result.properties[key] = { type, value: String(val).substring(0, 100) };
      }
    } catch(e) {
      result.properties[key] = { error: e.message };
    }
  }

  // Also check for related globals
  result.relatedGlobals = {};
  const globalChecks = ['kwpsec', 'kwps', '__kwpsec', '_kwpsec', 'KwpSec', 'getKwpsec', '__SIGN__'];
  for (const g of globalChecks) {
    if (typeof window[g] !== 'undefined') {
      result.relatedGlobals[g] = typeof window[g];
    }
  }

  return result;
}

/**
 * Intercept kling.ai's own fetch/XHR to capture what headers they actually send.
 * We hook fetch and XHR, trigger a real API call, then capture the headers.
 */
async function captureRealRequestHeaders() {
  // Hook fetch to capture request headers
  const captured = [];
  const origFetch = window.fetch;
  const origXHROpen = XMLHttpRequest.prototype.open;
  const origXHRSetHeader = XMLHttpRequest.prototype.setRequestHeader;
  const origXHRSend = XMLHttpRequest.prototype.send;

  window.fetch = function(...args) {
    const [url, opts] = args;
    if (typeof url === 'string' && url.includes('/api/')) {
      captured.push({
        method: opts?.method || 'GET',
        url: url,
        headers: opts?.headers ? Object.fromEntries(
          opts.headers instanceof Headers ? opts.headers.entries() :
          Array.isArray(opts.headers) ? opts.headers : Object.entries(opts.headers)
        ) : {},
      });
    }
    return origFetch.apply(this, args);
  };

  // Hook XHR to capture headers
  const xhrHeaders = {};
  XMLHttpRequest.prototype.open = function(method, url) {
    this.__captureMethod = method;
    this.__captureUrl = url;
    this.__captureHeaders = {};
    return origXHROpen.apply(this, arguments);
  };
  XMLHttpRequest.prototype.setRequestHeader = function(name, value) {
    if (this.__captureUrl && this.__captureUrl.includes('/api/')) {
      this.__captureHeaders[name] = value;
    }
    return origXHRSetHeader.apply(this, arguments);
  };
  XMLHttpRequest.prototype.send = function(body) {
    if (this.__captureUrl && this.__captureUrl.includes('/api/')) {
      captured.push({
        method: this.__captureMethod,
        url: this.__captureUrl,
        headers: { ...this.__captureHeaders },
        body: body ? String(body).substring(0, 300) : null,
      });
    }
    return origXHRSend.apply(this, arguments);
  };

  // Trigger a real API call by calling the user profile endpoint via kling.ai's own axios
  // (which has interceptors that add signing headers)
  let usedAxios = false;
  if (window.axios && window.axios.get) {
    try {
      await window.axios.get('/api/user/profile_and_features');
      usedAxios = true;
    } catch(e) {
      // axios might reject but headers are still captured
      usedAxios = true;
    }
  }

  // Also try calling price endpoint via axios to capture task-specific headers
  if (window.axios && window.axios.get) {
    try {
      await window.axios.get('/api/task/price?model=kling-v2-master');
    } catch(e) {}
  }

  // Restore hooks
  window.fetch = origFetch;
  XMLHttpRequest.prototype.open = origXHROpen;
  XMLHttpRequest.prototype.setRequestHeader = origXHRSetHeader;
  XMLHttpRequest.prototype.send = origXHRSend;

  return {
    usedAxios,
    capturedRequests: captured,
    count: captured.length,
  };
}
function makePageXHR(method, path, body) {
  return new Promise((resolve) => {
    var xhr = new XMLHttpRequest();
    xhr.open(method, path, true);
    xhr.setRequestHeader('Accept', 'application/json, text/plain, */*');
    if (body) xhr.setRequestHeader('Content-Type', 'application/json');

    if (window.kwpsec && window.kwpsec.getData) {
      try {
        var kww = window.kwpsec.getData();
        if (kww) xhr.setRequestHeader('kww', kww);
      } catch(e) {}
    }
    try { xhr.setRequestHeader('Accept-Language', 'en-001'); } catch(e) {}
    try { xhr.setRequestHeader('Time-Zone', 'Asia/Shanghai'); } catch(e) {}

    xhr.onload = function() {
      var data;
      try { data = JSON.parse(xhr.responseText); }
      catch(e) { data = { raw: xhr.responseText.substring(0, 500) }; }
      resolve({ status: xhr.status, data: data });
    };
    xhr.onerror = function() {
      resolve({ status: 0, data: { error: 'network error' } });
    };
    xhr.timeout = 10000;
    xhr.ontimeout = function() {
      resolve({ status: 0, data: { error: 'timeout' } });
    };

    if (body) xhr.send(JSON.stringify(body));
    else xhr.send();
  });
}

// ============================================================
// Connection status indicator
// ============================================================

console.log('[Kling Bridge] Content script loaded on', location.href);
