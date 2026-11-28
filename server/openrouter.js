// OpenRouter: public model catalog + OpenAI-compatible inference.
// No OpenRouter model IDs are hardcoded here. Every entry comes from the API.

export const OPENROUTER_MODELS_URL = 'https://openrouter.ai/api/v1/models';
export const OPENROUTER_CHAT_URL = 'https://openrouter.ai/api/v1/chat/completions';
export const OPENROUTER_API_BASE = 'https://openrouter.ai/api/v1';
export const OPENROUTER_CATALOG_NAME = 'OpenRouter';

let cache = { at: 0, models: [], error: null };

function priceOf(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function normalize(entry) {
  const id = String(entry?.id || '').trim();
  const inputPrice = priceOf(entry?.pricing?.prompt);
  const outputPrice = priceOf(entry?.pricing?.completion);
  const parameters = Array.isArray(entry?.supported_parameters) ? entry.supported_parameters : [];
  return {
    id: `openrouter/${id}`,
    provider: 'openrouter',
    // The author prefix comes from the API ID, not from a hardcoded provider list.
    section: id.split('/')[0] || 'openrouter',
    gateway: 'openrouter',
    name: String(entry?.name || id),
    description: String(entry?.description || ''),
    free: inputPrice === 0 && outputPrice === 0,
    tools: parameters.includes('tools'),
    context: Number(entry?.context_length) || null,
    inputPrice,
    outputPrice,
    api: 'chat-completions',
    baseUrl: OPENROUTER_API_BASE,
    chatUrl: OPENROUTER_CHAT_URL,
    rawModelId: id
  };
}

export async function listOpenRouterModels(cfg, { force = false } = {}) {
  const ttlMs = cfg?.model?.catalogTtlMs || 3600000;
  if (!force && Date.now() - cache.at < ttlMs && cache.models.length) return cache.models;

  try {
    const res = await fetch(OPENROUTER_MODELS_URL, {
      headers: {
        'user-agent': 'AWSCloudEngineerAgent/0.1 (OpenRouter catalog)',
        accept: 'application/json'
      },
      signal: AbortSignal.timeout(15000)
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const models = (Array.isArray(data?.data) ? data.data : [])
      .filter(entry => entry?.id && typeof entry.id === 'string')
      .map(normalize)
      .sort((a, b) =>
        a.section.localeCompare(b.section)
        || Number(b.free) - Number(a.free)
        || a.name.localeCompare(b.name)
      );

    if (!models.length) throw new Error('Empty catalog');
    cache = { at: Date.now(), models, error: null };
    return models;
  } catch (err) {
    cache = { at: Date.now(), models: [], error: err.message };
    return [];
  }
}

export function openRouterCatalogError() {
  return cache.error;
}

export function resetOpenRouterCatalog() {
  cache = { at: 0, models: [], error: null };
}

export function isOpenRouterModel(id) {
  return /^openrouter\//i.test(String(id || ''));
}

export function openRouterModelId(id) {
  return String(id || '').replace(/^openrouter\//i, '');
}

// Keys copied from chat/email often pick up typographic quotes or line breaks.
// Header values must be ASCII ByteStrings, so normalize before sending.
export function normalizeApiKey(value) {
  return String(value ?? '')
    .trim()
    .replace(/^[\u2018\u2019\u201C\u201D"'`\s]+|[\u2018\u2019\u201C\u201D"'`\s]+$/g, '')
    .replace(/\s+/g, '');
}

export function assertApiKey(value) {
  const key = normalizeApiKey(value);
  if (!key) throw new Error('OpenRouter API key is empty.');
  if (!/^[A-Za-z0-9._-]+$/.test(key)) {
    throw new Error(
      'OpenRouter API key contains invalid characters (smart quotes or spaces). '
      + 'Paste the raw key from https://openrouter.ai/keys.'
    );
  }
  return key;
}

export function openrouterApiKey(cfg) {
  const raw = process.env.OPENROUTER_API_KEY || cfg?.model?.openrouterApiKey || null;
  return raw ? normalizeApiKey(raw) : null;
}

export function openRouterHeaders(apiKey) {
  return {
    'content-type': 'application/json',
    authorization: `Bearer ${assertApiKey(apiKey)}`,
    'HTTP-Referer': 'http://127.0.0.1',
    'X-Title': 'AWS Cloud Engineer Agent'
  };
}

// Used only when the provider is switched without an explicit model choice.
// The candidate is discovered from the live catalog, never from a constant.
export async function defaultOpenRouterModel(cfg) {
  const models = await listOpenRouterModels(cfg);
  return (models.find(model => model.tools && model.free) || models.find(model => model.tools) || models[0])?.id || null;
}
