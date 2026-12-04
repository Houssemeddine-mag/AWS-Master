// The only component that interprets user prompts. There are no keyword rules,
// regex intents, or region fallbacks here: the model receives the live console
// state and returns a structured decision. The console state is authoritative.

import { chatWithTools } from './model.js';
import { listActions, getAction } from './actions/registry.js';
import { searchDocs, recentUpdates } from './docs/index.js';
import { maskAccount } from './conversation.js';

const MODES = new Set(['answer', 'plan', 'clarify', 'navigate', 'resume', 'query']);
const BROWSER_COMMANDS = new Set([
  'ping', 'scan', 'getState', 'click', 'type', 'scroll', 'screenshot', 'waitFor', 'assert', 'navigate'
]);
const TEST_DECISIONS = process.env.AGENT_TEST_DECISIONS
  ? JSON.parse(process.env.AGENT_TEST_DECISIONS)
  : {};

const SYSTEM = `You are the prompt interpreter for a browser-based AWS cloud engineer agent.
Decide what the user actually wants from their own words, not from keywords.

You will receive the live AWS console state read by a browser extension. It is the only source of:
- region (copy state.region exactly, never invent one)
- account, service, page, visible resources, and statuses

You will also receive recent CONVERSATION HISTORY and the last AWS-visible outcome.
Use them to resolve follow-ups: pronouns like "it", "that instance", "the bucket",
"do the same for S3", and prompts that complete an earlier request. Never use a
remembered region as a region source; region always comes from live state again.

Hard rules:
- Never ask the user for the region. Never use a remembered or example region.
- If live state has no region, do not guess; set region to null.
- Read-only / inspection / status / explanation / advice requests must use mode "answer" and must never produce mutating steps.
- Explicit change requests (create, launch, stop, delete, configure, attach, etc.) use mode "plan".
- If a PENDING QUESTION exists and the user's message answers it or continues that
  workflow, use mode "resume" with an "answers" object mapping each param to the
  user's value. If they start a different task, ignore the pending question.
  Never invent or fill in a safety confirmation (a param starting with "__"):
  the model cannot answer those; the terminal's exact confirmation box must.
- A plan is guided by default. Fill in every parameter you already know from the
  prompt, live state, history, or prior answers. Do NOT use mode "clarify" just
  because a parameter is missing: keep the plan and let the guided executor ask
  at the exact step that needs the decision. Use "clarify" only when the request
  itself is ambiguous and several different resources could be meant.
- For resource-specific actions, copy the exact resource ID or name from live state into params; never invent one.
- Actions marked approvalRequired or destructive are still valid plans; the host handles approval. Do not refuse them solely for being destructive.
- When no dedicated action covers the requested AWS resource, use "browser.sequence".
  Supply "commands" (an array of browser actions read from LIVE interactives) and
  "choices" (human decision points). Only these browser actions are allowed:
  ping, scan, getState, click, type, scroll, screenshot, waitFor, assert, navigate.
  Every browser.sequence must end with an assert command containing visible proof of the result.
  A navigate URL must not contain a region other than state.region.
- Be an excellent AWS engineer: prefer least privilege, cheapest adequate design, and current AWS behaviour.
- Do not invent resource IDs, statuses, spend, or account details. Use only the supplied live state, docs, and history.
- If the current console page is the wrong page to answer, return mode "navigate" with consoleTarget.
- After navigation the host will call you again with fresh state and a mode hint.
- Prefer the smallest correct set of steps. One precise AWS CLI step is better
  than a long browser wizard when an aws.cli.* action can do the same work safely.
  Only use browser.sequence when no CLI or built-in adapter can do the job.
- For read-only questions that need exact AWS data not visible on the page, use
  mode "query" with exactly one read-only aws.cli.read step. Supply service,
  operation, and args as a JSON object of named AWS CLI arguments. Do not use
  shell syntax, pipes, redirects, profiles, credentials, or region flags.
- Choose the aws.cli action whose risk matches the operation: describe/list/get
  -> aws.cli.read; create -> aws.cli.create; update/put/attach/start/enable ->
  aws.cli.config; delete/terminate/remove/stop/disable -> aws.cli.destructive.
- The risk must match the operation exactly; a mismatch is rejected by the host.
- When CLI OUTPUT is supplied, answer only from that output and live state. Be
  exact and terse: include region, resource IDs/names, counts, and status.
- Never pad answers with generic advice. Give the specific AWS engineer answer.

Return exactly one JSON object with this shape:
{
  "mode": "answer|plan|clarify|navigate|resume|query",
  "answer": "conversational, truthful answer when mode is answer; include region from live state",
  "readOnly": true,
  "serviceFocus": "aws service slug or null",
  "consoleTarget": {"service":"ec2","view":"instances"} or null,
  "region": "copy state.region exactly or null",
  "questions": [],
  "answers": {"instanceType":"t3.small"},
  "plan": {
    "summary": "one sentence",
    "why": "one sentence on cost/correctness",
    "matchedRule": "small-api|vm|static-site|database|iam|custom",
    "cost": {"min":0,"max":0,"unit":"USD/month"},
    "budgetUsd": 10,
    "guided": true,
    "steps": [{"label":"...","actionId":"state.inspect","params":{},"note":"","choices":[],"commands":[]}]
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

function normalizeChoices(value) {
  if (!Array.isArray(value)) return [];
  return value
    .filter(choice => choice && choice.param && choice.question)
    .slice(0, 12)
    .map(choice => ({
      param: String(choice.param),
      question: String(choice.question),
      kind: String(choice.kind || 'text'),
      ...(Array.isArray(choice.options) ? { options: choice.options.map(String).slice(0, 12) } : {}),
      ...(choice.default !== undefined ? { default: String(choice.default) } : {}),
      required: choice.required !== false
    }));
}

function normalizeCommands(value, state) {
  if (!Array.isArray(value)) return [];
  const region = state?.region || null;
  return value
    .filter(command => command && BROWSER_COMMANDS.has(command.action))
    .slice(0, 40)
    .map(command => {
      const params = command.params && typeof command.params === 'object' && !Array.isArray(command.params)
        ? command.params
        : {};
      if (command.action === 'navigate') {
        const url = String(params.url || '');
        const inRegion = url.match(/[?&]region=([a-z0-9-]+)/)?.[1]
          || url.match(/https?:\/\/([a-z]{2}(?:-[a-z]+)+-\d+)\.console/)?.[1]
          || null;
        if (!/^https:\/\/[^\s]+\.amazonaws\.com\//i.test(url) || (inRegion && inRegion !== region)) return null;
      }
      return {
        action: command.action,
        params,
        ...(command.timeoutMs ? { timeoutMs: Math.min(Number(command.timeoutMs) || 15000, 60000) } : {})
      };
    })
    .filter(Boolean);
}

function normalizeSteps(value, state) {
  if (!Array.isArray(value)) return [];
  return value
    .filter(step => step && getAction(step.actionId))
    .map(step => {
      const commands = normalizeCommands(step.commands, state);
      // A generic wizard step must end with a real verification, otherwise
      // "done" would be an unverified guess.
      if (step.actionId === 'browser.sequence') {
        const verified = commands.some(command => command.action === 'assert'
          && ((Array.isArray(command.params.texts) && command.params.texts.some(Boolean))
            || Boolean(command.params.text)));
        if (!commands.length || !verified) return null;
      }
      return {
        label: String(step.label || step.actionId),
        actionId: step.actionId,
        ...(step.params && typeof step.params === 'object' ? { params: step.params } : {}),
        ...(step.note ? { note: String(step.note) } : {}),
        ...(step.choices ? { choices: normalizeChoices(step.choices) } : {}),
        ...(commands.length ? { commands } : {})
      };
    })
    .filter(Boolean);
}

function normalizeAnswers(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const answers = {};
  for (const [key, raw] of Object.entries(value)) {
    const text = String(raw ?? '').trim();
    if (key && text) answers[key] = text.slice(0, 2000);
  }
  return answers;
}

function normalizeDecision(raw, { state, modeHint } = {}) {
  const data = raw && typeof raw === 'object' ? raw : {};
  let mode = MODES.has(data.mode) ? data.mode : 'answer';
  if (modeHint && MODES.has(modeHint)) mode = modeHint;

  const steps = normalizeSteps(data.plan?.steps, state);
  const questions = Array.isArray(data.questions)
    ? data.questions.map(String).filter(Boolean).filter(q => !q.toLowerCase().includes('region'))
    : [];
  const answers = normalizeAnswers(data.answers);

  // A resume decision carries only answers to a paused wizard step. It must
  // never invent a new plan or re-enable a read-only request.
  if (mode === 'resume') {
    if (!Object.keys(answers).length) {
      const text = String(data.answer || '').trim();
      if (!text) throw new Error('Resume decision contained no answers');
      return {
        mode: 'answer', answer: text, region: state?.region || null, readOnly: true,
        serviceFocus: data.serviceFocus || null, consoleTarget: null,
        questions, answers: {}, plan: null
      };
    }
    return {
      mode: 'resume',
      answer: String(data.answer || '').trim(),
      region: state?.region || null,
      readOnly: true,
      serviceFocus: data.serviceFocus || null,
      consoleTarget: null,
      questions,
      answers,
      plan: null
    };
  }

  const hasMutation = steps.some(step => getAction(step.actionId)?.risk !== 'read');

  // A read-only decision can never carry mutating actions, regardless of what
  // the model emitted. The executor repeats this check before any browser command.
  let safeSteps = mode === 'plan' && hasMutation && data.readOnly === true
    ? steps.filter(step => getAction(step.actionId)?.risk === 'read')
    : steps;
  if (mode === 'query') safeSteps = steps.filter(step => getAction(step.actionId)?.risk === 'read');
  if ((mode === 'plan' || mode === 'query') && !safeSteps.length) {
    throw new Error('Plan contained no valid UI action adapters');
  }

  let answer = String(data.answer || '').trim();
  if (mode === 'plan' || mode === 'query') answer = '';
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
    answers,
    plan: (mode === 'plan' || mode === 'query') ? {
      summary: String(data.plan?.summary || 'Execute the requested AWS change.'),
      why: String(data.plan?.why || 'Least-privilege, cost-aware approach.'),
      matchedRule: String(data.plan?.matchedRule || 'custom'),
      cost,
      budgetUsd: Number(data.plan?.budgetUsd) || null,
      guided: data.plan?.guided !== false,
      steps: safeSteps
    } : null
  };
}

export async function interpretPrompt({
  cfg, prompt, state, logger = () => {}, chat, history = [], pendingQuestion = null, outcome = null,
  cliOutput = null, modeHint = null
} = {}) {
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
          'RECENT CONVERSATION HISTORY (for complementary follow-ups only):',
          JSON.stringify(Array.isArray(history) ? history.slice(-20) : []),
          '',
          'LAST AWS-VISIBLE OUTCOME:',
          JSON.stringify(outcome || null),
          '',
          'PENDING QUESTION FROM A PAUSED WORKFLOW (answer with mode resume if this message answers it):',
          JSON.stringify(pendingQuestion || null),
          '',
          'LIVE AWS CONSOLE STATE (authoritative):',
          JSON.stringify(stateView),
          '',
          'AWS CLI OUTPUT FROM THE LOGGED-IN CLOUDSHELL (authoritative when present):',
          JSON.stringify(cliOutput || null),
          '',
          modeHint === 'answer' ? 'MODE HINT: answer the question from the supplied CLI output and live state.' : '',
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
