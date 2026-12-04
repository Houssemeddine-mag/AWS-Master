// Guarded CloudShell execution. The model never writes shell text: the host
// builds a small, validated AWS CLI command for a known action or a structured
// generic CLI request, then the browser extension types it into the logged-in
// AWS CloudShell terminal.

import { buildAwsCliCommand, cliRisk } from './awscli.js';
import { getAction } from './actions/registry.js';

const REGION = /^[a-z]{2}(?:-[a-z]+)+-\d+$/;
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const INSTANCE_ID = /^i-[0-9a-f]{8,17}$/;

const AMI_PATHS = {
  'Amazon Linux 2023': '/aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-x86_64',
  'Ubuntu Server 24.04 LTS': '/aws/service/canonical/ubuntu/server/24.04/stable/current/amd64/hvm/ebs-gp2/ami-id',
  'Debian 12': '/aws/service/debian/release/12/latest/amd64'
};

const CLI_RISKS = {
  'aws.cli.read': 'read',
  'aws.cli.create': 'create',
  'aws.cli.config': 'config',
  'aws.cli.destructive': 'destructive'
};

const quote = value => "'" + String(value).replace(/'/g, "'\\''") + "'";

function normalizeType(value) {
  const match = String(value || '').match(/\b(t3\.(?:micro|small|medium))\b/);
  return match ? match[1] : 't3.micro';
}

function withRegion(command, region) {
  return `${command} --region ${quote(region)}`;
}

function built(service, operation, args, region, expect) {
  return {
    commands: [buildAwsCliCommand({ service, operation, args }, region)],
    expect: expect ? String(expect) : null
  };
}

export function cloudShellUrl(region) {
  if (!REGION.test(String(region || ''))) return null;
  return `https://${region}.console.aws.amazon.com/cloudshell/home?region=${region}`;
}

export function consoleUrlForAction(region, service = 'ec2') {
  if (!REGION.test(String(region || ''))) return null;
  const safeService = /^[a-z0-9-]+$/.test(String(service)) ? String(service) : 'ec2';
  const fragment = safeService === 'ec2' ? '#Instances:' : '';
  return `https://${region}.console.aws.amazon.com/${safeService}/home?region=${region}${fragment}`;
}

// High-confidence adapters that can be executed with one exact AWS CLI call.
const ACTION_COMMANDS = {
  'ec2.instance.start': (p, r) => built('ec2', 'start-instances', { 'instance-ids': p.instanceId }, r, p.instanceId),
  'ec2.instance.stop': (p, r) => built('ec2', 'stop-instances', { 'instance-ids': p.instanceId }, r, p.instanceId),
  'ec2.instance.terminate': (p, r) => built('ec2', 'terminate-instances', { 'instance-ids': p.instanceId }, r, p.instanceId),
  'ec2.instance.reboot': (p, r) => built('ec2', 'reboot-instances', { 'instance-ids': p.instanceId }, r, p.instanceId),
  'ec2.securityGroup.rule.add': (p, r) => built('ec2', 'authorize-security-group-ingress', {
    'group-id': p.securityGroupId, protocol: 'tcp', port: p.port, cidr: p.cidr
  }, r, p.port),
  'ec2.ami.create': (p, r) => built('ec2', 'create-image', { 'instance-id': p.instanceId, name: p.imageName }, r, p.imageName),
  'ec2.snapshot.create': (p, r) => built('ec2', 'create-snapshot', { 'volume-id': p.volumeId, description: p.snapshotName }, r, p.snapshotName),
  'ec2.securityGroup.create': (p, r) => built('ec2', 'create-security-group', {
    'group-name': p.groupName, description: `Created by AWS agent for ${p.groupName}`, ...(p.vpcId ? { 'vpc-id': p.vpcId } : {})
  }, r, p.groupName),

  'lambda.function.updateConfig': (p, r) => built('lambda', 'update-function-configuration', {
    'function-name': p.functionName, 'memory-size': String(p.memoryMb || '256')
  }, r, p.memoryMb),
  'lambda.function.delete': (p, r) => built('lambda', 'delete-function', { 'function-name': p.functionName }, r, p.functionName),

  's3.bucket.create': (p, r) => built('s3api', 'create-bucket', {
    bucket: p.bucketName,
    ...(r === 'us-east-1' ? {} : { 'create-bucket-configuration': { LocationConstraint: r } })
  }, r, p.bucketName),
  's3.static.enable': (p, r) => built('s3api', 'put-bucket-website', {
    bucket: p.bucketName, 'website-configuration': { IndexDocument: { Suffix: 'index.html' }, ErrorDocument: { Key: 'error.html' } }
  }, r, p.bucketName),
  's3.bucket.versioning.enable': (p, r) => built('s3api', 'put-bucket-versioning', {
    bucket: p.bucketName, 'versioning-configuration': { Status: 'Enabled' }
  }, r, p.bucketName),
  's3.bucket.publicAccess.block': (p, r) => built('s3api', 'put-public-access-block', {
    bucket: p.bucketName,
    'public-access-block-configuration': {
      BlockPublicAcls: true, IgnorePublicAcls: true, BlockPublicPolicy: true, RestrictPublicBuckets: true
    }
  }, r, p.bucketName),
  's3.folder.create': (p, r) => built('s3api', 'put-object', {
    bucket: p.bucketName, key: String(p.key || '').replace(/\/$/, '') + '/'
  }, r, p.key),
  's3.object.delete': (p, r) => built('s3api', 'delete-object', { bucket: p.bucketName, key: p.key }, r, p.key),
  's3.bucket.delete': (p, r) => built('s3api', 'delete-bucket', { bucket: p.bucketName }, r, p.bucketName),

  'iam.role.create': (p, r) => built('iam', 'create-role', {
    'role-name': p.roleName,
    'assume-role-policy-document': {
      Version: '2012-10-17',
      Statement: [{ Effect: 'Allow', Principal: { Service: 'lambda.amazonaws.com' }, Action: 'sts:AssumeRole' }]
    }
  }, r, p.roleName),
  'iam.policy.create': (p, r) => built('iam', 'create-policy', {
    'policy-name': p.policyName,
    'policy-document': typeof p.policyJson === 'string' ? p.policyJson : JSON.stringify(p.policyJson || {
      Version: '2012-10-17', Statement: [{ Effect: 'Allow', Action: 's3:GetObject', Resource: '*' }]
    })
  }, r, p.policyName),
  'iam.user.create': (p, r) => built('iam', 'create-user', { 'user-name': p.userName }, r, p.userName),
  'iam.accessKey.create': (p, r) => built('iam', 'create-access-key', { 'user-name': p.userName }, r, p.userName),
  'iam.role.delete': (p, r) => built('iam', 'delete-role', { 'role-name': p.roleName }, r, p.roleName),
  'iam.role.policy.attach': (p, r) => built('iam', 'attach-role-policy', {
    'role-name': p.roleName,
    'policy-arn': String(p.policyName || '').startsWith('arn:') ? p.policyName : `arn:aws:iam::aws:policy/${p.policyName}`
  }, r, p.policyName),
  'iam.user.policy.attach': (p, r) => built('iam', 'attach-user-policy', {
    'user-name': p.userName,
    'policy-arn': String(p.policyName || '').startsWith('arn:') ? p.policyName : `arn:aws:iam::aws:policy/${p.policyName}`
  }, r, p.policyName),

  'rds.instance.start': (p, r) => built('rds', 'start-db-instance', { 'db-instance-identifier': p.dbIdentifier }, r, p.dbIdentifier),
  'rds.instance.stop': (p, r) => built('rds', 'stop-db-instance', { 'db-instance-identifier': p.dbIdentifier }, r, p.dbIdentifier),
  'rds.instance.delete': (p, r) => built('rds', 'delete-db-instance', {
    'db-instance-identifier': p.dbIdentifier, 'skip-final-snapshot': true
  }, r, p.dbIdentifier),
  'rds.snapshot.create': (p, r) => built('rds', 'create-db-snapshot', {
    'db-instance-identifier': p.dbIdentifier, 'db-snapshot-identifier': p.snapshotName
  }, r, p.snapshotName),

  'dynamodb.table.create': (p, r) => built('dynamodb', 'create-table', {
    'table-name': p.tableName,
    'attribute-definitions': [{ AttributeName: p.partitionKey, AttributeType: 'S' }],
    'key-schema': [{ AttributeName: p.partitionKey, KeyType: 'HASH' }],
    'billing-mode': 'PAY_PER_REQUEST'
  }, r, p.tableName),
  'dynamodb.table.delete': (p, r) => built('dynamodb', 'delete-table', { 'table-name': p.tableName }, r, p.tableName),

  'cloudwatch.logGroup.create': (p, r) => built('logs', 'create-log-group', { 'log-group-name': p.logGroupName }, r, p.logGroupName),
  'cloudwatch.retention.set': (p, r) => built('logs', 'put-retention-policy', {
    'log-group-name': p.logGroupName, 'retention-in-days': Number(p.retentionDays) || 30
  }, r, p.retentionDays),

  'sns.topic.create': (p, r) => built('sns', 'create-topic', { name: p.topicName }, r, p.topicName),
  'eventbridge.rule.create': (p, r) => built('events', 'put-rule', {
    name: p.ruleName, 'schedule-expression': p.schedule || 'rate(1 day)', state: 'ENABLED'
  }, r, p.ruleName),
  'secretsmanager.secret.create': (p, r) => built('secretsmanager', 'create-secret', {
    name: p.secretName, 'secret-string': p.secretValue
  }, r, p.secretName),
  'ecs.cluster.create': (p, r) => built('ecs', 'create-cluster', { clusterName: p.clusterName }, r, p.clusterName),
  'route53.hostedZone.create': (p, r) => built('route53', 'create-hosted-zone', {
    name: p.domainName, 'caller-reference': `agent-${Date.now()}`
  }, r, p.domainName)
};

const FIELD_PATTERNS = {
  instanceId: INSTANCE_ID,
  volumeId: /^vol-[0-9a-f]{8,17}$/,
  securityGroupId: /^sg-[0-9a-f]{8,17}$/,
  bucketName: /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/
};

function mappedParamsValid(actionId, params) {
  const registered = getAction(actionId);
  for (const param of registered?.requiredParams || []) {
    if (!String(params?.[param] ?? '').trim()) return false;
  }
  for (const [param, pattern] of Object.entries(FIELD_PATTERNS)) {
    if (params?.[param] !== undefined && !pattern.test(String(params[param]))) return false;
  }
  return true;
}

export function cloudShellPlan(actionId, params = {}, region = null) {
  if (!REGION.test(String(region || ''))) return null;
  const id = String(actionId || '');

  if (CLI_RISKS[id]) {
    const declared = CLI_RISKS[id];
    const actual = cliRisk(params.service, params.operation);
    if (actual !== declared) {
      throw new Error(`AWS CLI operation risk is ${actual}, not ${declared}; choose the matching action`);
    }
    const command = buildAwsCliCommand(params, region);
    return {
      actionId: id,
      description: `Run aws ${params.service} ${params.operation} in CloudShell`,
      commands: [command],
      expect: params.expect ? String(params.expect) : null,
      readOnly: declared === 'read'
    };
  }

  if (id === 'ec2.instance.launch') {
    const name = String(params.instanceName || '').trim();
    if (!SAFE_NAME.test(name)) return null;
    const type = normalizeType(params.instanceType);
    const amiPath = AMI_PATHS[String(params.ami || 'Amazon Linux 2023')] || AMI_PATHS['Amazon Linux 2023'];
    const command = [
      `AWS_REGION=${quote(region)}`,
      `TYPE=${quote(type)}`,
      `AMI=$(aws ssm get-parameter --name ${quote(amiPath)} --region "$AWS_REGION" --query 'Parameter.Value' --output text)`,
      `aws ec2 run-instances --image-id "$AMI" --instance-type "$TYPE" --tag-specifications "ResourceType=instance,Tags=[{Key=Name,Value=${name}}]" --region "$AWS_REGION" --query 'Instances[0].InstanceId' --output text`
    ].join('; ');
    return {
      actionId: id,
      description: `Launch EC2 instance ${name} (${type}) with AWS CLI in CloudShell`,
      commands: [command],
      expect: /i-[0-9a-f]{8,17}\b/
    };
  }

  const mapper = ACTION_COMMANDS[id];
  if (!mapper || !mappedParamsValid(id, params)) return null;
  const plan = mapper(params, region);
  if (!plan.commands[0]) return null;
  return {
    actionId: id,
    description: `${id} with AWS CLI in CloudShell`,
    ...plan
  };
}
