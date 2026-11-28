import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { verifyPlanCost } from '../server/cost/verify.js';
import { normalizeRegion, regionName, lookupPrice } from '../server/cost/pricing.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aws-agent-pricing-'));
const region = 'US East (N. Virginia)';
const map = (prices) => ({ regions: { [region]: Object.fromEntries(Object.entries(prices).map(([k, price]) => [k, { price: String(price) }])) } });

fs.writeFileSync(path.join(dir, 'lambda.json'), JSON.stringify(map({
  'Lambda Requests': 0.0000002,
  'Lambda Duration': 0.0000166667
})));
fs.writeFileSync(path.join(dir, 'apigateway.json'), JSON.stringify(map({
  'API Calls Number of up to 333 million': 0.0000035
})));
fs.writeFileSync(path.join(dir, 'ec2.json'), JSON.stringify(map({
  'OnDemand Linux-instancetype-t3.micro': 0.0104
})));
fs.writeFileSync(path.join(dir, 's3.json'), JSON.stringify(map({
  'Standard Storage First 50 TB per GB Mo': 0.023,
  'PUT COPY/POST or LIST requests per Requests': 0.000005,
  'GET and all other requests per Requests': 0.0000004
})));
fs.writeFileSync(path.join(dir, 'dynamodb.json'), JSON.stringify(map({
  'PayPerRequest Write Request Units': 0.00000125,
  'PayPerRequest Read Request Units': 0.00000025,
  'Data Storage Indexed GB-Mo': 0.25
})));

const cfg = { pricing: { dir, refreshDays: 7 } };

if (normalizeRegion('us-east-1') !== 'us-east-1') throw new Error('region normalization failed');
if (regionName('us-east-1') !== region) throw new Error('region name mapping failed');
if (lookupPrice(JSON.parse(fs.readFileSync(path.join(dir, 'ec2.json'), 'utf8')), 'us-east-1', 'OnDemand Linux-instancetype-t3.micro').price !== 0.0104) throw new Error('lookup failed');
console.log('[cost] pricing helpers PASS');

function basePlan(rule) {
  return { id: `test-${rule}`, matchedRule: rule, region: 'us-east-1', request: 'test plan', cost: { min: 0, max: 10, unit: 'USD/month' } };
}

const lambda = await verifyPlanCost(cfg, basePlan('small-api'));
if (lambda.costVerified.status !== 'verified') throw new Error(`Lambda status ${lambda.costVerified.status}`);
const lambdaExpected = 1000000 * 0.0000002 + 100000 * 0.0000166667 + 1000000 * 0.0000035;
if (Math.abs(lambda.costVerified.monthly - lambdaExpected) > 0.01) throw new Error(`Lambda math ${lambda.costVerified.monthly} vs ${lambdaExpected}`);
console.log('[cost] small-api PASS', `$${lambda.costVerified.monthly}/mo`);

const ec2 = await verifyPlanCost(cfg, basePlan('vm'));
if (Math.abs(ec2.costVerified.monthly - 0.0104 * 730) > 0.01) throw new Error('EC2 math failed');
console.log('[cost] vm PASS', `$${ec2.costVerified.monthly}/mo`);

const s3 = await verifyPlanCost(cfg, basePlan('static-site'));
const s3Expected = 5 * 0.023 + 1000 * 0.000005 + 10000 * 0.0000004;
if (Math.abs(s3.costVerified.monthly - s3Expected) > 0.01) throw new Error('S3 math failed');
console.log('[cost] static-site PASS', `$${s3.costVerified.monthly}/mo`);

const db = await verifyPlanCost(cfg, basePlan('database'));
const dbExpected = 1000000 * 0.00000125 + 1000000 * 0.00000025 + 5 * 0.25;
if (Math.abs(db.costVerified.monthly - dbExpected) > 0.01) throw new Error('DynamoDB math failed');
console.log('[cost] database PASS', `$${db.costVerified.monthly}/mo`);

if (db.cost.verifiedRange.min >= db.cost.verifiedRange.max) throw new Error('verified range invalid');
fs.rmSync(dir, { recursive: true, force: true });
console.log('[cost] ALL PASS');
