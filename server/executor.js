import { getAction, renderStepCommands } from './actions/registry.js';
import { pendingChoices, mergedParams, questionPayload, safetyConfirmations } from './guidance.js';
import { checkSpendCap } from './policy.js';
import { cloudShellPlan, cloudShellUrl, consoleUrlForAction } from './cloudshell.js';

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

async function ensureFreshState(plan, bridge) {
  const isConsole = state => /^https:\/\/(?:[^/]+\.)?console\.aws\.amazon\.com\//i.test(state?.url || '');
  const fresh = state => Boolean(state)
    && isConsole(state)
    && (!state.ts || Date.now() - Number(state.ts) < 60000)
    && (!plan.region || state.region === plan.region);

  let state = bridge.state;
  if (!fresh(state)) {
    try {
      const next = await bridge.request('getState', {}, 10000);
      if (next) {
        bridge.setState?.(next);
        state = bridge.state || next;
      }
    } catch {
      // Reported below as a stale-state block; no changes are attempted.
    }
  }
  if (!fresh(state)) {
    return {
      ok: false,
      state,
      reason: 'Live console state is stale, on another region, or outside the AWS console. No changes were attempted.'
    };
  }
  return { ok: true, state };
}

function invalidConfirmation(step, action, plan) {
  for (const choice of safetyConfirmations(step, action, plan)) {
    if (String(plan.answers?.[choice.param] ?? '').trim() !== choice.expected) return choice;
  }
  return null;
}

function cancelResult(plan, bridge, index, results) {
  plan.status = 'cancelled';
  plan.pendingQuestion = null;
  if (plan.steps?.[index]) plan.steps[index].status = 'cancelled';
  bridge.log('warn', 'Workflow stopped by user. No further browser commands were sent.');
  return {
    ok: false,
    cancelled: true,
    results,
    reason: 'cancelled by user',
    failedStep: index + 1
  };
}

function blockResult(plan, bridge, index, results, reason) {
  plan.status = 'blocked';
  plan.pendingQuestion = null;
  if (plan.steps?.[index]) plan.steps[index].status = 'blocked';
  bridge.log('error', reason);
  return { ok: false, results, failedStep: index + 1, reason };
}

function stateShowsResult(state, expect) {
  if (!expect) return true;
  const haystack = [
    state?.text || '',
    JSON.stringify(state?.resources || []),
    state?.url || ''
  ].join(' ');
  if (expect instanceof RegExp) return expect.test(haystack);
  return haystack.toLowerCase().includes(String(expect).toLowerCase());
}

async function verifyFallbackInConsole(plan, action, fallback, bridge) {
  const url = consoleUrlForAction(plan.region, action.service);
  if (!url) throw new Error('Fallback verification requires the live console region');
  await bridge.request('navigate', { url }, 15000);

  // CloudShell renders terminal text in Ace, so the command result is verified
  // from the AWS console resource list instead of from terminal text.
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    if (plan.cancelled) return null;
    await wait(1000);
    const state = await bridge.request('getState', {}, 10000);
    if (!state) continue;
    bridge.setState?.(state);
    if (stateShowsResult(state, fallback.expect)) return state;
  }
  throw new Error('CloudShell command ran, but the expected AWS change was not visible in the console');
}

async function runCloudShellStep(plan, action, params, bridge, cfg, preferred = false) {
  if (cfg?.cloudShell?.enabled === false) return null;
  const fallback = cloudShellPlan(action.id, params, plan.region);
  if (!fallback) return null;

  bridge.log('info', preferred
    ? `Running in CloudShell: ${fallback.description}`
    : `UI step could not be completed; trying guarded CloudShell fallback: ${fallback.description}`);
  const guard = await ensureFreshState(plan, bridge);
  if (!guard.ok) throw new Error(guard.reason);

  const url = cloudShellUrl(plan.region);
  if (!url) throw new Error('CloudShell fallback requires the live console region');
  await bridge.request('navigate', { url }, 15000);

  const readyMs = Number(cfg?.cloudShell?.readyMs) || 45000;
  const outputWaitMs = Number(cfg?.cloudShell?.outputWaitMs) || 60000;
  const timeoutMs = readyMs + outputWaitMs + 15000;
  let output = '';

  for (const [index, command] of fallback.commands.entries()) {
    if (plan.cancelled) return null;
    const token = `${Date.now()}${Math.random().toString(36).slice(2, 8)}${index}`;
    const marker = `__AWS_AGENT_DONE_${token}`;
    // Split the echo text so the typed command line cannot satisfy the marker.
    const echo = `echo "__AWS_AGENT_DONE_${token.slice(0, 6)}${token.slice(6)}"`;
    const response = await bridge.request('cloudshell', {
      command: `${command}; ${echo}`,
      marker,
      readyMs,
      waitMs: outputWaitMs
    }, timeoutMs);
    output += `${String(response?.output || '')}\n`;
    if (marker && !String(response?.markerFound)) {
      bridge.log('info', 'CloudShell output could not be read from the terminal buffer; verifying in the console.');
    }
    await wait(1500);
  }
  if (plan.cancelled) return null;

  const state = fallback.readOnly ? null : await verifyFallbackInConsole(plan, action, fallback, bridge);
  return { fallback, output: output.slice(-20000), state };
}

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
    return blockResult(plan, bridge, mutatingIndex, results, 'Blocked: this is a read-only request. No AWS changes were attempted.');
  }

  const capCheck = checkSpendCap(plan, cfg);
  if (capCheck.exceeded) {
    return blockResult(plan, bridge, 0, results, `Blocked: ${capCheck.message}`);
  }

  for (let index = execution.stepIndex; index < steps.length; index++) {
    if (plan.cancelled) return cancelResult(plan, bridge, index, results);

    const step = steps[index];
    const action = getAction(step.actionId || 'state.inspect');
    if (!action) {
      bridge.log('error', `Step ${index + 1}: unknown action "${step.actionId}"`);
      step.status = 'failed';
      return { ok: false, results, failedStep: index + 1, reason: 'unknown action' };
    }

    if (action.risk === 'destructive' && !plan.allowDestructive) {
      return blockResult(plan, bridge, index, results,
        `Step ${index + 1}: destructive action blocked by policy.`);
    }

    // Re-read the live console at the start of every state-changing step so a
    // changed tab, region, or disconnected browser cannot be acted on.
    let decisionState = bridge.state;
    if (action.risk !== 'read') {
      const guard = await ensureFreshState(plan, bridge);
      if (!guard.ok) return blockResult(plan, bridge, index, results, `Blocked: ${guard.reason}`);
      decisionState = guard.state;
      if (plan.cancelled) return cancelResult(plan, bridge, index, results);
    }

    // Ask before touching the wizard when this step needs a human choice.
    const decisions = pendingChoices(step, action, plan, decisionState);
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

    // A typed confirmation is checked after the answer is recorded and before
    // any browser command. A plain "yes" can never satisfy it.
    const badConfirmation = invalidConfirmation(step, action, plan);
    if (badConfirmation) {
      return blockResult(plan, bridge, index, results,
        `Blocked: exact confirmation required — ${badConfirmation.question} No AWS changes were attempted.`);
    }

    if (action.id.startsWith('aws.cli.') && cfg?.cloudShell?.enabled === false) {
      return blockResult(plan, bridge, index, results,
        'Blocked: AWS CLI actions require CloudShell, which is disabled in config.');
    }

    plan.pendingQuestion = null;
    bridge.log('info', `Step ${index + 1}/${steps.length}: ${action.label} [${action.service}]`);

    try {
      const params = mergedParams(step, plan);

      if (action.id.startsWith('aws.cli.')) {
        const shell = await runCloudShellStep(plan, action, params, bridge, cfg, true);
        if (!shell) return cancelResult(plan, bridge, index, results);
        step.output = shell.output;
        step.status = 'done';
        const entry = { step: index + 1, action: action.id, status: 'done', via: 'cloudshell' };
        if (shell.output) entry.output = shell.output.slice(-4000);
        results.push(entry);
        execution.stepIndex = index + 1;
        bridge.log('ok', shell.fallback.readOnly ? `Completed read-only query: ${action.label}` : `Verified via CloudShell: ${action.label}`);
        continue;
      }

      const commands = renderStepCommands(action, step, params);
      for (const command of commands) {
        if (plan.cancelled) return cancelResult(plan, bridge, index, results);
        const detail = describe(command);
        bridge.log('info', `  ${command.action}${detail ? ` — ${detail}` : ''}`);
        const commandParams = command.action === 'click' && action.risk === 'destructive'
          ? { ...(command.params || {}), strict: true }
          : (command.params || {});
        const data = await bridge.request(command.action, commandParams, command.timeoutMs || 15000);
        if (plan.cancelled) return cancelResult(plan, bridge, index, results);
        if (command.action === 'getState' && data) bridge.setState(data);
      }

      const state = await bridge.request('getState', {}, 10000);
      if (plan.cancelled) return cancelResult(plan, bridge, index, results);
      bridge.setState(state);
      step.status = 'done';
      results.push({ step: index + 1, action: action.id, status: 'done' });
      execution.stepIndex = index + 1;
      bridge.log('ok', `Verified: ${action.label}`);
    } catch (err) {
      if (plan.cancelled) return cancelResult(plan, bridge, index, results);

      if (action.risk !== 'read' && cfg?.cloudShell?.enabled !== false) {
        try {
          const fallback = await runCloudShellStep(plan, action, mergedParams(step, plan), bridge, cfg);
          if (fallback) {
            const state = await bridge.request('getState', {}, 10000);
            if (state) bridge.setState(state);
            step.status = 'done';
            results.push({ step: index + 1, action: action.id, status: 'done', via: 'cloudshell' });
            execution.stepIndex = index + 1;
            bridge.log('ok', `Verified via CloudShell: ${action.label}`);
            continue;
          }
        } catch (shellErr) {
          err = new Error(`${err.message} CloudShell fallback also failed: ${shellErr.message}`);
        }
      }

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
