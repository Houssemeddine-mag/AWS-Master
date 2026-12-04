import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const localPath = path.join(root, 'config', 'local.json');

const defaults = {
  host: '127.0.0.1',
  port: 8787,
  observer: {
    intervalMs: 300000,
    maxLogLines: 300
  },
  approval: {
    spendCapUsdPerPlan: 5,
    requireApproval: true
  },
  cloudShell: {
    enabled: true,
    timeoutMs: 90000,
    readyMs: 45000,
    outputWaitMs: 60000
  },
  model: {
    provider: 'opencode-zen',
    baseUrl: 'https://opencode.ai/inference/openai/v1',
    apiKeyEnv: 'OPENCODE_API_KEY',
    openrouterApiKey: '',
    model: 'opencode/big-pickle',
    fallbackModels: [],
    catalogTtlMs: 3600000,
    timeoutMs: 120000,
    planningEnabled: true,
    maxToolTurns: 4
  },
  docs: {
    dir: path.join(root, 'knowledge', 'aws-docs'),
    refreshHours: 24,
    liveFetch: true
  },
  pricing: {
    dir: path.join(root, 'knowledge', 'pricing'),
    refreshDays: 7
  }
};

function deepMerge(base, extra) {
  if (!extra || typeof extra !== 'object') return base;
  for (const [key, value] of Object.entries(extra)) {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      base[key] = deepMerge({ ...(base[key] || {}) }, value);
    } else {
      base[key] = value;
    }
  }
  return base;
}

export function loadConfig() {
  let local = {};
  if (fs.existsSync(localPath)) {
    try {
      local = JSON.parse(fs.readFileSync(localPath, 'utf8'));
    } catch {
      local = {};
    }
  }

  const cfg = deepMerge(structuredClone(defaults), local);

  if (process.env.AGENT_PORT) cfg.port = Number(process.env.AGENT_PORT);
  if (process.env.AGENT_HOST) cfg.host = process.env.AGENT_HOST;
  if (process.env.AGENT_MODEL_PROVIDER) cfg.model.provider = process.env.AGENT_MODEL_PROVIDER;
  if (process.env.OPENCODE_BASE_URL) {
    cfg.model.provider = 'opencode';
    cfg.model.baseUrl = process.env.OPENCODE_BASE_URL;
  }
  if (process.env.AGENT_MODEL) cfg.model.model = process.env.AGENT_MODEL;
  if (process.env.AGENT_SPEND_CAP_USD) {
    const cap = Number(process.env.AGENT_SPEND_CAP_USD);
    if (Number.isFinite(cap) && cap > 0) cfg.approval.spendCapUsdPerPlan = cap;
  }

  // Old configs used provider "opencode" for the Zen catalog through the local
  // client. Keep that behavior, but make Zen the explicit provider by default.
  const explicitProvider = Boolean(process.env.AGENT_MODEL_PROVIDER || process.env.OPENCODE_BASE_URL || process.env.OPENCODE_SERVICE_URL);
  if (cfg.model.provider === 'opencode' && !explicitProvider) cfg.model.provider = 'opencode-zen';

  return cfg;
}

export function saveLocalConfig(patch) {
  fs.mkdirSync(path.dirname(localPath), { recursive: true });
  let current = {};
  if (fs.existsSync(localPath)) {
    try {
      current = JSON.parse(fs.readFileSync(localPath, 'utf8'));
    } catch {
      current = {};
    }
  }
  const next = deepMerge(current, patch);
  fs.writeFileSync(localPath, JSON.stringify(next, null, 2) + '\n');
  return next;
}

export const paths = { root, localPath };
