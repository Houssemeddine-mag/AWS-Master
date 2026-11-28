// The only component that interprets user prompts. There are no keyword rules,
// regex intents, or region fallbacks here: the model receives the live console
// state and returns a structured decision. The console state is authoritative.

import { chatWithTools } from './model.js';
import { listActions, getAction } from './actions/registry.js';
import { searchDocs, recentUpdates } from './docs/index.js';
import { maskAccount } from './conversation.js';

const MODES = new Set(['answer', 'plan', 'clarify', 'navigate']);
const TEST_DECISIONS = process.env.AGENT_TEST_DECISIONS
  ? JSON.parse(process.env.AGENT_TEST_DECISIONS)
  : {};

const SYSTEM = `You are the prompt interpreter for a browser-based AWS cloud engineer agent.
Decide what the user actually wants from their own words, not from keywords.

You will receive the live AWS console state read by a browser extension. It is the only source of:
- region (copy state.region exactly, never invent one)
- account, service, page, visible resources, and statuses

Hard rules:
- Never ask the user for the region. Never use a remembered or example region.
- If live state has no region, do not guess; set region to null.
- Read-only / inspection / status / explanation / advice requests must use mode "answer" and must never produce mutating steps.
- Explicit change requests (create, launch, stop, delete, configure, attach, etc.) use mode "plan".
- Ask a clarifying question only when a non-region detail is genuinely missing and guessing would be unsafe.
- For resource-specific actions, copy the exact resource ID or name from live state into params; never invent one.
- Every requiredParams entry for a chosen action must be present and non-empty. If one is missing, return mode "clarify" with a question for it.
- Actions marked approvalRequired or destructive are still valid plans; the host handles approval. Do not refuse them solely for being destructive.
- Be an excellent AWS engineer: prefer least privilege, cheapest adequate design, and current AWS behaviour.
- Do not invent resource IDs, statuses, spend, or account details. Use only the supplied live state and docs.
- If the current console page is the wrong page to answer, return mode "navigate" with consoleTarget.
- After navigation the host will call you again with fresh state and a mode hint.

Return exactly one JSON object with this shape:
{
  "mode": "answer|plan|clarify|navigate",
  "answer": "conversational, truthful answer when mode is answer; include region from live state",
  "readOnly": true,
  "serviceFocus": "aws service slug or null",
  "consoleTarget": {"service":"ec2","view":"instances"} or null,
  "region": "copy state.region exactly or null",
  "questions": [],
  "plan": {
    "summary": "one sentence",
    "why": "one sentence on cost/correctness",
    "matchedRule": "small-api|vm|static-site|database|iam|custom",
    "cost": {"min":0,"max":0,"unit":"USD/month"},
    "budgetUsd": 10,
    "steps": [{"label":"...","actionId":"state.inspect","params":{},"note":""}]
  }
}
For mode "plan", every step.actionId must come from the supplied allowed action IDs.`;

function compactState(state) {
  return {
    connected: Boolean(state),
    url: state?.url || null,
    title: state?.title || null,
    service: state?.service || null,
    region: state?.region || null,
    account: state?.account ? maskAccount(state.account) : null,
    heading: state?.heading || null,
    resources: (state?.resources || []).slice(0, 40),
    pageText: String(state?.text || '').slice(0, 6000),
    interactives: (state?.interactives || []).slice(0, 60).map(item => ({
      tag: item.tag,
      label: item.label,
      disabled: item.disabled
    }))
  };
}

function compactDocs(items) {
  return (items || []).map(item => ({
    title: item.title || item.name,
    url: item.url,
    snippet: String(item.text || item.snippet || '').slice(0, 500)
  }));
}

async function gatherDocs(cfg, prompt) {
  const [docs, updates] = await Promise.all([
    Promise.resolve().then(() => searchDocs(cfg, prompt, 5)).catch(() => []),
    Promise.resolve().then(() => recentUpdates(cfg, 3)).catch(() => [])
  ]);
  return { docs: compactDocs(docs), updates: compactDocs(updates) };
}

function extractJson(content) {
  const text = String(content || '').replace(/```json/gi, '').replace(/```/g, '').trim();
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end <= start) throw new Error('Model did not return a JSON decision');
  return JSON.parse(text.slice(start, end + 1));
}

function normalizeSteps(value) {
  if (!Array.isArray(value)) return [];
  return value
    .filter(step => step && getAction(step.actionId))
    .map(step => ({
      label: String(step.label || step.actionId),
      actionId: step.actionId,
      ...(step.params && typeof step.params === 'object' ? { params: step.params } : {}),
      ...(step.note ? { note: String(step.note) } : {})
    }));
}

function missingRequiredParams(steps) {
  const missing = [];
  for (const step of steps) {
    const action = getAction(step.actionId);
    for (const param of action?.requiredParams || []) {
      const value = step.params?.[param];
      if (value === undefined || value === null || String(value).trim() === '') {
        missing.push({ action, param });
      }
    }
  }
  return missing;
}

function paramQuestion({ action, param }) {
  const pretty = param.replace(/([A-Z])/g, ' $1').toLowerCase();
  return `I need the ${pretty} before I can ${action.label.toLowerCase()}.`;
}

function normalizeDecision(raw, { state, modeHint } = {}) {
  const data = raw && typeof raw === 'object' ? raw : {};
  let mode = MODES.has(data.mode) ? data.mode : 'answer';
  if (modeHint && MODES.has(modeHint)) mode = modeHint;

  const steps = normalizeSteps(data.plan?.steps);
  const questions = Array.isArray(data.questions)
    ? data.questions.map(String).filter(Boolean).filter(q => !q.toLowerCase().includes('region'))
    : [];

  // A plan without its required parameters is not executable. Ask for the
  // missing non-region detail instead of guessing or silently using a default.
  if (mode === 'plan') {
    const missing = missingRequiredParams(steps);
    if (missing.length) {
      const moreQuestions = Array.from(new Set(missing.map(paramQuestion)));
      const allQuestions = Array.from(new Set([...questions, ...moreQuestions]));
      return {
        mode: 'clarify',
        answer: `I need a bit more detail before I change anything: ${allQuestions.join(' ')}`,
        region: state?.region || null,
        readOnly: true,
        serviceFocus: data.serviceFocus || null,
        consoleTarget: null,
        questions: allQuestions,
        plan: null
      };
    }
  }

  const hasMutation = steps.some(step => getAction(step.actionId)?.risk !== 'read');

  // A read-only decision can never carry mutating actions, regardless of what
  // the model emitted. The executor repeats this check before any browser command.
  const safeSteps = mode === 'plan' && hasMutation && data.readOnly === true
    ? steps.filter(step => getAction(step.actionId)?.risk === 'read')
    : steps;
  if (mode === 'plan' && !safeSteps.length) throw new Error('Plan contained no valid UI action adapters');

  let answer = String(data.answer || '').trim();
  if (mode === 'plan') answer = '';
  if ((mode === 'answer' || mode === 'clarify') && !answer && !questions.length) {
    throw new Error('Model returned an empty answer');
  }
  if (mode === 'clarify' && !answer) {
    answer = `I need a bit more detail: ${questions.join(' ')}`;
  }

  const cost = data.plan?.cost && typeof data.plan.cost === 'object'
    ? {
        min: Number(data.plan.cost.min) || 0,
        max: Number(data.plan.cost.max) || 0,
        unit: String(data.plan.cost.unit || 'USD/month')
      }
    : { min: 0, max: 0, unit: 'USD/month (unverified)' };

  return {
    mode,
    answer,
    region: state?.region || null,
    readOnly: mode !== 'plan' || !safeSteps.some(step => getAction(step.actionId)?.risk !== 'read'),
    serviceFocus: data.serviceFocus || null,
    consoleTarget: data.consoleTarget || null,
    questions,
    plan: mode === 'plan' ? {
      summary: String(data.plan?.summary || 'Execute the requested AWS change.'),
      why: String(data.plan?.why || 'Least-privilege, cost-aware approach.'),
      matchedRule: String(data.plan?.matchedRule || 'custom'),
      cost,
      budgetUsd: Number(data.plan?.budgetUsd) || null,
      steps: safeSteps
    } : null
  };
}

export async function interpretPrompt({ cfg, prompt, state, logger = () => {}, chat } = {}) {
  const text = String(prompt || '').trim();
  if (!text) throw new Error('Empty prompt');

  const testDecision = TEST_DECISIONS[text];
  if (testDecision) return normalizeDecision(testDecision, { state });

  const stateView = compactState(state);
  const actions = listActions();
  const { docs, updates } = await gatherDocs(cfg, text);
  const callChat = chat || ((options) => chatWithTools(cfg, options));

  const content = await callChat({
    messages: [
      { role: 'system', content: SYSTEM },
      {
        role: 'user',
        content: [
          `User request: ${text}`,
          '',
          'LIVE AWS CONSOLE STATE (authoritative):',
          JSON.stringify(stateView),
          '',
          'ALLOWED UI ACTION IDS:',
          JSON.stringify(actions),
          '',
          'RELEVANT AWS DOCS:',
          JSON.stringify(docs),
          '',
          'RECENT AWS UPDATES:',
          JSON.stringify(updates)
        ].join('\n')
      }
    ],
    tools: [],
    toolHandler: async () => ({ skipped: true }),
    maxTurns: 1,
    logger
  });

  const decision = normalizeDecision(extractJson(content), { state });
  logger(`model: interpreted prompt as ${decision.mode}${decision.readOnly ? ' read-only' : ' action'}`);
  return decision;
}
