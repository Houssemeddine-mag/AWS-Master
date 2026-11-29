const logsEl = document.getElementById('logs');
const cardsEl = document.getElementById('cards');
const dot = document.getElementById('dot');
const taskEl = document.getElementById('task');
const sendBtn = document.getElementById('send');
const refreshBtn = document.getElementById('refresh');
const modelBtn = document.getElementById('model-btn');
const modelMenu = document.getElementById('model-menu');
const modelSearch = document.getElementById('model-search');
const modelList = document.getElementById('model-list');
const modelStatus = document.getElementById('model-status');
const providerSelect = document.getElementById('provider-select');
const keyRow = document.getElementById('key-row');
const apiKeyInput = document.getElementById('api-key');
const saveKeyBtn = document.getElementById('save-key');
const keyStatus = document.getElementById('key-status');
const regionEl = document.getElementById('region');
const accountPanelEl = document.getElementById('account-panel');
const analyzeBtn = document.getElementById('analyze-account');
const stopBtn = document.getElementById('stop-workflow');
let modelCatalog = [];
let visibleModels = [];
let highlightIndex = 0;
let modelProvider = 'opencode-zen';

let ws;
let activePlan = null;

function connect() {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  ws = new WebSocket(`${proto}//${location.host}/ws/terminal`);
  ws.onopen = () => {};
  ws.onclose = () => { dot.classList.remove('on'); setTimeout(connect, 1500); };
  ws.onmessage = ev => {
    let msg;
    try { msg = JSON.parse(ev.data); } catch { return; }
    handle(msg.type, msg.payload);
  };
}

function send(type, payload = {}) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify({ type, payload }));
}

function setWorkflowActive(active) {
  stopBtn.classList.toggle('hidden', !active);
}

function clearQuestionCards() {
  for (const el of cardsEl.querySelectorAll('[data-question="1"]')) el.remove();
}

function finishWorkflow() {
  setWorkflowActive(false);
  clearQuestionCards();
  activePlan = null;
}

function handle(type, payload) {
  switch (type) {
    case 'snapshot':
      dot.classList.toggle('on', !!payload.connected);
      logsEl.innerHTML = '';
      for (const entry of payload.logs || []) appendLog(entry.level, entry.message, entry.time);
      if (payload.state) renderState(payload.state);
      if (payload.accountOverview) renderAccount(payload.accountOverview);
      break;
    case 'log':
      appendLog(payload.level, payload.message, payload.time);
      break;
    case 'logsClear':
      logsEl.innerHTML = '';
      break;
    case 'stateUpdate':
      dot.classList.add('on');
      renderState(payload);
      break;
    case 'answer':
      appendLog('assistant', `AWS agent: ${payload.text}`);
      break;
    case 'plan':
      activePlan = payload;
      setWorkflowActive(Boolean(payload.autoExecute) && !payload.blocked);
      renderPlan(payload);
      break;
    case 'questions':
      renderQuestions(payload);
      break;
    case 'question':
      setWorkflowActive(true);
      renderQuestion(payload);
      break;
    case 'accountOverview':
      renderAccount(payload);
      break;
    case 'done':
      finishWorkflow();
      appendLog('ok', payload.message || 'Execution finished.');
      break;
    case 'error':
      finishWorkflow();
      appendLog('error', payload.message || 'Error');
      break;
    case 'cancelled':
      finishWorkflow();
      activePlan = null;
      appendLog('warn', payload.message || 'Workflow stopped.');
      break;
    default:
      break;
  }
}

function appendLog(level, message, time) {
  if (level === 'debug' || level === 'internal') return;
  const text = String(message || '');
  if (/^(model:|docs:|cost:|warn: model|planning failed|new request:|user answers:)/i.test(text)) return;
  const div = document.createElement('div');
  div.className = `line ${level || 'info'}`;
  const t = document.createElement('span');
  t.className = 'time';
  t.textContent = time ? time.slice(11, 19) : new Date().toTimeString().slice(0, 8);
  div.append(t, document.createTextNode(text));
  logsEl.appendChild(div);
  logsEl.parentElement.scrollTop = logsEl.parentElement.scrollHeight;
}

function renderState(state) {
  // The console region is pinned in the header. State refreshes must not spam
  // the log with resource lists; only user messages and AWS-visible events go there.
  if (state?.region) regionEl.textContent = `Region: ${state.region}`;
}

function accountSection(label, value, chips) {
  const section = document.createElement('div');
  section.className = 'account-section';
  const heading = document.createElement('div');
  heading.className = 'account-label';
  heading.textContent = label;
  const body = document.createElement('div');
  body.className = 'account-value';
  body.textContent = value || '—';
  section.append(heading, body);
  if (chips && chips.length) {
    for (const chip of chips.slice(0, 12)) {
      const item = document.createElement('span');
      item.className = 'account-chip';
      item.textContent = chip;
      section.appendChild(item);
    }
  }
  return section;
}

function renderAccount(overview) {
  if (!overview) return;
  accountPanelEl.innerHTML = '';
  const title = document.createElement('h2');
  title.textContent = 'AWS account overview';
  accountPanelEl.appendChild(title);
  accountPanelEl.appendChild(accountSection('Account', overview.account || 'Not visible on this page'));
  accountPanelEl.appendChild(accountSection('Current region (live console)', overview.region || 'Not visible yet'));
  accountPanelEl.appendChild(accountSection('Current service', overview.currentService));
  accountPanelEl.appendChild(accountSection('Current page', overview.page));
  accountPanelEl.appendChild(accountSection('Regions observed', overview.regionsSeen?.length ? '' : 'Only the live region is used', overview.regionsSeen));
  accountPanelEl.appendChild(accountSection('Services observed', overview.servicesSeen?.length ? '' : 'None yet', overview.servicesSeen));
  const resources = (overview.resourcesByType || []).map(item => `${item.type}: ${item.count}`).join('\n');
  accountPanelEl.appendChild(accountSection(`Resources on this page (${overview.totalResources || 0})`, resources || 'No resources detected on this page'));
  const statuses = (overview.statusSummary || []).map(item => `${item.status}: ${item.count}`).join(' · ');
  accountPanelEl.appendChild(accountSection('Status summary', statuses));
  const note = document.createElement('div');
  note.className = 'account-note';
  note.textContent = overview.note || '';
  accountPanelEl.appendChild(note);
  const stamp = document.createElement('div');
  stamp.className = 'account-note';
  stamp.textContent = overview.lastUpdated ? `Updated ${overview.lastUpdated.slice(11, 19)}` : '';
  accountPanelEl.appendChild(stamp);
}

function renderQuestion(question) {
  if (!question?.param) return;
  appendLog('assistant', `AWS agent: ${question.question}`);
  const extra = question.remaining > 1
    ? `\n\n${question.remaining - 1} more decision(s) will follow in this step.`
    : '';
  const requirement = question.kind === 'confirmText' && question.expected
    ? `\n\nType this exactly to continue: ${question.expected}`
    : '';
  const el = card(`Step ${question.stepIndex}/${question.totalSteps} — your decision`, question.question + extra + requirement);
  el.dataset.question = '1';
  const row = document.createElement('div');
  row.className = 'row';
  const error = document.createElement('span');
  error.className = 'error';
  const submit = value => {
    const text = String(value || '').trim();
    if (!text) return;
    if (question.kind === 'confirmText' && question.expected && text !== question.expected) {
      error.textContent = `Type exactly: ${question.expected}`;
      return;
    }
    send('answer', { planId: question.planId, answers: { [question.param]: text } });
    el.remove();
  };

  if (question.kind === 'confirmText') {
    const input = document.createElement('input');
    input.type = 'text';
    input.placeholder = `Type exactly: ${question.expected || 'confirmation'}`;
    input.autocomplete = 'off';
    input.spellcheck = false;
    const button = document.createElement('button');
    button.className = 'primary';
    button.textContent = 'Confirm';
    button.onclick = () => submit(input.value);
    input.onkeydown = e => { if (e.key === 'Enter') button.click(); };
    row.append(input, button, error);
  } else if (question.kind === 'text' || !question.options || !question.options.length) {
    const input = document.createElement('input');
    input.type = 'text';
    input.placeholder = 'Your answer…';
    const button = document.createElement('button');
    button.className = 'primary';
    button.textContent = 'Continue';
    button.onclick = () => submit(input.value);
    input.onkeydown = e => { if (e.key === 'Enter') button.click(); };
    row.append(input, button, error);
  } else {
    for (const option of question.options) {
      const button = document.createElement('button');
      button.textContent = option;
      button.onclick = () => submit(option);
      row.appendChild(button);
    }
    row.appendChild(error);
  }
  if (question.default && question.kind !== 'confirmText') {
    const button = document.createElement('button');
    button.className = 'primary';
    button.textContent = `Use recommended: ${question.default}`;
    button.onclick = () => submit(question.default);
    row.appendChild(button);
  }
  const cancel = document.createElement('button');
  cancel.className = 'danger';
  cancel.textContent = 'Stop workflow';
  cancel.onclick = () => {
    send('cancel', { planId: question.planId });
    el.remove();
    finishWorkflow();
  };
  row.appendChild(cancel);
  el.appendChild(row);
}

function card(title, text) {
  const el = document.createElement('div');
  el.className = 'card';
  const h = document.createElement('h2');
  h.textContent = title;
  const pre = document.createElement('pre');
  pre.textContent = text;
  el.append(h, pre);
  cardsEl.appendChild(el);
  return el;
}

function renderPlan(plan) {
  const hasDestructive = plan.steps.some(s => s.risk === 'destructive');
  const needsApproval = plan.steps.some(s => s.approvalRequired || s.risk === 'destructive');
  const text = [
    `Goal: ${plan.request}`,
    `Plan: ${plan.summary}`,
    `Why: ${plan.why}`,
    `Cost: $${plan.cost.min}–$${plan.cost.max}/month`,
    ...(Number.isFinite(Number(plan.spendLimitUsd))
      ? [`Hard cap: $${Number(plan.spendLimitUsd).toFixed(2)}/month`]
      : []),
    ...(plan.blockReason ? [`Blocked: ${plan.blockReason}`] : []),
    ...(hasDestructive ? ['⚠ This plan includes destructive steps.'] : []),
    ...(plan.costVerified?.lines?.length
      ? [`Verified: ${plan.costVerified.lines.map(l => `${l.service} ${l.item} $${l.monthly}/mo`).join(' · ')}`]
      : []),
    'Steps:',
    ...plan.steps.map((s, i) => `  ${i + 1}. ${s.label}${s.risk && s.risk !== 'read' ? ` [${s.risk}]` : ''}`)
  ].join('\n');
  const title = plan.status === 'blocked'
    ? 'Plan — blocked by hard policy'
    : plan.autoExecute
      ? 'Executing now'
      : needsApproval
        ? 'Plan — approval required'
        : 'Plan — awaiting approval';
  const el = card(title, text);
  const row = document.createElement('div');
  row.className = 'row';
  if (plan.status === 'blocked') return el;
  if (plan.autoExecute) {
    appendLog('ok', 'AWS agent: I’m carrying out this change now.');
    return el;
  }
  const approve = document.createElement('button');
  approve.className = 'primary';
  approve.textContent = 'Approve & execute';
  approve.onclick = () => {
    send('approve', { id: plan.id, approved: true });
    setWorkflowActive(true);
    el.remove();
    activePlan = null;
  };
  const decline = document.createElement('button');
  decline.className = 'danger';
  decline.textContent = 'Not yet — ask me';
  decline.onclick = () => { send('approve', { id: plan.id, approved: false }); el.remove(); };
  row.append(approve, decline);
  el.appendChild(row);
}

function renderQuestions(plan) {
  if (!plan?.questions?.length) return;
  const el = card(`Clarifying questions — ${plan.id}`, plan.questions.map((q, i) => `${i + 1}. ${q}`).join('\n'));
  const row = document.createElement('div');
  row.className = 'row';
  const input = document.createElement('input');
  input.type = 'text';
  input.placeholder = 'Answer all questions in one sentence…';
  const submit = document.createElement('button');
  submit.className = 'primary';
  submit.textContent = 'Send answers';
  submit.onclick = () => {
    if (!input.value.trim()) return;
    send('approve', { id: plan.id, approved: true, answers: input.value.trim() });
    el.remove();
  };
  input.onkeydown = e => { if (e.key === 'Enter') submit.click(); };
  row.append(input, submit);
  el.appendChild(row);
}

async function loadModels() {
  try {
    const res = await fetch('/api/models');
    const data = await res.json();
    modelCatalog = data.models || [];
    modelProvider = data.provider || (String(data.selected || '').startsWith('openrouter/') ? 'openrouter' : 'opencode-zen');
    providerSelect.value = modelProvider;
    keyRow.classList.toggle('hidden', modelProvider !== 'openrouter');
    apiKeyInput.value = '';
    keyStatus.textContent = data.keyConfigured ? 'Key saved (hidden)' : 'No key saved';
    keyStatus.classList.toggle('on', Boolean(data.keyConfigured));
    modelBtn.dataset.selected = data.selected;
    modelBtn.dataset.gateway = data.gateway || '';
    modelBtn.dataset.provider = modelProvider;
    modelBtn.textContent = `Model: ${shortModel(data.selected)}`;
    modelBtn.title = `Change model — ${data.catalog}`;
    modelStatus.textContent = `${providerLabel(modelProvider)} · ${data.catalog} · ${modelCatalog.length} models`
      + (data.catalogError ? ` · catalog error: ${data.catalogError}` : '');
    highlightIndex = 0;
    renderModelList();
  } catch (err) {
    appendLog('error', `Model catalog unavailable: ${err.message}`);
  }
}

function providerLabel(provider) {
  return provider === 'openrouter' ? 'openrouter' : 'opencode';
}

function gatewayLabel(gateway) {
  if (gateway === 'openrouter') return 'OpenRouter API';
  if (gateway === 'zen-direct') return 'Zen direct API';
  if (gateway === 'opencode-client') return 'official OpenCode client (no Go)';
  if (gateway === 'openai-compatible') return 'OpenAI-compatible';
  return gateway || 'Zen';
}

function shortModel(id) {
  return String(id || '').replace(/^(opencode|zen|openrouter)\//, '');
}

function renderModelList() {
  const query = modelSearch.value.trim().toLowerCase();
  modelList.innerHTML = '';
  visibleModels = modelCatalog.filter(m =>
    !query || m.name.toLowerCase().includes(query) || m.id.toLowerCase().includes(query)
  );
  highlightIndex = Math.max(0, Math.min(highlightIndex, visibleModels.length - 1));

  if (!visibleModels.length) {
    const empty = document.createElement('div');
    empty.className = 'model-meta';
    empty.textContent = 'No matching models.';
    modelList.appendChild(empty);
    return;
  }

  const groups = new Map();
  visibleModels.forEach((model, index) => {
    const section = model.section || 'opencode';
    if (!groups.has(section)) groups.set(section, []);
    groups.get(section).push([model, index]);
  });

  for (const [section, items] of groups) {
    const header = document.createElement('div');
    header.className = 'model-section';
    header.textContent = section;
    modelList.appendChild(header);

    for (const [model, index] of items) {
      const selected = model.id === modelBtn.dataset.selected;
      const row = document.createElement('div');
      row.className = `model-item${selected ? ' selected' : ''}${index === highlightIndex ? ' active' : ''}`;
      row.dataset.index = String(index);
      row.onmouseenter = () => { highlightIndex = index; updateHighlight(); };
      row.onclick = () => selectModel(model);

      const main = document.createElement('div');
      main.className = 'model-main';
      const name = document.createElement('div');
      name.className = 'model-name';
      name.textContent = model.name;
      const meta = document.createElement('div');
      meta.className = 'model-meta';
      meta.textContent = `${model.id}${model.context ? ` · ${Math.round(model.context / 1000)}k ctx` : ''}`;
      main.append(name, meta);

      const badge = document.createElement('span');
      badge.className = `badge${selected ? ' current' : model.free ? ' free' : ''}`;
      badge.textContent = selected ? 'CURRENT' : model.free ? 'FREE' : 'PAID';
      row.append(main, badge);
      modelList.appendChild(row);
    }
  }
}

function updateHighlight() {
  for (const row of modelList.querySelectorAll('.model-item')) {
    row.classList.toggle('active', Number(row.dataset.index) === highlightIndex);
  }
  const active = modelList.querySelector('.model-item.active');
  active?.scrollIntoView({ block: 'nearest' });
}

function moveHighlight(delta) {
  if (!visibleModels.length) return;
  highlightIndex = (highlightIndex + delta + visibleModels.length) % visibleModels.length;
  updateHighlight();
}

async function selectModel(model) {
  modelBtn.textContent = `Model: ${shortModel(model.id)}…`;
  modelMenu.classList.add('hidden');
  try {
    const res = await fetch('/api/model/select', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: model.id, provider: model.provider || modelProvider })
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Selection failed');
    modelBtn.dataset.selected = data.selected;
    modelBtn.dataset.gateway = data.gateway || '';
    modelBtn.dataset.provider = data.provider || modelProvider;
    modelBtn.textContent = `Model: ${shortModel(data.selected)}`;
    modelBtn.title = `Change model — ${data.catalog === 'openrouter' ? 'OpenRouter' : 'OpenCode Zen'}`;
  } catch (err) {
    appendLog('error', `Could not select model: ${err.message}`);
    loadModels();
  }
}

async function saveProviderConfig({ apiKey } = {}) {
  const provider = providerSelect.value;
  saveKeyBtn.disabled = true;
  try {
    const body = { provider };
    if (apiKey !== undefined) body.apiKey = apiKey;
    const res = await fetch('/api/model/config', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body)
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Provider configuration failed');
    modelProvider = data.provider;
    apiKeyInput.value = '';
    keyStatus.textContent = data.keyConfigured ? 'Key saved (hidden)' : 'No key saved';
    keyStatus.classList.toggle('on', Boolean(data.keyConfigured));
    appendLog('ok', `AWS agent: provider is ${data.provider === 'openrouter' ? 'OpenRouter' : 'OpenCode Zen'}.`);
    await loadModels();
  } catch (err) {
    appendLog('error', `Could not configure provider: ${err.message}`);
  } finally {
    saveKeyBtn.disabled = false;
  }
}

providerSelect.onchange = () => {
  keyRow.classList.toggle('hidden', providerSelect.value !== 'openrouter');
  saveProviderConfig();
};
saveKeyBtn.onclick = () => saveProviderConfig({ apiKey: apiKeyInput.value.trim() });
apiKeyInput.onkeydown = ev => { if (ev.key === 'Enter') { ev.preventDefault(); saveKeyBtn.click(); } };

function submitTask() {
  const prompt = taskEl.value.trim();
  if (!prompt) return;
  taskEl.value = '';
  appendLog('you', `You: ${prompt}`);
  send('task', { prompt });
}

sendBtn.onclick = submitTask;
taskEl.onkeydown = e => { if (e.key === 'Enter') submitTask(); };
refreshBtn.onclick = () => send('refreshState', {});
analyzeBtn.onclick = () => send('analyzeAccount', {});
stopBtn.onclick = () => {
  send('cancel', activePlan ? { id: activePlan.id } : {});
  finishWorkflow();
};
modelBtn.onclick = () => {
  modelMenu.classList.toggle('hidden');
  if (!modelMenu.classList.contains('hidden')) {
    highlightIndex = Math.max(0, visibleModels.findIndex(m => m.id === modelBtn.dataset.selected));
    renderModelList();
    modelSearch.focus();
  }
};
modelSearch.oninput = () => { highlightIndex = 0; renderModelList(); };
modelSearch.onkeydown = ev => {
  if (ev.key === 'ArrowDown') { ev.preventDefault(); moveHighlight(1); }
  else if (ev.key === 'ArrowUp') { ev.preventDefault(); moveHighlight(-1); }
  else if (ev.key === 'Enter') { ev.preventDefault(); if (visibleModels[highlightIndex]) selectModel(visibleModels[highlightIndex]); }
  else if (ev.key === 'Escape') { ev.preventDefault(); modelMenu.classList.add('hidden'); }
};
document.addEventListener('keydown', ev => {
  if (ev.key === 'Escape' && !modelMenu.classList.contains('hidden')) modelMenu.classList.add('hidden');
});
document.addEventListener('click', ev => {
  if (!modelMenu.contains(ev.target) && ev.target !== modelBtn) modelMenu.classList.add('hidden');
});
connect();
loadModels();
