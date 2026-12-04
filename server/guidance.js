// Guided execution support. Every adapter can expose human decision points.
// Missing decisions pause the executor and are asked through the terminal; the
// answers are then merged back into the step parameters and execution resumes.

const pretty = param => String(param)
  .replace(/([A-Z])/g, ' $1')
  .replace(/Id$/, ' ID')
  .toLowerCase()
  .trim();

const RESOURCE_HINTS = {
  instanceId: 'ec2',
  volumeId: 'ec2',
  securityGroupId: 'ec2',
  dbIdentifier: 'rds',
  bucketName: 's3',
  tableName: 'dynamodb',
  functionName: 'lambda',
  roleName: 'iam',
  userName: 'iam',
  policyName: 'iam',
  queueName: 'sqs',
  topicName: 'sns',
  logGroupName: 'cloudwatch',
  alarmName: 'cloudwatch'
};

export function resourceOptions(choice, state) {
  const type = choice.resourceType || RESOURCE_HINTS[choice.param];
  if (!type) return [];
  const resources = Array.isArray(state?.resources) ? state.resources : [];
  return Array.from(new Set(
    resources
      .filter(item => !type || item.type === type)
      .map(item => String(item.id || '').trim())
      .filter(Boolean)
  )).slice(0, 12);
}

function generatedChoice(param, action) {
  const resourceType = RESOURCE_HINTS[param];
  return {
    param,
    question: `I need the ${pretty(param)} before I can ${String(action?.label || 'continue').toLowerCase()}.`,
    kind: resourceType ? 'resource' : 'text',
    resourceType: resourceType || null,
    required: true
  };
}

function normalizeChoice(choice, action) {
  const param = String(choice?.param || '').trim();
  if (!param) return null;
  return {
    param,
    question: String(choice.question || `What value should I use for ${pretty(param)}?`),
    kind: String(choice.kind || 'text'),
    ...(choice.options ? { options: choice.options.map(String) } : {}),
    ...(choice.default !== undefined ? { default: String(choice.default) } : {}),
    ...(choice.expected !== undefined ? { expected: String(choice.expected) } : {}),
    ...(choice.resourceType ? { resourceType: choice.resourceType } : {}),
    required: choice.required !== false
  };
}

function resourceValue(step, action, plan) {
  const params = { ...(step?.params || {}), ...(plan?.answers || {}) };
  for (const param of action?.requiredParams || []) {
    if (params[param] !== undefined && String(params[param]).trim()) return String(params[param]).trim();
  }
  return null;
}

function cliArgs(step, plan) {
  const raw = step?.params?.args ?? plan?.answers?.args;
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw;
  if (typeof raw === 'string') {
    try { const parsed = JSON.parse(raw); return parsed && typeof parsed === 'object' ? parsed : {}; } catch { return {}; }
  }
  return {};
}

export function safetyConfirmations(step, action, plan) {
  const out = [];
  const genericCli = String(action?.id || '').startsWith('aws.cli.');
  const cliService = String(step?.params?.service ?? plan?.answers?.service ?? '').toLowerCase();
  const cliOperation = String(step?.params?.operation ?? plan?.answers?.operation ?? '').toLowerCase();

  if (genericCli && cliService === 'iam' && /^create-(?:access-key|login-profile|service-specific-credential|virtual-mfa-device)$/.test(cliOperation)) {
    out.push({
      param: '__confirmAccessKey',
      question: 'This creates a long-lived AWS credential. Type CREATE ACCESS KEY to confirm.',
      kind: 'confirmText',
      expected: 'CREATE ACCESS KEY',
      required: true
    });
  }
  if (genericCli && cliService === 'iam' && /^(?:create-policy|put-role-policy|put-user-policy|attach-role-policy|attach-user-policy)$/.test(cliOperation)) {
    const args = cliArgs(step, plan);
    const text = JSON.stringify(args);
    if (!Object.keys(args).length || /"\*"|AdministratorAccess/i.test(text)) {
      out.push({
        param: '__confirmBroadPolicy',
        question: 'This IAM operation may grant broad permissions. Type I UNDERSTAND to accept it.',
        kind: 'confirmText',
        expected: 'I UNDERSTAND',
        required: true
      });
    }
  }

  if (action?.risk === 'destructive') {
    const target = resourceValue(step, action, plan);
    out.push({
      param: '__confirmDestructive',
      question: target
        ? `This permanently changes ${target}. Type the exact resource value to confirm.`
        : 'This is a destructive change. Type DELETE to confirm.',
      kind: 'confirmText',
      expected: target || 'DELETE',
      required: true
    });
  }
  if (action?.id === 'iam.accessKey.create') {
    out.push({
      param: '__confirmAccessKey',
      question: 'This creates a long-lived AWS credential. Type CREATE ACCESS KEY to confirm.',
      kind: 'confirmText',
      expected: 'CREATE ACCESS KEY',
      required: true
    });
  }
  if (action?.id === 'iam.policy.create') {
    const policy = String(step?.params?.policyJson ?? plan?.answers?.policyJson ?? '');
    // The adapter's fallback policy is broad, so omission also needs confirmation.
    if (!policy || /"(?:Resource|Action)"\s*:\s*"\*"/i.test(policy)) {
      out.push({
        param: '__confirmBroadPolicy',
        question: 'This policy contains a wildcard. Type I UNDERSTAND to accept the broad permissions.',
        kind: 'confirmText',
        expected: 'I UNDERSTAND',
        required: true
      });
    }
  }
  return out;
}

export function choicesForStep(step, action, state) {
  const combined = new Map();
  for (const choice of action?.choices || []) {
    const normalized = normalizeChoice(choice, action);
    if (normalized) combined.set(normalized.param, normalized);
  }
  for (const choice of step?.choices || []) {
    const normalized = normalizeChoice(choice, action);
    if (normalized) combined.set(normalized.param, normalized);
  }
  for (const param of action?.requiredParams || []) {
    if (!combined.has(param)) combined.set(param, generatedChoice(param, action));
  }
  for (const choice of safetyConfirmations(step, action, {})) {
    combined.set(choice.param, normalizeChoice(choice, action));
  }

  return Array.from(combined.values()).map(choice => ({
    ...choice,
    ...(choice.kind === 'resource' ? { options: resourceOptions(choice, state) } : {})
  }));
}

export function pendingChoices(step, action, plan, state) {
  const answers = plan?.answers || {};
  const params = step?.params || {};
  const guided = plan?.guided !== false;
  const combined = new Map(choicesForStep(step, action, state).map(choice => [choice.param, choice]));
  for (const choice of safetyConfirmations(step, action, plan)) {
    const normalized = normalizeChoice(choice, action);
    if (!answers[normalized.param]) combined.set(normalized.param, normalized);
  }

  return Array.from(combined.values()).filter(choice => {
    const supplied = params[choice.param] ?? answers[choice.param];
    if (supplied !== undefined && supplied !== null && String(supplied).trim() !== '') return false;
    if (!choice.required && !guided) return false;
    return true;
  });
}

export function mergedParams(step, plan) {
  const params = { ...(step?.params || {}), ...(plan?.answers || {}) };
  for (const key of Object.keys(params)) if (key.startsWith('__')) delete params[key];
  return params;
}

export function recordAnswers(plan, answers) {
  const clean = {};
  for (const [key, value] of Object.entries(answers || {})) {
    const text = String(value ?? '').trim();
    if (key && text) clean[key] = text.slice(0, 2000);
  }
  plan.answers = { ...(plan.answers || {}), ...clean };
  plan.pendingQuestion = null;
  if (plan.status === 'waiting_for_user') plan.status = 'approved';
  return plan.answers;
}

export function questionPayload(plan, choice, stepIndex, totalSteps, remaining) {
  return {
    id: `question-${Date.now()}-${choice.param}`,
    planId: plan.id,
    request: plan.request,
    stepIndex,
    totalSteps,
    remaining,
    param: choice.param,
    question: choice.question,
    kind: choice.kind,
    options: choice.options || [],
    ...(choice.default !== undefined ? { default: choice.default } : {}),
    ...(choice.expected !== undefined ? { expected: choice.expected } : {})
  };
}

// The terminal needs the exact confirmation text to validate what the human
// types. The model must never see it, or it could manufacture that answer.
export function pendingQuestionForModel(question) {
  if (!question) return null;
  const { expected, ...safe } = question;
  return safe;
}

// Safety confirmations are synthetic params. They may only be answered through
// the terminal's explicit confirmation box, never inferred by the model.
export function userAnswersOnly(answers) {
  const out = {};
  for (const [key, value] of Object.entries(answers || {})) {
    if (!String(key).startsWith('__')) out[key] = value;
  }
  return out;
}
