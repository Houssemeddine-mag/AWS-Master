const SERVER = 'ws://127.0.0.1:8787/ws/extension';
const TERMINAL = 'http://127.0.0.1:8787/terminal';

let socket = null;
let tabId = null;
let attachedUrl = null;
let networkBuffer = [];
let scanInFlight = false;
let lastScanHadTab = false;

const isAwsUrl = url => /^https:\/\/(console\.aws\.amazon\.com|[^/]+\.console\.aws\.amazon\.com|aws\.amazon\.com|signin\.aws\.amazon\.com)/i.test(url || '');
const isAwsConsoleUrl = url => /^https:\/\/(console\.aws\.amazon\.com|[^/]+\.console\.aws\.amazon\.com)/i.test(url || '');

function awsTabRank(tab) {
  const url = tab?.url || '';
  if (isAwsConsoleUrl(url)) return 0;
  if (/^https:\/\/signin\.aws\.amazon\.com/i.test(url)) return 2;
  return 1;
}

/* ---------- WebSocket bridge ---------- */

function connect() {
  if (socket && (socket.readyState === 0 || socket.readyState === 1)) return;
  socket = new WebSocket(SERVER);
  socket.onopen = async () => {
    post({ type: 'log', level: 'ok', message: 'AWS browser bridge connected.' });
    await scanForAwsTab(true);
  };
  socket.onmessage = ev => handleCommand(ev.data);
  socket.onclose = () => { socket = null; };
  socket.onerror = () => { try { socket?.close(); } catch { /* ignore */ } };
}

function post(msg) {
  if (socket && socket.readyState === 1) socket.send(JSON.stringify(msg));
}

async function findAwsTabs() {
  const tabs = await chrome.tabs.query({});
  return tabs
    .filter(tab => isAwsUrl(tab.url))
    .sort((a, b) => awsTabRank(a) - awsTabRank(b) || Number(!!b.active) - Number(!!a.active));
}

async function scanForAwsTab(verbose = false) {
  if (scanInFlight) return tabId !== null;
  scanInFlight = true;
  try {
    const candidates = await findAwsTabs();
    if (!candidates.length) {
      if (verbose && lastScanHadTab) post({ type: 'log', level: 'warn', message: 'AWS tab is no longer open; attaching paused.' });
      lastScanHadTab = false;
      return false;
    }
    lastScanHadTab = true;
    const chosen = candidates[0];
    if (tabId === chosen.id) return true;
    const attached = await attach(chosen);
    if (attached) {
      try { await getState(); } catch { /* page may still be loading */ }
    }
    return attached;
  } catch (err) {
    if (verbose) post({ type: 'log', level: 'warn', message: `AWS tab scan failed: ${err.message}` });
    return false;
  } finally {
    scanInFlight = false;
  }
}

chrome.alarms.create('reconnect', { periodInMinutes: 0.5 });
chrome.alarms.create('scan', { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener(async alarm => {
  if (alarm.name === 'reconnect') connect();
  if (alarm.name !== 'scan') return;
  connect();
  if (!(socket && socket.readyState === 1)) return;
  if (tabId !== null) {
    try {
      const tab = await chrome.tabs.get(tabId);
      if (isAwsUrl(tab.url)) return;
    } catch { /* attached tab disappeared */ }
  }
  await scanForAwsTab(false);
});
connect();

/* ---------- CDP helpers ---------- */

function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    if (tabId === null) return reject(new Error('No debugger attached'));
    chrome.debugger.sendCommand({ tabId }, method, params, result => {
      const err = chrome.runtime.lastError;
      if (err) reject(new Error(err.message));
      else resolve(result || {});
    });
  });
}

async function attach(tab) {
  if (!tab?.id || !isAwsUrl(tab.url)) return false;
  if (tabId === tab.id) return true;
  if (tabId !== null) {
    const previous = tabId;
    tabId = null;
    attachedUrl = null;
    try { await chrome.debugger.detach({ tabId: previous }); } catch { /* ignore */ }
  }
  try {
    await chrome.debugger.attach({ tabId: tab.id }, '1.3');
    tabId = tab.id;
    attachedUrl = tab.url;
    for (const domain of ['Runtime', 'Page', 'Network', 'DOM']) {
      await send(`${domain}.enable`);
    }
    post({ type: 'browser', data: { tabId: tab.id, url: tab.url } });
    post({ type: 'log', level: 'ok', message: `Attached to AWS tab: ${new URL(tab.url).hostname}` });
    return true;
  } catch (err) {
    tabId = null;
    attachedUrl = null;
    post({ type: 'log', level: 'error', message: `Attach failed: ${err.message}` });
    return false;
  }
}

chrome.tabs.onUpdated.addListener((id, change, tab) => {
  const url = change.url || tab?.url;
  if (!isAwsUrl(url)) {
    if (id === tabId) {
      tabId = null;
      attachedUrl = null;
      scanForAwsTab(true).catch(() => {});
    }
    return;
  }
  if (tabId === null || id === tabId) {
    attach({ ...tab, id, url })
      .then(ok => { if (ok) getState().catch(() => {}); })
      .catch(() => {});
  }
});

chrome.tabs.onActivated.addListener(async info => {
  try {
    const tab = await chrome.tabs.get(info.tabId);
    if (isAwsUrl(tab.url)) {
      if (await attach(tab)) {
        try { await getState(); } catch { /* page may still be loading */ }
      }
    }
  } catch { /* ignore */ }
});

chrome.tabs.onRemoved.addListener(id => {
  if (id !== tabId) return;
  tabId = null;
  attachedUrl = null;
  post({ type: 'log', level: 'warn', message: 'AWS tab closed; scanning for another.' });
  scanForAwsTab(true).catch(() => {});
});

chrome.debugger.onDetach.addListener(source => {
  if (source.tabId !== tabId) return;
  tabId = null;
  attachedUrl = null;
  post({ type: 'log', level: 'warn', message: 'Debugger detached from AWS tab.' });
  scanForAwsTab(true).catch(() => {});
});

chrome.debugger.onEvent.addListener((source, method, params) => {
  if (source.tabId !== tabId) return;
  if (method === 'Network.responseReceived') {
    const r = params.response || {};
    networkBuffer.push({
      method: params.type || 'GET',
      url: r.url || '',
      status: r.status || 0,
      mime: r.mimeType || ''
    });
    if (networkBuffer.length > 60) networkBuffer.shift();
    flushNetwork();
  }
});

function flushNetwork() {
  if (!networkBuffer.length) return;
  const batch = networkBuffer;
  networkBuffer = [];
  for (const item of batch) post({ type: 'network', data: item });
}

/* ---------- Page reading ---------- */

function readStateInPage() {
  const clean = value => (value || '').replace(/\s+/g, ' ').trim();

  function deepNodes(root, selector) {
    const results = [];
    const seen = new WeakSet();
    const walk = node => {
      if (!node || seen.has(node)) return;
      seen.add(node);
      if (node.querySelectorAll) {
        for (const el of node.querySelectorAll(selector)) results.push(el);
        for (const el of node.querySelectorAll('*')) {
          if (el.shadowRoot) walk(el.shadowRoot);
        }
      }
      if (node.documentElement) {
        for (const frame of node.querySelectorAll('iframe')) {
          try { if (frame.contentDocument) walk(frame.contentDocument); } catch { /* cross-origin frame */ }
        }
      }
    };
    walk(root);
    return results;
  }

  function deepText() {
    const parts = [document.body ? document.body.innerText : ''];
    const seen = new WeakSet();
    const walk = root => {
      if (!root || seen.has(root)) return;
      seen.add(root);
      if (root.querySelectorAll) {
        for (const el of root.querySelectorAll('*')) {
          if (el.shadowRoot) {
            parts.push(el.shadowRoot.textContent || '');
            walk(el.shadowRoot);
          }
        }
      }
      if (root.documentElement) {
        for (const frame of root.querySelectorAll('iframe')) {
          try {
            if (frame.contentDocument) {
              parts.push(frame.contentDocument.body ? frame.contentDocument.body.innerText : '');
              walk(frame.contentDocument);
            }
          } catch { /* cross-origin frame */ }
        }
      }
    };
    walk(document);
    return clean(parts.join(' '));
  }

  const text = deepText();
  const host = location.hostname;
  const firstLabel = host.split('.')[0];
  const regionFromHost = /^[a-z]{2}(?:-[a-z]+)+-\d+$/.test(firstLabel) ? firstLabel : null;
  const pathParts = location.pathname.split('/').filter(Boolean);
  const titleService = (document.title.match(/\|\s*([^|]+?)\s*\|/) || [])[1];
  let service = firstLabel;
  if (regionFromHost || firstLabel === 'console') service = pathParts[0] || '';
  if (!service || service === 'home') service = titleService || 'console';
  service = clean(service).toLowerCase();

  const region = (location.href.match(/[?&]region=([a-z0-9-]+)/) || [])[1]
    || regionFromHost
    || (text.match(/\b([a-z]{2}(?:-[a-z]+)+-\d+)\b/) || [])[1]
    || null;

  const normalizedAccount = text.replace(/(\d{4})[- ](\d{4})[- ](\d{4})/g, '$1$2$3');
  const account = (normalizedAccount.match(/Account\s*(?:ID)?\s*:?\s*(\d{12})/i) || [])[1]
    || (normalizedAccount.match(/\b\d{12}\b/) || [])[0]
    || null;

  const heading = deepNodes(document, 'h1,h2,[role="heading"]')
    .map(el => clean(el.textContent || ''))
    .find(value => value && !/cookie|preference/i.test(value))
    || '';

  const interactives = deepNodes(document, 'button,a,input,select,[role="button"],[role="tab"],[tabindex]')
    .filter(el => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    })
    .slice(0, 300)
    .map(el => {
      const r = el.getBoundingClientRect();
      return {
        tag: el.tagName.toLowerCase(),
        label: clean(el.getAttribute('aria-label') || el.textContent || el.getAttribute('placeholder') || '').slice(0, 90),
        x: Math.round(r.left + r.width / 2),
        y: Math.round(r.top + r.height / 2),
        disabled: Boolean(el.disabled)
      };
    });

  const attributes = deepNodes(document, 'a,button,tr,[role="row"],[data-testid],[aria-label],[title]')
    .map(el => [el.getAttribute('href'), el.getAttribute('aria-label'), el.getAttribute('title'), el.getAttribute('data-testid'), el.textContent].join(' '))
    .join(' ');
  const haystack = `${text} ${attributes}`;

  const patterns = {
    ec2: /\bi-[0-9a-f]{8,17}\b/gi,
    lambda: /\barn:aws:lambda:[^\s]+\b/gi,
    s3: /\bs3:\/\/[^\s]+\b/gi,
    rds: /\b[a-z0-9-]+\.[a-z0-9]+\.[a-z]{2}\.[a-z0-9]+\.rds\.amazonaws\.com\b/gi,
    dynamodb: /\barn:aws:dynamodb:[^\s]+\b/gi,
    iam_role: /\barn:aws:iam::\d{12}:role\/[^\s]+\b/gi
  };

  const rows = deepNodes(document, 'tr,[role="row"]');
  const resources = [];
  const seenResources = new Set();
  for (const [type, re] of Object.entries(patterns)) {
    const matches = Array.from(new Set(haystack.match(re) || [])).slice(0, 30);
    for (const id of matches) {
      const key = `${type}|${id}`;
      if (seenResources.has(key)) continue;
      seenResources.add(key);
      const row = rows.find(node => clean(node.textContent || '').includes(id));
      const rowText = row ? clean(row.textContent || '') : '';
      const textIndex = text.indexOf(id);
      const nearbyText = textIndex >= 0 ? text.slice(textIndex, textIndex + 240) : '';
      const statusMatch = `${rowText} ${nearbyText}`.match(/\b(running|stopped|pending|terminated|stopping|starting|available|in-use|healthy|unhealthy|active)\b/i);
      resources.push({ type, id, status: statusMatch ? statusMatch[1].toLowerCase() : 'active' });
    }
  }

  return {
    url: location.href,
    title: document.title,
    region,
    account,
    service,
    heading,
    text: text.slice(0, 12000),
    interactives,
    resources,
    ts: Date.now()
  };
}

const STATE_EXPR = `(${readStateInPage.toString()})()`;

async function getState() {
  const result = await send('Runtime.evaluate', { expression: STATE_EXPR, returnByValue: true, awaitPromise: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.text || 'Page read failed');
  const state = typeof result.result?.value === 'string' ? JSON.parse(result.result.value) : result.result?.value;
  post({ type: 'state', data: state });
  return state;
}

/* ---------- Human-like interactions ---------- */

function findTargetInPage(target) {
  const clean = value => (value || '').replace(/\s+/g, ' ').trim().toLowerCase();
  const needle = clean(target);
  if (!needle) return null;

  const collect = () => {
    const nodes = [];
    const seen = new WeakSet();
    const walk = (root, offsetX, offsetY) => {
      if (!root || seen.has(root)) return;
      seen.add(root);
      if (!root.querySelectorAll) return;
      const selector = 'button,a,input,select,textarea,[role="button"],[role="tab"],[tabindex]';
      for (const el of root.querySelectorAll(selector)) nodes.push({ el, offsetX, offsetY });
      for (const el of root.querySelectorAll('*')) if (el.shadowRoot) walk(el.shadowRoot, offsetX, offsetY);
      if (root.documentElement) {
        for (const frame of root.querySelectorAll('iframe')) {
          try {
            const rect = frame.getBoundingClientRect();
            if (frame.contentDocument) walk(frame.contentDocument, offsetX + rect.left, offsetY + rect.top);
          } catch { /* cross-origin frame */ }
        }
      }
    };
    walk(document, 0, 0);

    const usable = nodes.filter(({ el }) => {
      if (el.disabled || el.getAttribute('aria-disabled') === 'true' || el.hidden) return false;
      const rect = el.getBoundingClientRect();
      if (rect.width < 4 || rect.height < 4) return false;
      const style = el.ownerDocument?.defaultView?.getComputedStyle?.(el);
      if (!style || style.visibility === 'hidden' || style.display === 'none' || Number(style.opacity) === 0) return false;
      return true;
    });

    const score = ({ el }) => {
      const aria = clean(el.getAttribute('aria-label'));
      const text = clean(el.textContent);
      const placeholder = clean(el.getAttribute('placeholder'));
      const value = clean(el.getAttribute('value'));
      if (aria === needle || text === needle || placeholder === needle || value === needle) return 0;
      if (aria.includes(needle) || placeholder.includes(needle)) return 1;
      if (text.includes(needle)) return 2;
      return 99;
    };

    return usable
      .map(item => ({ ...item, score: score(item) }))
      .filter(item => item.score < 99)
      .sort((a, b) => a.score - b.score || clean(a.el.textContent || '').length - clean(b.el.textContent || '').length);
  };

  let ranked = collect();
  if (!ranked.length) return null;
  const firstRect = ranked[0].el.getBoundingClientRect();
  if (firstRect.top < 0 || firstRect.bottom > window.innerHeight || firstRect.left < 0 || firstRect.right > window.innerWidth) {
    ranked[0].el.scrollIntoView({ block: 'center', inline: 'center' });
    ranked = collect();
    if (!ranked.length) return null;
  }

  const best = ranked[0];
  const rect = best.el.getBoundingClientRect();
  return {
    x: Math.round(rect.left + rect.width / 2 + best.offsetX),
    y: Math.round(rect.top + rect.height / 2 + best.offsetY),
    label: clean(best.el.textContent || best.el.getAttribute('aria-label') || '').slice(0, 80),
    matches: ranked.length,
    exactMatches: ranked.filter(item => item.score === 0).length,
    exact: best.score === 0
  };
}

async function clickAt(x, y) {
  await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
}

async function resolvePoint(params) {
  if (Number.isFinite(params.x) && Number.isFinite(params.y)) return { x: params.x, y: params.y };
  const targets = Array.isArray(params.candidates) && params.candidates.length
    ? params.candidates
    : [params.text || params.label || params.selector];
  if (!targets.length || !targets[0]) throw new Error('click needs text, label, selector, candidates, or x/y');

  const strict = params.strict === true;
  let fallback = null;
  for (const target of targets) {
    const expr = `(${findTargetInPage.toString()})(${JSON.stringify(target)})`;
    const result = await send('Runtime.evaluate', { expression: expr, returnByValue: true });
    const point = result.result?.value;
    if (!point) continue;
    // Parent containers often repeat a button's text and inflate "matches".
    // One exact visible label is enough for create/config steps. Destructive
    // steps still require a single total match so we never guess.
    if (!strict && point.exactMatches === 1) return point;
    if (point.exactMatches === 1 && point.matches === 1) return point;
    if (point.matches === 1 && !fallback) fallback = point;
  }
  if (fallback) return fallback;
  throw new Error(`No unambiguous visible element matching: ${targets.join(' | ')}`);
}

function waitForInPage(spec) {
  return new Promise(resolve => {
    const started = Date.now();
    const timeout = Number(spec.timeoutMs) || 10000;
    const check = () => {
      const parts = [document.body ? document.body.innerText : ''];
      const seen = new WeakSet();
      const walk = root => {
        if (!root || seen.has(root)) return;
        seen.add(root);
        if (root.querySelectorAll) {
          for (const el of root.querySelectorAll('*')) {
            if (el.shadowRoot) {
              parts.push(el.shadowRoot.textContent || '');
              walk(el.shadowRoot);
            }
          }
        }
        if (root.documentElement) {
          for (const frame of root.querySelectorAll('iframe')) {
            try { if (frame.contentDocument) { parts.push(frame.contentDocument.body?.innerText || ''); walk(frame.contentDocument); } } catch { /* ignore */ }
          }
        }
      };
      walk(document);
      const text = parts.join(' ').replace(/\s+/g, ' ');
      const found = spec.text
        ? text.toLowerCase().includes(String(spec.text).toLowerCase())
        : spec.selector
          ? Boolean(document.querySelector(spec.selector))
          : false;
      if (found || Date.now() - started >= timeout) {
        resolve({ ok: found, waitedMs: Date.now() - started, wanted: spec.text || spec.selector || '' });
        return;
      }
      setTimeout(check, 200);
    };
    check();
  });
}

function assertInPage(spec) {
  const parts = [document.body ? document.body.innerText : ''];
  const seen = new WeakSet();
  const walk = root => {
    if (!root || seen.has(root)) return;
    seen.add(root);
    if (root.querySelectorAll) {
      for (const el of root.querySelectorAll('*')) {
        if (el.shadowRoot) {
          parts.push(el.shadowRoot.textContent || '');
          walk(el.shadowRoot);
        }
      }
    }
    if (root.documentElement) {
      for (const frame of root.querySelectorAll('iframe')) {
        try { if (frame.contentDocument) { parts.push(frame.contentDocument.body?.innerText || ''); walk(frame.contentDocument); } } catch { /* ignore */ }
      }
    }
  };
  walk(document);
  const text = parts.join(' ').replace(/\s+/g, ' ');
  const needles = (Array.isArray(spec.texts) ? spec.texts : [spec.text || '']).filter(Boolean).map(String);
  const found = needles.filter(n => text.toLowerCase().includes(n.toLowerCase()));
  const missing = needles.filter(n => !found.includes(n));
  // Verification is only honest when every expected marker is present. A single
  // generic word like "Instances" must not be treated as proof of creation.
  return { ok: needles.length > 0 && missing.length === 0, found, missing, heading: document.querySelector('h1,h2,[role="heading"]')?.textContent?.trim() || '' };
}

function findCloudShellTarget() {
  const selectors = [
    '.xterm-helper-textarea',
    '[aria-label*="terminal" i] textarea',
    '.xterm textarea',
    '.xterm',
    '[role="textbox"]'
  ];
  for (const selector of selectors) {
    for (const el of document.querySelectorAll(selector)) {
      const rect = el.getBoundingClientRect();
      const style = el.ownerDocument?.defaultView?.getComputedStyle?.(el);
      if (rect.width < 4 || rect.height < 4 || style?.visibility === 'hidden' || style?.display === 'none') continue;
      return { x: Math.round(rect.left + rect.width / 2), y: Math.round(rect.top + rect.height / 2), selector };
    }
  }
  return null;
}

function waitForCloudShellMarker(marker, timeoutMs) {
  return new Promise(resolve => {
    const started = Date.now();
    const limit = Number(timeoutMs) || 60000;
    const check = () => {
      const text = document.body ? document.body.innerText : '';
      if (text.includes(marker)) return resolve({ ok: true, text: text.slice(-8000) });
      if (Date.now() - started > limit) return resolve({ ok: false, text: text.slice(-8000) });
      setTimeout(check, 300);
    };
    check();
  });
}

/* ---------- Command dispatcher ---------- */

async function handleCommand(raw) {
  let msg;
  try { msg = JSON.parse(raw); } catch { return; }
  if (msg.type !== 'command') return;

  let ok = true;
  let data = null;
  let error = null;

  try {
    switch (msg.action) {
      case 'ping':
        data = { ok: true, tabId, url: attachedUrl };
        break;
      case 'scan': {
        const found = await scanForAwsTab(true);
        data = { ok: found, tabId, url: attachedUrl };
        break;
      }
      case 'getState':
        data = await getState();
        break;
      case 'click': {
        const point = await resolvePoint(msg.params || {});
        await clickAt(point.x, point.y);
        data = point;
        break;
      }
      case 'type': {
        let cleared = false;
        if (msg.params?.target) {
          const point = await resolvePoint({ text: msg.params.target });
          await clickAt(point.x, point.y);
          // Replace, never append: AWS forms often prefill a value.
          const selectAll = {
            key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, nativeVirtualKeyCode: 65, modifiers: 2
          };
          await send('Input.dispatchKeyEvent', { type: 'keyDown', ...selectAll });
          await send('Input.dispatchKeyEvent', { type: 'keyUp', ...selectAll });
          cleared = true;
        }
        await send('Input.insertText', { text: String(msg.params?.text || '') });
        data = { inserted: true, cleared };
        break;
      }
      case 'scroll':
        await send('Input.dispatchMouseEvent', {
          type: 'mouseWheel',
          x: Number(msg.params?.x) || 400,
          y: Number(msg.params?.y) || 300,
          deltaX: Number(msg.params?.deltaX) || 0,
          deltaY: Number(msg.params?.deltaY) || 0
        });
        data = { scrolled: true };
        break;
      case 'screenshot': {
        const shot = await send('Page.captureScreenshot', { format: 'jpeg', quality: 60 });
        data = shot.data;
        break;
      }
      case 'waitFor': {
        const expr = `(${waitForInPage.toString()})(${JSON.stringify(msg.params || {})})`;
        const result = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
        data = result.result?.value || { ok: false };
        if (!data.ok) throw new Error(`Timed out waiting for "${data.wanted}"`);
        break;
      }
      case 'assert': {
        const expr = `(${assertInPage.toString()})(${JSON.stringify(msg.params || {})})`;
        const result = await send('Runtime.evaluate', { expression: expr, returnByValue: true });
        data = result.result?.value || { ok: false };
        if (!data.ok) throw new Error(`Verification failed: missing ${JSON.stringify(data.missing || msg.params?.texts || msg.params?.text)}`);
        break;
      }
      case 'navigate':
        if (!isAwsUrl(msg.params?.url)) throw new Error('Navigation outside AWS domains blocked');
        data = await send('Page.navigate', { url: msg.params.url });
        break;
      case 'cloudshell': {
        const command = String(msg.params?.command || '');
        const marker = String(msg.params?.marker || '');
        if (!command) throw new Error('CloudShell command is required');
        if (!/^__AWS_AGENT_DONE_[A-Za-z0-9_]+$/.test(marker)) throw new Error('Invalid CloudShell marker');
        const targetExpr = `(${findCloudShellTarget.toString()})()`;
        const targetResult = await send('Runtime.evaluate', { expression: targetExpr, returnByValue: true });
        const target = targetResult.result?.value;
        if (!target) throw new Error('CloudShell terminal is not visible');
        await clickAt(target.x, target.y);
        await send('Input.insertText', { text: command });
        const enter = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13 };
        await send('Input.dispatchKeyEvent', { type: 'keyDown', ...enter });
        await send('Input.dispatchKeyEvent', { type: 'keyUp', ...enter });
        const waitExpr = `(${waitForCloudShellMarker.toString()})(${JSON.stringify(marker)}, ${Number(msg.params?.timeoutMs) || 60000})`;
        const waited = await send('Runtime.evaluate', { expression: waitExpr, returnByValue: true, awaitPromise: true });
        const result = waited.result?.value || {};
        if (!result.ok) throw new Error('CloudShell command did not finish in time');
        data = { ok: true, output: String(result.text || '') };
        break;
      }
      default:
        throw new Error(`Unknown action: ${msg.action}`);
    }
  } catch (err) {
    ok = false;
    error = err.message;
  }

  post({ type: 'result', id: msg.id, ok, data, error });
}

/* ---------- Popup API ---------- */

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg?.action === 'status') {
    reply({ connected: Boolean(socket && socket.readyState === 1), tabId, url: attachedUrl, terminal: TERMINAL });
    return false;
  }
  if (msg?.action === 'scan') {
    scanForAwsTab(true)
      .then(ok => reply({ ok, tabId, url: attachedUrl }))
      .catch(err => reply({ ok: false, error: err.message }));
    return true;
  }
  if (msg?.action === 'attach') {
    (async () => {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      const result = await attach(tab);
      if (result) {
        try { await getState(); } catch { /* page may still be loading */ }
      }
      reply({ ok: result, url: tab?.url });
    })();
    return true;
  }
  if (msg?.action === 'getState') {
    getState().then(data => reply({ ok: true, data })).catch(err => reply({ ok: false, error: err.message }));
    return true;
  }
  if (msg?.action === 'openTerminal') {
    fetch('http://127.0.0.1:8787/api/open-terminal', { method: 'POST' })
      .then(() => reply({ ok: true }))
      .catch(err => reply({ ok: false, error: err.message }));
    return true;
  }
  return false;
});
