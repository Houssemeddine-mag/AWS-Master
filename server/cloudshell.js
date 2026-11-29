// Guarded CloudShell fallback. The model never writes shell text: the host
// builds a small, validated AWS CLI command for a known action, and the browser
// extension types it into the logged-in AWS CloudShell terminal.

const REGION = /^[a-z]{2}(?:-[a-z]+)+-\d+$/;
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const INSTANCE_ID = /^i-[0-9a-f]{8,17}$/;

const AMI_PATHS = {
  'Amazon Linux 2023': '/aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-x86_64',
  'Ubuntu Server 24.04 LTS': '/aws/service/canonical/ubuntu/server/24.04/stable/current/amd64/hvm/ebs-gp2/ami-id',
  'Debian 12': '/aws/service/debian/release/12/latest/amd64'
};

const quote = value => "'" + String(value).replace(/'/g, "'\\''") + "'";

function normalizeType(value) {
  const match = String(value || '').match(/\b(t3\.(?:micro|small|medium))\b/);
  return match ? match[1] : 't3.micro';
}

function withRegion(command, region) {
  return `${command} --region ${quote(region)}`;
}

export function cloudShellUrl(region) {
  if (!REGION.test(String(region || ''))) return null;
  return `https://${region}.console.aws.amazon.com/cloudshell/home?region=${region}`;
}

export function cloudShellPlan(actionId, params = {}, region = null) {
  if (!REGION.test(String(region || ''))) return null;
  const regionArg = quote(region);

  if (actionId === 'ec2.instance.launch') {
    const name = String(params.instanceName || '').trim();
    if (!SAFE_NAME.test(name)) return null;
    const type = normalizeType(params.instanceType);
    const amiPath = AMI_PATHS[String(params.ami || 'Amazon Linux 2023')] || AMI_PATHS['Amazon Linux 2023'];
    const launch = [
      `AWS_REGION=${regionArg}`,
      `NAME=${quote(name)}`,
      `TYPE=${quote(type)}`,
      `AMI=$(aws ssm get-parameter --name ${quote(amiPath)} --region "$AWS_REGION" --query 'Parameter.Value' --output text)`,
      `aws ec2 run-instances --image-id "$AMI" --instance-type "$TYPE" --tag-specifications "ResourceType=instance,Tags=[{Key=Name,Value=${name}}]" --region "$AWS_REGION" --query 'Instances[0].InstanceId' --output text`
    ].join('; ');
    const verify = `aws ec2 describe-instances --filters "Name=tag:Name,Values=${name}" --region ${regionArg} --query 'Reservations[].Instances[].InstanceId' --output text`;
    return {
      actionId,
      description: `Launch EC2 instance ${name} (${type}) with AWS CLI in CloudShell`,
      commands: [launch, verify],
      expect: /i-[0-9a-f]{8,17}\b/
    };
  }

  if (['ec2.instance.start', 'ec2.instance.stop', 'ec2.instance.terminate'].includes(actionId)) {
    const id = String(params.instanceId || '').trim();
    if (!INSTANCE_ID.test(id)) return null;
    const verb = {
      'ec2.instance.start': ['start-instances', 'running'],
      'ec2.instance.stop': ['stop-instances', 'stopped'],
      'ec2.instance.terminate': ['terminate-instances', 'shutting-down']
    }[actionId];
    const command = withRegion(
      `aws ec2 ${verb[0]} --instance-ids ${quote(id)} --query 'Instances[0].InstanceId' --output text`,
      region
    );
    const verify = withRegion(
      `aws ec2 describe-instances --instance-ids ${quote(id)} --query 'Reservations[].Instances[].State.Name' --output text`,
      region
    );
    return {
      actionId,
      description: `${actionId.split('.')[2]} ${id} with AWS CLI in CloudShell`,
      commands: [command, verify],
      expect: new RegExp(`${id}|${verb[1]}`)
    };
  }

  return null;
}
