import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { WebSocketServer } from 'ws';
import { loadConfig, paths, saveLocalConfig } from './config.js';
import { Bridge } from './bridge.js';
import { createPlan } from './planner.js';
import { interpretPrompt } from './intent.js';
import { executePlan } from './executor.js';
import { recordAnswers, pendingQuestionForModel, userAnswersOnly } from './guidance.js';
import { ConversationMemory } from './memory.js';
import { listActions, getAction } from './actions/registry.js';
import { ensureDocsFresh, enrichPlan, searchDocs, docsStats, recentUpdates } from './docs/index.js';
import { verifyPlanCost } from './cost/verify.js';
import { audit, readAudit } from './audit.js';
import { spendLimitFor, checkSpendCap } from './policy.js';
import { isModelConfigured, opencodeServiceUrl, modelGatewayAsync, resolveZenApiKey, ensureOpencodeService, opencodeDiagnostics } from './model.js';
import { consoleTargetForDecision, formatAnswer } from './conversation.js';
import { listZenModels, isZenModel, ZEN_MODELS_URL, ZEN_CHAT_URL, ZEN_API_BASE, assertZenUrl } from './zen.js';
import {
  listOpenRouterModels,
  openRouterCatalogError,
  openrouterApiKey,
  assertApiKey,
  isOpenRouterModel,
  defaultOpenRouterModel,
  OPENROUTER_MODELS_URL,
  OPENROUTER_CHAT_URL,
  OPENROUTER_API_BASE,
  OPENROUTER_CATALOG_NAME
} from './openrouter.js';

const cfg = loadConfig();
const bridge = new Bridge({ maxLogLines: cfg.observer.maxLogLines });
const plans = new Map();
const runningPlans = new Set();
const memory = new ConversationMemory();
const silentLogger = () => {};
const internalLogger = message => bridge.debug('internal', message);
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
let lastStateLog = '';
let latestPlanId = null;

function activeProvider() {
  return cfg.model.provider === 'openrouter' || isOpenRouterModel(cfg.model.model) ? 'openrouter' : 'zen';
}
const APPROVAL_WORDS = new Set([
  'yes', 'ok', 'okay', 'approve', 'approved', 'go ahead', 'do it', 'execute', 'confirm'
]);

function broadcastCancelled(plan, message) {
  if (plan.cancelBroadcast) return;
  plan.cancelBroadcast = true;
  bridge.broadcastTerminal('cancelled', { planId: plan.id, message });
}

function stopWorkflow(plan) {
  plan.cancelled = true;
  plan.status = 'cancelled';
  plan.pendingQuestion = null;
  latestPlanId = null;
  broadcastCancelled(plan, 'Workflow stopped. No further browser commands were sent.');
}

const STATIC = {
  '/terminal': { file: 'terminal.html', type: 'text/html; charset=utf-8' },
  '/terminal.js': { file: 'terminal.js', type: 'text/javascript; charset=utf-8' }
};

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${cfg.host}:${cfg.port}`);

  if (req.method === 'GET' && url.pathname === '/health') {
    return json(res, 200, {
      ok: true,
      browserConnected: !!bridge.extension,
      browserTabId: bridge.browserTab?.tabId ?? null,
      browserTabUrl: bridge.browserTab?.url || bridge.state?.url || null,
      region: bridge.state?.region || null,
      resources: bridge.state?.resources?.length || 0,
      uptimeSec: Math.round(process.uptime())
    });
  }

  if (req.method === 'GET' && url.pathname === '/api/state') {
    return json(res, 200, bridge.state || { message: 'No state yet' });
  }

  if (req.method === 'POST' && url.pathname === '/api/state/refresh') {
    try {
      const state = await bridge.request('getState', {}, 15000);
      bridge.setState(state);
      return json(res, 200, state);
    } catch (err) {
      return json(res, 503, { error: err.message });
    }
  }

  if (req.method === 'GET' && url.pathname === '/api/account/overview') {
    return json(res, 200, bridge.accountOverview());
  }

  if (req.method === 'POST' && url.pathname === '/api/answer') {
    let body;
    try { body = await readBody(req); } catch { return json(res, 400, { error: 'Invalid JSON body' }); }
    const outcome = await answerPlan(body || {});
    return json(res, outcome.statusCode, outcome.data);
  }

  if (req.method === 'GET' && url.pathname === '/api/browser/status') {
    return json(res, 200, {
      connected: Boolean(bridge.extension),
      tab: bridge.browserTab || null,
      state: bridge.state
        ? {
            url: bridge.state.url,
            title: bridge.state.title,
            service: bridge.state.service,
            region: bridge.state.region,
            account: bridge.state.account,
            resources: (bridge.state.resources || []).length,
            ts: bridge.state.ts
          }
        : null
    });
  }

  if (req.method === 'POST' && url.pathname === '/api/browser/scan') {
    try {
      const result = await bridge.request('scan', {}, 15000);
      return json(res, result?.ok === false ? 404 : 200, { ok: Boolean(result?.ok), ...result });
    } catch (err) {
      return json(res, 503, { ok: false, error: err.message });
    }
  }

  if (req.method === 'GET' && url.pathname === '/api/browser/cloudshell-output') {
    try {
      const result = await bridge.request('cloudshellOutput', {}, 15000);
      return json(res, 200, result || {});
    } catch (err) {
      return json(res, 503, { ok: false, error: err.message });
    }
  }

  if (req.method === 'GET' && url.pathname === '/api/browser/cloudshell-target') {
    try {
      const result = await bridge.request('cloudshellTarget', {}, 15000);
      return json(res, 200, result || {});
    } catch (err) {
      return json(res, 503, { ok: false, error: err.message });
    }
  }

  if (req.method === 'GET' && url.pathname === '/api/browser/diagnose-cloudshell') {
    try {
      const result = await bridge.request('cloudshellDiagnose', {}, 15000);
      return json(res, 200, result || {});
    } catch (err) {
      return json(res, 503, { ok: false, error: err.message });
    }
  }

  if (req.method === 'GET' && url.pathname === '/api/logs') {
    return json(res, 200, bridge.recentLogs(Number(url.searchParams.get('n')) || 100));
  }

  if (req.method === 'POST' && url.pathname === '/api/logs/clear') {
    bridge.clearLogs();
    return json(res, 200, { ok: true });
  }

  if (req.method === 'POST' && url.pathname === '/api/open-terminal') {
    import('./open-terminal.js').then(() => json(res, 200, { ok: true })).catch(err => json(res, 500, { error: err.message }));
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/actions') {
    return json(res, 200, listActions());
  }

  if (req.method === 'GET' && url.pathname === '/api/docs/search') {
    const query = url.searchParams.get('q') || '';
    return json(res, 200, searchDocs(cfg, query, Number(url.searchParams.get('k')) || 5));
  }

  if (req.method === 'GET' && url.pathname === '/api/docs/updates') {
    return json(res, 200, recentUpdates(cfg, Number(url.searchParams.get('n')) || 10));
  }

  if (req.method === 'GET' && url.pathname === '/api/docs/stats') {
    return json(res, 200, docsStats(cfg));
  }

  if (req.method === 'POST' && url.pathname === '/api/docs/refresh') {
    ensureDocsFresh(cfg, { force: true, logger: internalLogger })
      .then(result => json(res, 200, result))
      .catch(err => json(res, 500, { error: err.message }));
    return;
  }

  if (req.method === 'GET' && url.pathname === '/api/cost') {
    const plan = plans.get(url.searchParams.get('id'));
    if (!plan) return json(res, 404, { error: 'Unknown plan' });
    return json(res, 200, plan.costVerified || { status: 'unavailable' });
  }

  if (req.method === 'POST' && url.pathname === '/api/cost/verify') {
    let body;
    try { body = await readBody(req); } catch { return json(res, 400, { error: 'Invalid JSON body' }); }
    const plan = plans.get(body?.id);
    if (!plan) return json(res, 404, { error: 'Unknown plan' });
    await verifyPlanCost(cfg, plan, internalLogger);
    return json(res, 200, plan.costVerified);
  }

  if (req.method === 'GET' && url.pathname === '/api/models') {
    if (activeProvider() === 'openrouter') {
      const models = await listOpenRouterModels(cfg);
      return json(res, 200, {
        catalog: OPENROUTER_CATALOG_NAME,
        catalogUrl: OPENROUTER_MODELS_URL,
        inferenceUrl: OPENROUTER_CHAT_URL,
        provider: 'openrouter',
        gateway: 'openrouter',
        keyConfigured: Boolean(openrouterApiKey(cfg)),
        configured: isModelConfigured(cfg),
        selected: cfg.model.model,
        catalogError: openRouterCatalogError(),
        models
      });
    }

    const models = await listZenModels(cfg);
    const key = await resolveZenApiKey(cfg);
    if (!isModelConfigured(cfg)) await ensureOpencodeService({ logger: internalLogger });
    return json(res, 200, {
      catalog: 'OpenCode Zen',
      catalogUrl: ZEN_MODELS_URL,
      inferenceUrl: assertZenUrl(ZEN_CHAT_URL),
      provider: 'opencode-zen',
      gateway: await modelGatewayAsync(cfg),
      keyConfigured: Boolean(key),
      configured: isModelConfigured(cfg),
      selected: cfg.model.model,
      models
    });
  }

  if (req.method === 'POST' && url.pathname === '/api/model/config') {
    let body;
    try { body = await readBody(req); } catch { return json(res, 400, { error: 'Invalid JSON body' }); }
    const requested = String(body?.provider || cfg.model.provider || '').trim();
    if (!['opencode-zen', 'zen', 'opencode', 'openrouter'].includes(requested)) {
      return json(res, 400, { error: 'Unsupported provider' });
    }
    const provider = requested === 'openrouter' ? 'openrouter' : 'opencode-zen';
    const patch = { model: { provider } };

    if (provider === 'openrouter') {
      if (typeof body?.apiKey === 'string') {
        if (!body.apiKey.trim()) {
          cfg.model.openrouterApiKey = '';
          patch.model.openrouterApiKey = '';
        } else {
          try {
            cfg.model.openrouterApiKey = assertApiKey(body.apiKey);
          } catch (err) {
            return json(res, 400, { error: err.message });
          }
          patch.model.openrouterApiKey = cfg.model.openrouterApiKey;
        }
      }
      const catalog = await listOpenRouterModels(cfg);
      let selected = String(body?.model || '').trim();
      if (selected && !isOpenRouterModel(selected)) selected = `openrouter/${selected}`;

      if (selected) {
        if (!catalog.some(model => model.id === selected)) {
          return json(res, openRouterCatalogError() ? 503 : 400, {
            error: openRouterCatalogError()
              ? `OpenRouter catalog unavailable: ${openRouterCatalogError()}`
              : 'Model is not in the OpenRouter catalog fetched from the API'
          });
        }
      } else if (!isOpenRouterModel(cfg.model.model) || !catalog.some(model => model.id === cfg.model.model)) {
        selected = await defaultOpenRouterModel(cfg);
        if (!selected) {
          return json(res, 503, {
            error: `OpenRouter catalog unavailable: ${openRouterCatalogError() || 'no models returned'}`
          });
        }
      } else {
        selected = cfg.model.model;
      }

      cfg.model.model = selected;
      cfg.model.baseUrl = OPENROUTER_API_BASE;
      cfg.model.apiKeyEnv = 'OPENROUTER_API_KEY';
      Object.assign(patch.model, {
        model: selected,
        baseUrl: OPENROUTER_API_BASE,
        apiKeyEnv: 'OPENROUTER_API_KEY'
      });
    } else {
      const catalog = await listZenModels(cfg);
      if (!isZenModel(cfg.model.model)) {
        const selected = catalog.find(model => model.free && model.tools)?.id;
        if (selected) {
          cfg.model.model = selected;
          patch.model.model = selected;
        }
      }
      cfg.model.baseUrl = ZEN_API_BASE;
      cfg.model.apiKeyEnv = 'OPENCODE_API_KEY';
      Object.assign(patch.model, { baseUrl: ZEN_API_BASE, apiKeyEnv: 'OPENCODE_API_KEY' });
    }

    saveLocalConfig(patch);
    return json(res, 200, {
      ok: true,
      provider,
      catalog: provider === 'openrouter' ? 'openrouter' : 'zen',
      selected: cfg.model.model,
      gateway: await modelGatewayAsync(cfg),
      keyConfigured: Boolean(provider === 'openrouter' ? openrouterApiKey(cfg) : await resolveZenApiKey(cfg))
    });
  }

  if (req.method === 'POST' && url.pathname === '/api/model/select') {
    let body;
    try { body = await readBody(req); } catch { return json(res, 400, { error: 'Invalid JSON body' }); }
    const selected = String(body?.model || '').trim();
    if (!selected) return json(res, 400, { error: 'model is required' });

    if (activeProvider() === 'openrouter' || body?.provider === 'openrouter' || isOpenRouterModel(selected)) {
      const models = await listOpenRouterModels(cfg);
      if (!models.some(model => model.id === selected)) {
        return json(res, openRouterCatalogError() ? 503 : 400, {
          error: openRouterCatalogError()
            ? `OpenRouter catalog unavailable: ${openRouterCatalogError()}`
            : 'Model is not in the OpenRouter catalog fetched from the API'
        });
      }
      cfg.model.model = selected;
      cfg.model.provider = 'openrouter';
      cfg.model.baseUrl = OPENROUTER_API_BASE;
      cfg.model.apiKeyEnv = 'OPENROUTER_API_KEY';
      saveLocalConfig({
        model: { provider: 'openrouter', model: selected, baseUrl: OPENROUTER_API_BASE, apiKeyEnv: 'OPENROUTER_API_KEY' }
      });
      return json(res, 200, {
        ok: true, selected, catalog: 'openrouter', provider: 'openrouter', gateway: await modelGatewayAsync(cfg)
      });
    }

    const models = await listZenModels(cfg);
    if (!models.some(m => m.id === selected) && !isZenModel(selected)) {
      return json(res, 400, { error: 'Model is not in the OpenCode Zen catalog' });
    }

    cfg.model.model = selected;
    cfg.model.provider = 'opencode-zen';
    cfg.model.baseUrl = ZEN_API_BASE;
    cfg.model.apiKeyEnv = 'OPENCODE_API_KEY';
    saveLocalConfig({
      model: { provider: 'opencode-zen', model: selected, baseUrl: ZEN_API_BASE, apiKeyEnv: 'OPENCODE_API_KEY' }
    });
    return json(res, 200, { ok: true, selected, catalog: 'zen', provider: 'opencode-zen', gateway: await modelGatewayAsync(cfg) });
  }

  if (req.method === 'GET' && url.pathname === '/api/model/status') {
    const openrouter = activeProvider() === 'openrouter';
    if (!openrouter && !isModelConfigured(cfg)) await ensureOpencodeService({ logger: internalLogger });
    const gateway = await modelGatewayAsync(cfg);
    const key = openrouter ? openrouterApiKey(cfg) : await resolveZenApiKey(cfg);
    return json(res, 200, {
      configured: isModelConfigured(cfg),
      planningEnabled: cfg.model.planningEnabled,
      provider: openrouter ? 'openrouter' : 'opencode-zen',
      catalog: openrouter ? 'openrouter' : 'zen',
      gateway,
      keyConfigured: Boolean(key),
      inferenceUrl: openrouter ? OPENROUTER_CHAT_URL : assertZenUrl(ZEN_CHAT_URL),
      model: cfg.model.model,
      serviceUrl: gateway === 'opencode-client' ? opencodeServiceUrl() : null,
      catalogError: openrouter ? openRouterCatalogError() : null,
      opencode: opencodeDiagnostics(),
      active: isModelConfigured(cfg) && cfg.model.planningEnabled
    });
  }

  if (req.method === 'GET' && url.pathname === '/api/config') {
    return json(res, 200, {
      host: cfg.host,
      port: cfg.port,
      observerIntervalMs: cfg.observer.intervalMs,
      spendCapUsdPerPlan: cfg.approval.spendCapUsdPerPlan,
      model: cfg.model.provider
    });
  }

  if (req.method === 'POST' && url.pathname === '/api/task') {
    let body;
    try { body = await readBody(req); } catch { return json(res, 400, { error: 'Invalid JSON body' }); }
    if (!body?.prompt) return json(res, 400, { error: 'prompt is required' });
    return json(res, 200, await handlePrompt(body.prompt));
  }

  if (req.method === 'POST' && url.pathname === '/api/approve') {
    let body;
    try { body = await readBody(req); } catch { return json(res, 400, { error: 'Invalid JSON body' }); }
    const outcome = await approvePlan(body?.id, body || {});
    return json(res, outcome.statusCode, outcome.data);
  }

  if (req.method === 'POST' && url.pathname === '/api/cancel') {
    let body;
    try { body = await readBody(req); } catch { body = {}; }
    const outcome = cancelPlan(body || {});
    return json(res, outcome.statusCode, outcome.data);
  }

  if (req.method === 'GET' && url.pathname === '/api/audit') {
    return json(res, 200, {
      ok: true,
      events: readAudit(Number(url.searchParams.get('n')) || 50)
    });
  }

  if (req.method === 'GET' && STATIC[url.pathname]) {
    const item = STATIC[url.pathname];
    const file = path.join(import.meta.dirname, item.file);
    if (!fs.existsSync(file)) return json(res, 404, { error: 'Not found' });
    res.writeHead(200, { 'content-type': item.type, 'cache-control': 'no-store' });
    return res.end(fs.readFileSync(file));
  }

  return json(res, 404, { error: 'Not found' });
});

const wss = new WebSocketServer({ noServer: true });
server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url, `http://${cfg.host}:${cfg.port}`);
  const role = url.pathname === '/ws/extension' ? 'extension' : url.pathname === '/ws/terminal' ? 'terminal' : null;
  if (!role) return socket.destroy();
  wss.handleUpgrade(req, socket, head, ws => {
    if (role === 'extension') bridge.addExtension(ws);
    else bridge.addTerminal(ws);

    ws.on('message', raw => bridge.handleMessage(role, ws, raw));
    ws.on('close', () => bridge.removeSocket(ws));
    ws.on('error', () => bridge.removeSocket(ws));
  });
});

bridge.on('state', state => {
  const resources = state?.resources || [];
  const signature = `${state?.service || 'aws'}|${state?.region || '?'}|${resources.length}`;
  if (signature !== lastStateLog) {
    lastStateLog = signature;
    bridge.log('aws', `AWS state: ${state?.service || 'aws'} · ${state?.region || 'region?'} · ${resources.length} active resource(s).`);
  }
  // Account overview is a separate right-side component, not a log line.
  // It is safe to refresh on every state read because it never writes to logs.
  bridge.broadcastTerminal('accountOverview', bridge.accountOverview());
});

bridge.on('terminal-message', (ws, msg) => {
  switch (msg.type) {
    case 'task': {
      const prompt = String(msg.payload?.prompt || '').trim();
      if (!prompt) return;
      handlePrompt(prompt).catch(err => bridge.broadcastTerminal('error', { message: err.message }));
      break;
    }
    case 'approve':
      fetch(`http://${cfg.host}:${cfg.port}/api/approve`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(msg.payload || {})
      }).catch(err => bridge.log('error', err.message));
      break;
    case 'refreshState':
      refreshState();
      break;
    case 'answer':
      answerPlan(msg.payload || {}).catch(err => bridge.log('error', err.message));
      break;
    case 'cancel': {
      const outcome = cancelPlan(msg.payload || {});
      if (outcome.statusCode >= 400) bridge.log('warn', outcome.data.error || 'Could not stop workflow');
      break;
    }
    case 'analyzeAccount':
      refreshState().then(() => sendAccountOverview()).catch(() => sendAccountOverview());
      break;
    default:
      break;
  }
});

async function refreshState() {
  try {
    bridge.setState(await bridge.request('getState', {}, 15000));
  } catch {
    // No attached tab yet — the next scan will retry.
  }
}

server.listen(cfg.port, cfg.host, () => {
  console.log(`AWS Engineer backend: http://${cfg.host}:${cfg.port}`);
  console.log(`Log terminal:         http://${cfg.host}:${cfg.port}/terminal`);
  if (process.argv.includes('--terminal')) {
    import('./open-terminal.js').catch(() => {});
  }
  ensureDocsFresh(cfg, { logger: internalLogger }).catch(err => {
    internalLogger(`docs index not ready: ${err.message}`);
  });
  if (activeProvider() !== 'openrouter' && !isModelConfigured(cfg)) {
    ensureOpencodeService({ logger: internalLogger }).catch(err => {
      internalLogger(`OpenCode service not available: ${err.message}`);
    });
  }
});

setInterval(refreshState, cfg.observer.intervalMs);
setInterval(() => {
  ensureDocsFresh(cfg, { logger: internalLogger }).catch(() => {});
}, cfg.docs.refreshHours * 3600000);

async function preparePlan(prompt, decision, state) {
  let plan = createPlan(prompt, decision, state);
  plan = await enrichPlan(cfg, plan, internalLogger);
  plan = await verifyPlanCost(cfg, plan, internalLogger);
  plan.spendLimitUsd = spendLimitFor(plan, cfg);
  return plan;
}

async function navigateForDecision(decision) {
  if (!bridge.extension) return false;
  const target = consoleTargetForDecision(decision, bridge.state);
  if (!target) return false;

  try {
    await bridge.request('navigate', { url: target.url }, 10000);
    if (target.waitText) {
      try {
        await bridge.request('waitFor', { text: target.waitText, timeoutMs: 12000 }, 14000);
      } catch { /* an empty table is still a valid state */ }
    }
    for (let attempt = 0; attempt < 8; attempt++) {
      await refreshState();
      if ((bridge.state?.resources || []).length) break;
      await wait(500);
    }
    return true;
  } catch {
    return false;
  }
}

function sendAnswer(prompt, text) {
  memory.agent(text);
  const answer = { id: `answer-${Date.now()}`, type: 'answer', prompt, text };
  bridge.broadcastTerminal('answer', answer);
  return answer;
}

function sendAccountOverview() {
  bridge.broadcastTerminal('accountOverview', bridge.accountOverview());
}

async function runPlan(plan) {
  if (runningPlans.has(plan.id)) {
    return { statusCode: 409, data: { error: 'This workflow is already running', planId: plan.id } };
  }
  if (plan.cancelled) {
    return { statusCode: 200, data: { ok: false, cancelled: true, status: 'cancelled', reason: 'cancelled by user' } };
  }

  runningPlans.add(plan.id);
  try {
    if (plan.status !== 'waiting_for_user') plan.status = 'executing';
    audit('execution_started', {
      planId: plan.id,
      steps: plan.steps.length,
      region: plan.region,
      limitUsd: plan.spendLimitUsd
    });

    const result = await executePlan(plan, bridge, cfg);
    if (result.paused) {
      memory.agent(`I need your decision: ${result.question.question}`);
      audit('question_asked', { planId: plan.id, param: result.question.param, step: result.question.stepIndex });
      return { statusCode: 200, data: { ok: true, paused: true, planId: plan.id, status: plan.status, question: result.question, result } };
    }

    if (result.cancelled) {
      const message = 'Workflow stopped. No further browser commands were sent.';
      broadcastCancelled(plan, message);
      audit('execution_cancelled', { planId: plan.id, step: result.failedStep });
      return { statusCode: 200, data: { ok: false, cancelled: true, status: 'cancelled', result, message } };
    }

    const message = result.ok
      ? `Done — ${result.results.length} action(s) completed.`
      : `Stopped at step ${result.failedStep}: ${result.reason}`;
    if (result.ok) memory.recordOutcome(`${plan.request}: ${result.results.length} action(s) completed.`);
    if (result.ok && latestPlanId === plan.id) latestPlanId = null;
    bridge.broadcastTerminal(result.ok ? 'done' : 'error', { message, result });
    audit('execution_finished', {
      planId: plan.id,
      ok: result.ok,
      status: plan.status,
      completed: result.results.length,
      failedStep: result.failedStep || null,
      reason: result.reason || null
    });
    return { statusCode: result.ok ? 200 : 500, data: { ok: result.ok, status: plan.status, result, message } };
  } finally {
    runningPlans.delete(plan.id);
  }
}

async function answerPlan(payload = {}) {
  const id = payload.planId || latestPlanId;
  const plan = plans.get(id);
  if (!plan) return { statusCode: 404, data: { error: 'Unknown plan' } };
  if (plan.cancelled) {
    return { statusCode: 409, data: { error: 'This workflow was stopped', cancelled: true } };
  }
  if (plan.status !== 'waiting_for_user') {
    return { statusCode: 409, data: { error: 'This plan is not waiting for a decision' } };
  }
  const answers = payload.answers || {};
  if (!answers || (typeof answers === 'object' && !Object.keys(answers).length)) {
    return { statusCode: 400, data: { error: 'An answer is required' } };
  }
  recordAnswers(plan, answers);
  audit('question_answered', { planId: plan.id, params: Object.keys(answers) });
  return runPlan(plan);
}

function sendModelFailure(prompt, err) {
  const detail = String(err?.message || err || 'model unavailable');
  return sendAnswer(
    prompt,
    `I can’t interpret that safely right now because the model is unavailable: ${detail} I did not change anything.`
  );
}

async function approvePlan(id, body = {}) {
  const plan = plans.get(id);
  if (!plan) return { statusCode: 404, data: { error: 'Unknown plan' } };
  if (plan.cancelled) {
    return { statusCode: 409, data: { error: 'This workflow was stopped', cancelled: true } };
  }
  if (!['ready', 'approved', 'waiting_for_user'].includes(plan.status)) {
    return { statusCode: 409, data: { error: `Plan is ${plan.status}; it cannot be approved` } };
  }

  if (body.answers) {
    if (plan.status === 'waiting_for_user') return answerPlan({ planId: id, answers: body.answers });
    const answers = typeof body.answers === 'string'
      ? { clarification: body.answers.slice(0, 2000) }
      : body.answers;
    plan.answers = { ...(plan.answers || {}), ...answers };
    plan.questions = [];
    plan.status = 'ready';
    audit('clarification_recorded', { planId: plan.id, params: Object.keys(answers) });
    bridge.broadcastTerminal('plan', plan);
    return { statusCode: 200, data: { ok: true, awaiting: 'approval' } };
  }

  if (plan.status === 'waiting_for_user') {
    return { statusCode: 409, data: { error: 'Answer the pending question before approving' } };
  }

  if (!body.approved) {
    plan.status = 'declined';
    const text = 'Okay, I stopped. No changes were made.';
    bridge.broadcastTerminal('answer', { id: `answer-${Date.now()}`, prompt: 'decline', text });
    audit('plan_declined', { planId: plan.id });
    return { statusCode: 200, data: { ok: true, awaiting: 'input' } };
  }

  plan.spendLimitUsd = spendLimitFor(plan, cfg);
  const verdict = checkSpendCap(plan, cfg);
  if (verdict.exceeded) {
    plan.status = 'blocked';
    plan.blockReason = verdict.message;
    const message = `I can’t run this safely: ${verdict.message}`;
    bridge.broadcastTerminal('error', { planId: plan.id, message });
    audit('spend_cap_blocked', {
      planId: plan.id,
      costMaxUsd: verdict.max,
      limitUsd: verdict.limit
    });
    return { statusCode: 409, data: { ok: false, blocked: true, status: 'blocked', message } };
  }

  plan.status = 'approved';
  // Destructive actions stay blocked until this explicit approval point.
  plan.allowDestructive = true;
  plan.execution = { stepIndex: 0 };
  audit('plan_approved', {
    planId: plan.id,
    destructive: plan.steps.some(step => getAction(step.actionId)?.risk === 'destructive'),
    limitUsd: verdict.limit
  });
  bridge.log('ok', 'Executing approved AWS changes.');
  return runPlan(plan);
}

function cancelPlan(payload = {}) {
  const id = payload.id || payload.planId || latestPlanId;
  const plan = plans.get(id);
  if (!plan) return { statusCode: 404, data: { error: 'No workflow to stop' } };
  if (['executed', 'failed', 'blocked', 'declined', 'cancelled'].includes(plan.status)) {
    return { statusCode: 409, data: { error: `Workflow is already ${plan.status}` } };
  }

  const previousStatus = plan.status;
  stopWorkflow(plan);
  audit('workflow_cancelled', { planId: plan.id, previousStatus });
  return { statusCode: 200, data: { ok: true, cancelled: true, status: 'cancelled', planId: plan.id } };
}

async function handlePrompt(prompt) {
  memory.user(prompt);
  audit('task_received', { prompt });
  const normalized = String(prompt || '').trim().toLowerCase();
  if (APPROVAL_WORDS.has(normalized)) {
    const pending = plans.get(latestPlanId);
    if (!pending || pending.cancelled) {
      return sendAnswer(prompt, 'There is no pending plan to approve. Tell me what you want to change in AWS first.');
    }
    if (pending.status === 'waiting_for_user') {
      const question = pending.pendingQuestion;
      if (question?.kind === 'confirmText') {
        return sendAnswer(prompt, `That needs an exact confirmation. Type ${question.expected} to continue. No changes were made.`);
      }
      return sendAnswer(prompt, `Please give a specific answer to this question: ${question?.question || 'What value should I use?'} No changes were made.`);
    }
    const outcome = await approvePlan(pending.id, { approved: true });
    return outcome.data;
  }

  if (bridge.extension) await refreshState();

  const context = () => {
    const paused = plans.get(latestPlanId);
    return {
      cfg,
      prompt,
      state: bridge.state,
      logger: internalLogger,
      history: memory.view(),
      outcome: memory.outcome,
      pendingQuestion: paused?.status === 'waiting_for_user'
        ? pendingQuestionForModel(paused.pendingQuestion)
        : null
    };
  };

  let decision;
  try {
    decision = await interpretPrompt(context());
  } catch (err) {
    return sendModelFailure(prompt, err);
  }

  if (decision.consoleTarget) {
    const navigated = await navigateForDecision(decision);
    if (navigated) {
      const hint = decision.mode === 'plan' ? 'plan' : 'answer';
      try {
        decision = await interpretPrompt({ ...context(), modeHint: hint });
      } catch (err) {
        return sendModelFailure(prompt, err);
      }
    }
  }

  audit('decision', {
    mode: decision.mode,
    readOnly: Boolean(decision.readOnly),
    service: decision.serviceFocus || null,
    steps: decision.plan?.steps?.length || 0
  });

  if (decision.mode === 'query') {
    const plan = await preparePlan(prompt, decision, bridge.state);
    plan.mode = 'query';
    plan.readOnly = true;
    plan.autoExecute = true;
    plan.status = 'executing';
    plans.set(plan.id, plan);
    const result = await executePlan(plan, bridge, cfg);
    if (!result.ok || !plan.steps.some(step => step.output)) {
      const reason = result.reason || 'AWS CLI query returned no readable output';
      audit('query_failed', { planId: plan.id, reason });
      return sendAnswer(prompt, `${reason} I did not change anything.`);
    }
    const cliOutput = plan.steps.map(step => step.output || '').join('\n').slice(-8000);
    memory.recordOutcome(`AWS CLI query: ${cliOutput.slice(-600)}`);
    audit('query_executed', { planId: plan.id, service: decision.serviceFocus || null });
    try {
      const answered = await interpretPrompt({
        ...context(), cliOutput, modeHint: 'answer'
      });
      const text = formatAnswer(answered, bridge.state, { connected: Boolean(bridge.extension) });
      return sendAnswer(prompt, text);
    } catch (err) {
      return sendAnswer(prompt, `CloudShell returned: ${cliOutput.slice(-1200)}`);
    }
  }

  if (decision.mode === 'resume') {
    const plan = plans.get(decision.planId || latestPlanId);
    if (!plan || plan.cancelled || plan.status !== 'waiting_for_user') {
      return sendAnswer(prompt, 'There is no paused AWS step to continue right now. Tell me what you would like to change.');
    }
    const answers = userAnswersOnly(decision.answers);
    if (!Object.keys(answers).length) {
      return sendAnswer(prompt, 'That safety confirmation must be typed in the terminal confirmation box. No changes were made.');
    }
    recordAnswers(plan, answers);
    audit('question_answered', { planId: plan.id, params: Object.keys(answers) });
    if (decision.answer) memory.agent(decision.answer);
    return (await runPlan(plan)).data;
  }

  if (decision.mode === 'answer' || decision.mode === 'clarify') {
    const text = formatAnswer(decision, bridge.state, { connected: Boolean(bridge.extension) });
    if (decision.questions?.length && !decision.answer) {
      const questionCard = { ...decision, id: `questions-${Date.now()}`, mode: 'clarify' };
      bridge.broadcastTerminal('questions', questionCard);
    }
    return sendAnswer(prompt, text);
  }

  const plan = await preparePlan(prompt, decision, bridge.state);
  plans.set(plan.id, plan);
  latestPlanId = plan.id;
  memory.agent(`Plan ready: ${plan.summary}`);

  const verdict = checkSpendCap(plan, cfg);
  plan.spendLimitUsd = verdict.limit;
  audit('plan_ready', {
    planId: plan.id,
    steps: plan.steps.length,
    costMaxUsd: verdict.max,
    limitUsd: verdict.limit,
    region: plan.region
  });

  if (verdict.exceeded) {
    plan.status = 'blocked';
    plan.blockReason = verdict.message;
    bridge.broadcastTerminal('plan', plan);
    audit('spend_cap_blocked', {
      planId: plan.id,
      costMaxUsd: verdict.max,
      limitUsd: verdict.limit
    });
    return sendAnswer(prompt, `I can’t run this safely: ${verdict.message}`);
  }

  const needsApproval = plan.steps.some(step => {
    const registered = getAction(step.actionId);
    return registered?.risk === 'destructive' || registered?.approvalRequired === true;
  });
  if (plan.autoExecute && !needsApproval) {
    bridge.broadcastTerminal('plan', { ...plan, autoExecute: true });
    const outcome = await approvePlan(plan.id, { approved: true });
    return outcome.data;
  }

  bridge.broadcastTerminal('plan', plan);
  return plan;
}

function json(res, status, data) {
  const body = JSON.stringify(data, null, 2);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', chunk => {
      raw += chunk;
      if (raw.length > 200000) req.destroy();
    });
    req.on('end', () => {
      try { resolve(raw ? JSON.parse(raw) : {}); } catch (err) { reject(err); }
    });
    req.on('error', reject);
  });
}
