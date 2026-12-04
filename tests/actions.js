import { listActions, getAction, renderCommands } from '../server/actions/registry.js';

const ALLOWED_COMMANDS = new Set([
  'ping', 'scan', 'getState', 'click', 'type', 'scroll',
  'screenshot', 'waitFor', 'assert', 'navigate'
]);
const ALLOWED_RISKS = new Set(['read', 'create', 'config', 'destructive']);
const seen = new Set();

for (const meta of listActions()) {
  if (seen.has(meta.id)) throw new Error(`Duplicate action id: ${meta.id}`);
  seen.add(meta.id);

  const full = getAction(meta.id);
  if (!full) throw new Error(`getAction failed for ${meta.id}`);
  if (!full.service || !full.label) throw new Error(`Action ${meta.id} missing metadata`);
  if (!ALLOWED_RISKS.has(full.risk)) throw new Error(`Action ${meta.id} has unknown risk ${full.risk}`);
  if (full.risk === 'destructive' && !full.approvalRequired) {
    throw new Error(`Destructive action ${meta.id} must require approval`);
  }
  if (!Array.isArray(full.commands) || !full.commands.length) {
    throw new Error(`Action ${meta.id} has no browser commands`);
  }
  if (!Array.isArray(full.requiredParams)) throw new Error(`Action ${meta.id} missing requiredParams`);

  for (const command of full.commands) {
    if (!ALLOWED_COMMANDS.has(command.action)) {
      throw new Error(`Action ${meta.id} uses unsupported command ${command.action}`);
    }
    if (!command.params || typeof command.params !== 'object' || Array.isArray(command.params)) {
      throw new Error(`Action ${meta.id} command has invalid params`);
    }
    if (Array.isArray(command.params.candidates) && command.params.candidates.some(item => !item || typeof item !== 'string')) {
      throw new Error(`Action ${meta.id} has an empty click candidate`);
    }
  }

  // Every built-in mutating adapter must prove the result from the live page.
  // Dynamic browser.sequence commands are validated for an assert in intent.js.
  if (full.risk !== 'read' && !full.dynamic) {
    const hasAssert = full.commands.some(command => command.action === 'assert'
      && Array.isArray(command.params?.texts)
      && command.params.texts.length > 0);
    if (!hasAssert) throw new Error(`Mutating action ${meta.id} has no visible-result assertion`);
  }

  // Every template placeholder must have a safe default, even when the model
  // omits an optional parameter. Required parameters are validated separately.
  const defaultRendered = JSON.stringify(renderCommands(full, {}));
  if (defaultRendered.includes('{{')) {
    throw new Error(`Action ${meta.id} has a placeholder without a default: ${defaultRendered}`);
  }

  // Every required parameter must actually appear in the rendered commands.
  const probes = {};
  for (const param of full.requiredParams) probes[param] = `probe-${param}`;
  const probeRendered = JSON.stringify(renderCommands(full, probes));
  for (const param of full.requiredParams) {
    if (full.dynamic && meta.id.startsWith('aws.cli.')) continue;
    if (!probeRendered.includes(probes[param])) {
      throw new Error(`Action ${meta.id} requires ${param} but never uses it`);
    }
  }
}

if (listActions().length < 30) throw new Error('Expected an expanded action catalog');
if (!getAction('ec2.instance.start') || !getAction('dynamodb.table.create') || !getAction('cloudwatch.alarm.create')) {
  throw new Error('Core new adapters are missing');
}
if (!listActions().every(meta => Array.isArray(meta.choices))) {
  throw new Error('Every adapter must expose guided choice metadata');
}
if (!getAction('browser.sequence')?.dynamic) {
  throw new Error('Generic guided console adapter is missing');
}
for (const [id, risk] of Object.entries({
  'aws.cli.read': 'read',
  'aws.cli.create': 'create',
  'aws.cli.config': 'config',
  'aws.cli.destructive': 'destructive'
})) {
  const cli = getAction(id);
  if (!cli || !cli.dynamic || cli.risk !== risk) throw new Error(`Generic AWS CLI action ${id} is missing or misclassified`);
}
if (!getAction('ec2.instance.launch').choices.some(choice => choice.param === 'instanceType')) {
  throw new Error('EC2 launch does not expose its wizard decisions');
}

console.log(`[actions] ${listActions().length} adapters validated PASS`);
console.log('[actions] supported browser commands + template defaults PASS');
console.log('[actions] destructive actions require explicit approval PASS');
console.log('[actions] ALL PASS');
