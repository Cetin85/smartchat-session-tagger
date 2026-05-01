// ============================================================
// content_agents.js — Conversational Agents Page Controller
// Builds: agent_id (UUID) → brand display name map
// Runs on: conversational-agents.cloud.google.com
// ============================================================

(function () {
  'use strict';

  // Guard: only inject once
  if (window.__smartchatAgentsInjected) return;
  window.__smartchatAgentsInjected = true;

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (msg.action === 'build_agent_map') {
      buildAgentMap().then(map => {
        chrome.runtime.sendMessage({ action: 'agent_map_ready', data: map });
        sendResponse({ ok: true });
      }).catch(err => {
        console.error('[SmartChat] Agent map error:', err);
        chrome.runtime.sendMessage({ action: 'agent_map_ready', data: {} });
        sendResponse({ ok: false, error: err.message });
      });
      return true; // async
    }
  });

  // ── Build Agent Map ─────────────────────────────────────────
  async function buildAgentMap() {
    const map = {};

    // Strategy 1: We're on an agent detail page — extract from URL + breadcrumb
    const fromUrl = extractAgentIdFromUrl(location.href);
    if (fromUrl) {
      const brandName = extractBrandNameFromPage();
      if (brandName) map[fromUrl] = brandName;
    }

    // Strategy 2: Navigate to the agents list and parse all rows
    // The agents list URL pattern: /projects/{proj}/locations/global/agents
    const listMap = await scrapeAgentsList();
    Object.assign(map, listMap);

    return map;
  }

  // ── Scrape Agents List Page ─────────────────────────────────
  async function scrapeAgentsList() {
    const map = {};

    // Get the agents list URL from the current URL's project/location prefix
    const listUrl = getAgentsListUrl();
    if (!listUrl) return map;

    // If we're already on the list page, scrape directly
    if (isAgentsListPage()) {
      return await scrapeCurrentListPage(map);
    }

    // Navigate to list page by clicking "View all agents" in dropdown or using URL
    const navigated = await navigateToListPage(listUrl);
    if (!navigated) return map;

    await waitMs(2500); // Wait for page to load
    return await scrapeCurrentListPage(map);
  }

  async function scrapeCurrentListPage(map) {
    // Scrape all pages (pagination support)
    let page = 1;
    while (true) {
      const rows = await scrapeAgentRows(map);
      if (rows === 0) break;

      // Check for next page button
      const nextBtn = findNextPageButton();
      if (!nextBtn || nextBtn.disabled || nextBtn.getAttribute('aria-disabled') === 'true') break;

      nextBtn.click();
      await waitMs(1500);
      page++;
      if (page > 10) break; // safety limit
    }
    return map;
  }

  async function scrapeAgentRows(map) {
    // Agent list table rows — find anchor tags with agent UUIDs in href
    const anchors = document.querySelectorAll('a[href*="/agents/"]');
    let count = 0;

    for (const a of anchors) {
      const agentId = extractAgentIdFromUrl(a.href);
      if (!agentId) continue;

      // Get brand name from the row text or the link text
      const rowEl = a.closest('tr') || a.closest('[role="row"]') || a.parentElement;
      const name = extractBrandNameFromRow(rowEl, a);
      if (name && agentId) {
        map[agentId] = name;
        count++;
      }
    }

    // Fallback: look for table cells with agent display names paired with data attributes
    if (count === 0) {
      const cells = document.querySelectorAll('td, .cfc-data-table-cell');
      for (const cell of cells) {
        const text = cell.textContent.trim();
        if (!text || text.length > 100) continue;
        const row = cell.closest('tr') || cell.closest('[role="row"]');
        if (!row) continue;
        const link = row.querySelector('a[href*="/agents/"]');
        if (link) {
          const agentId = extractAgentIdFromUrl(link.href);
          if (agentId && !map[agentId]) {
            map[agentId] = text;
            count++;
            break; // only first cell (display name) per row
          }
        }
      }
    }

    return count;
  }

  // ── Helpers ─────────────────────────────────────────────────
  function extractAgentIdFromUrl(url) {
    if (!url) return null;
    const match = url.match(/\/agents\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i);
    return match ? match[1] : null;
  }

  function extractBrandNameFromPage() {
    // Try Agent dropdown / breadcrumb
    const selectors = [
      '[aria-label="Agent"] .selected-value',
      '.agent-selector .display-name',
      'mat-select[data-placeholder="Agent"] .mat-select-value-text',
      '.cfc-breadcrumb-item:last-child',
      'h1',
      '[data-agent-name]'
    ];
    for (const sel of selectors) {
      const el = document.querySelector(sel);
      if (el && el.textContent.trim()) return el.textContent.trim();
    }
    // Try the Agent dropdown button text
    const dropdownBtns = document.querySelectorAll('button, .mat-select-trigger, [role="combobox"]');
    for (const btn of dropdownBtns) {
      const text = btn.textContent.trim();
      if (text && text.length > 3 && text.length < 80 && !text.toLowerCase().includes('project')) {
        return text;
      }
    }
    return null;
  }

  function extractBrandNameFromRow(rowEl, linkEl) {
    if (!rowEl) {
      return linkEl ? linkEl.textContent.trim() : null;
    }
    // First text cell in the row is usually the display name
    const cells = rowEl.querySelectorAll('td, [role="cell"], .cfc-data-table-cell');
    if (cells.length > 0) {
      const name = cells[0].textContent.trim();
      if (name && name.length < 100) return name;
    }
    return linkEl ? linkEl.textContent.trim() : null;
  }

  function getAgentsListUrl() {
    // Extract project from current URL and build list URL
    const match = location.href.match(
      /(https:\/\/conversational-agents\.cloud\.google\.com\/projects\/[^\/]+\/locations\/[^\/]+)\//
    );
    if (match) return match[1] + '/agents';
    return null;
  }

  function isAgentsListPage() {
    return /\/agents\/?(\?.*)?$/.test(location.pathname);
  }

  async function navigateToListPage(url) {
    try {
      // Try clicking "View all agents" option in dropdown
      const viewAllBtn = findElementByText('View all agents');
      if (viewAllBtn) {
        viewAllBtn.click();
        await waitMs(2000);
        return true;
      }
      // If not found, open the agent dropdown first
      const dropdown = document.querySelector('[aria-label="Agent"], .agent-dropdown, mat-select');
      if (dropdown) {
        dropdown.click();
        await waitMs(500);
        const viewAll = findElementByText('View all agents');
        if (viewAll) {
          viewAll.click();
          await waitMs(2000);
          return true;
        }
      }
      return false;
    } catch (e) {
      return false;
    }
  }

  function findNextPageButton() {
    // Generic next page button selectors
    const selectors = [
      '[aria-label="Next page"]',
      'button[aria-label="Next"]',
      '.mat-paginator-navigation-next',
      '[data-action="next"]'
    ];
    for (const sel of selectors) {
      const el = document.querySelector(sel);
      if (el) return el;
    }
    return null;
  }

  function findElementByText(text) {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      if (node.textContent.trim() === text) {
        return node.parentElement;
      }
    }
    return null;
  }

  function waitMs(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
  }

})();
