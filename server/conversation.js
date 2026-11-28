// Prompt meaning is decided by the LLM in server/intent.js.
// This file only turns that structured decision into console navigation and chat text.
// It deliberately contains no prompt keyword rules or region defaults.

const VIEW_TARGETS = {
  ec2: {
    instances: {
      url: region => `https://${region}.console.aws.amazon.com/ec2/home?region=${region}#Instances:`,
      marker: '#Instances:',
      waitText: 'i-'
    },
    dashboard: {
      url: region => `https://${region}.console.aws.amazon.com/ec2/home?region=${region}#Home:`,
      marker: '#Home:',
      waitText: 'Resources'
    }
  },
  lambda: {
    functions: {
      url: region => `https://${region}.console.aws.amazon.com/lambda/home?region=${region}#/functions`,
      marker: '#/functions',
      waitText: 'Function name'
    }
  },
  s3: {
    buckets: {
      url: region => `https://s3.console.aws.amazon.com/s3/buckets?region=${region}`,
      marker: '/s3/buckets',
      waitText: 'Bucket name'
    }
  },
  rds: {
    databases: {
      url: region => `https://${region}.console.aws.amazon.com/rds/home?region=${region}#/databases:`,
      marker: '#/databases:',
      waitText: 'DB identifier'
    }
  },
  dynamodb: {
    tables: {
      url: region => `https://${region}.console.aws.amazon.com/dynamodb/home?region=${region}#/tables:`,
      marker: '#/tables:',
      waitText: 'Table name'
    }
  },
  iam: {
    roles: {
      url: () => 'https://console.aws.amazon.com/iam/home#/roles',
      marker: '#/roles',
      waitText: 'Role name'
    },
    users: {
      url: () => 'https://console.aws.amazon.com/iam/home#/users',
      marker: '#/users',
      waitText: 'User name'
    },
    policies: {
      url: () => 'https://console.aws.amazon.com/iam/home#/policies',
      marker: '#/policies',
      waitText: 'Policy name'
    }
  },
  cloudwatch: {
    alarms: {
      url: region => `https://${region}.console.aws.amazon.com/cloudwatch/home?region=${region}#alarmsV2:`,
      marker: '#alarmsV2:',
      waitText: 'Alarm name'
    },
    'log-groups': {
      url: region => `https://${region}.console.aws.amazon.com/cloudwatch/home?region=${region}#logsV2:log-groups`,
      marker: '#logsV2:log-groups',
      waitText: 'Log group name'
    }
  },
  sqs: {
    queues: {
      url: region => `https://${region}.console.aws.amazon.com/sqs/v2/home?region=${region}#/queues`,
      marker: '#/queues',
      waitText: 'Queue name'
    }
  },
  sns: {
    topics: {
      url: region => `https://${region}.console.aws.amazon.com/sns/v3/home?region=${region}#/topic`,
      marker: '#/topic',
      waitText: 'Topic name'
    }
  },
  eventbridge: {
    rules: {
      url: region => `https://${region}.console.aws.amazon.com/events/home?region=${region}#/rules`,
      marker: '#/rules',
      waitText: 'Rule name'
    }
  },
  secretsmanager: {
    secrets: {
      url: region => `https://${region}.console.aws.amazon.com/secretsmanager/home?region=${region}#/listSecrets`,
      marker: '#/listSecrets',
      waitText: 'Secret name'
    }
  },
  route53: {
    'hosted-zones': {
      url: () => 'https://console.aws.amazon.com/route53/v2/hostedzones#',
      marker: '/hostedzones',
      waitText: 'Domain name'
    }
  },
  cloudfront: {
    distributions: {
      url: () => 'https://console.aws.amazon.com/cloudfront/v4/home#/distributions',
      marker: '#/distributions',
      waitText: 'Domain name'
    }
  },
  ecs: {
    clusters: {
      url: region => `https://${region}.console.aws.amazon.com/ecs/v2/clusters?region=${region}`,
      marker: '/ecs/v2/clusters',
      waitText: 'Cluster name'
    }
  },
  eks: {
    clusters: {
      url: region => `https://${region}.console.aws.amazon.com/eks/home?region=${region}#/clusters`,
      marker: '#/clusters',
      waitText: 'Cluster name'
    }
  },
  apigateway: {
    apis: {
      url: region => `https://${region}.console.aws.amazon.com/apigateway/main/apis?region=${region}`,
      marker: '/apigateway/main/apis',
      waitText: 'API name'
    }
  }
};

function safeSlug(value) {
  const text = String(value || '').toLowerCase();
  return /^[a-z0-9-]+$/.test(text) ? text : null;
}

export function consoleTargetForDecision(decision, state) {
  const region = state?.region;
  if (!region || !decision?.consoleTarget) return null;

  const raw = decision.consoleTarget;
  const service = safeSlug(typeof raw === 'string' ? raw.split('/')[0] : raw.service);
  const view = safeSlug(typeof raw === 'string' ? raw.split('/')[1] : raw.view);
  if (!service) return null;

  const target = VIEW_TARGETS[service]?.[view] || {
    url: () => `https://console.aws.amazon.com/${service}/home?region=${region}`,
    marker: `/${service}/home`,
    waitText: null
  };

  const url = target.url(region);
  if (String(state.url || '').includes(target.marker)) return null;
  return { url, waitText: target.waitText };
}

export function formatAnswer(decision, state, { connected = false } = {}) {
  if (!connected) {
    return 'I can’t see your AWS console yet. Keep the logged-in AWS tab open and make sure the browser extension is attached. I haven’t changed anything.';
  }
  if (!state) {
    return 'I’m connected to the browser, but I haven’t read the AWS page yet. Ask me again in a moment and I’ll read it directly.';
  }
  const text = String(decision?.answer || '').trim();
  if (text) return text;
  return 'I could not interpret that safely from the live console state. Nothing was changed.';
}

export function maskAccount(value) {
  const text = String(value || '');
  return text.length === 12 ? `${text.slice(0, 4)}••••${text.slice(-4)}` : text;
}
