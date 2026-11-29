import { audit, readAudit, scrub } from '../server/audit.js';

if (!scrub('sk-or-abcdefghijklmnopqrstuvwxyz').includes('[redacted]')) {
  throw new Error('OpenRouter key was not redacted');
}
if (scrub('123456789012') !== '1234••••9012') throw new Error('Account ID was not masked');

audit('selftest', {
  apiKey: 'sk-or-abcdefghijklmnopqrstuvwxyz',
  account: '123456789012',
  value: 'super-secret-password'
});

const events = readAudit(50);
const entry = [...events].reverse().find(item => item.event === 'selftest');
if (!entry) throw new Error('Audit entry was not written');
const raw = JSON.stringify(entry);
if (raw.includes('sk-or-') || raw.includes('123456789012') || raw.includes('super-secret-password')) {
  throw new Error(`Audit entry leaked a secret: ${raw}`);
}
if (entry.apiKey !== '[redacted]' || entry.value !== '[redacted]' || entry.account !== '1234••••9012') {
  throw new Error(`Audit redaction shape is wrong: ${raw}`);
}

console.log('[audit] append-only entry written PASS');
console.log('[audit] keys, values, secrets, and account IDs are redacted PASS');
console.log('[audit] ALL PASS');
