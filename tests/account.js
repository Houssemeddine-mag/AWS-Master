import { buildAccountOverview } from '../server/account.js';

const state = {
  url: 'https://eu-west-1.console.aws.amazon.com/ec2/home?region=eu-west-1#Instances:',
  title: 'Instances',
  heading: 'Instances',
  service: 'ec2',
  region: 'eu-west-1',
  account: '123456789012',
  ts: Date.now(),
  resources: [
    { type: 'ec2', id: 'i-0abc1234def56789', status: 'running' },
    { type: 'ec2', id: 'i-0def9876abc54321', status: 'stopped' },
    { type: 's3', id: 'demo-bucket', status: 'active' }
  ]
};

const observed = {
  regions: new Set(['us-east-1']),
  services: new Set(['s3']),
  firstSeen: new Date(Date.now() - 60000).toISOString(),
  connected: true
};

const overview = buildAccountOverview(state, observed);
if (overview.account !== '1234••••9012') throw new Error('Account was not masked');
if (overview.region !== 'eu-west-1') throw new Error('Region did not come from live state');
if (!overview.regionsSeen.includes('eu-west-1') || overview.regionsSeen[0] !== 'eu-west-1') {
  throw new Error('Current region was not prioritised in observed regions');
}
if (!overview.servicesSeen.includes('ec2')) throw new Error('Observed services were not collected');
if (overview.totalResources !== 3) throw new Error('Resource total is wrong');
const ec2 = overview.resourcesByType.find(item => item.type === 'ec2');
if (!ec2 || ec2.count !== 2 || ec2.statuses.running !== 1 || ec2.statuses.stopped !== 1) {
  throw new Error('Resource grouping by type/status failed');
}
if (!overview.statusSummary.some(item => item.status === 'running' && item.count === 1)) {
  throw new Error('Status summary is wrong');
}
if (!/No AWS keys/.test(overview.note)) throw new Error('Overview must state its safe source');

const empty = buildAccountOverview(null, {});
if (empty.region !== null || empty.totalResources !== 0) throw new Error('Empty state was not handled safely');

console.log('[account] live console overview builds masked, region-pinned facts PASS');
console.log('[account] ALL PASS');
