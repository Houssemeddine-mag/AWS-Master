import WebSocket from 'ws';

const BASE = process.env.AGENT_TEST_BASE || 'http://127.0.0.1:8787';
const WS_BASE = BASE.replace(/^http/, 'ws');
const fakeState = {
  url: 'https://us-east-1.console.aws.amazon.com/lambda/home?region=us-east-1#/functions',
  title: 'Functions - Lambda',
  region: 'us-east-1',
  account: '123456789012',
  service: 'lambda',
  heading: 'Functions',
  text: 'arn:aws:lambda:us-east-1:123456789012:function:demo i-0abc1234def56789',
  interactives: [],
  resources: [
    { type: 'lambda', id: 'arn:aws:lambda:us-east-1:123456789012:function:demo', status: 'active' },
    { type: 'ec2', id: 'i-0abc1234def56789', status: 'active' }
  ],
  ts: Date.now()
};

const wait = ms => new Promise(r => setTimeout(r, ms));
const log = (...a) => console.log('[smoke]', ...a);

const ext = new WebSocket(`${WS_BASE}/ws/extension`);
const term = new WebSocket(`${WS_BASE}/ws/terminal`);
const commandLog = [];
let doneSeen = false;
let planCount = 0;
let lastPlan = null;

ext.on('message', raw => {
  const msg = JSON.parse(raw.toString());
  if (msg.type !== 'command') return;
  commandLog.push({ action: msg.action, params: msg.params || {} });
  if (msg.action === 'getState') {
    ext.send(JSON.stringify({ type: 'state', data: fakeState }));
    ext.send(JSON.stringify({ type: 'result', id: msg.id, ok: true, data: fakeState }));
  } else if (msg.action === 'scan') {
    ext.send(JSON.stringify({ type: 'result', id: msg.id, ok: true, data: { ok: true, tabId: 42, url: fakeState.url } }));
  } else {
    ext.send(JSON.stringify({ type: 'result', id: msg.id, ok: true, data: { ok: true } }));
  }
});

term.on('message', raw => {
  const msg = JSON.parse(raw.toString());
  if (msg.type === 'plan') { planCount++; lastPlan = msg.payload; }
  if (msg.type === 'done') doneSeen = true;
});

await Promise.all([
  new Promise(r => ext.once('open', r)),
  new Promise(r => term.once('open', r))
]);
await wait(100);
ext.send(JSON.stringify({ type: 'browser', data: { tabId: 42, url: fakeState.url } }));
await wait(50);

const health = await (await fetch(`${BASE}/health`)).json();
if (!health.browserConnected) throw new Error('Extension not registered');
if (health.browserTabUrl !== fakeState.url) throw new Error('Attached AWS tab not reported by /health');
log('health:', health);

const browserStatus = await (await fetch(`${BASE}/api/browser/status`)).json();
if (browserStatus.tab?.url !== fakeState.url) throw new Error('Attached AWS tab not reported by /api/browser/status');
const scan = await (await fetch(`${BASE}/api/browser/scan`, { method: 'POST' })).json();
if (!scan.ok || scan.tabId !== 42) throw new Error('Manual AWS tab scan failed');
log('scan:', scan);

const commandCountBeforeRead = commandLog.length;
const readOnly = await (await fetch(`${BASE}/api/task`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ prompt: 'check ec2 instances' })
})).json();
if (readOnly.type !== 'answer') throw new Error('Exact read-only phrase produced a plan instead of an answer');
if (planCount !== 0) throw new Error('Exact read-only phrase produced a plan card');
if (!readOnly.text.includes('i-0abc1234def56789')) throw new Error('Exact read-only answer missed the EC2 instance');
const readCommands = commandLog.slice(commandCountBeforeRead);
const mutatingCommand = readCommands.find(c =>
  /launch|create|terminate|delete/i.test(JSON.stringify(c.params || {}))
);
if (mutatingCommand) throw new Error(`Read-only phrase reached a mutating command: ${JSON.stringify(mutatingCommand)}`);
log('read-only:', readOnly.text.split('\n')[0]);

const question = await (await fetch(`${BASE}/api/task`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ prompt: 'what is the state of my ec2 instances' })
})).json();
if (question.type !== 'answer') throw new Error('Direct question did not produce an answer');
if (!question.text.includes('i-0abc1234def56789')) throw new Error('Direct answer missing EC2 instance');
if (question.text.includes('arn:aws:lambda')) throw new Error('Direct answer leaked unrelated resources');
log('answer:', question.text.split('\n')[0]);

const task = await (await fetch(`${BASE}/api/task`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ prompt: 'small webhook API with low traffic in us-east-1, budget 10 dollars' })
})).json();
if (!planCount || !lastPlan) throw new Error('Plan not broadcast to terminal');
log('plan:', lastPlan.id, lastPlan.matchedRule, `$${lastPlan.cost.min}-$${lastPlan.cost.max}`);
if (!lastPlan.steps.every(s => s.actionId)) throw new Error('Plan steps must reference action adapters');
if (task.status !== 'executed') throw new Error(`Action did not auto-execute, got ${task.status}`);
if (!task.ok) throw new Error(`Auto-execution failed: ${JSON.stringify(task.result)}`);

const commandCountBeforeAdapter = commandLog.length;
const adapterTask = await (await fetch(`${BASE}/api/task`, {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ prompt: 'enable versioning on my S3 bucket' })
})).json();
if (adapterTask.status !== 'executed' || !adapterTask.ok) {
  throw new Error(`New adapter did not auto-execute: ${JSON.stringify(adapterTask)}`);
}
const adapterCommands = commandLog.slice(commandCountBeforeAdapter);
if (!adapterCommands.some(c => JSON.stringify(c.params || {}).includes('demo-bucket'))) {
  throw new Error('New adapter did not use its required bucket parameter');
}
if (!adapterCommands.some(c => c.action === 'waitFor' && String(c.params?.text || '').includes('Properties'))) {
  throw new Error('New adapter skipped its verification wait');
}
log('adapter: s3.bucket.versioning.enable executed with live browser commands');

await wait(300);
if (!doneSeen) throw new Error('Execution did not complete');
if (commandLog.length < 2) throw new Error(`Expected multiple browser commands, got ${commandLog.length}`);

const state = await (await fetch(`${BASE}/api/state`)).json();
if (state.resources?.length !== 2) throw new Error('State not refreshed');

log(`PASS — ${commandLog.length} browser commands, 2 active resources reported`);
await fetch(`${BASE}/api/logs/clear`, { method: 'POST' });
ext.close();
term.close();
process.exit(0);
