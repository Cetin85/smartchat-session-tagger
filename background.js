// ============================================================
// background.js — SmartChat Session Tagger Service Worker
// Orchestrates: Log scraping → Agent map → CSV export
// ============================================================

const STATIC_BRAND_MAP = {
  "e8008902-e50e-4520-8c47-57b25986f783": "brand04",
  "0f0f6435-a869-4f85-bfa2-7c405524be16": "brand07",
  "c6f19681-af59-4e6e-93cb-06ca68234f4e": "brand32",
  "59c4490a-20aa-4ad0-a99c-7be8d2d37616": "brand41",
  "2e3353c8-7365-4cfa-b189-9b4ccee6e129": "brand89",
  "c707f960-40f3-45f6-8627-b2b08e9290c1": "brand14",
  "c173adab-8a16-4833-a15b-fd305bc6e2e9": "brand71"
};

const BRAND_ASSIGNEE_MAP = {
  "brand04": "712020:18529b57-dde2-4704-88b3-51df7e286a96",
  "brand07": "712020:019fe58a-87e4-4844-a996-009d53eb8ef4",
  "brand32": "712020:16b826a2-a513-4530-a8bd-4fa8dc5fbe90",
  "brand41": "712020:18529b57-dde2-4704-88b3-51df7e286a96",
  "brand89": "712020:10e18c95-c51c-4e3f-bb6c-decb32116957",
  "brand14": "712020:16b826a2-a513-4530-a8bd-4fa8dc5fbe90",
  "brand71": "712020:019fe58a-87e4-4844-a996-009d53eb8ef4"
};

const AppState = {
  phase: 'idle',       // idle | building_map | scraping_logs | done | error
  agentMap: {},        // { agent_id (uuid) -> brand_name }
  logEntries: [],      // [{ session_id, agent_id, timestamp }]
  results: [],         // [{ brand, session_id, date }]
  progress: { current: 0, total: 0, unique: 0 },
  log: [],             // activity log messages for popup
  logsTabId: null,
  agentsTabId: null
};

// ── Restore phase from session storage on SW restart ─────────
chrome.storage.session.get(['phase', 'logsTabId', 'agentsTabId'], (stored) => {
  if (stored.phase && stored.phase !== 'idle' && stored.phase !== 'done') {
    AppState.phase = 'error';
    AppState.logsTabId = stored.logsTabId || null;
    AppState.agentsTabId = stored.agentsTabId || null;
    chrome.storage.session.set({ phase: 'error' });
  }
});

// ── Popup connection ──────────────────────────────────────────
let popupPort = null;
chrome.runtime.onConnect.addListener(port => {
  if (port.name === 'popup') {
    popupPort = port;
    port.onDisconnect.addListener(() => { popupPort = null; });
    sendToPopup({ type: 'state_sync', payload: safeState() });
  }
});

function sendToPopup(msg) {
  if (popupPort) {
    try { popupPort.postMessage(msg); } catch (_) {}
  }
}

function addLog(msg) {
  const entry = `[${new Date().toLocaleTimeString()}] ${msg}`;
  AppState.log.push(entry);
  if (AppState.log.length > 200) AppState.log.shift();
  sendToPopup({ type: 'log', payload: entry });
}

function setPhase(phase) {
  AppState.phase = phase;
  chrome.storage.session.set({ phase });
  sendToPopup({ type: 'phase', payload: phase });
}

function setProgress(current, total) {
  AppState.progress = { current, total };
  sendToPopup({ type: 'progress', payload: { current, total } });
}

function safeState() {
  return {
    phase: AppState.phase,
    progress: AppState.progress,
    log: AppState.log,
    resultsCount: AppState.results.length
  };
}

// ── Message handlers ──────────────────────────────────────────
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  switch (msg.action) {
    case 'start':
      startProcess(msg.logsTabId, msg.agentsTabId);
      sendResponse({ ok: true });
      break;
    case 'agent_map_ready':
      handleAgentMap(msg.data);
      sendResponse({ ok: true });
      break;
    case 'logs_scraped':
      handleLogsScrapped(msg.data);
      sendResponse({ ok: true });
      break;
    case 'scrape_log_update':
      addLog(msg.message || '...');
      sendResponse({ ok: true });
      break;
    case 'scrape_progress':
      AppState.progress = { current: msg.processed, total: msg.total, unique: msg.unique };
      sendToPopup({ type: 'progress', payload: AppState.progress });
      sendResponse({ ok: true });
      break;
    case 'get_state':
      sendResponse({ state: safeState() });
      break;
    case 'download_csv':
      downloadCSV();
      sendResponse({ ok: true });
      break;
    case 'create_jira_tickets':
      createJiraTickets();
      sendResponse({ ok: true });
      break;
    case 'reset':
      resetState();
      sendResponse({ ok: true });
      break;
    default:
      sendResponse({ ok: false, error: 'Unknown action' });
  }
  return true;
});

// ── Main process ──────────────────────────────────────────────
async function startProcess(logsTabId, agentsTabId) {
  resetState();
  AppState.logsTabId = logsTabId;
  AppState.agentsTabId = agentsTabId;
  chrome.storage.session.set({ logsTabId, agentsTabId });

  addLog('🚀 Process started...');

  setPhase('building_map');
  addLog('📋 Building agent map...');

  try {
    await chrome.scripting.executeScript({
      target: { tabId: agentsTabId },
      files: ['content_agents.js']
    });
  } catch (e) {}

  chrome.tabs.sendMessage(agentsTabId, { action: 'build_agent_map' }, (response) => {
    if (chrome.runtime.lastError) {
      addLog('⚠️  Could not reach Agents tab — using static map only.');
      startLogScraping();
    }
    // Note: if no error, handleAgentMap() will call startLogScraping() when map is ready
  });

  // Safety timeout: if agent map never comes back, start log scraping anyway
  setTimeout(() => {
    if (AppState.phase === 'building_map') {
      addLog('⚠️  Agent map timed out — proceeding with static map only.');
      startLogScraping();
    }
  }, 10000);
}

function handleAgentMap(data) {
  AppState.agentMap = data || {};
  const count = Object.keys(AppState.agentMap).length;
  addLog(`✅ ${count} agents added to discovery map.`);
  startLogScraping();
}

async function startLogScraping() {
  setPhase('scraping_logs');
  addLog('🔍 Scanning Log Explorer...');

  try {
    await chrome.scripting.executeScript({
      target: { tabId: AppState.logsTabId },
      files: ['content_logs.js']
    });
  } catch (e) {}

  chrome.tabs.sendMessage(AppState.logsTabId, { action: 'scrape_logs' }, (response) => {
    if (chrome.runtime.lastError) {
      setPhase('error');
      addLog('❌ Log Explorer tab not reachable!');
    }
  });
}

function handleLogsScrapped(entries) {
  AppState.logEntries = entries || [];
  addLog(`📄 Collected ${AppState.logEntries.length} log entries.`);
  processAndBuildResults();
}

function processAndBuildResults() {
  setPhase('processing');
  addLog('🔗 Matching Session IDs with Brands...');

  const results = [];
  const unmatched = [];

  for (const entry of AppState.logEntries) {
    // Prioritize static map, fallback to discovered map
    const brand = STATIC_BRAND_MAP[entry.agent_id] || AppState.agentMap[entry.agent_id];
    
    if (brand) {
      results.push({
        brand,
        session_id: entry.session_id,
        date: formatDate(entry.timestamp),
        message: entry.message || ''
      });
    } else {
      unmatched.push(entry);
    }
  }

  addLog(`✅ ${results.length} sessions matched.`);

  if (unmatched.length > 0) {
    addLog(`⚠️  ${unmatched.length} sessions had no brand match. Tagging as Unknown.`);
      for (const entry of unmatched) {
      results.push({
        brand: `Unknown (${entry.agent_id ? entry.agent_id.slice(0,8) : 'N/A'})`,
        session_id: entry.session_id,
        date: formatDate(entry.timestamp),
        message: entry.message || ''
      });
    }
  }

  AppState.results = results;
  setPhase('done');
  setProgress(results.length, results.length);
  addLog(`🎉 Done! ${results.length} rows ready for CSV.`);
  sendToPopup({ type: 'done', payload: { count: results.length } });
}

function formatDate(ts) {
  if (!ts) return '';
  try {
    return new Date(ts).toLocaleString('en-US');
  } catch {
    return ts;
  }
}

function downloadCSV() {
  if (!AppState.results.length) {
    addLog('⚠️  No data to download.');
    return;
  }

  const header = 'Brand,Session ID,Date,Message\n';
  const rows = AppState.results.map(r =>
    `"${escapeCsv(r.brand)}","${escapeCsv(r.session_id)}","${escapeCsv(r.date)}","${escapeCsv(r.message)}"`
  ).join('\n');

  const csv = '\uFEFF' + header + rows;
  const dataUrl = 'data:text/csv;charset=utf-8,' + encodeURIComponent(csv);
  const filename = `smartchat_sessions_${new Date().toISOString().slice(0, 10)}.csv`;

  chrome.downloads.download({
    url: dataUrl,
    filename,
    saveAs: false
  }, (id) => {
    if (id) addLog(`💾 CSV downloaded: ${filename}`);
    else addLog('❌ Download failed!');
  });
}

function escapeCsv(str) {
  return String(str || '').replace(/"/g, '""');
}

function resetState() {
  // Cancel active scraping safely
  if (AppState.logsTabId) {
    try {
      chrome.tabs.sendMessage(AppState.logsTabId, { action: 'cancel_scrape' }, () => {
        if (chrome.runtime.lastError) { /* ignore */ }
      });
    } catch (e) {}
  }
  
  AppState.phase = 'idle';
  AppState.agentMap = {};
  AppState.logEntries = [];
  AppState.results = [];
  AppState.progress = { current: 0, total: 0, unique: 0 };
  AppState.log = [];
  chrome.storage.session.set({ phase: 'idle' });
  sendToPopup({ type: 'state_sync', payload: safeState() });
}

// ── Jira Integration ──────────────────────────────────────────
async function createJiraTickets() {
  if (!AppState.results.length) {
    addLog('⚠️  No data to create tickets.');
    sendToPopup({ type: 'jira_done' }); // Re-enable button
    return;
  }

  addLog('⏳ Loading Jira settings...');
  const { jiraConfig } = await chrome.storage.local.get(['jiraConfig']);
  if (!jiraConfig || !jiraConfig.url || !jiraConfig.email || !jiraConfig.token) {
    addLog('❌ Jira settings missing! Please open settings (⚙️) and save your configuration.');
    sendToPopup({ type: 'jira_done' });
    return;
  }

  // Group by brand
  const grouped = {};
  for (const r of AppState.results) {
    if (!grouped[r.brand]) grouped[r.brand] = [];
    grouped[r.brand].push(r);
  }

  const brands = Object.keys(grouped);
  addLog(`🚀 Opening tickets for ${brands.length} brands...`);

  const authHeader = 'Basic ' + btoa(jiraConfig.email + ':' + jiraConfig.token);
  let successCount = 0;
  let failCount = 0;

  for (const brand of brands) {
    const sessions = grouped[brand];
    
    // Construct description
    let description = 'The following sessions exceeded token limits:\n\n';
    sessions.forEach(s => {
      description += `• Date: ${s.date}\n  Session ID: ${s.session_id}\n  Message: ${s.message}\n\n`;
    });

    const payload = {
      fields: {
        project: { key: jiraConfig.project },
        summary: `${brand} | Token Limit Exceeded Issue`,
        description: description,
        issuetype: { name: jiraConfig.issueType },
        labels: [brand.replace(/\s+/g, '_')],
        customfield_10001: "82e4ac61-72d3-4b3c-86f0-f9e9ae7f51bd", // Assigned to AI Support Team
        parent: { key: "SC-119" } // Linked to Parent SC-119
      }
    };

    if (BRAND_ASSIGNEE_MAP[brand]) {
      payload.fields.assignee = { accountId: BRAND_ASSIGNEE_MAP[brand] };
    }

    try {
      let res = await fetch(`${jiraConfig.url}/rest/api/2/issue`, {
        method: 'POST',
        headers: {
          'Authorization': authHeader,
          'Content-Type': 'application/json',
          'Accept': 'application/json'
        },
        body: JSON.stringify(payload)
      });

      // Fallback: If assignment fails (Code 400), try creating WITHOUT assignee
      if (res.status === 400 && payload.fields.assignee) {
        addLog(`⚠️  Assignment failed for ${brand}, retrying without assignee...`);
        delete payload.fields.assignee;
        payload.fields.description = `(⚠️ Note: Automatic assignment failed)\n\n` + payload.fields.description;
        
        res = await fetch(`${jiraConfig.url}/rest/api/2/issue`, {
          method: 'POST',
          headers: {
            'Authorization': authHeader,
            'Content-Type': 'application/json',
            'Accept': 'application/json'
          },
          body: JSON.stringify(payload)
        });
      }

      if (res.ok) {
        const data = await res.json();
        addLog(`✅ Ticket created for ${brand}: ${data.key}`);
        successCount++;
      } else {
        const errText = await res.text();
        addLog(`❌ Failed to create ticket for ${brand}. Code: ${res.status}`);
        
        // Try to extract detailed error from Jira response
        try {
          const errObj = JSON.parse(errText);
          if (errObj.errors) {
            for (const [key, val] of Object.entries(errObj.errors)) {
              addLog(`   👉 ${key}: ${val}`);
            }
          }
          if (errObj.errorMessages && errObj.errorMessages.length > 0) {
            addLog(`   👉 ${errObj.errorMessages.join(', ')}`);
          }
        } catch (e) {
          addLog(`   👉 Detail: ${errText.slice(0, 100)}`);
        }
        
        console.error('Jira API Error:', errText);
        failCount++;
      }
    } catch (e) {
      addLog(`❌ Network error for ${brand}: ${e.message}`);
      failCount++;
    }
  }

  addLog(`🎉 Jira process finished. Success: ${successCount}, Failed: ${failCount}`);
  sendToPopup({ type: 'jira_done' });
}
