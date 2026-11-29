// Passive account analysis. Everything here is derived from the logged-in
// console tab read by the browser extension. No AWS keys, no billed API calls,
// no guessed regions and no invented account facts.

import { maskAccount } from './conversation.js';

export function buildAccountOverview(state, observed = {}) {
  const resources = Array.isArray(state?.resources) ? state.resources : [];
  const byType = new Map();
  const statuses = new Map();

  for (const item of resources) {
    const type = String(item?.type || 'other');
    const status = String(item?.status || 'active').toLowerCase();
    if (!byType.has(type)) byType.set(type, { type, count: 0, statuses: {} });
    const entry = byType.get(type);
    entry.count += 1;
    entry.statuses[status] = (entry.statuses[status] || 0) + 1;
    statuses.set(status, (statuses.get(status) || 0) + 1);
  }

  const url = String(state?.url || '');
  let page = state?.heading || state?.title || null;
  try {
    const parsed = new URL(url);
    page = page || `${parsed.hostname}${parsed.pathname}`;
  } catch { /* no URL in state */ }

  const regionsSeen = Array.from(observed.regions || []).filter(Boolean).sort();
  const servicesSeen = Array.from(observed.services || []).filter(Boolean).sort();
  if (state?.region) {
    const regionIndex = regionsSeen.indexOf(state.region);
    if (regionIndex === -1) regionsSeen.unshift(state.region);
    else if (regionIndex > 0) regionsSeen.unshift(regionsSeen.splice(regionIndex, 1)[0]);
  }
  if (state?.service) {
    const serviceIndex = servicesSeen.indexOf(state.service);
    if (serviceIndex === -1) servicesSeen.unshift(state.service);
    else if (serviceIndex > 0) servicesSeen.unshift(servicesSeen.splice(serviceIndex, 1)[0]);
  }

  return {
    account: state?.account ? maskAccount(state.account) : null,
    region: state?.region || null,
    regionsSeen,
    servicesSeen,
    currentService: state?.service || null,
    page,
    totalResources: resources.length,
    resourcesByType: Array.from(byType.values()).sort((a, b) => a.type.localeCompare(b.type)),
    statusSummary: Array.from(statuses.entries())
      .map(([status, count]) => ({ status, count }))
      .sort((a, b) => b.count - a.count),
    lastUpdated: state?.ts ? new Date(state.ts).toISOString() : null,
    observedSince: observed.firstSeen || null,
    source: 'Logged-in AWS console tab (browser extension)',
    capabilities: {
      liveRegion: Boolean(state?.region),
      liveAccount: Boolean(state?.account),
      browserConnected: Boolean(observed.connected)
    },
    note: 'Observed from the console you are logged into. No AWS keys, no billed API calls, no remembered region.'
  };
}
