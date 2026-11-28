import { DocStore } from './store.js';
import { refreshDocs } from './crawl.js';
import { refreshUpdates, getUpdates } from './whats-new.js';

let refreshing = null;

export async function ensureDocsFresh(cfg, { force = false, logger = () => {} } = {}) {
  if (refreshing) return refreshing;
  refreshing = (async () => {
    const dir = cfg.docs.dir;
    const docs = await refreshDocs({
      dir,
      force,
      refreshHours: cfg.docs.refreshHours,
      logger: message => logger(`docs: ${message}`)
    });
    const updates = await refreshUpdates({
      dir,
      force,
      refreshHours: cfg.docs.refreshHours,
      logger: message => logger(`docs: ${message}`)
    });
    return { docs, updates };
  })();

  try {
    return await refreshing;
  } finally {
    refreshing = null;
  }
}

export function searchDocs(cfg, query, topK = 4) {
  return new DocStore(cfg.docs.dir).search(query, topK);
}

export function docsStats(cfg) {
  return new DocStore(cfg.docs.dir).stats();
}

export function recentUpdates(cfg, limit = 5) {
  return getUpdates(cfg.docs.dir, limit);
}

export async function enrichPlan(cfg, plan, logger = () => {}) {
  const query = `${plan.request} ${plan.summary || ''} ${plan.matchedRule || ''}`;
  const matches = searchDocs(cfg, query, 3);
  if (matches.length) {
    plan.docMatches = matches.map(item => ({
      title: item.title,
      url: item.url,
      snippet: item.snippet,
      score: item.score
    }));
    plan.docs = Array.from(new Set([...matches.map(item => item.url), ...(plan.docs || [])]));
  }

  const updates = recentUpdates(cfg, 2);

  if (updates.length) {
    plan.updates = updates.map(item => ({
      title: item.title,
      url: item.url,
      date: item.date
    }));
    logger(`docs: ${updates.length} recent AWS update(s) matched this request`);
  }

  return plan;
}
