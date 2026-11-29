// End-to-end check for guided execution: cancellation, approval, pause, answer,
// resume, completion, and the account overview broadcast. Runs against a backend
// started with tests/fixtures/decisions.json loaded into AGENT_TEST_DECISIONS.

import WebSocket from 'ws';

const BASE = process.env.AGENT_TEST_BASE || 'http://127.0.0.1:8791';
const WS_BASE = BASE.replace(/^http/, 'ws');
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

const fakeState = {
  url: 'https://us-east-1.console.aws.amazon.com/ec2/home?region=us-east-1#Instances:',
  title: 'Instances',
  heading: 'Instances',
  service: 'ec2',
  region: 'us-east-1',
  account: '123456789012',
  text: 'i-0abc1234def56789 running',
  interactives: [],
  resources: [{ type: 'ec2', id: 'i-0abc1234def56789', status: 'running' }],
  ts: Date.now()
};

const ext = new WebSocket(`${WS_BASE}/ws/extension`);
const term = new WebSocket(`${WS_BASE}/ws/terminal`);
const commands = [];
const questions = [];
let cancelledEvents = 0;
let overviewEvents = 0;

ext.on('message', raw => {
  const msg = JSON.parse(raw.toString());
  if (msg.type !== 'command') return;
  commands.push({ action: msg.action, params: msg.params || {} });
  if (msg.action === 'getState') {
    ext.send(JSON.stringify({ type: 'state', data: fakeState }));
    ext.send(JSON.stringify({ type: 'result', id: msg.id, ok: true, data: fakeState }));
  } else {
    ext.send(JSON.stringify({ type: 'result', id: msg.id, ok: true, data: { ok: true } }));
  }
});

term.on('message', raw => {
  const msg = JSON.parse(raw.toString());
  if (msg.type === 'question') questions.push(msg.payload);
  if (msg.type === 'cancelled') cancelledEvents += 1;
  if (msg.type === 'accountOverview') overviewEvents += 1;
});

await Promise.all([
  new Promise(resolve => ext.once('open', resolve)),
  new Promise(resolve => term.once('open', resolve))
]);
await wait(100);
ext.send(JSON.stringify({ type: 'browser', data: { tabId: 7, url: fakeState.url } }));
await wait(50);

const post = async (path, body) => {
  const res = await fetch(`${BASE}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body)
  });
  return { status: res.status, data: await res.json() };
};

const started = await post('/api/task', { prompt: 'create a security group' });
if (!started.data.paused) throw new Error(`Guided plan did not pause: ${JSON.stringify(started.data)}`);
if (started.data.question.param !== 'groupName') throw new Error('First guided question was not the group name');
if (commands.some(command => command.action === 'click' || command.action === 'type')) {
  throw new Error('Browser commands ran before the first user decision');
}

const planId = started.data.planId || started.data.question?.planId;
const commandCountBeforeCancel = commands.length;
const cancelled = await post('/api/cancel', { planId });
if (!cancelled.data.cancelled || cancelled.data.status !== 'cancelled') {
  throw new Error(`Cancel did not stop the plan: ${JSON.stringify(cancelled.data)}`);
}
await wait(100);
if (!cancelledEvents) throw new Error('Terminal did not receive the cancellation event');
if (commands.slice(commandCountBeforeCancel).some(command => command.action === 'click' || command.action === 'type')) {
  throw new Error('Browser mutations continued after cancellation');
}
const answerAfterCancel = await post('/api/answer', { planId, answers: { groupName: 'web-sg' } });
if (answerAfterCancel.status !== 409) throw new Error('Cancelled workflow accepted a late answer');

const restarted = await post('/api/task', { prompt: 'create a security group' });
if (!restarted.data.paused || restarted.data.question.param !== 'groupName') {
  throw new Error(`New workflow did not pause after cancellation: ${JSON.stringify(restarted.data)}`);
}
const newPlanId = restarted.data.planId || restarted.data.question?.planId;
const second = await post('/api/answer', { planId: newPlanId, answers: { groupName: 'web-sg' } });
if (!second.data.paused || second.data.question.param !== 'vpc') {
  throw new Error(`Second guided question missing: ${JSON.stringify(second.data)}`);
}

const finished = await post('/api/answer', { planId: newPlanId, answers: { vpc: 'Default VPC' } });
if (!finished.data.ok || finished.data.status !== 'executed') {
  throw new Error(`Guided plan did not finish: ${JSON.stringify(finished.data)}`);
}
if (!commands.some(command => command.action === 'type' && String(command.params.text).includes('web-sg'))) {
  throw new Error('User answer was not applied to the browser command');
}
if (!commands.some(command => command.action === 'click' && (command.params.candidates || []).includes('Default VPC'))) {
  throw new Error('Second user answer was not applied to the browser command');
}
if (questions.length < 3) throw new Error('Terminal did not receive the guided questions');
if (!overviewEvents) throw new Error('Terminal did not receive an account overview update');

const overview = await (await fetch(`${BASE}/api/account/overview`)).json();
if (overview.account !== '1234••••9012') throw new Error('Account overview did not mask the account');
if (overview.region !== 'us-east-1') throw new Error('Account overview used a region other than the live one');
if (overview.totalResources !== 1) throw new Error('Account overview missed live resources');

const audit = await (await fetch(`${BASE}/api/audit?n=100`)).json();
if (!audit.ok || !audit.events.some(event => event.event === 'workflow_cancelled')) {
  throw new Error('Audit trail did not record the cancellation');
}

console.log('[guided-smoke] cancellation stops all further browser commands PASS');
console.log('[guided-smoke] plan paused, asked twice, resumed and executed PASS');
console.log('[guided-smoke] account overview API + terminal event PASS');
console.log('[guided-smoke] redacted audit trail PASS');
console.log('[guided-smoke] ALL PASS');
await Promise.all([
  new Promise(resolve => { ext.once('close', resolve); ext.close(); }),
  new Promise(resolve => { term.once('close', resolve); term.close(); })
]);
