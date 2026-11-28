import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DocStore } from '../server/docs/store.js';
import { htmlToText, robotsAllow } from '../server/docs/crawl.js';
import { parseFeed } from '../server/docs/whats-new.js';
import { enrichPlan } from '../server/docs/index.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aws-agent-docs-'));
const store = new DocStore(dir);

store.upsert(
  'https://docs.aws.amazon.com/lambda/latest/dg/welcome.html',
  'Lambda welcome',
  'Lambda runs code in response to events. Lambda functions scale automatically and you pay only for compute time used.'
);
store.upsert(
  'https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/instance-types.html',
  'EC2 instance types',
  'EC2 provides resizable compute capacity. Instance types include t3.micro for small workloads and m5.large for general purposes.'
);
store.save();

const hits = store.search('cheap lambda event driven function');
if (!hits.length || !hits[0].url.includes('lambda')) throw new Error('TF-IDF search did not rank Lambda first');
if (store.stats().urls !== 2) throw new Error('Unexpected store stats');
console.log('[docs] store/search PASS', hits[0].title, hits[0].score);

const html = htmlToText('<html><head><title>Test</title></head><body><script>bad()</script><p>Lambda &amp; EC2 docs.</p></body></html>');
if (!html.title.includes('Test') || html.text.includes('bad()') || !html.text.includes('Lambda & EC2')) {
  throw new Error('HTML extraction failed');
}
console.log('[docs] html extraction PASS');

if (!robotsAllow('User-agent: *\nDisallow: /private/', 'https://docs.aws.amazon.com/public/page.html')) throw new Error('robots allow failed');
if (robotsAllow('User-agent: *\nDisallow: /private/', 'https://docs.aws.amazon.com/private/page.html')) throw new Error('robots deny failed');
console.log('[docs] robots PASS');

const feed = parseFeed('<?xml version="1.0"?><rss><channel><item><title>Amazon Lambda adds X</title><link>https://aws.amazon.com/about-aws/whats-new/x</link><pubDate>Mon, 01 Jan 2024 00:00:00 GMT</pubDate><description>New feature</description></item></channel></rss>');
if (feed.length !== 1 || !feed[0].title.includes('Lambda')) throw new Error('feed parsing failed');
console.log('[docs] feed parsing PASS');

const cfg = { docs: { dir } };
const plan = await enrichPlan(cfg, {
  id: 'test',
  request: 'lambda event driven function',
  summary: 'Lambda function',
  matchedRule: 'small-api',
  docs: []
});
if (!plan.docMatches?.length || !plan.docs.some(url => url.includes('lambda'))) throw new Error('enrichPlan failed');
console.log('[docs] plan enrichment PASS');

fs.rmSync(dir, { recursive: true, force: true });
console.log('[docs] ALL PASS');
