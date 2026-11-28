import fs from 'node:fs';
import path from 'node:path';

// Public AWS Pricing Calculator price maps. No AWS account, no credentials, no charge.
const BASE = 'https://b0.p.awsstatic.com/pricing/2.0/meteredUnitMaps';
const UA = 'AWSCloudEngineerAgent/0.1 (local, free cost verification)';

export const REGION_NAMES = {
  'us-east-1': 'US East (N. Virginia)',
  'us-east-2': 'US East (Ohio)',
  'us-west-1': 'US West (N. California)',
  'us-west-2': 'US West (Oregon)',
  'af-south-1': 'Africa (Cape Town)',
  'ap-east-1': 'Asia Pacific (Hong Kong)',
  'ap-south-1': 'Asia Pacific (Mumbai)',
  'ap-south-2': 'Asia Pacific (Hyderabad)',
  'ap-southeast-1': 'Asia Pacific (Singapore)',
  'ap-southeast-2': 'Asia Pacific (Sydney)',
  'ap-southeast-3': 'Asia Pacific (Jakarta)',
  'ap-southeast-4': 'Asia Pacific (Melbourne)',
  'ap-southeast-5': 'Asia Pacific (Malaysia)',
  'ap-northeast-1': 'Asia Pacific (Tokyo)',
  'ap-northeast-2': 'Asia Pacific (Seoul)',
  'ap-northeast-3': 'Asia Pacific (Osaka)',
  'ca-central-1': 'Canada (Central)',
  'ca-west-1': 'Canada West (Calgary)',
  'eu-central-1': 'EU (Frankfurt)',
  'eu-central-2': 'EU (Zurich)',
  'eu-west-1': 'EU (Ireland)',
  'eu-west-2': 'EU (London)',
  'eu-west-3': 'EU (Paris)',
  'eu-south-1': 'EU (Milan)',
  'eu-north-1': 'EU (Stockholm)',
  'il-central-1': 'Israel (Tel Aviv)',
  'me-south-1': 'Middle East (Bahrain)',
  'me-central-1': 'Middle East (UAE)',
  'sa-east-1': 'South America (Sao Paulo)',
  'mx-central-1': 'Mexico (Central)'
};

const memory = new Map();

export function normalizeRegion(value) {
  const candidate = String(value || '').toLowerCase().replace(/_/g, '-').replace(/ /g, '-');
  return REGION_NAMES[candidate] ? candidate : null;
}

export function regionName(region) {
  return REGION_NAMES[region] || region || 'console region';
}

export async function getPriceMap(name, cfg, { force = false } = {}) {
  const dir = cfg.pricing.dir;
  const file = path.join(dir, `${name}.json`);
  const ttlMs = (cfg.pricing.refreshDays || 7) * 86400000;

  if (!force && fs.existsSync(file)) {
    const age = Date.now() - fs.statSync(file).mtimeMs;
    if (age < ttlMs && memory.has(name)) return memory.get(name);
    if (age < ttlMs) {
      try {
        const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
        memory.set(name, parsed);
        return parsed;
      } catch { /* refetch */ }
    }
  }

  const url = `${BASE}/${name}/USD/current/${name}.json`;
  const res = await fetch(url, {
    headers: { 'user-agent': UA, accept: 'application/json' },
    signal: AbortSignal.timeout(30000)
  });
  if (!res.ok) throw new Error(`Price map ${name}: HTTP ${res.status}`);
  const data = await res.json();

  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, JSON.stringify(data));
  memory.set(name, data);
  return data;
}

export function lookupPrice(priceMap, region, keys) {
  const regionData = priceMap?.regions?.[regionName(region)] || {};
  for (const key of Array.isArray(keys) ? keys : [keys]) {
    const entry = regionData[key];
    if (entry && Number.isFinite(Number(entry.price))) {
      return { key, price: Number(entry.price) };
    }
  }
  return null;
}
