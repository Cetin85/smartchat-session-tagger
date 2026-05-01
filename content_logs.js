// ============================================================
// content_logs.js — SmartChat Session Tagger v4
// Robust row-by-row scraping with MutationObserver-based waiting
// ============================================================

(function () {
  'use strict';

  if (window.__smartchatLogsInjected) return;
  window.__smartchatLogsInjected = true;

  let isCancelled = false;

  // ── Message Listener ────────────────────────────────────────
  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg.action === 'cancel_scrape') {
      isCancelled = true;
      sendResponse({ ok: true });
      return;
    }

    if (msg.action === 'scrape_logs') {
      isCancelled = false;
      scrapeLogs()
        .then(entries => {
          chrome.runtime.sendMessage({ action: 'logs_scraped', data: entries });
          sendResponse({ ok: true, count: entries.length });
        })
        .catch(err => {
          console.error('[SmartChat]', err);
          chrome.runtime.sendMessage({ action: 'logs_scraped', data: [] });
          sendResponse({ ok: false });
        });
      return true; // keep channel open for async response
    }

    if (msg.action === 'debug_dom') {
      sendResponse({ ok: true });
      // Run debug after responding to avoid blocking
      setTimeout(() => {
        const report = debugDom();
        chrome.runtime.sendMessage({ action: 'scrape_log_update', message: report });
      }, 100);
      return false;
    }
  });

  // ── Get Total Results from UI ───────────────────────────────
  function getTotalResultsFromUI() {
    let allTexts = [];
    let count = 0;
    
    function collectTextNodes(root) {
      if (count > 50000) return;
      
      // 1. Normal DOM text nodes
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      let node;
      while ((node = walker.nextNode()) && count < 50000) {
        count++;
        const t = node.nodeValue.trim();
        if (t) allTexts.push(t);
      }
      
      // 2. Pierce Shadow DOMs
      const els = root.querySelectorAll ? root.querySelectorAll('*') : [];
      for (let i = 0; i < els.length; i++) {
        if (els[i].shadowRoot) {
          collectTextNodes(els[i].shadowRoot);
        }
      }
    }
    
    try {
      collectTextNodes(document);
      const fullText = allTexts.join(' ');
      
      // CRITICAL FIX: Allow \s inside the number! If React splits "1", ",", "164" into separate 
      // text nodes, join(' ') creates "1 , 164". We MUST allow spaces inside the digit capture group!
      const regex = /([0-9][\d,.\s]*)\s*(results?|sonuç|resultados?|résultats?|ergebnisse?)\b/gi;
      const matches = Array.from(fullText.matchAll(regex));
      
      let max = 0;
      for (const m of matches) {
        const numStr = m[1].replace(/[^\d]/g, '');
        if (numStr) {
           const num = parseInt(numStr, 10);
           if (num > max) max = num;
        }
      }
      
      if (max > 0) return max;

      // DEBUG: If it fails, print exactly what the text looks like around the word "result"
      const resIndex = fullText.toLowerCase().indexOf('result');
      if (resIndex !== -1) {
         const snippet = fullText.substring(Math.max(0, resIndex - 40), resIndex + 40);
         report(`⚠️ Debug: Regex failed. Text snippet: "...${snippet}..."`);
      } else {
         const sncIndex = fullText.toLowerCase().indexOf('sonuç');
         if (sncIndex !== -1) {
             const snippet = fullText.substring(Math.max(0, sncIndex - 40), sncIndex + 40);
             report(`⚠️ Debug: Regex failed. Text snippet: "...${snippet}..."`);
         } else {
             report(`⚠️ Debug: The word "results" is totally missing from DOM!`);
         }
      }
    } catch(e) {
      report(`⚠️ Debug Error: ${e.message}`);
    }
    
    return 0;
  }

  async function scrollToTop() {
    const containers = [
      document.querySelector('logs-results-list .list-container'),
      document.querySelector('logs-list-view'),
      document.querySelector('.cdk-virtual-scroll-viewport'),
      document.querySelector('.query-results-container'),
      document.querySelector('.mat-drawer-content')
    ];
    let moved = false;
    for (const c of containers) {
      if (c && c.scrollTop > 0) {
        c.scrollTop = 0;
        moved = true;
      }
    }
    if (!moved && window.scrollY > 0) {
      window.scrollTo(0, 0);
      moved = true;
    }
    if (moved) {
        report('⬆️ Scrolled to top to start from the first message...');
        await waitMs(1500); 
    }
  }

  // ── Main Scrape ─────────────────────────────────────────────
  async function scrapeLogs() {
    const allEntries = new Map();
    const processedSignatures = new Set();
    let processedCount = 0;

    report('🔍 Starting log scan...');
    await scrollToTop();
    
    let uiTotal = 0;
    for (let i = 0; i < 10; i++) {
       uiTotal = getTotalResultsFromUI();
       if (uiTotal > 0) break;
       await waitMs(400);
    }
    await waitMs(100);

    let noNewRounds = 0;
    const MAX_IDLE = 5;

    while (noNewRounds < MAX_IDLE) {
      if (isCancelled) {
          report('🛑 Scan cancelled by user.');
          break;
      }
      
      const rows = findUnprocessedRows(processedSignatures);

      if (rows.length === 0) {
        noNewRounds++;
        report(`⏳ No rows found (${noNewRounds}/${MAX_IDLE}) — scrolling for more...`);
        const moved = await scrollDownForMore();
        await waitMs(1500);
        if (!moved && noNewRounds >= 3) break;
        continue;
      }

      noNewRounds = 0;
      
      report(`📄 Processing ${rows.length} rows (found so far: ${allEntries.size})...`);

      for (let i = 0; i < rows.length; i++) {
        if (isCancelled) break;
        const row = rows[i];
        const sig = (row.textContent || '').trim().substring(0, 150);
        processedSignatures.add(sig);
        row.dataset.smartchatProcessed = '1';

        const ts = extractTimestampFromRow(row);

        try {
          const entry = await extractEntryFromRow(row);
          if (entry && entry.session_id && !allEntries.has(entry.session_id)) {
            if (!entry.timestamp) entry.timestamp = ts;
            allEntries.set(entry.session_id, entry);
            report(`✓ ${entry.session_id} | agent: ${(entry.agent_id || '').slice(0, 8)}...`);
          }
        } catch (e) {
          console.warn('[SmartChat] Row extract failed:', e.message);
        }

        processedCount++;
        
        if (uiTotal === 0 && processedCount % 20 === 0) {
            uiTotal = getTotalResultsFromUI();
        }
        
        // Use uiTotal directly if found. Only use the DOM rows guess if uiTotal is 0.
        const currentTotal = uiTotal > 0 
          ? Math.max(uiTotal, processedCount) 
          : (processedCount + (rows.length - 1 - i));
          
        reportLiveProgress(processedCount, currentTotal, allEntries.size);

        // Small gap between rows so browser stays responsive
        await waitMs(50);
      }

      await scrollDownForMore();
      await waitMs(1000);
    }

    report(`✅ Done. Processed ${processedCount} rows, found ${allEntries.size} unique session IDs.`);
    reportLiveProgress(processedCount, Math.max(uiTotal, processedCount), allEntries.size);
    return Array.from(allEntries.values());
  }
  // ── Progress Reporter ───────────────────────────────────────
  function report(msg) {
    try { chrome.runtime.sendMessage({ action: 'scrape_log_update', message: msg }); } catch (_) {}
  }

  function reportLiveProgress(processed, total, unique) {
    try { 
      chrome.runtime.sendMessage({ 
        action: 'scrape_progress', 
        processed, 
        total, 
        unique 
      }); 
    } catch (_) {}
  }



  // ── Extract one row ─────────────────────────────────────────
  async function extractEntryFromRow(row) {
    // 0. Scroll into view (CRITICAL: forces virtual scroll to render content)
    try { row.scrollIntoView({ behavior: 'instant', block: 'center' }); } catch(e) {}
    await waitMs(150);

    // 1. Try to find the specific expand button inside the row (the (+) icon)
    let expandBtn = Array.from(row.querySelectorAll('button, [role="button"], mat-icon, .google-icon, [class*="expand"]')).find(el => {
      const txt = (el.textContent || '').trim();
      const label = (el.getAttribute('aria-label') || '').toLowerCase();
      return txt === '+' || txt === 'v' || txt === '>' || label.includes('expand');
    });

    // Fallback if no specific button found
    if (!expandBtn) expandBtn = row.querySelector('button') || row;

    // Click to open
    expandBtn.click();
    await waitMs(450); // wait for panel to open

    // 2. Read the panel strictly from THIS row and its immediate sibling
    let text = row.innerText || '';
    let next = row.nextElementSibling;
    if (next && typeof next.className === 'string') {
        const cls = next.className.toLowerCase();
        if (cls.includes('detail') || cls.includes('expanded') || cls.includes('payload') || (next.innerText || '').includes('jsonPayload')) {
            text += '\n' + next.innerText;
        }
    }

    // 3. If session_id is NOT visible, click Expand Nested Fields scoped to this row
    if (!text.includes('session_id')) {
      const expanded = await tryExpandNestedFields(row, next, 600); 
      if (expanded) {
        await waitMs(350); 
        text = row.innerText || '';
        if (next) text += '\n' + (next.innerText || '');
      }
    }

    // 4. Parse
    const entry = parseLogText(text);

    // 5. Close the panel (click the same toggle or look for collapse)
    let collapseBtn = Array.from(row.querySelectorAll('button, [role="button"], mat-icon, .google-icon')).find(el => {
      const txt = (el.textContent || '').trim();
      const label = (el.getAttribute('aria-label') || '').toLowerCase();
      return txt === '-' || txt === '^' || label.includes('collapse') || label.includes('expand');
    });
    
    if (collapseBtn) collapseBtn.click();
    else pressEscape();
    
    await waitMs(100);

    return entry;
  }

  // ── Try clicking Expand Nested Fields ───────────────────────
  async function tryExpandNestedFields(row, next, timeoutMs) {
    const deadline = Date.now() + timeoutMs;

    while (Date.now() < deadline) {
      const candidates = [];
      if (row) candidates.push(...Array.from(row.querySelectorAll('button, [role="button"], a[role], span[tabindex]')));
      if (next) candidates.push(...Array.from(next.querySelectorAll('button, [role="button"], a[role], span[tabindex]')));

      for (const el of candidates) {
        const label = (
          el.getAttribute('aria-label') ||
          el.getAttribute('title') ||
          el.textContent?.trim() ||
          ''
        ).toLowerCase();

        if (label.includes('collapse')) continue;
        if (
          (label.includes('expand') && label.includes('nested')) ||
          (label.includes('expand') && label.includes('field')) ||
          label === 'expand all'
        ) {
          el.click();
          return true;
        }
      }
      await waitMs(150);
    }
    return false;
  }

  // ── Find unprocessed rows ────────────────────────────────────
  function findUnprocessedRows(processedSignatures) {
    const NP = ':not([data-smartchat-processed])';
    const SELECTORS = [
      `[class*="log-row"]${NP}`,
      `[class*="log-entry"]${NP}`,
      `tr[class*="entry"]${NP}`,
      `[role="row"]${NP}`,
    ];

    for (const sel of SELECTORS) {
      const rows = Array.from(document.querySelectorAll(sel)).filter(el => {
        // 1. Dışlama (Exclude): Detay panellerini yeni bir satır sanmasını engelle!
        // Eğer element class isminde 'detail' içeriyorsa veya metninde 'jsonPayload' varsa bu bir ana satır değildir.
        const cls = (el.className || '').toString().toLowerCase();
        if (cls.includes('detail') || cls.includes('expanded')) return false;

        const t = el.textContent?.trim() || '';
        if (t.includes('jsonPayload')) return false;

        // Signature check: Prevents reprocessing rows that virtual scroll re-rendered
        const sig = t.substring(0, 150);
        if (processedSignatures && processedSignatures.has(sig)) return false;

        // 2. Temel metin ve rol kontrolleri
        if (t.length < 15) return false;
        if (el.querySelector('[role="columnheader"]') || el.matches('[role="columnheader"]')) return false;
        if (!/\d{4}-\d{2}-\d{2}/.test(t)) return false;

        // 3. Görünürlük kontrolü (Virtual scroll'da gizli elementleri atla)
        const rect = el.getBoundingClientRect();
        if (rect.height === 0 || rect.width === 0) return false;

        // 1.6. ANA SATIR KONTROLÜ (KRİTİK): 
        // Gerçek bir log satırı mutlaka bir genişletme okuna (toggle) 
        // veya bir checkbox'a sahiptir. Detay panellerinde bunlar bulunmaz.
        const hasMainMarker = !!el.querySelector('[class*="toggle"], [class*="expand"], [class*="arrow"], mat-checkbox, [class*="checkbox"], .google-icon');
        if (!hasMainMarker) return false;

        // 2. ÇİFT SAYMA KONTROLÜ: 
        // skip if a parent already matches same selector
        let p = el.parentElement;
        while (p && p !== document.body) {
          if (p.matches && p.matches(sel)) return false;
          p = p.parentElement;
        }
        return true;
      });

      if (rows.length > 0) return rows;
    }
    return [];
  }

  // ── Parse text ───────────────────────────────────────────────
  function parseLogText(text) {
    const entry = { session_id: null, agent_id: null, timestamp: null, message: null };

    const sm = text.match(/session_id[\s\S]{0,30}?([A-Z0-9]{4,}-[A-Z0-9]{4,})/i);
    if (sm) entry.session_id = sm[1].trim();

    const am = text.match(/agent_id[\s\S]{0,30}?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i);
    if (am) entry.agent_id = am[1].trim();

    const tm = text.match(/(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)/);
    if (tm) entry.timestamp = tm[1];

    const mm = text.match(/"?message"?\s*:\s*"([^"]+)"/i);
    if (mm) {
      entry.message = mm[1].trim();
    } else {
      const fallback = text.match(/"?message"?\s*:\s*([^\n,]+)/i);
      if (fallback) entry.message = fallback[1].trim().replace(/^"|"$/g, '');
    }

    return entry;
  }

  function extractTimestampFromRow(el) {
    const m = (el.textContent || '').match(/(\d{4}-\d{2}-\d{2}[T\s]\d{2}:\d{2}:\d{2})/);
    return m ? m[1] : null;
  }

  function pressEscape() {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
  }

  // ── Scroll ───────────────────────────────────────────────────
  async function scrollDownForMore() {
    const el = findScrollable();
    if (el) {
      const before = el.scrollTop;
      el.scrollBy({ top: 700, behavior: 'smooth' });
      await waitMs(600);
      return el.scrollTop > before;
    }
    const before = window.scrollY;
    window.scrollBy({ top: 700, behavior: 'smooth' });
    await waitMs(600);
    return window.scrollY > before;
  }

  function findScrollable() {
    for (const el of document.querySelectorAll(
      '[class*="log-viewer"],[class*="virtual-scroll"],[class*="entries-container"],[class*="log-list"],main'
    )) {
      if (el.scrollHeight > el.clientHeight + 10) return el;
    }
    return null;
  }

  function waitMs(ms) {
    return new Promise(r => setTimeout(r, ms));
  }

  // ── Debug ────────────────────────────────────────────────────
  function debugDom() {
    const lines = ['=== SmartChat DOM Debug ==='];
    const SELS = [
      '[class*="log-row"]', '[class*="log-entry"]',
      'tr[class*="entry"]', 'tbody tr',
      '[role="row"]', '[class*="row"]',
    ];
    for (const sel of SELS) {
      try {
        const all = document.querySelectorAll(sel);
        const dated = Array.from(all).filter(e => /\d{4}-\d{2}-\d{2}/.test(e.textContent || ''));
        lines.push(`${sel}: all=${all.length} withDate=${dated.length}`);
      } catch (e) { lines.push(`${sel}: ERR`); }
    }
    // Sample row classes
    const rows = document.querySelectorAll('tbody tr, [role="row"]');
    if (rows.length) {
      const sample = Array.from(rows).slice(0, 3).map(r => r.className || '(none)');
      lines.push('Sample classes: ' + sample.join(' | '));
    }
    // Expand button
    let found = false;
    for (const el of document.querySelectorAll('button,[role="button"],a')) {
      if ((el.textContent || '').toLowerCase().includes('expand nested')) { found = true; break; }
    }
    lines.push(`Expand nested fields btn: ${found}`);
    return lines.join('\n');
  }

})();
