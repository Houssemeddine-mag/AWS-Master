import fs from 'node:fs';
import { cloudShellUrl, cloudShellPlan, consoleUrlForAction } from '../server/cloudshell.js';

if (cloudShellUrl('us-east-1') !== 'https://us-east-1.console.aws.amazon.com/cloudshell/home?region=us-east-1') {
  throw new Error('CloudShell URL did not use the live region');
}
if (cloudShellUrl('not-a-region') !== null) throw new Error('Invalid region was accepted for CloudShell');

const launch = cloudShellPlan(
  'ec2.instance.launch',
  { instanceName: 'stream', instanceType: 't3.small', ami: 'Amazon Linux 2023' },
  'us-east-1'
);
if (!launch) throw new Error('No guarded CloudShell plan for EC2 launch');
if (!/aws ssm get-parameter/.test(launch.commands[0])) throw new Error('Launch did not resolve the AMI dynamically');
if (!/t3\.small/.test(launch.commands[0])) throw new Error('Chosen instance type was not used');
if (!/Value=stream/.test(launch.commands[0])) throw new Error('Chosen instance name was not used');
if (!launch.expect.test('i-0123456789abcdef0')) throw new Error('Launch result was not verified');

const injected = cloudShellPlan(
  'ec2.instance.launch',
  { instanceName: "stream'; rm -rf /" },
  'us-east-1'
);
if (injected) throw new Error('Shell injection in a name was accepted');

if (cloudShellPlan('danger.unknown', {}, 'us-east-1')) throw new Error('Unsupported action had a shell plan');
if (cloudShellPlan('ec2.instance.start', { instanceId: 'i-bad' }, 'us-east-1')) {
  throw new Error('Invalid instance ID was accepted for shell fallback');
}

const start = cloudShellPlan('ec2.instance.start', { instanceId: 'i-0123456789abcdef0' }, 'eu-west-1');
if (!start || !start.commands[0].includes("'eu-west-1'")) throw new Error('Live region was not passed to AWS CLI');

if (consoleUrlForAction('us-east-1', 'ec2') !== 'https://us-east-1.console.aws.amazon.com/ec2/home?region=us-east-1#Instances:') {
  throw new Error('Fallback verification URL did not use the live region');
}

const extension = fs.readFileSync(new URL('../extension/background.js', import.meta.url), 'utf8');
if (!extension.includes("case 'cloudshell':")) throw new Error('Extension has no CloudShell command handler');
if (!extension.includes('Input.dispatchKeyEvent') || !extension.includes("key: 'Enter'")) {
  throw new Error('CloudShell handler cannot press Enter to submit a command');
}
if (!extension.includes('textarea.ace_text-input')) {
  throw new Error('CloudShell target detection does not handle the Ace terminal input');
}
if (!extension.includes('function readCloudShellOutput')) {
  throw new Error('CloudShell output cannot be read back for exact answers');
}

console.log('[cloudshell] URL and commands are pinned to the live region PASS');
console.log('[cloudshell] EC2 fallback uses validated AWS CLI only PASS');
console.log('[cloudshell] shell injection and unsupported actions are rejected PASS');
console.log('[cloudshell] ALL PASS');
