const statusEl = document.getElementById('status');
const outEl = document.getElementById('out');

function describe(res) {
  if (!res?.connected) return 'Backend not connected — start the server.';
  if (!res.tabId) return 'Connected — no AWS tab attached yet.';
  try { return `Connected • ${new URL(res.url).hostname}`; } catch { return `Connected • tab #${res.tabId}`; }
}

chrome.runtime.sendMessage({ action: 'status' }, res => {
  statusEl.textContent = describe(res);
});

document.getElementById('scan').onclick = () => {
  outEl.textContent = 'Scanning…';
  chrome.runtime.sendMessage({ action: 'scan' }, res => {
    outEl.textContent = JSON.stringify(res, null, 2);
    statusEl.textContent = describe({ ...res, connected: true });
  });
};

document.getElementById('attach').onclick = () => {
  chrome.runtime.sendMessage({ action: 'attach' }, res => {
    outEl.textContent = JSON.stringify(res, null, 2);
    statusEl.textContent = res?.ok ? describe({ ...res, connected: true }) : 'Open an AWS console tab first.';
  });
};

document.getElementById('state').onclick = () => {
  chrome.runtime.sendMessage({ action: 'getState' }, res => {
    outEl.textContent = JSON.stringify(res, null, 2);
  });
};

document.getElementById('terminal').onclick = () => {
  chrome.runtime.sendMessage({ action: 'openTerminal' });
};
