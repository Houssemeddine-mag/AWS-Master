// UI action adapters. Each adapter executes through the browser extension, never with stored AWS keys.
// Labels use candidate lists because AWS console wording changes between services and regions.
// Prompt meaning is never inferred here: the LLM chooses an action ID from listActions().

const click = (...candidates) => ({ action: 'click', params: { candidates } });
const type = (target, text) => ({ action: 'type', params: { target, text } });
const waitFor = (text, timeoutMs = 12000) => ({ action: 'waitFor', params: { text, timeoutMs } });
const assertTexts = (...texts) => ({ action: 'assert', params: { texts } });

const action = spec => ({
  requiredParams: [],
  approvalRequired: spec.risk === 'destructive',
  ...spec
});

const destructive = spec => action({
  ...spec,
  risk: 'destructive',
  approvalRequired: true
});

const inspect = action({
  id: 'state.inspect',
  service: 'console',
  label: 'Read current console state',
  risk: 'read',
  commands: [{ action: 'getState', params: {} }]
});

/* ---------- EC2 ---------- */

const ec2Launch = action({
  id: 'ec2.instance.launch',
  service: 'ec2',
  label: 'Launch t3.micro EC2 instance',
  risk: 'create',
  requiredParams: ['instanceName'],
  commands: [
    click('Launch instance', 'Launch Instances', 'New instance'),
    waitFor('Name and tags', 15000),
    type('Name', '{{instanceName}}'),
    click('t3.micro', 'Instance type'),
    click('Launch instance', 'Launch'),
    assertTexts('{{instanceName}}', 'Instances', 'i-')
  ]
});

const ec2Start = action({
  id: 'ec2.instance.start',
  service: 'ec2',
  label: 'Start an EC2 instance',
  risk: 'config',
  requiredParams: ['instanceId'],
  commands: [
    click('Instances', 'EC2 instances'),
    waitFor('Instance ID'),
    click('{{instanceId}}'),
    click('Instance actions', 'Actions'),
    click('Start instance', 'Start'),
    click('Start', 'Yes, start'),
    assertTexts('{{instanceId}}', 'running')
  ]
});

const ec2Stop = destructive({
  id: 'ec2.instance.stop',
  service: 'ec2',
  label: 'Stop an EC2 instance',
  requiredParams: ['instanceId'],
  commands: [
    click('Instances', 'EC2 instances'),
    waitFor('Instance ID'),
    click('{{instanceId}}'),
    click('Instance actions', 'Actions'),
    click('Stop instance', 'Stop'),
    click('Stop', 'Yes, stop'),
    assertTexts('{{instanceId}}', 'stopped')
  ]
});

const ec2Terminate = destructive({
  id: 'ec2.instance.terminate',
  service: 'ec2',
  label: 'Terminate an EC2 instance',
  requiredParams: ['instanceId'],
  commands: [
    click('Instances', 'EC2 instances'),
    waitFor('Instance ID'),
    click('{{instanceId}}'),
    click('Instance actions', 'Actions'),
    click('Terminate instance', 'Terminate'),
    click('Terminate', 'Yes, terminate'),
    assertTexts('{{instanceId}}', 'terminated')
  ]
});

const ec2Reboot = destructive({
  id: 'ec2.instance.reboot',
  service: 'ec2',
  label: 'Reboot an EC2 instance',
  requiredParams: ['instanceId'],
  commands: [
    click('Instances', 'EC2 instances'),
    waitFor('Instance ID'),
    click('{{instanceId}}'),
    click('Instance actions', 'Actions'),
    click('Reboot instance', 'Reboot'),
    click('Reboot', 'Yes, reboot'),
    assertTexts('{{instanceId}}', 'running')
  ]
});

const sgRuleAdd = action({
  id: 'ec2.securityGroup.rule.add',
  service: 'ec2',
  label: 'Add an EC2 security group inbound rule',
  risk: 'config',
  approvalRequired: true,
  requiredParams: ['securityGroupId', 'port', 'cidr'],
  commands: [
    click('Security groups'),
    waitFor('Security group ID'),
    click('{{securityGroupId}}'),
    click('Inbound rules'),
    click('Edit inbound rules'),
    click('Add rule'),
    type('Port range', '{{port}}'),
    type('Source', '{{cidr}}'),
    click('Save rules', 'Save'),
    assertTexts('Inbound rules', '{{port}}')
  ]
});

const amiCreate = action({
  id: 'ec2.ami.create',
  service: 'ec2',
  label: 'Create an AMI from an EC2 instance',
  risk: 'create',
  requiredParams: ['instanceId', 'imageName'],
  commands: [
    click('Instances', 'EC2 instances'),
    waitFor('Instance ID'),
    click('{{instanceId}}'),
    click('Image and templates', 'Actions'),
    click('Create image'),
    waitFor('Create image'),
    type('Image name', '{{imageName}}'),
    click('Create image', 'Create'),
    assertTexts('AMIs', '{{imageName}}')
  ]
});

const snapshotCreate = action({
  id: 'ec2.snapshot.create',
  service: 'ec2',
  label: 'Create an EBS snapshot',
  risk: 'create',
  requiredParams: ['volumeId', 'snapshotName'],
  commands: [
    click('Volumes'),
    waitFor('Volume ID'),
    click('{{volumeId}}'),
    click('Actions'),
    click('Create snapshot'),
    waitFor('Create snapshot'),
    type('Description', '{{snapshotName}}'),
    click('Create snapshot', 'Create'),
    assertTexts('Snapshots', '{{snapshotName}}')
  ]
});

/* ---------- Lambda ---------- */

const roleCreate = action({
  id: 'iam.role.create',
  service: 'iam',
  label: 'Create least-privilege IAM role',
  risk: 'create',
  requiredParams: ['roleName'],
  commands: [
    click('Roles', 'Create role', 'Create new role'),
    waitFor('Trusted entity'),
    click('AWS service', 'AWS Service'),
    click('Lambda', 'Select', 'Next'),
    click('Next', 'Next: Permissions'),
    click('Next', 'Next: Tags'),
    type('Role name', '{{roleName}}'),
    click('Create role', 'Create'),
    assertTexts('{{roleName}}', 'Roles')
  ]
});

const lambdaCreate = action({
  id: 'lambda.function.create',
  service: 'lambda',
  label: 'Create Lambda function',
  risk: 'create',
  requiredParams: ['functionName'],
  commands: [
    click('Create function', 'Create a function', 'Create'),
    waitFor('Basic information'),
    type('Function name', '{{functionName}}'),
    click('Node.js', 'Runtime'),
    click('Create function', 'Create'),
    assertTexts('{{functionName}}', 'Function created')
  ]
});

const lambdaTrigger = action({
  id: 'lambda.trigger.add',
  service: 'lambda',
  label: 'Add API Gateway trigger',
  risk: 'create',
  commands: [
    click('Add trigger', 'Add Trigger'),
    waitFor('Trigger configuration'),
    click('API Gateway', 'Select a trigger'),
    click('Create an API', 'Create a new API'),
    click('Add', 'Create trigger'),
    assertTexts('API Gateway', 'Trigger')
  ]
});

const lambdaInvoke = action({
  id: 'lambda.function.invoke',
  service: 'lambda',
  label: 'Invoke a Lambda function with a test event',
  risk: 'config',
  approvalRequired: true,
  requiredParams: ['functionName'],
  commands: [
    click('Functions', '{{functionName}}'),
    waitFor('Test'),
    click('Test', 'Test event'),
    type('Event name', '{{eventName}}'),
    click('Test', 'Invoke'),
    assertTexts('Execution result', 'Response')
  ]
});

const lambdaConfig = action({
  id: 'lambda.function.updateConfig',
  service: 'lambda',
  label: 'Update Lambda runtime configuration',
  risk: 'config',
  requiredParams: ['functionName', 'memoryMb'],
  commands: [
    click('Functions', '{{functionName}}'),
    waitFor('Configuration'),
    click('Configuration'),
    click('Edit', 'Edit runtime settings'),
    type('Memory (MB)', '{{memoryMb}}'),
    click('Save', 'Deploy'),
    assertTexts('Configuration', '{{memoryMb}}')
  ]
});

const lambdaEnv = action({
  id: 'lambda.environment.update',
  service: 'lambda',
  label: 'Update Lambda environment variables',
  risk: 'config',
  approvalRequired: true,
  requiredParams: ['functionName', 'environmentKey', 'environmentValue'],
  commands: [
    click('Functions', '{{functionName}}'),
    waitFor('Configuration'),
    click('Environment variables'),
    click('Edit', 'Add environment variable'),
    type('Key', '{{environmentKey}}'),
    type('Value', '{{environmentValue}}'),
    click('Save', 'Deploy'),
    assertTexts('Environment variables', '{{environmentKey}}')
  ]
});

const lambdaDelete = destructive({
  id: 'lambda.function.delete',
  service: 'lambda',
  label: 'Delete a Lambda function',
  requiredParams: ['functionName'],
  commands: [
    click('Functions', '{{functionName}}'),
    click('Actions', 'Delete function'),
    waitFor('Delete function'),
    type('Confirm deletion', 'delete'),
    click('Delete', 'Delete function'),
    assertTexts('Functions')
  ]
});

const lambdaTriggerRemove = destructive({
  id: 'lambda.trigger.remove',
  service: 'lambda',
  label: 'Remove a Lambda trigger',
  requiredParams: ['functionName'],
  commands: [
    click('Functions', '{{functionName}}'),
    click('Triggers'),
    click('Delete trigger', 'Delete'),
    click('Delete', 'Confirm'),
    assertTexts('Triggers')
  ]
});

/* ---------- S3 ---------- */

const s3Create = action({
  id: 's3.bucket.create',
  service: 's3',
  label: 'Create S3 bucket',
  risk: 'create',
  requiredParams: ['bucketName'],
  commands: [
    click('Create bucket', 'Create Bucket'),
    waitFor('General configuration'),
    type('Bucket name', '{{bucketName}}'),
    click('Block Public Access settings for this bucket', 'Block Public Access'),
    click('Create bucket', 'Create'),
    assertTexts('{{bucketName}}', 'Buckets')
  ]
});

const s3Static = action({
  id: 's3.static.enable',
  service: 's3',
  label: 'Enable static website hosting',
  risk: 'config',
  approvalRequired: true,
  requiredParams: ['bucketName'],
  commands: [
    click('{{bucketName}}'),
    click('Properties', 'Edit', 'Static website hosting'),
    waitFor('Static website hosting'),
    click('Enable', 'Edit'),
    click('Save changes', 'Save'),
    assertTexts('Static website hosting', 'Enabled')
  ]
});

const s3Versioning = action({
  id: 's3.bucket.versioning.enable',
  service: 's3',
  label: 'Enable S3 bucket versioning',
  risk: 'config',
  requiredParams: ['bucketName'],
  commands: [
    click('{{bucketName}}'),
    waitFor('Properties'),
    click('Properties'),
    click('Bucket Versioning', 'Versioning'),
    click('Edit'),
    click('Enable'),
    click('Save changes', 'Save'),
    assertTexts('Versioning', 'Enabled')
  ]
});

const s3BlockPublic = action({
  id: 's3.bucket.publicAccess.block',
  service: 's3',
  label: 'Block all public access to an S3 bucket',
  risk: 'config',
  requiredParams: ['bucketName'],
  commands: [
    click('{{bucketName}}'),
    click('Permissions'),
    click('Block public access'),
    click('Edit'),
    click('Block all public access'),
    click('Save changes', 'Save'),
    assertTexts('Block all public access', 'On')
  ]
});

const s3Folder = action({
  id: 's3.folder.create',
  service: 's3',
  label: 'Create a folder/prefix in an S3 bucket',
  risk: 'create',
  requiredParams: ['bucketName', 'key'],
  commands: [
    click('{{bucketName}}'),
    waitFor('Upload'),
    click('Create folder'),
    type('Folder name', '{{key}}'),
    click('Create folder', 'Create'),
    assertTexts('{{key}}', 'Objects')
  ]
});

const s3ObjectDelete = destructive({
  id: 's3.object.delete',
  service: 's3',
  label: 'Delete an S3 object',
  requiredParams: ['bucketName', 'key'],
  commands: [
    click('{{bucketName}}'),
    click('{{key}}'),
    click('Delete'),
    type('Confirm deletion', 'delete'),
    click('Delete', 'Permanently delete'),
    assertTexts('Objects')
  ]
});

const s3BucketDelete = destructive({
  id: 's3.bucket.delete',
  service: 's3',
  label: 'Delete an S3 bucket',
  requiredParams: ['bucketName'],
  commands: [
    click('{{bucketName}}'),
    click('Delete'),
    type('Bucket name', '{{bucketName}}'),
    click('Delete bucket', 'Delete'),
    assertTexts('Buckets')
  ]
});

/* ---------- IAM ---------- */

const rolePolicyAttach = action({
  id: 'iam.role.policy.attach',
  service: 'iam',
  label: 'Attach an IAM policy to a role',
  risk: 'config',
  approvalRequired: true,
  requiredParams: ['roleName', 'policyName'],
  commands: [
    click('Roles'),
    click('{{roleName}}'),
    click('Attach policies', 'Add permissions'),
    waitFor('Attach policies'),
    click('{{policyName}}'),
    click('Attach policy', 'Attach policies'),
    assertTexts('{{roleName}}', '{{policyName}}')
  ]
});

const policyCreate = action({
  id: 'iam.policy.create',
  service: 'iam',
  label: 'Create an IAM policy',
  risk: 'create',
  approvalRequired: true,
  requiredParams: ['policyName', 'policyJson'],
  commands: [
    click('Policies'),
    click('Create policy'),
    waitFor('Policy editor'),
    click('JSON'),
    type('Policy name', '{{policyName}}'),
    type('Policy JSON', '{{policyJson}}'),
    click('Next: Review', 'Review policy'),
    click('Create policy', 'Create'),
    assertTexts('Policies', '{{policyName}}')
  ]
});

const userCreate = action({
  id: 'iam.user.create',
  service: 'iam',
  label: 'Create an IAM user',
  risk: 'create',
  requiredParams: ['userName'],
  commands: [
    click('Users'),
    click('Add users', 'Create user'),
    waitFor('User name'),
    type('User name', '{{userName}}'),
    click('Next', 'Next: Permissions'),
    click('Create user', 'Create'),
    assertTexts('Users', '{{userName}}')
  ]
});

const accessKeyCreate = action({
  id: 'iam.accessKey.create',
  service: 'iam',
  label: 'Create an IAM access key',
  risk: 'create',
  approvalRequired: true,
  requiredParams: ['userName'],
  commands: [
    click('Users'),
    click('{{userName}}'),
    click('Security credentials'),
    click('Create access key'),
    click('Command Line Interface', 'Other'),
    click('Create access key', 'Create'),
    assertTexts('Access keys')
  ]
});

const roleDelete = destructive({
  id: 'iam.role.delete',
  service: 'iam',
  label: 'Delete an IAM role',
  requiredParams: ['roleName'],
  commands: [
    click('Roles'),
    click('{{roleName}}'),
    click('Delete role'),
    type('Type role name', '{{roleName}}'),
    click('Delete', 'Delete role'),
    assertTexts('Roles')
  ]
});

/* ---------- RDS ---------- */

const rdsStart = action({
  id: 'rds.instance.start',
  service: 'rds',
  label: 'Start an RDS database instance',
  risk: 'config',
  requiredParams: ['dbIdentifier'],
  commands: [
    click('Databases'),
    waitFor('DB identifier'),
    click('{{dbIdentifier}}'),
    click('Actions'),
    click('Start', 'Start DB instance'),
    click('Start', 'Yes, start'),
    assertTexts('{{dbIdentifier}}', 'Available')
  ]
});

const rdsStop = destructive({
  id: 'rds.instance.stop',
  service: 'rds',
  label: 'Stop an RDS database instance',
  requiredParams: ['dbIdentifier'],
  commands: [
    click('Databases'),
    waitFor('DB identifier'),
    click('{{dbIdentifier}}'),
    click('Actions'),
    click('Stop', 'Stop DB instance'),
    click('Stop', 'Yes, stop'),
    assertTexts('{{dbIdentifier}}', 'Stopped')
  ]
});

const rdsSnapshot = action({
  id: 'rds.snapshot.create',
  service: 'rds',
  label: 'Create an RDS snapshot',
  risk: 'create',
  requiredParams: ['dbIdentifier', 'snapshotName'],
  commands: [
    click('Databases'),
    click('{{dbIdentifier}}'),
    click('Actions'),
    click('Take snapshot'),
    waitFor('Snapshot name'),
    type('Snapshot name', '{{snapshotName}}'),
    click('Take snapshot', 'Create snapshot'),
    assertTexts('Snapshots', '{{snapshotName}}')
  ]
});

const rdsDelete = destructive({
  id: 'rds.instance.delete',
  service: 'rds',
  label: 'Delete an RDS database instance',
  requiredParams: ['dbIdentifier'],
  commands: [
    click('Databases'),
    click('{{dbIdentifier}}'),
    click('Actions'),
    click('Delete', 'Delete DB instance'),
    click('Delete', 'Confirm'),
    assertTexts('Databases')
  ]
});

/* ---------- DynamoDB ---------- */

const tableCreate = action({
  id: 'dynamodb.table.create',
  service: 'dynamodb',
  label: 'Create a DynamoDB table',
  risk: 'create',
  requiredParams: ['tableName', 'partitionKey'],
  commands: [
    click('Tables'),
    click('Create table'),
    waitFor('Table name'),
    type('Table name', '{{tableName}}'),
    type('Partition key', '{{partitionKey}}'),
    click('Create table', 'Create'),
    assertTexts('Tables', '{{tableName}}')
  ]
});

const tableAutoscaling = action({
  id: 'dynamodb.autoscaling.enable',
  service: 'dynamodb',
  label: 'Enable DynamoDB auto scaling',
  risk: 'config',
  requiredParams: ['tableName'],
  commands: [
    click('Tables'),
    click('{{tableName}}'),
    click('Capacity'),
    click('Edit', 'Manage capacity'),
    click('Auto scaling', 'On'),
    click('Save changes', 'Save'),
    assertTexts('Capacity', 'Auto scaling')
  ]
});

const tableDelete = destructive({
  id: 'dynamodb.table.delete',
  service: 'dynamodb',
  label: 'Delete a DynamoDB table',
  requiredParams: ['tableName'],
  commands: [
    click('Tables'),
    click('{{tableName}}'),
    click('Actions', 'Delete table'),
    type('Type table name', '{{tableName}}'),
    click('Delete', 'Delete table'),
    assertTexts('Tables')
  ]
});

/* ---------- CloudWatch ---------- */

const alarmCreate = action({
  id: 'cloudwatch.alarm.create',
  service: 'cloudwatch',
  label: 'Create a CloudWatch alarm',
  risk: 'create',
  requiredParams: ['alarmName', 'metricName'],
  commands: [
    click('Alarms'),
    click('Create alarm'),
    waitFor('Select metric'),
    click('Select metric'),
    click('{{metricName}}'),
    click('Select metric', 'Next'),
    type('Alarm name', '{{alarmName}}'),
    type('Threshold', '{{threshold}}'),
    click('Next', 'Configure actions'),
    click('Create alarm', 'Create'),
    assertTexts('Alarms', '{{alarmName}}')
  ]
});

const logGroupCreate = action({
  id: 'cloudwatch.logGroup.create',
  service: 'cloudwatch',
  label: 'Create a CloudWatch log group',
  risk: 'create',
  requiredParams: ['logGroupName'],
  commands: [
    click('Log groups'),
    click('Create log group'),
    waitFor('Log group name'),
    type('Log group name', '{{logGroupName}}'),
    click('Create log group', 'Create'),
    assertTexts('Log groups', '{{logGroupName}}')
  ]
});

const logRetention = action({
  id: 'cloudwatch.retention.set',
  service: 'cloudwatch',
  label: 'Set CloudWatch log retention',
  risk: 'config',
  requiredParams: ['logGroupName', 'retentionDays'],
  commands: [
    click('Log groups'),
    click('{{logGroupName}}'),
    click('Actions'),
    click('Set retention'),
    click('{{retentionDays}} days', '30 days'),
    click('Set retention', 'Save'),
    assertTexts('Retention', '{{retentionDays}}')
  ]
});

/* ---------- Messaging, events, secrets, billing ---------- */

const queueCreate = action({
  id: 'sqs.queue.create',
  service: 'sqs',
  label: 'Create an SQS queue',
  risk: 'create',
  requiredParams: ['queueName'],
  commands: [
    click('Queues'),
    click('Create queue'),
    waitFor('Name'),
    type('Name', '{{queueName}}'),
    click('Create queue', 'Create'),
    assertTexts('Queues', '{{queueName}}')
  ]
});

const topicCreate = action({
  id: 'sns.topic.create',
  service: 'sns',
  label: 'Create an SNS topic',
  risk: 'create',
  requiredParams: ['topicName'],
  commands: [
    click('Topics'),
    click('Create topic'),
    waitFor('Name'),
    type('Name', '{{topicName}}'),
    click('Create topic', 'Create'),
    assertTexts('Topics', '{{topicName}}')
  ]
});

const ruleCreate = action({
  id: 'eventbridge.rule.create',
  service: 'eventbridge',
  label: 'Create an EventBridge rule',
  risk: 'create',
  requiredParams: ['ruleName'],
  commands: [
    click('Rules'),
    click('Create rule'),
    waitFor('Name'),
    type('Name', '{{ruleName}}'),
    click('Schedule', 'Event pattern'),
    click('Next'),
    click('Create rule', 'Create'),
    assertTexts('Rules', '{{ruleName}}')
  ]
});

const secretCreate = action({
  id: 'secretsmanager.secret.create',
  service: 'secretsmanager',
  label: 'Create a Secrets Manager secret',
  risk: 'create',
  approvalRequired: true,
  requiredParams: ['secretName', 'secretValue'],
  commands: [
    click('Secrets'),
    click('Create secret'),
    waitFor('Secret name'),
    type('Secret name', '{{secretName}}'),
    type('Secret value', '{{secretValue}}'),
    click('Next'),
    click('Store secret', 'Store'),
    assertTexts('Secrets', '{{secretName}}')
  ]
});

const billingAlarm = action({
  id: 'billing.alarm.create',
  service: 'billing',
  label: 'Create AWS Budget alert',
  risk: 'config',
  requiredParams: ['budgetName', 'amount'],
  commands: [
    click('Budgets', 'Create budget', 'Billing & Cost Management'),
    waitFor('Budget', 15000),
    click('Cost budget', 'Create budget'),
    type('Budget name', '{{budgetName}}'),
    type('Budgeted amount', '{{amount}}'),
    click('Create budget', 'Create'),
    assertTexts('Budgets', '{{budgetName}}')
  ]
});

const DEFAULT_POLICY = JSON.stringify({
  Version: '2012-10-17',
  Statement: [{ Effect: 'Allow', Action: 's3:GetObject', Resource: '*' }]
});

const ACTIONS = [
  inspect,

  ec2Launch, ec2Start, ec2Stop, ec2Terminate, ec2Reboot,
  sgRuleAdd, amiCreate, snapshotCreate,

  roleCreate, lambdaCreate, lambdaTrigger, lambdaInvoke, lambdaConfig,
  lambdaEnv, lambdaDelete, lambdaTriggerRemove,

  s3Create, s3Static, s3Versioning, s3BlockPublic, s3Folder,
  s3ObjectDelete, s3BucketDelete,

  rolePolicyAttach, policyCreate, userCreate, accessKeyCreate, roleDelete,

  rdsStart, rdsStop, rdsSnapshot, rdsDelete,

  tableCreate, tableAutoscaling, tableDelete,

  alarmCreate, logGroupCreate, logRetention,

  queueCreate, topicCreate, ruleCreate, secretCreate, billingAlarm
];

const byId = new Map(ACTIONS.map(item => [item.id, item]));

export function getAction(id) {
  return byId.get(id) || null;
}

export function listActions() {
  return ACTIONS.map(({ id, service, label, risk, requiredParams, approvalRequired, commands }) => ({
    id,
    service,
    label,
    risk,
    requiredParams,
    approvalRequired,
    commandCount: commands.length
  }));
}

export function renderCommands(action, params = {}) {
  const values = {
    roleName: 'agent-lambda-role',
    functionName: 'agent-function',
    instanceName: 'agent-instance',
    instanceId: 'i-change-me',
    imageName: 'agent-image',
    volumeId: 'vol-change-me',
    snapshotName: 'agent-snapshot',
    securityGroupId: 'sg-change-me',
    port: '443',
    cidr: '10.0.0.0/8',
    bucketName: 'agent-bucket-change-me',
    key: 'agent-folder',
    budgetName: 'agent-monthly-cap',
    amount: '5',
    eventName: 'agent-test-event',
    memoryMb: '256',
    environmentKey: 'STAGE',
    environmentValue: 'agent',
    policyName: 'agent-read-only-policy',
    policyJson: DEFAULT_POLICY,
    userName: 'agent-user',
    dbIdentifier: 'agent-db-change-me',
    tableName: 'agent-table',
    partitionKey: 'pk',
    alarmName: 'agent-alarm',
    metricName: 'CPUUtilization',
    threshold: '80',
    logGroupName: '/aws/lambda/agent-function',
    retentionDays: '30',
    queueName: 'agent-queue',
    topicName: 'agent-topic',
    ruleName: 'agent-rule',
    secretName: 'agent-secret',
    secretValue: 'change-me',
    ...params
  };

  const fill = value => {
    if (typeof value === 'string') {
      return value.replace(/\{\{(\w+)\}\}/g, (_, key) => String(values[key] ?? `{{${key}}}`));
    }
    if (Array.isArray(value)) return value.map(fill);
    if (value && typeof value === 'object') {
      const out = {};
      for (const [key, val] of Object.entries(value)) out[key] = fill(val);
      return out;
    }
    return value;
  };

  return action.commands.map(command => fill(command));
}
