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
    ...(choice.resourceType ? { resourceType: choice.resourceType } : {}),
    required: choice.required !== false
  };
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

  return Array.from(combined.values()).map(choice => ({
    ...choice,
    ...(choice.kind === 'resource' ? { options: resourceOptions(choice, state) } : {})
  }));
}

export function pendingChoices(step, action, plan, state) {
  const answers = plan?.answers || {};
  const params = step?.params || {};
  const guided = plan?.guided !== false;
  return choicesForStep(step, action, state).filter(choice => {
    const supplied = params[choice.param] ?? answers[choice.param];
    if (supplied !== undefined && supplied !== null && String(supplied).trim() !== '') return false;
    if (!choice.required && !guided) return false;
    return true;
  });
}

export function mergedParams(step, plan) {
  return { ...(step?.params || {}), ...(plan?.answers || {}) };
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
    default: choice.default !== undefined ? choice.default : null
  };
}
