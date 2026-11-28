// Live test against the locally registered OpenCode service (Big Pickle).
// Run with: node tests/opencode-live.js
import { loadConfig } from '../server/config.js';
import { chatWithTools, isModelConfigured, opencodeServiceUrl } from '../server/model.js';
import { runModelPlan } from '../server/agent/loop.js';

const cfg = loadConfig();
console.log('[opencode] provider:', cfg.model.provider, '| model:', cfg.model.model);
console.log('[opencode] service:', opencodeServiceUrl(), '| configured:', isModelConfigured(cfg));

if (!isModelConfigured(cfg)) throw new Error('OpenCode service not configured');

const raw = await chatWithTools(cfg, {
  messages: [
    { role: 'system', content: 'Reply with exactly one JSON object: {"ok":true,"model":"big-pickle"}. Nothing else.' },
    { role: 'user', content: 'Ping test.' }
  ],
  tools: [],
  toolHandler: async () => ({ skipped: true })
});
console.log('[opencode] raw reply:', raw);

const bridge = {
  state: {
    service: 'lambda',
    region: 'us-east-1',
    account: '123456789012',
    heading: 'Functions',
    url: 'https://us-east-1.console.aws.amazon.com/lambda/home?region=us-east-1',
    resources: [{ type: 'lambda', id: 'arn:aws:lambda:us-east-1:123456789012:function:demo', status: 'active' }],
    interactives: []
  }
};
const basePlan = {
  id: 'live-opencode-plan',
  createdAt: new Date().toISOString(),
  request: 'small webhook API with low traffic in us-east-1, budget 10 dollars',
  budgetUsd: 10,
  matchedRule: 'small-api',
  summary: 'Lambda instead of EC2',
  why: 'cheaper',
  steps: [{ label: 'Check state', actionId: 'state.inspect' }],
  questions: [],
  cost: { min: 0, max: 2, unit: 'USD/month' }
};

const plan = await runModelPlan(cfg, {
  prompt: basePlan.request,
  basePlan,
  bridge,
  logger: message => console.log('[opencode]', message)
});

console.log('[opencode] plan:', JSON.stringify({
  heuristicFromModel: plan.heuristicFromModel,
  summary: plan.summary,
  why: plan.why,
  matchedRule: plan.matchedRule,
  steps: plan.steps,
  questions: plan.questions,
  budgetUsd: plan.budgetUsd,
  region: plan.region
}, null, 2));
console.log('[opencode] LIVE PASS');
