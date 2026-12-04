import fs from 'node:fs';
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

const guidedPlan = await interpretPrompt({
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
if (guidedPlan.mode !== 'plan') throw new Error('Missing parameter blocked the guided plan before execution');
if (guidedPlan.plan?.steps.length !== 1) throw new Error('Guided plan lost its step');
if (guidedPlan.plan.guided !== true) throw new Error('Guided plan was not marked guided');

let sawHistory = false;
await interpretPrompt({
  cfg,
  prompt: 'now stop it',
  state,
  history: [{ role: 'user', text: 'launch an instance named web' }],
  outcome: 'Created instance i-0abc1234def56789',
  chat: async ({ messages }) => {
    const serialized = JSON.stringify(messages);
    sawHistory = serialized.includes('launch an instance named web')
      && serialized.includes('i-0abc1234def56789');
    return JSON.stringify({ mode: 'answer', answer: 'Stopped i-0abc1234def56789 in eu-west-1.', readOnly: true });
  }
});
if (!sawHistory) throw new Error('Conversation history and last outcome were not passed to the model');

const resumed = await interpretPrompt({
  cfg,
  prompt: 't3.small',
  state,
  pendingQuestion: { param: 'instanceType', question: 'Which instance type?' },
  chat: async () => JSON.stringify({
    mode: 'resume',
    answers: { instanceType: 't3.small' },
    answer: 'Using t3.small.'
  })
});
if (resumed.mode !== 'resume') throw new Error('Follow-up answer was not treated as a resume');
if (resumed.answers.instanceType !== 't3.small') throw new Error('Resume answer was not normalized');

const rejectedNavigate = await interpretPrompt({
  cfg,
  prompt: 'open the bucket list',
  state,
  chat: async () => JSON.stringify({
    mode: 'plan',
    readOnly: false,
    plan: {
      summary: 'Open buckets',
      steps: [{
        label: 'Navigate',
        actionId: 'browser.sequence',
        commands: [{ action: 'navigate', params: { url: 'https://ap-south-1.console.aws.amazon.com/s3/buckets?region=ap-south-1' } }]
      }]
    }
  })
}).catch(err => err);
if (!(rejectedNavigate instanceof Error)) throw new Error('Model-invented region survived navigation validation');

const unverifiedSequence = await interpretPrompt({
  cfg,
  prompt: 'create a widget',
  state,
  chat: async () => JSON.stringify({
    mode: 'plan',
    readOnly: false,
    plan: {
      summary: 'Use the wizard',
      steps: [{
        label: 'Widget wizard',
        actionId: 'browser.sequence',
        commands: [{ action: 'click', params: { candidates: ['Create widget'] } }]
      }]
    }
  })
}).catch(err => err);
if (!(unverifiedSequence instanceof Error)) throw new Error('Generic wizard without visible verification survived validation');

const verifiedSequence = await interpretPrompt({
  cfg,
  prompt: 'create a widget',
  state,
  chat: async () => JSON.stringify({
    mode: 'plan',
    readOnly: false,
    plan: {
      summary: 'Use the wizard',
      steps: [{
        label: 'Widget wizard',
        actionId: 'browser.sequence',
        commands: [
          { action: 'click', params: { candidates: ['Create widget'] } },
          { action: 'assert', params: { texts: ['Widgets', 'Created'] } }
        ]
      }]
    }
  })
});
if (verifiedSequence.plan?.steps.length !== 1) throw new Error('Verified generic wizard step was dropped');

const queryDecision = await interpretPrompt({
  cfg,
  prompt: 'how many buckets do I have',
  state,
  chat: async ({ messages }) => {
    const serialized = JSON.stringify(messages);
    if (!serialized.includes('AWS CLI OUTPUT FROM THE LOGGED-IN CLOUDSHELL')) {
      throw new Error('CLI output channel was not passed to the model');
    }
    return JSON.stringify({
      mode: 'query',
      readOnly: true,
      plan: {
        summary: 'List S3 buckets',
        steps: [{
          label: 'List buckets',
          actionId: 'aws.cli.read',
          params: { service: 's3api', operation: 'list-buckets', args: {} }
        }]
      }
    });
  }
});
if (queryDecision.mode !== 'query' || !queryDecision.readOnly) throw new Error('Read-only CLI query was not accepted');
if (queryDecision.plan?.steps[0]?.actionId !== 'aws.cli.read') throw new Error('Query step was dropped');
if (queryDecision.answer) throw new Error('Query mode should wait for CLI output before answering');

const rejectedMixedQuery = await interpretPrompt({
  cfg,
  prompt: 'delete old buckets',
  state,
  chat: async () => JSON.stringify({
    mode: 'query',
    readOnly: true,
    plan: {
      summary: 'Delete buckets',
      steps: [{ label: 'Delete', actionId: 'aws.cli.destructive', params: { service: 's3api', operation: 'delete-bucket' } }]
    }
  })
}).catch(err => err);
if (!(rejectedMixedQuery instanceof Error)) throw new Error('Query mode accepted a destructive step');

const indexSource = fs.readFileSync(new URL('../server/index.js', import.meta.url), 'utf8');
if (!indexSource.includes('pendingQuestionForModel(paused.pendingQuestion)')
  || !indexSource.includes('userAnswersOnly(decision.answers)')) {
  throw new Error('Model prompt boundary does not hide or reject safety confirmations');
}

console.log('[intent] missing parameter stays guided for step-by-step questions PASS');
console.log('[intent] conversation history + resume answer PASS');
console.log('[intent] generic wizard navigation is pinned to the live region PASS');
console.log('[intent] generic wizard requires visible-result verification PASS');
console.log('[intent] exact read-only CLI query mode PASS');
console.log('[intent] safety confirmations are hidden from the model PASS');
console.log('[intent] LLM answer decision PASS');
console.log('[intent] action plan + console region PASS');
console.log('[intent] read-only mutation blocked PASS');
console.log('[intent] ALL PASS');
