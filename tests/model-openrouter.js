// Verifies that OpenRouter models come from the live API catalog, that only the
// bare API model ID is sent to chat completions, and that the key is never
// hardcoded or echoed. No real OpenRouter IDs appear here — the fixtures are
// deliberately fake so the test proves discovery is dynamic.
import fs from 'node:fs';
import { loadConfig } from '../server/config.js';
import { chatWithTools } from '../server/model.js';
import {
  OPENROUTER_MODELS_URL,
  OPENROUTER_CHAT_URL,
  resetOpenRouterCatalog,
  normalizeApiKey,
  assertApiKey,
  openRouterHeaders
} from '../server/openrouter.js';

const previousFetch = globalThis.fetch;
const previousKey = process.env.OPENROUTER_API_KEY;
const previousServiceUrl = process.env.OPENCODE_SERVICE_URL;
const previousServicePassword = process.env.OPENCODE_SERVICE_PASSWORD;
const previousCodeKey = process.env.OPENCODE_API_KEY;
const previousZenKey = process.env.OPENCODE_ZEN_API_KEY;

const catalog = {
  data: [
    {
      id: 'fixture-vendor/alpha-text',
      name: 'Fixture Alpha Text',
      context_length: 128000,
      pricing: { prompt: '0.000001', completion: '0.000002' },
      supported_parameters: ['tools', 'tool_choice']
    },
    {
      id: 'fixture-vendor/beta-free',
      name: 'Fixture Beta Free',
      context_length: 64000,
      pricing: { prompt: '0', completion: '0' },
      supported_parameters: ['tools']
    }
  ]
};

const reply = JSON.stringify({ ok: true, source: 'openrouter' });
const sse = [
  `data: ${JSON.stringify({ choices: [{ delta: { content: reply } }] })}`,
  'data: [DONE]',
  ''
].join('\n\n');

let calls = [];

function makeFetch() {
  return async (url, options = {}) => {
    const target = String(url);
    calls.push({ url: target, options });
    if (target === OPENROUTER_MODELS_URL) {
      return new Response(JSON.stringify(catalog), {
        status: 200, headers: { 'content-type': 'application/json' }
      });
    }
    if (target === OPENROUTER_CHAT_URL) {
      return new Response(sse, {
        status: 200, headers: { 'content-type': 'text/event-stream' }
      });
    }
    throw new Error(`Unexpected network call: ${target}`);
  };
}

function freshConfig() {
  const cfg = loadConfig();
  cfg.model.provider = 'openrouter';
  cfg.model.model = 'opencode/big-pickle';
  cfg.model.fallbackModels = [];
  cfg.model.catalogTtlMs = 0;
  return cfg;
}

function assertChatCall(key, modelId, { expectCatalog = true } = {}) {
  const catalogCall = calls.find(call => call.url === OPENROUTER_MODELS_URL);
  if (expectCatalog && !catalogCall) throw new Error('OpenRouter catalog was not fetched from the API');

  const chatCall = calls.find(call => call.url === OPENROUTER_CHAT_URL);
  if (!chatCall) throw new Error('OpenRouter chat endpoint was not used');

  const body = JSON.parse(chatCall.options.body);
  if (body.model !== modelId) throw new Error(`Expected bare API model ID ${modelId}, got ${body.model}`);
  if (body.stream !== true) throw new Error('Expected streaming OpenRouter request');

  const headers = chatCall.options.headers || {};
  if (headers.authorization !== `Bearer ${key}`) throw new Error('OpenRouter bearer token missing or wrong');
  if (!headers['HTTP-Referer'] || !headers['X-Title']) throw new Error('OpenRouter attribution headers missing');

  if (calls.some(call => call.url.includes('127.0.0.1:59999'))) {
    throw new Error('OpenRouter path attempted to contact the OpenCode service');
  }
}

async function ask(cfg) {
  return chatWithTools(cfg, {
    messages: [{ role: 'user', content: 'Reply with the test JSON.' }],
    tools: []
  });
}

try {
  const source = fs.readFileSync('server/openrouter.js', 'utf8');
  if (/['"](?:openai|anthropic|google|meta-llama|deepseek|mistralai)\//i.test(source)) {
    throw new Error('Hardcoded OpenRouter model ID found in server/openrouter.js');
  }
  console.log('[model-openrouter] no hardcoded OpenRouter model IDs PASS');

  delete process.env.OPENCODE_API_KEY;
  delete process.env.OPENCODE_ZEN_API_KEY;
  process.env.OPENCODE_SERVICE_URL = 'http://127.0.0.1:59999';
  process.env.OPENCODE_SERVICE_PASSWORD = 'unused';
  process.env.OPENROUTER_API_KEY = 'sk-or-env-key';
  globalThis.fetch = makeFetch();
  resetOpenRouterCatalog();
  calls = [];

  const cfg = freshConfig();
  if (await ask(cfg) !== reply) throw new Error('Unexpected reply from OpenRouter path');
  assertChatCall('sk-or-env-key', 'fixture-vendor/beta-free');
  console.log('[model-openrouter] catalog fetched from API PASS');
  console.log('[model-openrouter] dynamic model selection PASS');
  console.log('[model-openrouter] bare API model ID + bearer key PASS');
  console.log('[model-openrouter] no OpenCode fallback PASS');

  // Persisted (gitignored) key works without an environment variable.
  delete process.env.OPENROUTER_API_KEY;
  const persisted = freshConfig();
  persisted.model.openrouterApiKey = 'sk-or-persisted-key';
  persisted.model.model = 'openrouter/fixture-vendor/alpha-text';
  resetOpenRouterCatalog();
  calls = [];
  if (await ask(persisted) !== reply) throw new Error('Unexpected reply from persisted-key path');
  assertChatCall('sk-or-persisted-key', 'fixture-vendor/alpha-text', { expectCatalog: false });
  console.log('[model-openrouter] persisted key path PASS');

  // Missing key fails safely instead of falling back to OpenCode or regex guessing.
  const missing = freshConfig();
  missing.model.openrouterApiKey = '';
  resetOpenRouterCatalog();
  calls = [];
  let message = '';
  try { await ask(missing); } catch (err) { message = err.message; }
  if (!/OpenRouter API key is missing/i.test(message)) {
    throw new Error(`Expected missing-key error, got: ${message}`);
  }
  if (calls.some(call => call.url === OPENROUTER_CHAT_URL)) {
    throw new Error('Chat was attempted without a key');
  }
  console.log('[model-openrouter] missing key fails safely PASS');

  // Smart quotes from copy/paste must never reach a fetch header.
  if (normalizeApiKey('\u2018sk-or-quoted-key\u2019') !== 'sk-or-quoted-key') {
    throw new Error('Surrounding typographic quotes were not stripped');
  }
  const cleanHeaders = openRouterHeaders('\u2018sk-or-quoted-key\u2019');
  if (cleanHeaders.authorization !== 'Bearer sk-or-quoted-key') {
    throw new Error('Quoted key was not normalized for the authorization header');
  }
  for (const [name, value] of Object.entries(cleanHeaders)) {
    if (/[^\x00-\xFF]/.test(value)) throw new Error(`Header ${name} is not a ByteString`);
  }
  let quoteError = '';
  try { assertApiKey('sk-or-bad\u2019key'); } catch (err) { quoteError = err.message; }
  if (!/invalid characters/i.test(quoteError)) throw new Error('Internal smart quote was not rejected clearly');
  console.log('[model-openrouter] smart-quoted key normalized/rejected PASS');

  process.env.OPENROUTER_API_KEY = '\u2018sk-or-env-key\u2019';
  const quotedEnv = freshConfig();
  quotedEnv.model.model = 'openrouter/fixture-vendor/alpha-text';
  resetOpenRouterCatalog();
  calls = [];
  if (await ask(quotedEnv) !== reply) throw new Error('Unexpected reply from quoted env key path');
  assertChatCall('sk-or-env-key', 'fixture-vendor/alpha-text', { expectCatalog: false });
  console.log('[model-openrouter] quoted env key still sends clean bearer PASS');
  console.log('[model-openrouter] ALL PASS');
} finally {
  globalThis.fetch = previousFetch;
  if (previousKey === undefined) delete process.env.OPENROUTER_API_KEY;
  else process.env.OPENROUTER_API_KEY = previousKey;
  if (previousServiceUrl === undefined) delete process.env.OPENCODE_SERVICE_URL;
  else process.env.OPENCODE_SERVICE_URL = previousServiceUrl;
  if (previousServicePassword === undefined) delete process.env.OPENCODE_SERVICE_PASSWORD;
  else process.env.OPENCODE_SERVICE_PASSWORD = previousServicePassword;
  if (previousCodeKey === undefined) delete process.env.OPENCODE_API_KEY;
  else process.env.OPENCODE_API_KEY = previousCodeKey;
  if (previousZenKey === undefined) delete process.env.OPENCODE_ZEN_API_KEY;
  else process.env.OPENCODE_ZEN_API_KEY = previousZenKey;
}
