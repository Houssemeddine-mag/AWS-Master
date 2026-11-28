// Verifies that model planning goes to the OpenCode Zen inference endpoint,
// with the Zen model ID and bearer key — never to the Go gateway.
import { loadConfig } from '../server/config.js';
import { chatWithTools, resetZenKeyCache } from '../server/model.js';

const previousFetch = globalThis.fetch;
const previousKey = process.env.OPENCODE_API_KEY;
const previousZenKey = process.env.OPENCODE_ZEN_API_KEY;
let calls = [];

const catalog = {
  data: [{
    id: 'big-pickle',
    name: 'Big Pickle',
    type: 'chat',
    recommended_api: 'chat-completions',
    capabilities: { tools: { supported: true } },
    limit: { context: 200000 },
    cost: { text: { input: { price: 0 }, output: { price: 0 } } },
    api: {
      'chat-completions': {
        base_url: 'https://opencode.ai/inference/openai/v1',
        sdk: { aisdk: '@ai-sdk/openai-compatible' }
      }
    }
  }]
};

const reply = JSON.stringify({ ok: true, source: 'zen' });
const sse = [
  `data: ${JSON.stringify({ choices: [{ delta: { content: reply } }] })}`,
  'data: [DONE]',
  ''
].join('\n\n');

function makeFetch({ serviceKey = null } = {}) {
  return async (url, options = {}) => {
    const target = String(url);
    calls.push({ url: target, options });

    if (serviceKey && target.endsWith('/api/provider')) {
      return new Response(JSON.stringify({
        data: [{
          id: 'opencode',
          integrationID: 'opencode',
          name: 'OpenCode',
          activation: 'enabled',
          settings: { apiKey: serviceKey, baseURL: 'https://opencode.ai/inference/openai/v1' }
        }]
      }), { status: 200, headers: { 'content-type': 'application/json' } });
    }

    if (target === 'https://opencode.ai/zen/v1/models') {
      return new Response(JSON.stringify(catalog), { status: 200, headers: { 'content-type': 'application/json' } });
    }

    return new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  };
}

function assertZenCall(key) {
  const catalogCall = calls.find(call => call.url === 'https://opencode.ai/zen/v1/models');
  if (catalogCall && catalogCall.url !== 'https://opencode.ai/zen/v1/models') {
    throw new Error(`Wrong Zen catalog URL: ${catalogCall.url}`);
  }

  const chatCall = calls.find(call => call.url === 'https://opencode.ai/inference/openai/v1/chat/completions');
  if (!chatCall) throw new Error('Zen chat endpoint was not used');

  if (calls.some(call => /\/inference\/go(?:\/|$)/i.test(call.url))) {
    throw new Error('Go gateway was contacted');
  }

  const body = JSON.parse(chatCall.options.body);
  if (body.model !== 'big-pickle') throw new Error(`Wrong model sent to Zen: ${body.model}`);
  if (body.stream !== true) throw new Error('Expected streaming Zen request');
  if (chatCall.options.headers.authorization !== `Bearer ${key}`) {
    throw new Error('Zen bearer token missing or wrong');
  }
}

async function ask(cfg, logs) {
  return chatWithTools(cfg, {
    messages: [{ role: 'user', content: 'Reply with the test JSON.' }],
    tools: [],
    logger: message => logs.push(message)
  });
}

try {
  // Scenario 1: explicit environment key.
  globalThis.fetch = makeFetch();
  delete process.env.OPENCODE_ZEN_API_KEY;
  process.env.OPENCODE_API_KEY = 'oc_sk_env';
  resetZenKeyCache();
  calls = [];

  const cfg = loadConfig();
  cfg.model.provider = 'opencode-zen';
  cfg.model.model = 'opencode/big-pickle';
  cfg.model.fallbackModels = [];

  const logs1 = [];
  if (await ask(cfg, logs1) !== reply) throw new Error('Unexpected reply from env-key path');
  assertZenCall('oc_sk_env');
  if (!logs1.some(line => line.includes('Zen direct'))) throw new Error('Zen direct path was not logged');

  console.log('[model-zen] direct Zen endpoint PASS');
  console.log('[model-zen] bare model id + bearer key PASS');
  console.log('[model-zen] no Go gateway PASS');

  // Scenario 2: key connected inside OpenCode, discovered from its provider config.
  delete process.env.OPENCODE_API_KEY;
  delete process.env.OPENCODE_ZEN_API_KEY;
  resetZenKeyCache();
  globalThis.fetch = makeFetch({ serviceKey: 'oc_sk_from_opencode' });
  calls = [];

  const logs2 = [];
  if (await ask(cfg, logs2) !== reply) throw new Error('Unexpected reply from OpenCode-connected key path');
  assertZenCall('oc_sk_from_opencode');
  if (!calls.some(call => call.url.endsWith('/api/provider'))) {
    throw new Error('OpenCode provider config was not checked for the Zen key');
  }
  if (!logs2.some(line => line.includes('Zen direct'))) throw new Error('Discovered key did not activate Zen direct');

  console.log('[model-zen] OpenCode-connected Zen key auto-discovery PASS');
  console.log('[model-zen] ALL PASS');
} finally {
  globalThis.fetch = previousFetch;
  if (previousKey === undefined) delete process.env.OPENCODE_API_KEY;
  else process.env.OPENCODE_API_KEY = previousKey;
  if (previousZenKey === undefined) delete process.env.OPENCODE_ZEN_API_KEY;
  else process.env.OPENCODE_ZEN_API_KEY = previousZenKey;
}
