import { executePlan } from '../server/executor.js';

const fakeState = {
  service: 'ec2',
  region: 'us-east-1',
  account: '123456789012',
  resources: [{ type: 'ec2', id: 'i-0abc1234def56789', status: 'running' }]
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
  log: () => {},
  setState: () => {},
  request: async action => {
    calls.push(action);
    return fakeState;
  }
};

const blocked = await executePlan(unsafePlan, bridge, {});
if (blocked.ok) throw new Error('Read-only plan with a mutating step was executed');
if (!/read-only/i.test(blocked.reason)) throw new Error(`Wrong block reason: ${blocked.reason}`);
if (calls.length) throw new Error(`Browser commands were attempted before the block: ${calls.join(', ')}`);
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
if (calls.some(action => action !== 'getState')) throw new Error(`Inspection plan used non-read commands: ${calls.join(', ')}`);
console.log('[executor] inspection-only plan executes with reads only PASS');

const destructivePlan = {
  id: 'destructive-plan',
  request: 'terminate the instance',
  status: 'approved',
  steps: [{ label: 'Terminate instance', actionId: 'ec2.instance.terminate', params: { instanceId: 'i-0abc1234def56789' } }]
};
calls.length = 0;
const blockedDestructive = await executePlan(destructivePlan, bridge, {});
if (blockedDestructive.ok) throw new Error('Destructive action executed without explicit approval');
if (calls.length) throw new Error(`Destructive browser commands were attempted before approval: ${calls.join(', ')}`);
if (!/destructive/i.test(blockedDestructive.reason)) throw new Error(`Wrong destructive block reason: ${blockedDestructive.reason}`);
console.log('[executor] destructive action blocked before explicit approval PASS');

destructivePlan.status = 'approved';
destructivePlan.allowDestructive = true;
calls.length = 0;
const allowedDestructive = await executePlan(destructivePlan, bridge, {});
if (!allowedDestructive.ok) throw new Error(`Explicitly approved destructive action failed: ${allowedDestructive.reason}`);
if (calls[0] !== 'click') throw new Error(`Approved destructive action did not use browser commands: ${calls.join(', ')}`);
console.log('[executor] explicitly approved destructive action runs PASS');
console.log('[executor] ALL PASS');
