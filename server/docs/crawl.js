import fs from 'node:fs';
import path from 'node:path';
import { DocStore } from './store.js';

export const SEED_URLS = [
  'https://docs.aws.amazon.com/lambda/latest/dg/welcome.html',
  'https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/EC2_GetStarted.html',
  'https://docs.aws.amazon.com/AWSEC2/latest/UserGuide/instance-types.html',
  'https://docs.aws.amazon.com/AmazonS3/latest/userguide/Welcome.html',
  'https://docs.aws.amazon.com/IAM/latest/UserGuide/introduction.html',
  'https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/Introduction.html',
  'https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/Introduction.html',
  'https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-what-is.html',
  'https://docs.aws.amazon.com/sns/latest/dg/welcome.html',
  'https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/Welcome.html',
  'https://docs.aws.amazon.com/cost-management/latest/userguide/budgets-managing-costs.html',
  'https://aws.amazon.com/pricing/'
];

const UA = 'AWSCloudEngineerAgent/0.1 (local, free, low-rate docs indexer)';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

export function robotsAllow(robotsTxt, url) {
  const pathname = new URL(url).pathname;
  const lines = String(robotsTxt || '').split(/\r?\n/);
  let inWildcard = false;
  const disallows = [];
  for (const raw of lines) {
    const line = raw.replace(/#.*$/, '').trim();
    if (!line) continue;
    const [key, ...rest] = line.split(':');
    const value = rest.join(':').trim();
    if (key.toLowerCase() === 'user-agent') {
      inWildcard = value === '*';
    } else if (inWildcard && key.toLowerCase() === 'disallow' && value) {
      disallows.push(value);
    }
  }
  return !disallows.some(rule => pathname.startsWith(rule));
}

export function htmlToText(html) {
  const title = (String(html).match(/<title[^>]*>([\s\S]*?)<\/title>/i) || [])[1] || '';
  let text = String(html)
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<svg[\s\S]*?<\/svg>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
  return { title: decode(title).trim(), text };
}

function decode(value) {
  return String(value || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

async function fetchText(url, timeoutMs = 15000) {
  const res = await fetch(url, {
    headers: { 'user-agent': UA, 'accept': 'text/html,application/xml,text/xml,*/*' },
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return await res.text();
}

export async function refreshDocs({ dir, urls = SEED_URLS, force = false, refreshHours = 24, logger = () => {}, delayMs = 1200 } = {}) {
  const metaPath = path.join(dir, 'meta.json');
  let meta = {};
  try {
    if (fs.existsSync(metaPath)) meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
  } catch {
    meta = {};
  }

  const ageMs = meta.fetchedAt ? Date.now() - new Date(meta.fetchedAt).getTime() : Infinity;
  if (!force && ageMs < refreshHours * 3600000) {
    return { skipped: true, reason: 'fresh', lastRefresh: meta.fetchedAt };
  }

  const store = new DocStore(dir);
  let robots = '';
  try {
    robots = await fetchText('https://docs.aws.amazon.com/robots.txt', 10000);
  } catch (err) {
    logger(`warn: robots.txt unavailable (${err.message}); using conservative defaults`);
  }

  let fetched = 0;
  let failed = 0;
  for (const url of urls) {
    if (robots && !robotsAllow(robots, url)) {
      logger(`skip (robots): ${url}`);
      continue;
    }
    try {
      const html = await fetchText(url);
      const { title, text } = htmlToText(html);
      if (text.length < 200) throw new Error('page too short');
      store.upsert(url, title, text);
      fetched++;
      logger(`indexed: ${title || url}`);
    } catch (err) {
      failed++;
      logger(`warn: ${url} — ${err.message}`);
    }
    await sleep(delayMs);
  }

  store.save();
  meta = {
    fetchedAt: new Date().toISOString(),
    fetched,
    failed,
    urls: urls.length,
    stats: store.stats()
  };
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2) + '\n');
  logger(`docs refresh complete: ${fetched} ok, ${failed} failed`);
  return { skipped: false, ...meta };
}
