import { loadConfig } from '../server/config.js';
import { runModelPlan, MODEL_TOOLS } from '../server/agent/loop.js';

const cfg = loadConfig();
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
  id: 'test-model-plan',
  createdAt: new Date().toISOString(),
  request: 'small webhook API',
  budgetUsd: 10,
  region: 'us-east-1',
  matchedRule: 'small-api',
  summary: 'Lambda instead of EC2',
  why: 'cheaper',
  steps: [{ label: 'Check state', actionId: 'state.inspect' }],
  questions: [],
  cost: { min: 0, max: 2, unit: 'USD/month' }
};

const fakeChat = async ({ toolHandler }) => {
  const actions = await toolHandler('list_actions', {});
  const state = await toolHandler('get_browser_state', {});
  if (!actions.length) throw new Error('list_actions tool failed');
  if (state.region !== 'us-east-1') throw new Error('get_browser_state tool failed');
  if (!MODEL_TOOLS.some(t => t.function.name === 'quote_cost')) throw new Error('quote_cost tool missing');

  return JSON.stringify({
    summary: 'Model chose Lambda with a budget guard',
    why: 'No idle compute and verified pricing',
    matchedRule: 'small-api',
    steps: [
      { label: 'Check existing functions', actionId: 'state.inspect' },
      { label: 'Create function', actionId: 'lambda.function.create', params: { functionName: 'webhook-handler' } },
      { label: 'This must be dropped', actionId: 'danger.delete.everything' }
    ],
    questions: [],
    budgetUsd: 10,
    region: 'ap-south-1',
    questions: ['Which region?']
  });
};

const plan = await runModelPlan(cfg, {
  prompt: 'small webhook API in us-east-1, budget 10 dollars',
  basePlan,
  bridge,
  chat: fakeChat,
  logger: () => {}
});

if (!plan.heuristicFromModel) throw new Error('Model flag not set');
if (plan.steps.length !== 2) throw new Error(`Invalid action steps not filtered: ${plan.steps.length}`);
if (plan.steps.some(s => s.actionId === 'danger.delete.everything')) throw new Error('Invalid action survived validation');
if (plan.status !== 'ready') throw new Error(`Unexpected status ${plan.status}`);
if (plan.summary !== 'Model chose Lambda with a budget guard') throw new Error('Model summary not applied');
if (plan.questions.length) throw new Error(`Model produced redundant questions: ${plan.questions.join(' | ')}`);
if (plan.region !== 'us-east-1') throw new Error(`Model overrode console region: ${plan.region}`);
console.log('[agent] model tool loop + validation PASS');

let modelCalledForRead = false;
const readPlan = await runModelPlan(cfg, {
  prompt: 'check ec2 instances',
  basePlan: {
    ...basePlan,
    request: 'check ec2 instances',
    readOnly: true,
    steps: [{ label: 'Read current AWS console state', actionId: 'state.inspect' }]
  },
  bridge,
  chat: async () => {
    modelCalledForRead = true;
    return JSON.stringify({
      matchedRule: 'vm',
      steps: [{ label: 'Launch t3.micro', actionId: 'ec2.instance.launch' }]
    });
  },
  logger: () => {}
});
if (modelCalledForRead) throw new Error('Model was called for a read-only request');
if (!readPlan.readOnlyGuard) throw new Error('Read-only model guard did not engage');
if (readPlan.steps.some(s => s.actionId !== 'state.inspect')) throw new Error('Read-only model plan contains mutating steps');
console.log('[agent] read-only model guard PASS');
console.log('[agent] ALL PASS');
