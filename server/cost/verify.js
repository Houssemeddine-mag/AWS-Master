import { getPriceMap, lookupPrice, normalizeRegion, regionName } from './pricing.js';

const HOURS_PER_MONTH = 730;
const SOURCE = 'AWS Pricing Calculator public price maps (b0.p.awsstatic.com) — free, no credentials';

const ASSUMPTIONS = {
  'small-api': { requests: 1000000, memoryGb: 0.5, durationSec: 0.2, apiCalls: 1000000 },
  vm: { hours: HOURS_PER_MONTH, instanceType: 't3.micro', os: 'Linux' },
  'static-site': { storageGb: 5, putRequests: 1000, getRequests: 10000 },
  database: { writes: 1000000, reads: 1000000, storageGb: 5 },
  iam: {}
};

function entry(service, item, unitPrice, quantity, unit) {
  return {
    service,
    item,
    unitPrice: Number(unitPrice.toFixed(8)),
    quantity,
    unit,
    monthly: Number((unitPrice * quantity).toFixed(4))
  };
}

async function quoteFor(plan, region, cfg) {
  const rule = plan.matchedRule || 'clarify';
  const assumptions = ASSUMPTIONS[rule];
  if (!assumptions) return null;

  const lines = [];
  const excluded = [];
  const missing = [];

  const add = async (priceName, keys, service, item, quantity, unit) => {
    try {
      const map = await getPriceMap(priceName, cfg);
      const found = lookupPrice(map, region, keys);
      if (!found) {
        missing.push(`${service}: ${item}`);
        return;
      }
      lines.push(entry(service, item, found.price, quantity, unit));
    } catch (err) {
      missing.push(`${service}: ${item} (${err.message})`);
    }
  };

  if (rule === 'small-api') {
    await add('lambda', 'Lambda Requests', 'Lambda', 'Requests', assumptions.requests, 'requests');
    await add('lambda', 'Lambda Duration', 'Lambda', 'GB-seconds', assumptions.requests * assumptions.durationSec * assumptions.memoryGb, 'GB-s');
    await add('apigateway', 'API Calls Number of up to 333 million', 'API Gateway', 'API calls', assumptions.apiCalls, 'calls');
    excluded.push('CloudWatch logs, data transfer, and provisioned concurrency');
  } else if (rule === 'vm') {
    await add('ec2', `OnDemand Linux-instancetype-${assumptions.instanceType}`, 'EC2', `${assumptions.instanceType} Linux`, assumptions.hours, 'hours');
    excluded.push('EBS storage, snapshots, data transfer, and Elastic IP');
  } else if (rule === 'static-site') {
    await add('s3', 'Standard Storage First 50 TB per GB Mo', 'S3', 'Standard storage', assumptions.storageGb, 'GB-month');
    await add('s3', 'PUT COPY/POST or LIST requests per Requests', 'S3', 'PUT requests', assumptions.putRequests, 'requests');
    await add('s3', 'GET and all other requests per Requests', 'S3', 'GET requests', assumptions.getRequests, 'requests');
    excluded.push('CloudFront distribution and data transfer out');
  } else if (rule === 'database') {
    await add('dynamodb', 'PayPerRequest Write Request Units', 'DynamoDB', 'Write request units', assumptions.writes, 'units');
    await add('dynamodb', 'PayPerRequest Read Request Units', 'DynamoDB', 'Read request units', assumptions.reads, 'units');
    await add('dynamodb', 'Data Storage Indexed GB-Mo', 'DynamoDB', 'Storage', assumptions.storageGb, 'GB-month');
    excluded.push('PITR backups, streams, and data transfer out');
  }

  const monthly = Number(lines.reduce((sum, line) => sum + line.monthly, 0).toFixed(4));
  const status = !lines.length ? 'unavailable' : missing.length ? 'partial' : 'verified';
  return { status, monthly, lines, missing, excluded, assumptions };
}

export async function quoteRuleCost(cfg, rule, region) {
  const plan = {
    id: `quote-${rule}`,
    matchedRule: rule,
    request: `cost quote for ${rule} in ${region || 'console region'}`,
    region,
    cost: { min: 0, max: 0, unit: 'USD/month' }
  };
  await verifyPlanCost(cfg, plan);
  return plan.costVerified;
}

export async function verifyPlanCost(cfg, plan, logger = () => {}) {
  const region = normalizeRegion(plan.context?.region || plan.region);
  const quote = region ? await quoteFor(plan, region, cfg) : null;

  if (!quote) {
    plan.costVerified = {
      status: 'unavailable',
      reason: 'No price model for this plan type; keeping heuristic estimate.',
      source: SOURCE,
      verifiedAt: new Date().toISOString()
    };
    return plan;
  }

  plan.costVerified = {
    ...quote,
    region,
    regionDisplay: regionName(region),
    source: SOURCE,
    verifiedAt: new Date().toISOString()
  };

  if (quote.status !== 'unavailable') {
    plan.cost.heuristic = {
      min: plan.cost.min,
      max: plan.cost.max,
      unit: plan.cost.unit
    };
    plan.cost.verifiedMonthly = quote.monthly;
    plan.cost.verifiedRange = {
      min: Number((quote.monthly * 0.9).toFixed(2)),
      max: Number((quote.monthly * 1.1).toFixed(2))
    };
    plan.cost.min = plan.cost.verifiedRange.min;
    plan.cost.max = plan.cost.verifiedRange.max;
    plan.cost.unit = `USD/month, verified public price map (${quote.assumptions && Object.keys(quote.assumptions).join(', ')})`;
  }

  logger(`cost: ${quote.status} $${quote.monthly.toFixed(2)}/mo for ${plan.id} (${quote.lines.length} line items)`);
  return plan;
}
