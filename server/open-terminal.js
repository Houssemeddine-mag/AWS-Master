import { spawn } from 'node:child_process';
import { loadConfig } from './config.js';

const cfg = loadConfig();
const url = `http://${cfg.host}:${cfg.port}/terminal`;

if (process.platform === 'win32') {
  spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' }).unref();
} else if (process.platform === 'darwin') {
  spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
} else {
  spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
}

console.log(`Opening log terminal: ${url}`);
