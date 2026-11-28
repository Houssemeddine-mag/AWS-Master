// Diagnostic: run the extension's page reader in headless Chrome against a tiny DOM.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const source = fs.readFileSync(path.resolve('extension/background.js'), 'utf8');
const match = source.match(/function readStateInPage\(\)[\s\S]*?\n}\n/);
if (!match) throw new Error('readStateInPage not found');

const out = path.join(os.tmpdir(), 'opencode', 'readstate-probe.html');
const html = `<!doctype html><html><body><h1>Probe</h1><pre id="out">pending</pre><script>
${match[0]}
try { out.textContent = JSON.stringify(readStateInPage()); }
catch (err) { out.textContent = 'ERROR ' + err.message + '\\n' + err.stack; }
</script></body></html>`;
fs.writeFileSync(out, html);

const chrome = process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const dom = execFileSync(chrome, ['--headless=new', '--disable-gpu', '--dump-dom', `file:///${out.replace(/\\/g, '/')}`], { encoding: 'utf8', timeout: 30000 });
const result = dom.match(/<pre id="out">([\s\S]*?)<\/pre>/)?.[1] || '(no output)';
const clean = result.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
if (/^ERROR/.test(clean)) throw new Error(clean);
console.log('[probe-readstate] extension page reader executes in Chrome PASS');
