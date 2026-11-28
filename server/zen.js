// OpenCode Zen: public model catalog + direct OpenAI-compatible inference.
// This file intentionally never references the Go gateway (/inference/go).

export const ZEN_MODELS_URL = 'https://opencode.ai/zen/v1/models';
export const ZEN_CHAT_URL = 'https://opencode.ai/inference/openai/v1/chat/completions';
export const ZEN_API_BASE = 'https://opencode.ai/inference/openai/v1';
export const ZEN_CATALOG_NAME = 'OpenCode Zen';

const FALLBACK_MODELS = [
  ['big-pickle', 'Big Pickle'],
  ['deepseek-v4.1-flash-free', 'DeepSeek V4.1 Flash Free'],
  ['mimo-v2.6-flash-free', 'MiMo-V2.6-Flash Free'],
  ['nemotron-3.5-lightning-free', 'Nemotron 3.5 Lightning Free'],
  ['nemotron-3.5-super-vl-free', 'Nemotron 3.5 Super VL Free'],
  ['seaglass-alpha-free', 'Seaglass Alpha Free'],
  ['tidepool-alpha-free', 'Tidepool Alpha Free'],
  ['iceman-free', 'Iceman Free'],
  ['beam-free', 'Beam Free'],
  ['flint-40b-free', 'Flint 40B Free'],
  ['hy4-flash-free', 'Hy4 flash Free']
].map(([id, name]) => normalize({
  id,
  name,
  type: 'chat',
  api: { 'chat-completions': { base_url: ZEN_API_BASE } },
  capabilities: { tools: { supported: true } },
  cost: { text: { input: { price: 0 }, output: { price: 0 } } }
}));

let cache = { at: 0, models: [] };

function freePrice(entry) {
  const input = Number(entry?.cost?.text?.input?.price ?? 0);
  const output = Number(entry?.cost?.text?.output?.price ?? 0);
  return input === 0 && output === 0;
}

function normalize(entry) {
  const baseUrl = String(entry?.api?.['chat-completions']?.base_url || ZEN_API_BASE).replace(/\/$/, '');
  return {
    // Keep OpenCode's own selector format: opencode/<model-id>.
    id: `opencode/${entry.id}`,
    provider: 'zen',
    section: 'opencode',
    gateway: 'zen',
    name: entry.name || entry.id,
    description: entry.description || '',
    free: freePrice(entry),
    tools: Boolean(entry?.capabilities?.tools?.supported),
    context: entry?.limit?.context || null,
    inputPrice: Number(entry?.cost?.text?.input?.price ?? 0),
    outputPrice: Number(entry?.cost?.text?.output?.price ?? 0),
    api: 'chat-completions',
    baseUrl,
    chatUrl: `${baseUrl}/chat/completions`,
    rawModelId: entry.id
  };
}

export async function listZenModels(cfg, { force = false } = {}) {
  const ttlMs = cfg?.model?.catalogTtlMs || 3600000;
  if (!force && Date.now() - cache.at < ttlMs && cache.models.length) return cache.models;

  try {
    const res = await fetch(ZEN_MODELS_URL, {
      headers: { 'user-agent': 'AWSCloudEngineerAgent/0.1 (OpenCode Zen catalog)', accept: 'application/json' },
      signal: AbortSignal.timeout(15000)
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const models = (Array.isArray(data?.data) ? data.data : [])
      .filter(entry => entry?.type === 'chat' && entry?.id)
      .map(normalize)
      .sort((a, b) => Number(b.free) - Number(a.free) || a.name.localeCompare(b.name));

    if (!models.length) throw new Error('Empty catalog');
    cache = { at: Date.now(), models };
    return models;
  } catch {
    cache = { at: Date.now(), models: FALLBACK_MODELS };
    return FALLBACK_MODELS;
  }
}

export async function getZenFreeAlternatives(cfg, selected, limit = 20) {
  const models = await listZenModels(cfg);
  return models
    .filter(model => model.section === 'opencode' && model.free && model.id !== selected && model.tools)
    .slice(0, limit)
    .map(model => model.id);
}

export function isZenModel(id) {
  return /^(opencode|zen)\//.test(String(id || ''));
}

export function zenModelId(id) {
  return String(id || '').replace(/^(opencode|zen)\//, '');
}

export function zenApiKey(cfg) {
  return process.env.OPENCODE_API_KEY || process.env.OPENCODE_ZEN_API_KEY || cfg?.model?.apiKey || null;
}

export async function zenChatUrlFor(cfg, model) {
  const models = await listZenModels(cfg);
  const found = models.find(item => item.id === model || item.rawModelId === zenModelId(model));
  const url = found?.chatUrl || ZEN_CHAT_URL;
  assertZenUrl(url);
  return url;
}

export function assertZenUrl(url) {
  if (/\/inference\/go(?:\/|$)/i.test(String(url || ''))) {
    throw new Error('OpenCode Go gateway is disabled for this agent. Use OpenCode Zen only.');
  }
  return url;
}
