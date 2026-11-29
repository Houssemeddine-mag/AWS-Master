import { EventEmitter } from 'node:events';
import { buildAccountOverview } from './account.js';

const now = () => new Date().toISOString();
const HIDDEN_LOG = /^(model:|docs:|cost:|warn: model|planning failed|new request:|user answers:|browser bridge connected|browser extension connected|terminal connected|backend started)/i;
const NOISY_AWS_URL = /notification-hubs|managed-notification-events|notifications|avatar|telemetry|metrics|\/favicon|cookie-preferences/i;

export class Bridge extends EventEmitter {
  constructor({ maxLogLines = 300 } = {}) {
    super();
    this.extension = null;
    this.browserTab = null;
    this.terminals = new Set();
    this.pending = new Map();
    this.nextId = 1;
    this.state = null;
    this.logs = [];
    this.debugLogs = [];
    this.network = [];
    this.maxLogLines = maxLogLines;
    this.lastNetworkKey = '';
    this.observed = {
      regions: new Set(),
      services: new Set(),
      firstSeen: null,
      connected: false
    };
  }

  addExtension(ws) {
    if (this.extension && this.extension !== ws) {
      try { this.extension.close(); } catch { /* ignore */ }
    }
    this.extension = ws;
    this.log('info', 'Browser bridge connected.');
    this.emit('extension-connected');
  }

  addTerminal(ws) {
    this.terminals.add(ws);
    this.sendTerminal(ws, 'snapshot', {
      logs: this.logs.slice(-100),
      state: this.state,
      connected: !!this.extension,
      accountOverview: this.accountOverview()
    });
  }

  removeSocket(ws) {
    if (this.extension === ws) {
      this.extension = null;
      this.browserTab = null;
      this.state = null;
      this.log('warn', 'AWS browser bridge disconnected.');
      this.emit('extension-disconnected');
    }
    this.terminals.delete(ws);
  }

  handleMessage(role, ws, raw) {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }
    if (!msg || typeof msg.type !== 'string') return;

    if (role === 'extension') {
      switch (msg.type) {
        case 'result': {
          const entry = this.pending.get(msg.id);
          if (entry) {
            clearTimeout(entry.timer);
            this.pending.delete(msg.id);
            if (msg.ok === false) entry.reject(new Error(msg.error || 'Browser command failed'));
            else entry.resolve(msg.data);
          }
          break;
        }
        case 'browser':
          this.browserTab = msg.data || null;
          this.emit('browser', this.browserTab);
          break;
        case 'state':
          this.state = msg.data || null;
          this._observeState(this.state);
          this.emit('state', this.state);
          break;
        case 'network':
          this._handleNetwork(msg.data);
          break;
        case 'log':
          this.log(msg.level || 'info', String(msg.message || ''), msg.meta);
          break;
        default:
          break;
      }
      return;
    }

    if (role === 'terminal') {
      this.emit('terminal-message', ws, msg);
    }
  }

  _handleNetwork(item) {
    if (!item || !item.url) return;
    const key = `${item.method}|${item.url}|${item.status}`;
    if (key === this.lastNetworkKey) return;
    this.lastNetworkKey = key;
    this.network.push({ ...item, time: now() });
    if (this.network.length > 200) this.network.shift();

    const isAwsApi = /amazonaws\.com/.test(item.url);
    if (isAwsApi && item.status >= 400 && !NOISY_AWS_URL.test(item.url)) {
      this.log('error', `AWS API ${item.status} ${item.method} ${_shortUrl(item.url)}`);
    }
  }

  _observeState(state) {
    if (!state) return;
    if (!this.observed.firstSeen) this.observed.firstSeen = new Date().toISOString();
    if (state.region) this.observed.regions.add(state.region);
    if (state.service) this.observed.services.add(state.service);
  }

  setState(state) {
    this.state = state || null;
    this._observeState(this.state);
    this.emit('state', this.state);
    this.broadcastTerminal('stateUpdate', this.state);
  }

  accountOverview() {
    return buildAccountOverview(this.state, {
      ...this.observed,
      connected: Boolean(this.extension),
      regions: this.observed.regions,
      services: this.observed.services
    });
  }

  request(action, params = {}, timeoutMs = 10000) {
    if (!this.extension || this.extension.readyState !== 1) {
      return Promise.reject(new Error('No AWS browser tab connected. Open the AWS console and attach the extension.'));
    }
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Browser command "${action}" timed out`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.extension.send(JSON.stringify({ type: 'command', id, action, params }));
    });
  }

  log(level, message, meta) {
    const text = String(message || '');
    if (HIDDEN_LOG.test(text)) {
      this.debug(level, text);
      return;
    }
    const entry = { level, message: text, meta, time: now() };
    this.logs.push(entry);
    if (this.logs.length > this.maxLogLines) this.logs.shift();
    this.broadcastTerminal('log', entry);
  }

  clearLogs() {
    this.logs = [];
    this.broadcastTerminal('logsClear', {});
  }

  // Internal model/docs/cost chatter is kept out of the user-visible terminal.
  debug(source, message) {
    this.debugLogs.push({ source, message, time: now() });
    if (this.debugLogs.length > this.maxLogLines) this.debugLogs.shift();
  }

  sendTerminal(ws, type, payload) {
    if (ws.readyState !== 1) return;
    try { ws.send(JSON.stringify({ type, payload })); } catch { /* ignore */ }
  }

  broadcastTerminal(type, payload) {
    for (const ws of this.terminals) this.sendTerminal(ws, type, payload);
  }

  recentLogs(n = 100) {
    return this.logs.slice(-n);
  }
}

function _shortUrl(url) {
  try {
    const u = new URL(url);
    return u.pathname.split('/').slice(-3).join('/');
  } catch {
    return String(url).slice(0, 80);
  }
}
