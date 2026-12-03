/**
 * Safe browser-level navigation manager for Naviq (Manifest V3 service worker).
 * Handles navigate, back, forward, and reload with bounded timeouts,
 * tab-closure handling, and post-navigation content script reinjection.
 */

import { checkInspectableUrl, ensureContentScript } from './tabManager.js';

const NAVIGATION_TIMEOUT_MS = 15000;
const SPA_SETTLE_DELAY_MS = 1200;
const DUPLICATE_TTL_MS = 10000;

const NAVIGATION_ACTIONS = new Set(['navigate', 'back', 'forward', 'reload']);
const recentNavActionIds = new Map();

function pruneRecentNavActions(now = Date.now()) {
  for (const [id, ts] of recentNavActionIds.entries()) {
    if (now - ts > DUPLICATE_TTL_MS) {
      recentNavActionIds.delete(id);
    }
  }
}

function buildNavResult({
  success,
  actionId,
  status,
  actionType,
  details = null,
  error = null,
}) {
  return {
    success,
    actionId,
    status,
    actionType,
    details,
    data: details,
    error,
  };
}

function validateNavigationUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || rawUrl.trim().length === 0) {
    return { valid: false, status: 'INVALID_URL', error: 'A target URL is required.' };
  }

  const trimmed = rawUrl.trim();
  if (/^(javascript|data|file|chrome|chrome-extension|devtools|edge|about|view-source):/i.test(trimmed)) {
    return {
      valid: false,
      status: 'BLOCKED',
      error: 'Navigation to internal or non-HTTP(S) URLs is blocked.',
    };
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, status: 'INVALID_URL', error: 'Malformed URL format.' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      valid: false,
      status: 'INVALID_URL',
      error: 'Only http:// and https:// URLs are allowed.',
    };
  }

  const inspectCheck = checkInspectableUrl(parsed.toString());
  if (!inspectCheck.allowed) {
    return {
      valid: false,
      status: 'BLOCKED',
      error: inspectCheck.reason,
    };
  }

  return { valid: true, url: parsed.toString() };
}

function waitForNavigationReady(tabId, actionType, previousUrl) {
  return new Promise((resolve) => {
    let settled = false;
    let sawLoading = false;
    let spaTimer = null;

    const cleanup = () => {
      clearTimeout(timeoutTimer);
      if (spaTimer) clearTimeout(spaTimer);
      chrome.tabs.onUpdated.removeListener(onUpdated);
      chrome.tabs.onRemoved.removeListener(onRemoved);
    };

    const finish = (result) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(result);
    };

    const timeoutTimer = setTimeout(() => {
      finish({
        ok: false,
        status: 'NAVIGATION_TIMEOUT',
        error: 'Timed out waiting for page navigation to complete.',
      });
    }, NAVIGATION_TIMEOUT_MS);

    const onRemoved = (removedTabId) => {
      if (removedTabId === tabId) {
        finish({
          ok: false,
          status: 'TAB_NOT_FOUND',
          error: 'The active tab was closed during navigation.',
        });
      }
    };

    const onUpdated = (updatedTabId, changeInfo, tab) => {
      if (updatedTabId !== tabId) return;

      if (changeInfo.status === 'loading') {
        sawLoading = true;
      }

      if (changeInfo.status === 'complete') {
        finish({
          ok: true,
          currentUrl: tab?.url || '',
        });
        return;
      }

      // Handle SPA route changes where status remains complete
      if (changeInfo.url && tab?.status === 'complete' && !sawLoading) {
        finish({
          ok: true,
          currentUrl: changeInfo.url,
        });
      }
    };

    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.onRemoved.addListener(onRemoved);

    // For back/forward on SPAs or cached history where no full reload fires
    if (actionType === 'back' || actionType === 'forward') {
      spaTimer = setTimeout(async () => {
        if (settled || sawLoading) return;
        try {
          const tab = await chrome.tabs.get(tabId);
          if (tab && tab.status === 'complete' && tab.url && tab.url !== previousUrl) {
            finish({ ok: true, currentUrl: tab.url });
          }
        } catch {
          // Tab may have closed; onRemoved handles it
        }
      }, SPA_SETTLE_DELAY_MS);
    }
  });
}

export function isNavigationActionType(type) {
  return NAVIGATION_ACTIONS.has(type);
}

/**
 * Executes a browser-level navigation action on the active tab.
 * @param {object} rawAction
 * @returns {Promise<object>}
 */
export async function executeNavigationAction(rawAction) {
  const actionId =
    typeof rawAction?.actionId === 'string' && rawAction.actionId.trim()
      ? rawAction.actionId.trim()
      : `action-${Date.now()}`;
  const actionType = rawAction?.type;

  if (!isNavigationActionType(actionType)) {
    return buildNavResult({
      success: false,
      actionId,
      status: 'INVALID_ACTION',
      actionType: String(actionType || ''),
      error: `Unsupported navigation action: "${String(actionType)}".`,
    });
  }

  pruneRecentNavActions();
  if (recentNavActionIds.has(actionId)) {
    return buildNavResult({
      success: false,
      actionId,
      status: 'INVALID_ACTION',
      actionType,
      error: `Duplicate actionId "${actionId}" ignored.`,
    });
  }
  recentNavActionIds.set(actionId, Date.now());

  const parameters =
    typeof rawAction.parameters === 'object' && rawAction.parameters !== null
      ? rawAction.parameters
      : {};

  let validatedUrl = null;
  if (actionType === 'navigate') {
    const urlCheck = validateNavigationUrl(parameters.url);
    if (!urlCheck.valid) {
      return buildNavResult({
        success: false,
        actionId,
        status: urlCheck.status,
        actionType,
        error: urlCheck.error,
      });
    }
    validatedUrl = urlCheck.url;
  }

  const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!activeTab || typeof activeTab.id !== 'number' || activeTab.id < 0) {
    return buildNavResult({
      success: false,
      actionId,
      status: 'TAB_NOT_FOUND',
      actionType,
      error: 'No active tab found for navigation.',
    });
  }

  const tabId = activeTab.id;
  const previousUrl = activeTab.url || '';

  const readyPromise = waitForNavigationReady(tabId, actionType, previousUrl);

  try {
    if (actionType === 'navigate') {
      await chrome.tabs.update(tabId, { url: validatedUrl });
    } else if (actionType === 'back') {
      await chrome.tabs.goBack(tabId);
    } else if (actionType === 'forward') {
      await chrome.tabs.goForward(tabId);
    } else if (actionType === 'reload') {
      await chrome.tabs.reload(tabId, {
        bypassCache: Boolean(parameters.bypassCache),
      });
    }
  } catch (error) {
    return buildNavResult({
      success: false,
      actionId,
      status: 'FAILED',
      actionType,
      details: { previousUrl },
      error: error?.message || `Failed to execute "${actionType}".`,
    });
  }

  const navResult = await readyPromise;
  if (!navResult.ok) {
    return buildNavResult({
      success: false,
      actionId,
      status: navResult.status,
      actionType,
      details: { previousUrl },
      error: navResult.error,
    });
  }

  let currentUrl = navResult.currentUrl || validatedUrl || '';
  try {
    const updatedTab = await chrome.tabs.get(tabId);
    if (updatedTab?.url) {
      currentUrl = updatedTab.url;
    }
  } catch {
    return buildNavResult({
      success: false,
      actionId,
      status: 'TAB_NOT_FOUND',
      actionType,
      details: { previousUrl },
      error: 'Tab was closed after navigation.',
    });
  }

  let contentScriptReady = false;
  if (currentUrl && checkInspectableUrl(currentUrl).allowed) {
    try {
      await ensureContentScript(tabId);
      contentScriptReady = true;
    } catch {
      contentScriptReady = false;
    }
  }

  return buildNavResult({
    success: true,
    actionId,
    status: 'SUCCESS',
    actionType,
    details: {
      previousUrl,
      currentUrl,
      contentScriptReady,
    },
    error: null,
  });
}
