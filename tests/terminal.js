// Guards the terminal against the noisy repeated AWS state log. The console
// region is pinned in the header; state refreshes must not append resource lists.

import fs from 'node:fs';
import path from 'node:path';

const html = fs.readFileSync(path.resolve('server/terminal.html'), 'utf8');
const js = fs.readFileSync(path.resolve('server/terminal.js'), 'utf8');

if (!html.includes('id="region"')) throw new Error('Terminal header has no pinned region element');
if (!js.includes("document.getElementById('region')")) throw new Error('Terminal script does not bind the region element');
if (!/regionEl\.textContent\s*=/.test(js)) throw new Error('Terminal does not update the pinned region from state');
if (/AWS page:|resource\(s\) visible/.test(js)) throw new Error('Terminal still logs repeated AWS state lines');
if (/for \(const r of resources/.test(js)) throw new Error('Terminal still logs every visible resource');

// Provider switching and the OpenRouter key field must be visible in the UI.
if (!html.includes('id="provider-select"')) throw new Error('Terminal has no provider selector');
if (!html.includes('value="openrouter"')) throw new Error('Provider selector has no OpenRouter option');
if (!html.includes('id="api-key"')) throw new Error('Terminal has no OpenRouter API key field');
if (!js.includes("'/api/model/config'")) throw new Error('Terminal cannot save provider/key configuration');
if (/apiKey\s*=/.test(js) && /appendLog\([^)]*apiKey/.test(js)) {
  throw new Error('Terminal could echo the API key into the log');
}

// Guided decisions and the right-side account overview must be first-class UI.
if (!html.includes('id="account-panel"') || !html.includes('id="analyze-account"')) {
  throw new Error('Terminal has no account overview component');
}
if (!js.includes("case 'accountOverview'") || !js.includes('function renderAccount')) {
  throw new Error('Terminal cannot render account overview updates');
}
if (!js.includes("case 'question'") || !js.includes('function renderQuestion')) {
  throw new Error('Terminal cannot render guided step questions');
}
if (!js.includes("send('answer'")) throw new Error('Guided question has no answer path');

// Trust controls must be visible and cancellable from the terminal itself.
if (!html.includes('id="stop-workflow"') || !js.includes("send('cancel'")) {
  throw new Error('Terminal has no global workflow stop control');
}
if (!js.includes("case 'cancelled'") || !js.includes('function finishWorkflow')) {
  throw new Error('Terminal does not clear workflow state when execution stops');
}
if (!js.includes("question.kind === 'confirmText'") || !js.includes('text !== question.expected')) {
  throw new Error('Terminal does not enforce exact typed confirmations');
}
if (!js.includes("cancel.textContent = 'Stop workflow'")) {
  throw new Error('Guided question cards have no cancel action');
}

console.log('[terminal] pinned region element PASS');
console.log('[terminal] state refresh does not append AWS page/resource logs PASS');
console.log('[terminal] provider selector + OpenRouter key field PASS');
console.log('[terminal] guided question cards + account overview component PASS');
console.log('[terminal] global stop, exact confirmations, and cancellation UI PASS');
console.log('[terminal] ALL PASS');
