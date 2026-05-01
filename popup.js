// ============================================================
// popup.js — SmartChat Session Tagger Popup Controller
// ============================================================

let port = null;
let state = {
  phase: 'idle',
  progress: { current: 0, total: 0, unique: 0 },
  log: [],
  resultsCount: 0
};

// ── Init ──────────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', () => {
  chrome.storage.session.get(['phase'], ({ phase }) => {
    if (phase) {
      state.phase = phase;
      renderPhase();
    }
  });

  connectToBackground();
  loadTabs();
  bindButtons();
});

// ── Background Connection ─────────────────────────────────────
function connectToBackground() {
  port = chrome.runtime.connect({ name: 'popup' });
  port.onMessage.addListener(handleBackgroundMessage);
  port.onDisconnect.addListener(() => {
    setTimeout(connectToBackground, 500);
  });
}

function handleBackgroundMessage(msg) {
  switch (msg.type) {
    case 'state_sync':
      state = { ...state, ...msg.payload };
      renderAll();
      break;
    case 'log':
      appendLogEntry(msg.payload);
      break;
    case 'phase':
      state.phase = msg.payload;
      renderPhase();
      break;
    case 'progress':
      state.progress = msg.payload;
      renderProgress();
      break;
    case 'done':
      state.resultsCount = msg.payload.count;
      state.phase = 'done';
      renderPhase();
      renderDownloadButton();
      break;
    case 'jira_done':
      const jiraBtn = document.getElementById('btn-jira');
      if(jiraBtn) {
        jiraBtn.disabled = false;
        jiraBtn.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 013 3L7 19l-4 1 1-4L16.5 3.5z"/></svg> Create Jira Tickets';
      }
      break;
  }
}

// ── Tab Loading ───────────────────────────────────────────────
async function loadTabs() {
  const tabs = await chrome.tabs.query({ currentWindow: true });
  const logsSelect = document.getElementById('logs-tab-select');
  const agentsSelect = document.getElementById('agents-tab-select');

  logsSelect.innerHTML = '<option value="">Select tab...</option>';
  agentsSelect.innerHTML = '<option value="">Select tab...</option>';

  let logsAutoSelected = false;
  let agentsAutoSelected = false;

  for (const tab of tabs) {
    if (!tab.url) continue;

    const isLogs = tab.url.includes('console.cloud.google.com/logs');
    const isAgents = tab.url.includes('conversational-agents.cloud.google.com');
    const label = truncate(tab.title || tab.url, 38);

    if (isLogs) {
      const opt = new Option(label, tab.id);
      logsSelect.appendChild(opt);
      if (!logsAutoSelected) { opt.selected = true; logsAutoSelected = true; markDot('logs-status', 'green'); }
    }
    if (isAgents) {
      const opt = new Option(label, tab.id);
      agentsSelect.appendChild(opt);
      if (!agentsAutoSelected) { opt.selected = true; agentsAutoSelected = true; markDot('agents-status', 'green'); }
    }
  }

  if (!logsAutoSelected) markDot('logs-status', 'grey');
  if (!agentsAutoSelected) markDot('agents-status', 'grey');
  updateStartButton();
}

// ── Button Bindings ───────────────────────────────────────────
function bindButtons() {
  document.getElementById('btn-refresh').addEventListener('click', loadTabs);

  document.getElementById('btn-debug').addEventListener('click', async () => {
    const logsTabId = parseInt(document.getElementById('logs-tab-select').value);
    if (!logsTabId) { appendLogEntry('❌ Select Log Explorer tab first!'); return; }
    appendLogEntry('🔬 Analyzing DOM...');
    showProgressSection();
    chrome.tabs.sendMessage(logsTabId, { action: 'debug_dom' });
  });

  document.getElementById('logs-tab-select').addEventListener('change', (e) => {
    markDot('logs-status', e.target.value ? 'green' : 'grey');
    updateStartButton();
  });

  document.getElementById('agents-tab-select').addEventListener('change', (e) => {
    markDot('agents-status', e.target.value ? 'green' : 'grey');
    updateStartButton();
  });

  document.getElementById('btn-start').addEventListener('click', startScan);

  document.getElementById('btn-download').addEventListener('click', () => {
    chrome.runtime.sendMessage({ action: 'download_csv' });
  });

  document.getElementById('btn-settings').addEventListener('click', () => {
    chrome.runtime.openOptionsPage();
  });

  document.getElementById('btn-jira').addEventListener('click', () => {
    document.getElementById('btn-jira').disabled = true;
    document.getElementById('btn-jira').innerHTML = 'Creating...';
    chrome.runtime.sendMessage({ action: 'create_jira_tickets' });
  });

  document.getElementById('btn-reset').addEventListener('click', () => {
    chrome.runtime.sendMessage({ action: 'reset' });
    state = { phase: 'idle', progress: { current: 0, total: 0, unique: 0 }, log: [], resultsCount: 0 };
    clearLog();
    renderAll();
    loadTabs();
  });
}

function startScan() {
  const logsTabId = parseInt(document.getElementById('logs-tab-select').value);
  const agentsTabId = parseInt(document.getElementById('agents-tab-select').value);

  if (!logsTabId || !agentsTabId) {
    appendLogEntry('❌ Please select both tabs!');
    return;
  }

  clearLog();
  showProgressSection();

  chrome.runtime.sendMessage({
    action: 'start',
    logsTabId,
    agentsTabId
  });
}

// ── Render Helpers ────────────────────────────────────────────
function renderAll() {
  renderPhase();
  renderProgress();
  renderDownloadButton();
  if (state.log && state.log.length > 0) {
    clearLog();
    state.log.forEach(appendLogEntry);
  }
}

function renderPhase() {
  const badge = document.getElementById('phase-badge');
  const startBtn = document.getElementById('btn-start');

  const phases = {
    idle:         { label: 'Ready',      cls: 'badge-idle' },
    building_map: { label: 'Mapping...', cls: 'badge-running' },
    scraping_logs:{ label: 'Scanning',   cls: 'badge-running' },
    processing:   { label: 'Processing', cls: 'badge-running' },
    done:         { label: '✓ Done',     cls: 'badge-done' },
    error:        { label: 'Error!',     cls: 'badge-error' }
  };

  const p = phases[state.phase] || phases.idle;
  badge.textContent = p.label;
  badge.className = 'badge ' + p.cls;

  const isRunning = ['building_map', 'scraping_logs', 'processing'].includes(state.phase);
  if (isRunning) {
    startBtn.disabled = true;
  } else {
    const logsVal = document.getElementById('logs-tab-select').value;
    const agentsVal = document.getElementById('agents-tab-select').value;
    startBtn.disabled = !logsVal || !agentsVal;
  }
  if (state.phase !== 'idle') showProgressSection();
}

function renderProgress() {
  const { current, total, unique } = state.progress;
  const pct = total > 0 ? Math.min(Math.round((current / total) * 100), 100) : 0;
  
  document.getElementById('progress-bar').style.width = pct + '%';
  document.getElementById('progress-percent').textContent = pct + '%';
  document.getElementById('progress-text').textContent = `Rows: ${current} / ${total}`;
  document.getElementById('unique-text').textContent = unique || 0;
}

function renderDownloadButton() {
  const dlBtn = document.getElementById('btn-download');
  const jiraBtn = document.getElementById('btn-jira');
  const startBtn = document.getElementById('btn-start');
  if (state.phase === 'done' && state.resultsCount > 0) {
    dlBtn.style.display = 'flex';
    jiraBtn.style.display = 'flex';
    jiraBtn.disabled = false;
    jiraBtn.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 013 3L7 19l-4 1 1-4L16.5 3.5z"/></svg> Create Jira Tickets';
    startBtn.style.display = 'none';
    document.getElementById('result-count').textContent = state.resultsCount;
  } else {
    dlBtn.style.display = 'none';
    jiraBtn.style.display = 'none';
    startBtn.style.display = 'flex';
  }
}

function showProgressSection() {
  document.getElementById('progress-section').style.display = 'flex';
}

function appendLogEntry(text) {
  const log = document.getElementById('activity-log');
  const placeholder = log.querySelector('.log-placeholder');
  if (placeholder) placeholder.remove();

  const div = document.createElement('div');
  div.className = 'log-entry' + classForLogText(text);
  div.textContent = text;
  log.appendChild(div);
  log.scrollTop = log.scrollHeight;
}

function classForLogText(text) {
  if (text.includes('✅') || text.includes('🎉') || text.includes('💾')) return ' success';
  if (text.includes('❌')) return ' error';
  if (text.includes('⚠️')) return ' warn';
  if (text.includes('🚀') || text.includes('📋') || text.includes('🔍')) return ' info';
  return '';
}

function clearLog() {
  const log = document.getElementById('activity-log');
  log.innerHTML = '<div class="log-placeholder">No activity yet...</div>';
}

function markDot(id, color) {
  const dot = document.getElementById(id);
  dot.className = `dot dot-${color}`;
}

function updateStartButton() {
  const isRunning = ['building_map', 'scraping_logs', 'processing'].includes(state.phase);
  if (isRunning) {
    document.getElementById('btn-start').disabled = true;
    return;
  }
  const logsVal = document.getElementById('logs-tab-select').value;
  const agentsVal = document.getElementById('agents-tab-select').value;
  document.getElementById('btn-start').disabled = !logsVal || !agentsVal;
}

function truncate(str, max) {
  return str.length > max ? str.slice(0, max) + '…' : str;
}
