import { spendLimitFor, checkSpendCap } from '../server/policy.js';

const cfg = { approval: { spendCapUsdPerPlan: 5 } };

const under = checkSpendCap({ budgetUsd: 4, cost: { max: 3.5 } }, cfg);
if (under.exceeded || under.limit !== 4) throw new Error('Policy did not use the lower user budget');
if (!/3.50/.test(under.message) && under.message !== '') throw new Error('Unexpected under-cap message');

const configuredCeiling = checkSpendCap({ budgetUsd: 50, cost: { max: 12 } }, cfg);
if (!configuredCeiling.exceeded || configuredCeiling.limit !== 5) throw new Error('Configured hard cap was not the ceiling');
if (!/hard \$5.00.*No changes were made/.test(configuredCeiling.message)) {
  throw new Error(`Unsafe over-cap message: ${configuredCeiling.message}`);
}

const noBudget = spendLimitFor({ budgetUsd: null }, cfg);
if (noBudget !== 5) throw new Error('Missing user budget did not fall back to configured cap');

console.log('[policy] hard configured cap is the ceiling PASS');
console.log('[policy] over-cap plans are blocked before execution PASS');
console.log('[policy] ALL PASS');
