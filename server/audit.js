// Append-only, redacted audit trail for every meaningful agent event. It is
// local-only and never leaves the machine. Secrets and full account IDs are
// scrubbed before anything is written.

import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const file = path.join(root, 'data', 'audit.jsonl');
const SECRET_KEY = /key|secret|password|token|credential|policyjson|value/i;
const SECRET_TEXT = /(sk-or-[A-Za-z0-9_-]+|sk-[A-Za-z0-9_-]{16,}|AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]+|\b\d{12}\b)/g;

export function scrub(value, key = '') {
  if (key && SECRET_KEY.test(key)) return '[redacted]';
  if (typeof value === 'number' || typeof value === 'boolean' || value === null) return value;
  const text = String(value ?? '').replace(SECRET_TEXT, match => /^\d{12}$/.test(match)
    ? `${match.slice(0, 4)}••••${match.slice(-4)}`
    : '[redacted]');
  return text.length > 1200 ? `${text.slice(0, 1200)}…` : text;
}

function redact(payload, key = '') {
  if (Array.isArray(payload)) return payload.map(item => redact(item));
  if (payload && typeof payload === 'object') {
    const out = {};
    for (const [childKey, value] of Object.entries(payload)) out[childKey] = redact(value, childKey);
    return out;
  }
  return scrub(payload, key);
}

export function audit(event, payload = {}) {
  const entry = { time: new Date().toISOString(), event, ...redact(payload) };
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${JSON.stringify(entry)}\n`);
  } catch {
    // Audit failure must never stop an approved workflow.
  }
  return entry;
}

export function readAudit(n = 50) {
  try {
    if (!fs.existsSync(file)) return [];
    const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean);
    return lines.slice(-Math.max(1, Math.min(Number(n) || 50, 500))).map(line => {
      try { return JSON.parse(line); } catch { return { time: null, event: 'unreadable' }; }
    });
  } catch {
    return [];
  }
}
