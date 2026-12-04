import { buildAwsCliCommand, cliRisk } from '../server/awscli.js';
import { cloudShellPlan } from '../server/cloudshell.js';

const command = buildAwsCliCommand({
  service: 'ec2',
  operation: 'describe-instances',
  args: { 'instance-ids': ['i-0123456789abcdef0'], filters: [{ Name: 'tag:Name', Values: ['stream'] }] }
}, 'us-east-1');

if (!command.startsWith('aws ec2 describe-instances')) throw new Error('CLI command did not start with the requested service and operation');
if (!command.includes("--region 'us-east-1'")) throw new Error('CLI command was not pinned to the live region');
if (!command.includes("--instance-ids 'i-0123456789abcdef0'")) throw new Error('CLI array argument was not rendered');
if (!command.includes('--output json')) throw new Error('CLI output format was not structured');
if (/[;|&`$\n]/.test(command.replace(/'[^']*'/g, ''))) throw new Error('CLI command contains unquoted shell metacharacters');

const injection = buildAwsCliCommand({
  service: 'ec2',
  operation: 'create-tags',
  args: { resources: "x'; rm -rf /; echo '" }
}, 'us-east-1');
if (!injection.includes("'x'\\''; rm -rf /; echo '\\'''")) throw new Error('Dangerous values were not safely single-quoted');

let rejected = false;
try { buildAwsCliCommand({ service: 'ec2', operation: 'describe-instances', args: { region: 'eu-west-1' } }, 'us-east-1'); }
catch { rejected = true; }
if (!rejected) throw new Error('Host-controlled region flag was accepted from the model');

rejected = false;
try { buildAwsCliCommand({ service: 'configure', operation: 'set' }, 'us-east-1'); }
catch { rejected = true; }
if (!rejected) throw new Error('Credential/configure service was allowed');

if (cliRisk('ec2', 'describe-instances') !== 'read') throw new Error('Read operation was misclassified');
if (cliRisk('ec2', 'terminate-instances') !== 'destructive') throw new Error('Destructive operation was misclassified');
if (cliRisk('iam', 'create-access-key') !== 'create') throw new Error('Credential creation was misclassified');

const readPlan = cloudShellPlan('aws.cli.read', {
  service: 'ec2', operation: 'describe-instances', args: { 'instance-ids': 'i-0123456789abcdef0' }
}, 'us-east-1');
if (!readPlan?.readOnly || !readPlan.commands[0].includes('aws ec2 describe-instances')) {
  throw new Error('Generic read query did not produce a guarded CloudShell plan');
}

let mismatch = false;
try { cloudShellPlan('aws.cli.read', { service: 'ec2', operation: 'delete-instance' }, 'us-east-1'); }
catch { mismatch = true; }
if (!mismatch) throw new Error('Destructive operation was accepted as a read query');

console.log('[awscli] structured commands are quoted and region-pinned PASS');
console.log('[awscli] shell metacharacters and host-controlled flags are rejected PASS');
console.log('[awscli] risk classification and generic CloudShell plan PASS');
console.log('[awscli] ALL PASS');
