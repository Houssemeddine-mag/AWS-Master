import { getAction, renderStepCommands } from './actions/registry.js';
import { pendingChoices, mergedParams, questionPayload } from './guidance.js';

const describe = command => {
  const p = command.params || {};
  if (p.candidates) return p.candidates[0];
  if (p.text) return `"${p.text}"`;
  if (p.target) return `target=${p.target}`;
  if (command.action === 'getState') return '';
  return '';
};

// Executes a plan one step at a time. When a step needs a human decision the
// plan is paused, a question is broadcast to the terminal, and the same plan is
// resumed from the next step after the answer is recorded.
export async function executePlan(plan, bridge, cfg = {}) {
  const results = Array.isArray(plan.results) ? plan.results : (plan.results = []);
  const execution = plan.execution || (plan.execution = { stepIndex: 0 });
  const steps = Array.isArray(plan.steps) ? plan.steps : [];

  // Last line of defence: a decision marked read-only by the intent layer must
  // never reach a mutating browser command, even if a stale plan bypassed planning.
  const readOnly = plan.readOnly === true || plan.intent?.readOnly === true || plan.mode === 'answer';
  const mutatingIndex = steps.findIndex(step => {
    const action = getAction(step?.actionId || 'state.inspect');
    return action ? action.risk !== 'read' : (step?.actionId || 'state.inspect') !== 'state.inspect';
  });
  if (readOnly && mutatingIndex !== -1) {
    const reason = 'Blocked: this is a read-only request. No AWS changes were attempted.';
    plan.status = 'blocked';
    bridge.log('error', reason);
    return { ok: false, results, failedStep: mutatingIndex + 1, reason };
  }

  for (let index = execution.stepIndex; index < steps.length; index++) {
    const step = steps[index];
    const action = getAction(step.actionId || 'state.inspect');
    if (!action) {
      bridge.log('error', `Step ${index + 1}: unknown action "${step.actionId}"`);
      step.status = 'failed';
      return { ok: false, results, failedStep: index + 1, reason: 'unknown action' };
    }

    if (action.risk === 'destructive' && !plan.allowDestructive) {
      bridge.log('error', `Step ${index + 1}: destructive action blocked by policy.`);
      step.status = 'blocked';
      return { ok: false, results, failedStep: index + 1, reason: 'destructive blocked' };
    }

    // Ask before touching the wizard when this step needs a human choice.
    const decisions = pendingChoices(step, action, plan, bridge.state);
    if (decisions.length) {
      const choice = decisions[0];
      execution.stepIndex = index;
      plan.status = 'waiting_for_user';
      plan.pendingQuestion = questionPayload(plan, choice, index + 1, steps.length, decisions.length);
      bridge.log('info', `Step ${index + 1}/${steps.length}: waiting for your decision — ${choice.question}`);
      bridge.broadcastTerminal?.('question', plan.pendingQuestion);
      return {
        ok: false,
        paused: true,
        planId: plan.id,
        question: plan.pendingQuestion,
        results,
        status: plan.status
      };
    }

    plan.pendingQuestion = null;
    bridge.log('info', `Step ${index + 1}/${steps.length}: ${action.label} [${action.service}]`);

    try {
      const params = mergedParams(step, plan);
      const commands = renderStepCommands(action, step, params);
      for (const command of commands) {
        const detail = describe(command);
        bridge.log('info', `  ${command.action}${detail ? ` — ${detail}` : ''}`);
        const data = await bridge.request(command.action, command.params || {}, command.timeoutMs || 15000);
        if (command.action === 'getState' && data) bridge.setState(data);
      }

      const state = await bridge.request('getState', {}, 10000);
      bridge.setState(state);
      step.status = 'done';
      results.push({ step: index + 1, action: action.id, status: 'done' });
      execution.stepIndex = index + 1;
      bridge.log('ok', `Verified: ${action.label}`);
    } catch (err) {
      step.status = 'failed';
      results.push({ step: index + 1, action: action.id, status: 'failed', error: err.message });
      bridge.log('error', `Step ${index + 1} failed: ${err.message}`);
      bridge.log('warn', 'Execution stopped. No further changes were attempted.');
      plan.status = 'failed';
      return { ok: false, results, failedStep: index + 1, reason: err.message };
    }
  }

  plan.status = 'executed';
  plan.pendingQuestion = null;
  return { ok: true, results };
}
