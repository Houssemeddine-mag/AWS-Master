import { executePlan } from '../server/executor.js';
import { recordAnswers, pendingQuestionForModel, userAnswersOnly } from '../server/guidance.js';

const fakeState = {
  url: 'https://us-east-1.console.aws.amazon.com/ec2/home?region=us-east-1#Instances:',
  service: 'ec2',
  region: 'us-east-1',
  account: '123456789012',
  resources: [{ type: 'ec2', id: 'i-0abc1234def56789', status: 'running' }],
  ts: Date.now()
};

// Simulate a stale/bypassed plan that still contains the EC2 launch adapter.
const unsafePlan = {
  id: 'unsafe-plan',
  request: 'check ec2 instances',
  status: 'approved',
  readOnly: true,
  steps: [
    { label: 'Read current console state', actionId: 'state.inspect' },
    { label: 'Launch t3.micro', actionId: 'ec2.instance.launch' }
  ]
};

const calls = [];
const bridge = {
  state: fakeState,
  log: () => {},
  setState: state => { bridge.state = state; },
  request: async (action, params) => {
    calls.push({ action, params });
    return action === 'getState' ? fakeState : { ok: true };
  }
};

const blocked = await executePlan(unsafePlan, bridge, {});
if (blocked.ok) throw new Error('Read-only plan with a mutating step was executed');
if (!/read-only/i.test(blocked.reason)) throw new Error(`Wrong block reason: ${blocked.reason}`);
if (calls.length) throw new Error(`Browser commands were attempted before the block: ${calls.map(c => c.action).join(', ')}`);
if (unsafePlan.status !== 'blocked') throw new Error('Unsafe plan was not marked blocked');
console.log('[executor] read-only mutating plan blocked before browser commands PASS');

const safePlan = {
  id: 'safe-plan',
  request: 'check ec2 instances',
  status: 'approved',
  steps: [{ label: 'Read current console state', actionId: 'state.inspect' }]
};
calls.length = 0;
const safe = await executePlan(safePlan, bridge, {});
if (!safe.ok) throw new Error(`Inspection-only plan failed: ${safe.reason}`);
if (calls.some(call => call.action !== 'getState')) throw new Error(`Inspection plan used non-read commands: ${calls.map(c => c.action).join(', ')}`);
console.log('[executor] inspection-only plan executes with reads only PASS');

const destructivePlan = () => ({
  id: 'destructive-plan',
  request: 'terminate the instance',
  status: 'approved',
  steps: [{ label: 'Terminate instance', actionId: 'ec2.instance.terminate', params: { instanceId: 'i-0abc1234def56789' } }]
});
calls.length = 0;
const blockedDestructive = await executePlan(destructivePlan(), bridge, {});
if (blockedDestructive.ok) throw new Error('Destructive action executed without explicit approval');
if (calls.length) throw new Error(`Destructive browser commands were attempted before approval: ${calls.map(c => c.action).join(', ')}`);
if (!/destructive/i.test(blockedDestructive.reason)) throw new Error(`Wrong destructive block reason: ${blockedDestructive.reason}`);
console.log('[executor] destructive action blocked before explicit approval PASS');

const awaitingConfirmation = destructivePlan();
awaitingConfirmation.allowDestructive = true;
calls.length = 0;
const confirmationPause = await executePlan(awaitingConfirmation, bridge, {});
if (!confirmationPause.paused || confirmationPause.question.kind !== 'confirmText') {
  throw new Error('Destructive step did not pause for a typed confirmation');
}
if (confirmationPause.question.expected !== 'i-0abc1234def56789') {
  throw new Error('Typed confirmation did not require the exact resource');
}
if ('expected' in (pendingQuestionForModel(confirmationPause.question) || {})) {
  throw new Error('Model was given the exact safety confirmation text');
}
if (Object.keys(userAnswersOnly({ __confirmDestructive: 'i-0abc1234def56789', groupName: 'web-sg' })).join(',') !== 'groupName') {
  throw new Error('Model-generated safety answers were not rejected');
}
if (calls.some(call => call.action === 'click' || call.action === 'type')) {
  throw new Error('Browser mutation ran before typed confirmation');
}
console.log('[executor] destructive typed confirmation is required PASS');

recordAnswers(awaitingConfirmation, { __confirmDestructive: 'DELETE' });
calls.length = 0;
const wrongConfirmation = await executePlan(awaitingConfirmation, bridge, {});
if (wrongConfirmation.ok) throw new Error('Wrong typed confirmation was accepted');
if (!/confirmation/i.test(wrongConfirmation.reason)) throw new Error(`Wrong confirmation block reason: ${wrongConfirmation.reason}`);
if (calls.some(call => call.action === 'click' || call.action === 'type')) {
  throw new Error('Browser mutation ran after an incorrect typed confirmation');
}
console.log('[executor] incorrect typed confirmation blocks all mutations PASS');

recordAnswers(awaitingConfirmation, { __confirmDestructive: 'i-0abc1234def56789' });
calls.length = 0;
const allowedDestructive = await executePlan(awaitingConfirmation, bridge, {});
if (!allowedDestructive.ok) throw new Error(`Explicitly approved destructive action failed: ${allowedDestructive.reason}`);
if (!calls.some(call => call.action === 'click')) throw new Error(`Approved destructive action did not use browser commands: ${calls.map(c => c.action).join(', ')}`);
if (!calls.some(call => call.action === 'click' && call.params?.strict === true)) {
  throw new Error('Destructive clicks did not require unambiguous targets');
}
console.log('[executor] approved destructive action runs after exact confirmation PASS');

const staleState = { ...fakeState, region: 'eu-west-1', url: 'https://eu-west-1.console.aws.amazon.com/ec2/home?region=eu-west-1#Instances:' };
const staleBridge = {
  state: staleState,
  log: () => {},
  setState: state => { staleBridge.state = state; },
  request: async action => (action === 'getState' ? staleState : { ok: true })
};
const stalePlan = {
  id: 'stale-plan',
  request: 'terminate the instance',
  status: 'approved',
  allowDestructive: true,
  region: 'us-east-1',
  answers: { __confirmDestructive: 'i-0abc1234def56789' },
  steps: [{ label: 'Terminate instance', actionId: 'ec2.instance.terminate', params: { instanceId: 'i-0abc1234def56789' } }]
};
calls.length = 0;
const stale = await executePlan(stalePlan, staleBridge, {});
if (stale.ok) throw new Error('Mutating step ran on a stale/foreign-region console state');
if (!/stale|region/i.test(stale.reason)) throw new Error(`Wrong stale-state reason: ${stale.reason}`);
if (calls.some(call => call.action === 'click' || call.action === 'type')) {
  throw new Error('Browser mutation ran on stale state');
}
console.log('[executor] stale/foreign region guard blocks mutations PASS');

const questions = [];
const guidedBridge = {
  state: fakeState,
  log: () => {},
  setState: state => { guidedBridge.state = state; },
  broadcastTerminal: (type, payload) => { if (type === 'question') questions.push(payload); },
  request: async action => {
    calls.push({ action });
    return action === 'getState' ? fakeState : { ok: true };
  }
};
const guidedPlan = {
  id: 'guided-plan',
  region: 'us-east-1',
  request: 'create a security group',
  status: 'approved',
  guided: true,
  steps: [{ label: 'Create security group', actionId: 'ec2.securityGroup.create', params: {} }]
};
calls.length = 0;
const firstPause = await executePlan(guidedPlan, guidedBridge, {});
if (!firstPause.paused || guidedPlan.status !== 'waiting_for_user') throw new Error('Guided step did not pause for a decision');
if (firstPause.question.param !== 'groupName') throw new Error(`Wrong first decision: ${firstPause.question.param}`);
if (calls.some(call => call.action === 'click' || call.action === 'type')) throw new Error('Browser commands ran before the first decision');
recordAnswers(guidedPlan, { groupName: 'web-sg' });

const secondPause = await executePlan(guidedPlan, guidedBridge, {});
if (!secondPause.paused || secondPause.question.param !== 'vpc') throw new Error('Guided step did not ask the next decision');
recordAnswers(guidedPlan, { vpc: 'Default VPC' });

const completed = await executePlan(guidedPlan, guidedBridge, {});
if (!completed.ok || guidedPlan.status !== 'executed') throw new Error(`Guided plan did not resume to completion: ${completed.reason}`);
if (!calls.some(call => call.action === 'click') || !calls.some(call => call.action === 'type')) throw new Error('Resumed guided step did not use browser commands');
if (questions.length !== 2) throw new Error(`Expected two decision questions, got ${questions.length}`);
console.log('[executor] guided step pauses, asks, and resumes to completion PASS');

const shellCalls = [];
const shellBridge = {
  state: fakeState,
  log: () => {},
  setState: state => { shellBridge.state = state; },
  request: async (action, params) => {
    shellCalls.push({ action, params });
    if (action === 'click') throw new Error('No unambiguous visible element matching: Launch instance');
    if (action === 'cloudshell') return { ok: true, output: 'i-0123456789abcdef0\n' };
    if (action === 'getState') return fakeState;
    return { ok: true };
  }
};
const shellPlan = {
  id: 'shell-plan',
  region: 'us-east-1',
  status: 'approved',
  guided: false,
  request: 'create a new ec2 instance named stream',
  steps: [{
    label: 'Launch EC2 instance',
    actionId: 'ec2.instance.launch',
    params: { instanceName: 'stream', instanceType: 't3.small' }
  }]
};
const shellResult = await executePlan(shellPlan, shellBridge, { cloudShell: { enabled: true, timeoutMs: 1000 } });
if (!shellResult.ok || shellPlan.status !== 'executed') throw new Error(`CloudShell fallback did not complete: ${shellResult.reason}`);
if (!shellCalls.some(call => call.action === 'navigate' && String(call.params.url).includes('cloudshell'))) {
  throw new Error('Fallback did not open CloudShell');
}
if (!shellCalls.some(call => call.action === 'cloudshell' && String(call.params.command).includes('aws ec2 run-instances'))) {
  throw new Error('Fallback did not run the validated AWS CLI command');
}
if (!shellCalls.some(call => call.action === 'navigate' && String(call.params.url).includes('/ec2/home'))) {
  throw new Error('Fallback did not return to the EC2 console for verification');
}
if (shellResult.results[0].via !== 'cloudshell') throw new Error('Fallback result was not recorded');
console.log('[executor] UI failure recovered through guarded CloudShell fallback PASS');

const queryCalls = [];
const queryBridge = {
  state: { ...fakeState, service: 'ec2', url: 'https://us-east-1.console.aws.amazon.com/ec2/home?region=us-east-1#Instances:' },
  log: () => {},
  setState: state => { queryBridge.state = state; },
  request: async (action, params) => {
    queryCalls.push({ action, params });
    if (action === 'cloudshell') return { ok: true, output: '{"Instances":[{"InstanceId":"i-0123456789abcdef0"}]}', markerFound: true };
    if (action === 'getState') return queryBridge.state;
    return { ok: true };
  }
};
const queryPlan = {
  id: 'query-plan',
  region: 'us-east-1',
  status: 'approved',
  readOnly: true,
  guided: false,
  request: 'list my EC2 instances',
  steps: [{
    label: 'Describe EC2 instances',
    actionId: 'aws.cli.read',
    params: { service: 'ec2', operation: 'describe-instances', args: {} }
  }]
};
const queryResult = await executePlan(queryPlan, queryBridge, { cloudShell: { enabled: true } });
if (!queryResult.ok || queryPlan.status !== 'executed') throw new Error(`Generic CLI query failed: ${queryResult.reason}`);
if (!queryCalls.some(call => call.action === 'cloudshell' && String(call.params.command).includes('aws ec2 describe-instances'))) {
  throw new Error('Generic CLI query did not run the structured AWS CLI command');
}
if (queryCalls.some(call => call.action === 'navigate' && String(call.params.url).includes('/ec2/home'))) {
  throw new Error('Read-only CLI query incorrectly navigated for mutation verification');
}
if (!queryPlan.steps[0].output?.includes('i-0123456789abcdef0')) throw new Error('CLI output was not stored for the answer');
console.log('[executor] generic read-only AWS CLI query returns exact output PASS');

let cliDisabled = false;
const disabledPlan = structuredClone(queryPlan);
disabledPlan.id = 'cli-disabled-plan';
disabledPlan.status = 'approved';
disabledPlan.execution = { stepIndex: 0 };
disabledPlan.results = [];
try {
  const disabledResult = await executePlan(disabledPlan, queryBridge, { cloudShell: { enabled: false } });
  cliDisabled = !disabledResult.ok && /disabled/i.test(disabledResult.reason || '');
} catch { cliDisabled = true; }
if (!cliDisabled) throw new Error('Generic CLI action was allowed with CloudShell disabled');
console.log('[executor] generic CLI actions refuse to run without CloudShell PASS');

console.log('[executor] ALL PASS');
