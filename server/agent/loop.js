import { chatWithTools } from '../model.js';
import { searchDocs, recentUpdates } from '../docs/index.js';
import { listActions, getAction } from '../actions/registry.js';
import { quoteRuleCost } from '../cost/verify.js';

const RULES = new Set(['static-site', 'small-api', 'vm', 'database', 'iam', 'clarify']);

const SYSTEM = `You are an AWS cloud engineer agent. Plan AWS work that is correct, least-privilege, and cheapest adequate.
Rules:
- Prefer serverless/event-driven over idle servers when requirements allow.
- Never assume destructive changes are wanted.
- Use tools to inspect the live browser state, AWS docs, recent AWS updates, available UI actions, and real prices before deciding.
- Do not execute anything. Return only a plan.
- Always use the region from get_browser_state. Never ask the user for a region.
- Never ask intent/region questions. If the request is read-only, return only the state.inspect action.
- Output ONLY a JSON object with this exact shape:
{
  "summary": "one sentence approach",
  "why": "one sentence cost/correctness reason",
  "matchedRule": "static-site|small-api|vm|database|iam|clarify",
  "steps": [{"label":"...","actionId":"...","params":{},"note":"optional"}],
  "questions": ["..."],
  "budgetUsd": 10,
  "region": "copy the region from get_browser_state"
}
- Every actionId must come from list_actions.
- Ask questions instead of guessing region, traffic, or budget when missing.`;

const TOOLS = [
  {
    type: 'function',
    function: {
      name: 'get_browser_state',
      description: 'Read the currently attached AWS console tab: service, region, account, heading, and active resource IDs.',
      parameters: { type: 'object', properties: {} }
    }
  },
  {
    type: 'function',
    function: {
      name: 'search_aws_docs',
      description: 'Search the local AWS documentation index.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string' },
          topK: { type: 'number' }
        },
        required: ['query']
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'get_recent_aws_updates',
      description: 'List recent AWS What\'s New items.',
      parameters: {
        type: 'object',
        properties: { limit: { type: 'number' } }
      }
    }
  },
  {
    type: 'function',
    function: {
      name: 'list_actions',
      description: 'List allowed browser UI action adapters with their IDs.',
      parameters: { type: 'object', properties: {} }
    }
  },
  {
    type: 'function',
    function: {
      name: 'quote_cost',
      description: 'Get a verified monthly AWS price quote for a plan rule and region.',
      parameters: {
        type: 'object',
        properties: {
          rule: { type: 'string', enum: [...RULES] },
          region: { type: 'string' }
        },
        required: ['rule']
      }
    }
  }
];

function compactState(state) {
  if (!state) return { connected: false };
  return {
    connected: true,
    service: state.service,
    region: state.region,
    account: state.account ? `${state.account.slice(0, 4)}••••${state.account.slice(-4)}` : null,
    heading: state.heading,
    url: state.url,
    resources: (state.resources || []).slice(0, 20),
    interactiveCount: (state.interactives || []).length
  };
}

function makeToolHandler(cfg, bridge) {
  return async (name, args = {}) => {
    switch (name) {
      case 'get_browser_state':
        return compactState(bridge.state);
      case 'search_aws_docs':
        return searchDocs(cfg, String(args.query || ''), Number(args.topK) || 3);
      case 'get_recent_aws_updates':
        return recentUpdates(cfg, Number(args.limit) || 5);
      case 'list_actions':
        return listActions();
      case 'quote_cost': {
        const region = String(args.region || bridge.state?.region || '');
        if (!region) return { error: 'No console region is available from the browser extension.' };
        return quoteRuleCost(cfg, String(args.rule || 'clarify'), region);
      }
      default:
        return { error: `Unknown tool: ${name}` };
    }
  };
}

function parseModelPlan(content, base) {
  const cleaned = String(content || '').replace(/```json/gi, '').replace(/```/g, '').trim();
  const match = cleaned.match(/\{[\s\S]*\}/);
  if (!match) throw new Error('Model did not return a JSON object');
  const data = JSON.parse(match[0]);

  const steps = Array.isArray(data.steps)
    ? data.steps
        .filter(step => step && getAction(step.actionId))
        .map(step => ({
          label: String(step.label || step.actionId),
          actionId: step.actionId,
          ...(step.params && typeof step.params === 'object' ? { params: step.params } : {}),
          ...(step.note ? { note: String(step.note) } : {})
        }))
    : [];

  if (!steps.length) throw new Error('Model returned no valid action steps');

  return {
    summary: String(data.summary || base.summary),
    why: String(data.why || base.why),
    matchedRule: RULES.has(data.matchedRule) ? data.matchedRule : base.matchedRule,
    steps,
    // The console region is authoritative and redundant questions are forbidden.
    questions: [],
    budgetUsd: Number.isFinite(Number(data.budgetUsd)) ? Number(data.budgetUsd) : base.budgetUsd,
    region: base.region || null
  };
}

export async function runModelPlan(cfg, { prompt, basePlan, bridge, logger = () => {}, chat } = {}) {
  // Safety first: a read-only decision must never ask a model for mutating steps.
  const readOnly = basePlan?.readOnly === true || basePlan?.intent?.readOnly === true;
  if (readOnly) {
    logger('model: skipped for read-only request');
    return {
      ...basePlan,
      steps: [{ label: 'Read current AWS console state', actionId: 'state.inspect' }],
      questions: [],
      status: 'ready',
      readOnlyGuard: true
    };
  }

  const toolHandler = makeToolHandler(cfg, bridge);
  const callChat = chat || ((options) => chatWithTools(cfg, options));

  const content = await callChat({
    messages: [
      { role: 'system', content: SYSTEM },
      {
        role: 'user',
        content: `User request: ${prompt}\nInitial heuristic plan: ${JSON.stringify({
          matchedRule: basePlan.matchedRule,
          summary: basePlan.summary,
          cost: basePlan.cost
        })}\nUse tools, then return the JSON plan.`
      }
    ],
    tools: TOOLS,
    toolHandler,
    maxTurns: 4,
    logger
  });

  const parsed = parseModelPlan(content, basePlan);
  const plan = {
    ...basePlan,
    ...parsed,
    id: basePlan.id,
    createdAt: basePlan.createdAt,
    heuristicFromModel: true,
    status: parsed.questions.length ? 'needs_clarification' : 'ready'
  };

  logger(`model: planned with ${plan.steps.length} verified action(s) via ${plan.matchedRule}`);
  return plan;
}

export const MODEL_TOOLS = TOOLS;
