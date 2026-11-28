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

console.log('[terminal] pinned region element PASS');
console.log('[terminal] state refresh does not append AWS page/resource logs PASS');
console.log('[terminal] ALL PASS');
