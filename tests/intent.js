import { interpretPrompt } from '../server/intent.js';
import { loadConfig } from '../server/config.js';

const cfg = loadConfig();
const state = {
  url: 'https://eu-west-1.console.aws.amazon.com/ec2/home?region=eu-west-1#Instances:',
  service: 'ec2',
  region: 'eu-west-1',
  account: '123456789012',
  resources: [{ type: 'ec2', id: 'i-0abc1234def56789', status: 'running' }],
  text: 'Instances (2) i-0abc1234def56789 Running',
  interactives: []
};

const answerDecision = await interpretPrompt({
  cfg,
  prompt: 'check ec2 instances in ap-south-1',
  state,
  chat: async () => JSON.stringify({
    mode: 'answer',
    answer: 'I can see one running EC2 instance in eu-west-1.',
    readOnly: true,
    region: 'ap-south-1',
    consoleTarget: null,
    questions: []
  })
});
if (answerDecision.mode !== 'answer') throw new Error('Read-only request was not an answer');
if (!answerDecision.readOnly) throw new Error('Read-only request was marked as an action');
if (answerDecision.region !== 'eu-west-1') throw new Error('Model overrode the console region');
if (answerDecision.plan) throw new Error('Read-only answer contained a plan');

const planDecision = await interpretPrompt({
  cfg,
  prompt: 'launch a small webhook API',
  state,
  chat: async () => JSON.stringify({
    mode: 'plan',
    readOnly: false,
    region: 'ap-south-1',
    questions: ['Which region should this use?', 'What runtime do you prefer?'],
    plan: {
      summary: 'Use Lambda',
      why: 'Cheaper than EC2',
      matchedRule: 'small-api',
      cost: { min: 0, max: 2, unit: 'USD/month' },
      budgetUsd: 10,
      steps: [
        { label: 'Check state', actionId: 'state.inspect' },
        { label: 'Create function', actionId: 'lambda.function.create', params: { functionName: 'demo' } },
        { label: 'Drop this', actionId: 'danger.delete.everything' }
      ]
    }
  })
});
if (planDecision.mode !== 'plan') throw new Error('Action request was not a plan');
if (planDecision.readOnly) throw new Error('Action plan was marked read-only');
if (planDecision.region !== 'eu-west-1') throw new Error('Action plan used a model-invented region');
if (planDecision.questions.some(q => /region/i.test(q))) throw new Error('Model asked for the region');
if (planDecision.plan.steps.length !== 2) throw new Error('Invalid action steps were not filtered');

const unsafeReadDecision = await interpretPrompt({
  cfg,
  prompt: 'check instances',
  state,
  chat: async () => JSON.stringify({
    mode: 'plan',
    readOnly: true,
    plan: {
      summary: 'Check and launch',
      steps: [{ label: 'Launch', actionId: 'ec2.instance.launch' }]
    }
  })
}).catch(err => err);
if (unsafeReadDecision instanceof Error) {
  if (!/valid UI action/i.test(unsafeReadDecision.message)) throw new Error(`Wrong read-only rejection: ${unsafeReadDecision.message}`);
} else if (unsafeReadDecision.plan?.steps.some(step => step.actionId !== 'state.inspect')) {
  throw new Error('Read-only decision kept a mutating action');
}

const missingParam = await interpretPrompt({
  cfg,
  prompt: 'start that instance',
  state,
  chat: async () => JSON.stringify({
    mode: 'plan',
    readOnly: false,
    plan: {
      summary: 'Start the EC2 instance',
      steps: [{ label: 'Start instance', actionId: 'ec2.instance.start' }]
    }
  })
});
if (missingParam.mode !== 'clarify') throw new Error('Missing required parameter did not become a clarification');
if (!missingParam.questions.some(q => /instance id/i.test(q))) throw new Error('Clarification did not ask for the instance ID');
if (missingParam.questions.some(q => /region/i.test(q))) throw new Error('Clarification asked for the region');
if (missingParam.plan) throw new Error('Clarification still carried an executable plan');

console.log('[intent] missing required parameter becomes a clarification PASS');
console.log('[intent] LLM answer decision PASS');
console.log('[intent] action plan + console region PASS');
console.log('[intent] read-only mutation blocked PASS');
console.log('[intent] ALL PASS');
