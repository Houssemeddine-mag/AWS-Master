// Hard local policy limits. These are host-side controls; the model cannot
// override them with a plan, a user-supplied budget, or a "budgetOverride" flag.

export function spendLimitFor(plan, cfg = {}) {
  const values = [cfg?.approval?.spendCapUsdPerPlan, plan?.budgetUsd]
    .map(value => Number(value))
    .filter(value => Number.isFinite(value) && value > 0);
  return values.length ? Math.min(...values) : Infinity;
}

export function checkSpendCap(plan, cfg = {}) {
  const limit = spendLimitFor(plan, cfg);
  const rawMax = Number(plan?.cost?.max);
  const max = Number.isFinite(rawMax) ? rawMax : 0;
  const exceeded = Number.isFinite(limit) && max > limit;
  return {
    limit,
    max,
    exceeded,
    message: exceeded
      ? `Verified cost $${max.toFixed(2)}/month exceeds the hard $${limit.toFixed(2)}/month cap. No changes were made.`
      : ''
  };
}
