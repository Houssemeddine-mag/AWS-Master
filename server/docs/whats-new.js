import fs from 'node:fs';
import path from 'node:path';

const FEED = 'https://aws.amazon.com/about-aws/whats-new/recent/feed/';
const UA = 'AWSCloudEngineerAgent/0.1 (local, free, low-rate docs indexer)';

function decode(value) {
  return String(value || '')
    .replace(/<!\[CDATA\[|\]\]>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();
}

export function parseFeed(xml) {
  const items = [];
  const blocks = String(xml || '').match(/<item>[\s\S]*?<\/item>/gi) || [];
  for (const block of blocks) {
    const pick = tag => {
      const match = block.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i'));
      return match ? decode(match[1]) : '';
    };
    const title = pick('title');
    const link = pick('link');
    const pubDate = pick('pubDate');
    if (!title || !link) continue;
    items.push({
      title,
      url: link,
      date: pubDate ? new Date(pubDate).toISOString() : null,
      summary: pick('description').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 240)
    });
  }
  return items;
}

export async function refreshUpdates({ dir, force = false, refreshHours = 24, logger = () => {} } = {}) {
  const file = path.join(dir, 'updates.json');
  let meta = {};
  try {
    if (fs.existsSync(file)) meta = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    meta = {};
  }

  const ageMs = meta.fetchedAt ? Date.now() - new Date(meta.fetchedAt).getTime() : Infinity;
  if (!force && ageMs < refreshHours * 3600000) {
    return { skipped: true, items: meta.items || [], lastRefresh: meta.fetchedAt };
  }

  try {
    const res = await fetch(FEED, {
      headers: { 'user-agent': UA, accept: 'application/rss+xml,application/xml,text/xml,*/*' },
      signal: AbortSignal.timeout(15000)
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const items = parseFeed(await res.text()).slice(0, 80);
    const next = { fetchedAt: new Date().toISOString(), items };
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, JSON.stringify(next, null, 2));
    logger(`what's-new refresh complete: ${items.length} items`);
    return { skipped: false, ...next };
  } catch (err) {
    logger(`warn: what's-new feed unavailable (${err.message})`);
    return { skipped: true, items: meta.items || [], error: err.message };
  }
}

export function getUpdates(dir, limit = 5) {
  try {
    const file = path.join(dir, 'updates.json');
    if (!fs.existsSync(file)) return [];
    const data = JSON.parse(fs.readFileSync(file, 'utf8'));
    return (data.items || []).slice(0, limit);
  } catch {
    return [];
  }
}
