// Plans are built from the LLM's structured decision. No prompt rules, no
// region defaults. The browser-provided region is the only region source.

import { getAction } from './actions/registry.js';

let counter = 0;

export function createPlan(prompt, decision, state) {
  const spec = decision?.plan || {};
  const steps = (Array.isArray(spec.steps) ? spec.steps : []).map(step => {
    const registered = getAction(step.actionId);
    return {
      ...step,
      ...(registered ? { service: registered.service, risk: registered.risk } : {}),
      approvalRequired: Boolean(registered?.approvalRequired)
    };
  });
  const region = state?.region || null;

  return {
    id: `plan-${Date.now()}-${++counter}`,
    createdAt: new Date().toISOString(),
    request: String(prompt || '').trim(),
    region,
    budgetUsd: spec.budgetUsd ?? null,
    matchedRule: String(spec.matchedRule || 'custom'),
    summary: String(spec.summary || 'Execute the requested AWS change.'),
    why: String(spec.why || 'Least-privilege, cost-aware approach.'),
    steps,
    cost: spec.cost || { min: 0, max: 0, unit: 'USD/month (unverified)' },
    docs: [],
    questions: [],
    context: state ? {
      service: state.service,
      region: state.region,
      account: state.account ? `${state.account.slice(0, 4)}••••${state.account.slice(-4)}` : null
    } : null,
    status: 'ready',
    guided: decision?.plan?.guided !== false,
    readOnly: Boolean(decision?.readOnly),
    mode: 'plan',
    intent: {
      mode: 'plan',
      readOnly: Boolean(decision?.readOnly),
      serviceFocus: decision?.serviceFocus || null
    },
    autoExecute: decision?.autoExecute !== false
  };
}

export function formatPlan(plan) {
  const lines = [];
  lines.push(`PLAN ${plan.id}`);
  lines.push(`Goal: ${plan.request}`);
  if (plan.context) {
    lines.push(`Context: service=${plan.context.service || 'unknown'} region=${plan.context.region || 'unknown'} account=${plan.context.account || 'unknown'}`);
  }
  lines.push(`Approach: ${plan.summary}`);
  lines.push(`Reason: ${plan.why}`);
  lines.push(`Cost: $${plan.cost.min}–$${plan.cost.max} (${plan.cost.unit})`);
  if (plan.cost.heuristic) lines.push(`Initial heuristic: $${plan.cost.heuristic.min}–$${plan.cost.heuristic.max} (${plan.cost.heuristic.unit})`);
  if (plan.costVerified?.lines?.length) {
    lines.push(`Price lines (${plan.costVerified?.regionDisplay || plan.costVerified?.region || 'console region'}):`);
    for (const line of plan.costVerified.lines) {
      lines.push(`  • ${line.service} ${line.item}: $${line.monthly}/mo`);
    }
    if (plan.costVerified.missing?.length) lines.push(`  ! Unpriced: ${plan.costVerified.missing.join(', ')}`);
  } else {
    lines.push('Verified price: unavailable — heuristic estimate only');
  }
  lines.push('Steps:');
  for (const [i, step] of plan.steps.entries()) lines.push(`  ${i + 1}. ${step.label}${step.note ? ` — ${step.note}` : ''}`);
  if (plan.guided) lines.push('I will walk these steps with you and ask when a wizard choice needs your decision.');
  if (plan.docs?.length) lines.push(`Docs: ${plan.docs.join(' | ')}`);
  if (plan.questions?.length) {
    lines.push('Need clarification:');
    for (const q of plan.questions) lines.push(`  ? ${q}`);
  }
  lines.push('Note: estimate is a pre-flight approximation; exact price is verified before execution.');
  return lines.join('\n');
}
