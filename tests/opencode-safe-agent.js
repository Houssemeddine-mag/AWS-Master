// Regression test for the OpenCode free-tier integration:
// session-level deny lists trigger a false `provider.free-limit`, so the agent
// must use OpenCode's built-in read-only `plan` agent and reject tool parts.

import { loadConfig } from '../server/config.js';
import { chatWithTools, resetZenKeyCache } from '../server/model.js';

const previousFetch = globalThis.fetch;
const previousServiceUrl = process.env.OPENCODE_SERVICE_URL;
const previousServicePassword = process.env.OPENCODE_SERVICE_PASSWORD;
const previousKey = process.env.OPENCODE_API_KEY;
const previousZenKey = process.env.OPENCODE_ZEN_API_KEY;

process.env.OPENCODE_SERVICE_URL = 'http://127.0.0.1:39999';
process.env.OPENCODE_SERVICE_PASSWORD = 'test-password';
delete process.env.OPENCODE_API_KEY;
delete process.env.OPENCODE_ZEN_API_KEY;
resetZenKeyCache();

let sessionBody = null;
let assistantParts = [{ type: 'text', text: '{"ok":true}' }];

globalThis.fetch = async (url, options = {}) => {
  const pathname = new URL(String(url)).pathname;
  const method = options.method || 'GET';

  if (pathname === '/api/info') return json({ data: { version: 'test' } });
  if (pathname === '/api/provider') {
    return json({ data: [{ id: 'opencode', integrationID: 'opencode', settings: { apiKey: 'public' } }] });
  }
  if (pathname === '/api/session' && method === 'POST') {
    sessionBody = JSON.parse(options.body);
    return json({ data: { id: 'safe-session' } });
  }
  if (pathname === '/api/session/safe-session/prompt') return json({ data: {} });
  if (pathname === '/api/experimental/session/safe-session/wait') return empty();
  if (pathname === '/api/session/safe-session/message') {
    return json({ data: [{ type: 'assistant', agent: 'plan', content: assistantParts }] });
  }
  if (pathname === '/api/session/safe-session' && method === 'DELETE') return empty();
  throw new Error(`Unexpected fetch: ${method} ${pathname}`);
};

function empty() {
  return new Response(null, { status: 200 });
}

function json(value) {
  return new Response(JSON.stringify(value), { status: 200, headers: { 'content-type': 'application/json' } });
}

try {
  const cfg = loadConfig();
  cfg.model.provider = 'opencode-zen';
  cfg.model.model = 'opencode/big-pickle';
  cfg.model.fallbackModels = [];

  const reply = await chatWithTools(cfg, {
    messages: [{ role: 'user', content: 'Reply with the test JSON.' }],
    tools: [],
    toolHandler: async () => ({ skipped: true })
  });

  if (reply !== '{"ok":true}') throw new Error(`Unexpected reply: ${reply}`);
  if (!sessionBody) throw new Error('OpenCode session was not created');
  if (sessionBody.agent !== 'plan') throw new Error(`Expected the built-in plan agent, got ${sessionBody.agent}`);
  if ('permissions' in sessionBody) throw new Error('Session deny lists must never be sent on the free tier');
  console.log('[opencode-safe-agent] built-in read-only plan agent PASS');
  console.log('[opencode-safe-agent] no session deny list PASS');

  assistantParts = [
    { type: 'text', text: '{"ok":true}' },
    { type: 'tool', name: 'shell', arguments: { command: 'echo unsafe' } }
  ];
  resetZenKeyCache();
  let blocked = false;
  try {
    await chatWithTools(cfg, {
      messages: [{ role: 'user', content: 'Reply with the test JSON.' }],
      tools: [],
      toolHandler: async () => ({ skipped: true })
    });
  } catch (err) {
    blocked = /refusing unsafe response/i.test(err.message);
  }
  if (!blocked) throw new Error('OpenCode tool-use response was not rejected');
  console.log('[opencode-safe-agent] tool-use response guard PASS');
  console.log('[opencode-safe-agent] ALL PASS');
} finally {
  globalThis.fetch = previousFetch;
  if (previousServiceUrl === undefined) delete process.env.OPENCODE_SERVICE_URL;
  else process.env.OPENCODE_SERVICE_URL = previousServiceUrl;
  if (previousServicePassword === undefined) delete process.env.OPENCODE_SERVICE_PASSWORD;
  else process.env.OPENCODE_SERVICE_PASSWORD = previousServicePassword;
  if (previousKey === undefined) delete process.env.OPENCODE_API_KEY;
  else process.env.OPENCODE_API_KEY = previousKey;
  if (previousZenKey === undefined) delete process.env.OPENCODE_ZEN_API_KEY;
  else process.env.OPENCODE_ZEN_API_KEY = previousZenKey;
  resetZenKeyCache();
}
