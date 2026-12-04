// Structured AWS CLI builder. The model supplies service, operation and named
// arguments; the host builds a single quoted command. The model never writes
// shell text, so there are no pipelines, redirections or variable expansions.

const SERVICE = /^[a-z][a-z0-9-]{1,40}$/;
const OPERATION = /^[a-z][a-z0-9-]{2,70}$/;
const FLAG = /^--?[a-z][a-z0-9-]*$/;
const CONTROL = /[\u0000-\u001f\u007f]/;

const BLOCKED_SERVICES = new Set(['configure', 'sso', 'cloudshell', 'history']);
const BLOCKED_FLAGS = new Set([
  '--region', '--output', '--profile', '--credentials-file', '--endpoint-url',
  '--no-sign-request', '--cli-connect-timeout', '--cli-read-timeout'
]);

const READ_VERBS = /^(?:describe|list|get|batch-get|lookup|head|scan|evaluate)/i;
const DESTRUCTIVE_VERBS = /^(?:delete|terminate|remove|revoke|purge|cancel|stop|disable|disassociate|detach)/i;
const CREDENTIAL_OPS = new Set([
  'iam.create-access-key',
  'iam.create-login-profile',
  'iam.create-service-specific-credential',
  'iam.create-virtual-mfa-device',
  'iam.upload-signing-certificate',
  'iam.update-access-key'
]);

const quote = value => "'" + String(value).replace(/'/g, "'\\''") + "'";

export function cliRisk(service, operation) {
  const key = `${String(service || '').toLowerCase()}.${String(operation || '').toLowerCase()}`;
  if (CREDENTIAL_OPS.has(key)) return 'create';
  if (DESTRUCTIVE_VERBS.test(String(operation || ''))) return 'destructive';
  if (READ_VERBS.test(String(operation || ''))) return 'read';
  return 'config';
}

function normalizeArgs(args) {
  if (args === undefined || args === null || args === '') return {};
  let value = args;
  if (typeof value === 'string') {
    const text = value.trim();
    if (!text) return {};
    try { value = JSON.parse(text); } catch { throw new Error('CLI arguments must be a JSON object'); }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('CLI arguments must be a JSON object');
  }

  const flags = [];
  for (const [rawKey, rawValue] of Object.entries(value)) {
    const key = rawKey.startsWith('--') ? rawKey : `--${rawKey}`;
    if (!FLAG.test(key)) throw new Error(`Invalid CLI argument name: ${rawKey}`);
    if (BLOCKED_FLAGS.has(key)) throw new Error(`CLI argument ${key} is host-controlled`);
    if (rawValue === undefined || rawValue === null || rawValue === false || rawValue === '') continue;
    if (Array.isArray(rawValue)) {
      for (const item of rawValue) {
        if (item === undefined || item === null || item === '') continue;
        flags.push(`${key} ${quote(scalar(item, key))}`);
      }
      continue;
    }
    if (rawValue === true) {
      flags.push(key);
      continue;
    }
    flags.push(`${key} ${quote(scalar(rawValue, key))}`);
  }
  return flags;
}

function scalar(value, key) {
  if (typeof value === 'object') return JSON.stringify(value);
  const text = String(value);
  if (CONTROL.test(text)) throw new Error(`CLI argument ${key} contains a control character`);
  return text;
}

export function buildAwsCliCommand(params = {}, region = null) {
  const service = String(params.service || '').trim().toLowerCase();
  const operation = String(params.operation || '').trim().toLowerCase();
  if (!SERVICE.test(service) || BLOCKED_SERVICES.has(service)) throw new Error('Invalid AWS CLI service');
  if (!OPERATION.test(operation)) throw new Error('Invalid AWS CLI operation');

  const flags = normalizeArgs(params.args);
  const regionFlag = region ? ` --region ${quote(region)}` : '';
  return `aws ${service} ${operation}${flags.length ? ` ${flags.join(' ')}` : ''}${regionFlag} --output json`;
}
