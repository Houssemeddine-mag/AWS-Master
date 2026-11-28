// Model layer:
//   - "opencode-zen": OpenCode Zen direct inference at /inference/openai/v1/chat/completions.
//   - fallback: the official locally registered OpenCode client for free-tier models.
//   - "openrouter" / any OpenAI-compatible endpoint: streaming /chat/completions with tool calls.
// The Go gateway (/inference/go) is never used. Only model usage may cost money;
// all local infrastructure stays free.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  getZenFreeAlternatives,
  zenApiKey,
  zenChatUrlFor,
  zenModelId,
  assertZenUrl,
  isZenModel
} from './zen.js';
import {
  listOpenRouterModels,
  openrouterApiKey,
  openRouterModelId,
  openRouterHeaders,
  isOpenRouterModel,
  defaultOpenRouterModel,
  OPENROUTER_CHAT_URL
} from './openrouter.js';

const OPENCODE_USER = 'opencode';
// OpenCode's built-in `plan` agent is read-only (except its own plan files).
// Session-level deny lists trigger a false `provider.free-limit` response on the
// free tier, so use the built-in safe agent instead of sending permissions.
const OPENCODE_NO_TOOL_AGENT = 'plan';

function serviceCandidates() {
  const home = os.homedir();
  const stateHome = process.env.XDG_STATE_HOME || path.join(home, '.local', 'state');
  return [
    path.join(stateHome, 'opencode', 'service.json'),
    path.join(home, '.config', 'opencode', 'service.json')
  ];
}

export function discoverOpencodeService() {
  if (process.env.OPENCODE_SERVICE_URL && process.env.OPENCODE_SERVICE_PASSWORD) {
    return {
      url: process.env.OPENCODE_SERVICE_URL.replace(/\/$/, ''),
      password: process.env.OPENCODE_SERVICE_PASSWORD,
      source: 'environment'
    };
  }

  for (const file of serviceCandidates()) {
    try {
      if (!fs.existsSync(file)) continue;
      const data = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (data?.url && data?.password) {
        return { url: String(data.url).replace(/\/$/, ''), password: String(data.password), source: file };
      }
    } catch { /* try next candidate */ }
  }
  return null;
}

let autoStartAttempt = { at: 0, started: false, error: null, output: '', status: null };
let cliProbe = { at: 0, data: null };

function cleanCliOutput(text) {
  return String(text || '')
    .replace(/\x1b\[[0-9;]*[A-Za-z]/g, ' ')
    .replace(/[\u2800-\u28FF\u2580-\u259F]/g, ' ')
    .replace(/\r/g, '\n')
    .split('\n')
    .map(line => line.trim())
    .filter(line => /[A-Za-z0-9]/.test(line) && !/^https?:\/\//.test(line))
    .join(' ')
    .replace(/\s+/g, ' ')
    .slice(0, 400);
}

function looksLikeLegacyOpencodeHelp(output) {
  return /Commands:/i.test(output)
    && /(opencode tui|opencode run|opencode completion)/i.test(output)
    && !/\bservice\b/i.test(output);
}

async function serviceResponds(service) {
  if (!service?.url || !service?.password) return false;
  try {
    const auth = Buffer.from(`${OPENCODE_USER}:${service.password}`).toString('base64');
    const res = await fetch(`${service.url}/api/info`, {
      headers: { authorization: `Basic ${auth}` },
      signal: AbortSignal.timeout(2500)
    });
    return res.ok;
  } catch {
    return false;
  }
}

export function opencodeCliDiagnostic() {
  if (cliProbe.data && Date.now() - cliProbe.at < 60000) return cliProbe.data;

  let data;
  try {
    const result = spawnSync('opencode', ['--version'], {
      shell: true,
      windowsHide: true,
      encoding: 'utf8',
      timeout: 10000
    });
    const output = `${result.stdout || ''}${result.stderr || ''}`.trim();
    const useful = cleanCliOutput(output);
    if (result.error) throw result.error;
    if (result.status !== 0 && result.status !== null) {
      throw new Error(useful || `exit ${result.status}`);
    }
    data = { installed: true, version: useful.split(' ').slice(0, 6).join(' ') || 'unknown', error: null };
  } catch (err) {
    data = { installed: false, version: null, error: err.message };
  }

  cliProbe = { at: Date.now(), data };
  return data;
}

export function opencodeDiagnostics() {
  return {
    serviceUrl: opencodeServiceUrl(),
    autoStartError: autoStartAttempt.error,
    autoStartOutput: autoStartAttempt.output,
    autoStartStatus: autoStartAttempt.status,
    needsV2Upgrade: looksLikeLegacyOpencodeHelp(autoStartAttempt.output),
    cli: opencodeCliDiagnostic()
  };
}

// OpenCode free-tier chat models only work through the official local client.
// If the CLI is installed but the shared service has never been started, start
// it automatically instead of asking for a paid Console key.
export async function ensureOpencodeService({ logger } = {}) {
  const existing = discoverOpencodeService();
  if (existing && await serviceResponds(existing)) {
    autoStartAttempt.error = null;
    return existing;
  }

  const now = Date.now();
  if (autoStartAttempt.started && now - autoStartAttempt.at < 30000) {
    const cached = discoverOpencodeService();
    return cached && await serviceResponds(cached) ? cached : null;
  }

  let startOutput = '';
  let startStatus = null;
  autoStartAttempt = { at: now, started: true, error: null, output: '', status: null };

  try {
    const result = spawnSync('opencode', ['service', 'start'], {
      shell: true,
      windowsHide: true,
      encoding: 'utf8',
      timeout: 15000
    });
    startOutput = cleanCliOutput(`${result.stdout || ''}${result.stderr || ''}`);
    startStatus = result.status;
    autoStartAttempt.output = startOutput;
    autoStartAttempt.status = startStatus;
    if (result.error) throw result.error;
  } catch (err) {
    autoStartAttempt.error = startOutput ? `${err.message}: ${startOutput}` : err.message;
    logger?.(`model: could not auto-start OpenCode service (${autoStartAttempt.error})`);
    return null;
  }

  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    const service = discoverOpencodeService();
    if (service && await serviceResponds(service)) {
      autoStartAttempt.error = null;
      autoStartAttempt.output = startOutput;
      autoStartAttempt.status = startStatus;
      return service;
    }
    await new Promise(resolve => setTimeout(resolve, 200));
  }

  if (looksLikeLegacyOpencodeHelp(startOutput)) {
    autoStartAttempt.error =
      'Installed OpenCode is V1/legacy and has no `service start` command. Upgrade to V2: '
      + 'npm uninstall -g opencode @opencode/cli && npm install -g @opencode/cli';
  } else {
    const reasons = [];
    if (startStatus !== 0 && startStatus !== null) reasons.push(`exit ${startStatus}`);
    if (startOutput) reasons.push(startOutput);
    if (!reasons.length) reasons.push('service did not become ready');
    autoStartAttempt.error = reasons.join(' — ');
  }
  logger?.(`model: OpenCode service unavailable (${autoStartAttempt.error})`);
  return null;
}

export function opencodeServiceUrl() {
  return discoverOpencodeService()?.url || null;
}

// OpenCode stores a connected Zen key on its "opencode" provider. The value is
// the literal "public" when only the logged-in free tier is available.
let zenKeyCache = { at: 0, key: null };

export function resetZenKeyCache() {
  zenKeyCache = { at: 0, key: null };
}

async function discoverZenApiKeyFromService(cfg) {
  if (Date.now() - zenKeyCache.at < 300000) return zenKeyCache.key;
  let key = null;
  try {
    const data = await opencodeRequest(cfg, '/api/provider');
    const provider = (data?.data || []).find(item => item?.id === 'opencode' || item?.integrationID === 'opencode');
    const raw = String(provider?.settings?.apiKey || '').trim();
    if (raw && raw.toLowerCase() !== 'public' && raw.length >= 8) key = raw;
  } catch { /* no connected Zen key available from the service */ }
  zenKeyCache = { at: Date.now(), key };
  return key;
}

export async function resolveZenApiKey(cfg) {
  return zenApiKey(cfg) || await discoverZenApiKeyFromService(cfg);
}

export function isOpenRouterProvider(cfg) {
  return cfg?.model?.provider === 'openrouter' || isOpenRouterModel(cfg?.model?.model);
}

export async function listModelsForProvider(cfg) {
  if (isOpenRouterProvider(cfg)) return listOpenRouterModels(cfg);
  return null;
}

export async function modelGatewayAsync(cfg) {
  if (isOpenRouterProvider(cfg)) return 'openrouter';
  if (isZenProvider(cfg)) return await resolveZenApiKey(cfg) ? 'zen-direct' : 'opencode-client';
  if (cfg.model.provider === 'opencode') return 'opencode-client';
  return 'openai-compatible';
}

function isZenProvider(cfg) {
  return cfg.model.provider === 'opencode-zen' || cfg.model.provider === 'zen'
    || Boolean(zenApiKey(cfg)) || isZenModel(cfg.model.model);
}

export function isModelConfigured(cfg) {
  if (isOpenRouterProvider(cfg)) return Boolean(openrouterApiKey(cfg));
  if (isZenProvider(cfg) || cfg.model.provider === 'opencode') {
    return Boolean(zenApiKey(cfg) || discoverOpencodeService());
  }
  return Boolean(process.env[cfg.model.apiKeyEnv] || cfg.model.apiKey);
}

export function modelGateway(cfg) {
  if (isOpenRouterProvider(cfg)) return 'openrouter';
  if (isZenProvider(cfg)) return zenApiKey(cfg) ? 'zen-direct' : 'opencode-client';
  if (cfg.model.provider === 'opencode') return 'opencode-client';
  return 'openai-compatible';
}

function withTimeout(signal, ms) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  const forward = () => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', forward, { once: true });
  }
  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', forward);
    }
  };
}

function modelRef(value, fallbackProvider) {
  const raw = String(value || '').trim();
  const slash = raw.indexOf('/');
  if (slash > 0) return { providerID: raw.slice(0, slash), id: raw.slice(slash + 1) };
  return { providerID: fallbackProvider || 'opencode', id: raw };
}

async function opencodeRequest(cfg, route, { method = 'GET', body, signal } = {}) {
  const service = discoverOpencodeService();
  if (!service) throw new Error('OpenCode service not found. Run `opencode service status` or set OPENCODE_SERVICE_URL/PASSWORD.');

  const auth = Buffer.from(`${OPENCODE_USER}:${service.password}`).toString('base64');
  const timed = withTimeout(signal, cfg.model.timeoutMs || 60000);
  try {
    const res = await fetch(`${service.url}${route}`, {
      method,
      headers: {
        authorization: `Basic ${auth}`,
        ...(body !== undefined ? { 'content-type': 'application/json' } : {})
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: timed.signal
    });

    const text = await res.text();
    let parsed = null;
    try { parsed = text ? JSON.parse(text) : null; } catch { parsed = { raw: text.slice(0, 500) }; }

    if (!res.ok) {
      const message = parsed?.message || parsed?.error || text.slice(0, 300);
      throw new Error(`OpenCode ${method} ${route}: HTTP ${res.status} ${message}`);
    }
    return parsed;
  } finally {
    timed.cleanup();
  }
}

function compact(value, max = 4000) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function extractPromptAndBase(messages) {
  const user = String([...messages].reverse().find(m => m.role === 'user')?.content || '');
  const marker = '\nInitial heuristic plan:';
  const split = user.indexOf(marker);
  const requestPart = split === -1 ? user : user.slice(0, split);
  const rest = split === -1 ? '' : user.slice(split + marker.length);

  let base = {};
  try {
    const end = rest.indexOf('\nUse tools');
    const jsonText = (end === -1 ? rest : rest.slice(0, end)).trim();
    if (jsonText) base = JSON.parse(jsonText);
  } catch { /* keep empty base */ }

  const prefix = 'User request:';
  const request = requestPart.startsWith(prefix) ? requestPart.slice(prefix.length) : requestPart;
  return { request: request.trim(), base };
}

async function gatherContext(cfg, { messages, tools, toolHandler }) {
  const { request, base } = extractPromptAndBase(messages);
  const rule = base.matchedRule || 'small-api';

  let browserState = null;
  try {
    browserState = toolHandler ? await toolHandler('get_browser_state', {}) : null;
  } catch { /* state stays unavailable */ }
  const region = browserState?.region || null;

  const jobs = [
    ['browser state', 'get_browser_state', {}],
    ['allowed UI actions', 'list_actions', {}],
    ['AWS docs', 'search_aws_docs', { query: request, topK: 3 }],
    ['AWS updates', 'get_recent_aws_updates', { limit: 3 }],
    ['verified price', region ? 'quote_cost' : null, region ? { rule, region } : null]
  ];

  const sections = [];
  for (const [label, name, args] of jobs) {
    if (!name) {
      sections.push(`${label}: unavailable (no console region was supplied by the extension)`);
      continue;
    }
    try {
      const result = toolHandler ? await toolHandler(name, args) : { error: 'No tool handler' };
      sections.push(`${label}:\n${compact(result)}`);
    } catch (err) {
      sections.push(`${label}: unavailable (${err.message})`);
    }
  }

  const toolNames = (tools || []).map(t => t.function?.name).filter(Boolean).join(', ');
  sections.push(`available tool adapters: ${toolNames || 'none'}`);
  return sections.join('\n\n');
}

function assistantText(message) {
  if (!message || message.type !== 'assistant') return '';
  const content = Array.isArray(message.content) ? message.content : [];
  return content
    .filter(part => part?.type === 'text' && typeof part.text === 'string')
    .map(part => part.text)
    .join('\n')
    .trim();
}

function assistantToolUse(items) {
  return (items || []).some(item => {
    if (item?.type !== 'assistant') return false;
    const content = Array.isArray(item.content) ? item.content : [];
    return content.some(part => {
      const type = String(part?.type || '').toLowerCase();
      return type.includes('tool') || type === 'function_call';
    });
  });
}

function opencodeFailure(items) {
  for (const item of items || []) {
    const error = item?.error;
    if (!error) continue;
    const retryHours = error.retryAfterMs ? ` (retry in ~${(error.retryAfterMs / 3600000).toFixed(1)}h)` : '';
    return new Error(`OpenCode ${error.type || 'error'}: ${error.message || 'model failed'}${retryHours}`);
  }
  return null;
}

async function opencodeChat(cfg, { messages, tools, toolHandler, onDelta, signal, model } = {}) {
  const context = await gatherContext(cfg, { messages, tools, toolHandler });
  const conversation = messages
    .map(m => `${String(m.role || 'user').toUpperCase()}:\n${m.content}`)
    .join('\n\n');

  const prompt = [
    conversation,
    '',
    'LIVE CONTEXT (already gathered by the host; you do NOT need to call tools):',
    context,
    '',
    'HARD REQUIREMENTS:',
    '- Do NOT call any tools. Do NOT read or write files. Do NOT run shell commands.',
    '- Do NOT create or update OpenCode plan files.',
    '- Do NOT execute AWS actions. Only produce a plan.',
    '- Reply with exactly one JSON object and nothing else — no markdown, no prose before or after.'
  ].join('\n');

  const ref = modelRef(model || cfg.model.model, 'opencode');
  if (ref.providerID === 'opencode-zen' || ref.providerID === 'zen') ref.providerID = 'opencode';
  const created = await opencodeRequest(cfg, '/api/session', {
    method: 'POST',
    signal,
    body: {
      title: 'AWS cloud engineer plan',
      model: ref,
      agent: OPENCODE_NO_TOOL_AGENT
    }
  });
  const sessionID = created?.data?.id;
  if (!sessionID) throw new Error(`OpenCode session create returned no id: ${compact(created)}`);

  try {
    await opencodeRequest(cfg, `/api/session/${encodeURIComponent(sessionID)}/prompt`, {
      method: 'POST',
      signal,
      body: { text: prompt, resume: true }
    });

    await opencodeRequest(cfg, `/api/experimental/session/${encodeURIComponent(sessionID)}/wait`, {
      method: 'POST',
      signal
    });

    const reply = await opencodeRequest(cfg, `/api/session/${encodeURIComponent(sessionID)}/message`, {
      signal
    });
    const items = Array.isArray(reply?.data) ? reply.data : [];

    const failure = opencodeFailure(items);
    if (failure) throw failure;
    if (assistantToolUse(items)) throw new Error('OpenCode attempted tool use; refusing unsafe response.');

    const text = items
      .map(assistantText)
      .find(Boolean);

    if (!text) throw new Error(`OpenCode returned no assistant text: ${compact(reply)}`);
    onDelta?.(text);
    return { content: text, toolCalls: [] };
  } finally {
    // Best-effort cleanup; a leftover session is harmless.
    try {
      await opencodeRequest(cfg, `/api/session/${encodeURIComponent(sessionID)}`, { method: 'DELETE', signal });
    } catch { /* ignore */ }
  }
}

function parseSse(buffer) {
  const events = [];
  const parts = buffer.split('\n');
  const rest = parts.pop() || '';
  for (const line of parts) {
    if (!line.startsWith('data:')) continue;
    const payload = line.slice(5).trim();
    if (payload && payload !== '[DONE]') events.push(payload);
  }
  return { events, rest };
}

async function streamCompletion(cfg, { messages, tools, onDelta, signal, model } = {}) {
  const selected = model || cfg.model.model;
  const openrouter = isOpenRouterProvider(cfg) || isOpenRouterModel(selected);
  const zen = !openrouter && (isZenProvider(cfg) || isZenModel(selected));
  let url;
  let apiKey;
  let requestModel;
  let headers;

  if (openrouter) {
    apiKey = openrouterApiKey(cfg);
    if (!apiKey) {
      throw new Error('OpenRouter API key is missing. Paste it in the terminal model menu with Provider set to OpenRouter.');
    }
    url = OPENROUTER_CHAT_URL;
    requestModel = openRouterModelId(selected);
    headers = openRouterHeaders(apiKey);
  } else if (zen) {
    apiKey = await resolveZenApiKey(cfg);
    if (!apiKey) throw new Error('No Zen key found. Connect OpenCode Zen or set OPENCODE_API_KEY.');
    url = await zenChatUrlFor(cfg, selected);
    requestModel = zenModelId(selected);
  } else {
    apiKey = process.env[cfg.model.apiKeyEnv] || cfg.model.apiKey;
    if (!apiKey) throw new Error(`Set ${cfg.model.apiKeyEnv} to enable model planning.`);
    url = `${String(cfg.model.baseUrl || '').replace(/\/$/, '')}/chat/completions`;
    requestModel = selected;
  }
  assertZenUrl(url);
  if (!headers) {
    headers = {
      'content-type': 'application/json',
      authorization: `Bearer ${apiKey}`
    };
  }

  const timed = withTimeout(signal, cfg.model.timeoutMs || 60000);
  try {
    let res;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          model: requestModel,
          messages,
          ...(tools?.length ? { tools, tool_choice: 'auto' } : {}),
          stream: true
        }),
        signal: timed.signal
      });
    } catch (err) {
      if (/ByteString|greater than 255/i.test(err?.message || '')) {
        throw new Error('Model request header contains invalid characters. Paste the raw OpenRouter key without smart quotes.');
      }
      throw err;
    }

    if (!res.ok || !res.body) throw new Error(`Model API ${res.status}: ${(await res.text()).slice(0, 300)}`);

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let content = '';
    const calls = new Map();

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const parsed = parseSse(buffer);
      buffer = parsed.rest;

      for (const payload of parsed.events) {
        let chunk;
        try { chunk = JSON.parse(payload); } catch { continue; }
        const delta = chunk.choices?.[0]?.delta || {};

        if (delta.content) {
          content += delta.content;
          onDelta?.(delta.content);
        }

        for (const part of delta.tool_calls || []) {
          const index = part.index ?? 0;
          const call = calls.get(index) || { id: '', name: '', arguments: '' };
          if (part.id) call.id = part.id;
          if (part.function?.name) call.name += part.function.name;
          if (part.function?.arguments) call.arguments += part.function.arguments;
          calls.set(index, call);
        }
      }
    }

    const toolCalls = Array.from(calls.values()).map(call => {
      let args = {};
      try { args = call.arguments ? JSON.parse(call.arguments) : {}; } catch { args = {}; }
      return { id: call.id || `call_${Math.random().toString(36).slice(2)}`, name: call.name, args };
    });

    return { content, toolCalls };
  } finally {
    timed.cleanup();
  }
}

async function runToolLoop(cfg, { messages, tools, onDelta, toolHandler, maxTurns = 4, signal, model } = {}) {
  const convo = [...messages];

  for (let turn = 0; turn < maxTurns; turn++) {
    const { content, toolCalls } = await streamCompletion(cfg, {
      messages: convo,
      tools,
      onDelta,
      signal,
      model
    });

    if (!toolCalls.length) return content;

    convo.push({
      role: 'assistant',
      content: content || null,
      tool_calls: toolCalls.map(call => ({
        id: call.id,
        type: 'function',
        function: { name: call.name, arguments: JSON.stringify(call.args) }
      }))
    });

    for (const call of toolCalls) {
      let result;
      try {
        result = toolHandler ? await toolHandler(call.name, call.args) : { error: 'No tool handler' };
      } catch (err) {
        result = { error: err.message };
      }
      convo.push({
        role: 'tool',
        tool_call_id: call.id,
        content: JSON.stringify(result)
      });
    }
  }

  throw new Error('Model exceeded tool-call turn limit');
}

export async function chatWithTools(cfg, {
  messages,
  tools,
  onDelta,
  toolHandler,
  maxTurns = 4,
  signal,
  logger
} = {}) {
  if (isOpenRouterProvider(cfg)) {
    let selected = cfg.model.model;
    if (!isOpenRouterModel(selected)) {
      selected = await defaultOpenRouterModel(cfg);
      if (!selected) throw new Error('OpenRouter catalog unavailable. Check network access and try again.');
      cfg.model.model = selected;
    }
    if (!openrouterApiKey(cfg)) {
      throw new Error('OpenRouter API key is missing. Paste it in the terminal model menu with Provider set to OpenRouter.');
    }
    return runToolLoop(cfg, { messages, tools, onDelta, toolHandler, maxTurns, signal, model: selected });
  }

  const zenProvider = isZenProvider(cfg);

  if (zenProvider || cfg.model.provider === 'opencode') {
    const configuredFallbacks = cfg.model.fallbackModels?.length
      ? cfg.model.fallbackModels
      : await getZenFreeAlternatives(cfg, cfg.model.model, 20);
    const attempts = [...new Set([cfg.model.model, ...configuredFallbacks])];
    let lastError;

    // Preferred path: direct OpenCode Zen inference. Never /inference/go.
    const zenKey = zenProvider ? await resolveZenApiKey(cfg) : null;
    if (zenProvider && zenKey) {
      for (const model of attempts) {
        try {
          const content = await runToolLoop(cfg, { messages, tools, onDelta, toolHandler, maxTurns, signal, model });
          logger?.(`model: used ${model} (Zen direct)`);
          return content;
        } catch (err) {
          lastError = err;
          logger?.(`model: ${model} unavailable on Zen direct (${err.message})`);
        }
      }
    } else if (zenProvider) {
      logger?.('model: no OPENCODE_API_KEY; using the official OpenCode client (not Go)');
    }

    // Free-tier models require the official OpenCode client. If OpenCode is
    // installed but its background service has not started yet, start it here.
    // That local service is not the Go gateway.
    const service = await ensureOpencodeService({ logger });
    if (service) {
      for (const model of attempts) {
        try {
          const { content } = await opencodeChat(cfg, { messages, tools, toolHandler, onDelta, signal, model });
          logger?.(`model: used ${model} (official OpenCode client, not Go)`);
          return content;
        } catch (err) {
          lastError = err;
          logger?.(`model: ${model} unavailable via OpenCode client (${err.message})`);
        }
      }
    }

    const diag = opencodeDiagnostics();
    const reasons = [];
    if (diag.cli.installed) reasons.push(`OpenCode CLI ${diag.cli.version}`);
    if (!diag.cli.installed) reasons.push(`OpenCode CLI not found (${diag.cli.error})`);
    if (diag.needsV2Upgrade && !/Upgrade to V2/i.test(diag.autoStartError || '')) {
      reasons.push('installed OpenCode is V1/legacy; upgrade to V2');
    }
    if (diag.autoStartError) reasons.push(`OpenCode auto-start failed (${diag.autoStartError})`);
    else if (!diag.serviceUrl) reasons.push('OpenCode service was not found');
    if (lastError) reasons.push(`model error: ${lastError.message}`);
    const detail = reasons.length ? ` ${reasons.join('; ')}.` : '';
    throw new Error(
      'No usable OpenCode model. Free models require the local OpenCode client; there is no Go-gateway fallback.' + detail
    );
  }

  return runToolLoop(cfg, { messages, tools, onDelta, toolHandler, maxTurns, signal });
}

export async function streamChat(cfg, options = {}) {
  return chatWithTools(cfg, options);
}
