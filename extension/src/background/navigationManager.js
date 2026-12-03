/**
 * Safe browser-level navigation manager for Naviq (Manifest V3 service worker).
 * Handles navigate, back, forward, and reload with bounded timeouts,
 * tab-closure handling, and post-navigation content script reinjection.
 */

import {
  acquireTabLock,
  checkInspectableUrl,
  ensureContentScript,
  releaseTabLock,
  resolveActiveBrowserTab,
  waitForTabComplete,
} from './tabManager.js';
import { ERROR_CODES, createStructuredError } from '../shared/actionErrors.js';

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
  requestId = null,
  status,
  actionType,
  verified = false,
  recoveryAttempted = false,
  recoverySucceeded = false,
  durationMs = 0,
  details = null,
  errorCode = null,
  errorMessage = null,
}) {
  const error = success
    ? null
    : createStructuredError(
        errorCode || status,
        errorMessage || 'Navigation failed.',
        actionId
      );

  return {
    success,
    actionId,
    requestId,
    status,
    actionType,
    verified,
    recoveryAttempted,
    recoverySucceeded,
    durationMs,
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

function createNavigationWaiter(tabId, actionType, previousUrl) {
  let settled = false;
  let sawLoading = false;
  let spaTimer = null;
  let timeoutTimer = null;
  let resolvePromise = null;

  const cleanup = () => {
    if (timeoutTimer) clearTimeout(timeoutTimer);
    if (spaTimer) clearTimeout(spaTimer);
    chrome.tabs.onUpdated.removeListener(onUpdated);
    chrome.tabs.onRemoved.removeListener(onRemoved);
  };

  const finish = (result) => {
    if (settled) return;
    settled = true;
    cleanup();
    if (resolvePromise) resolvePromise(result);
  };

  const onRemoved = (removedTabId) => {
    if (removedTabId === tabId) {
      finish({
        ok: false,
        status: ERROR_CODES.TAB_NOT_FOUND,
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
        navigationMode: sawLoading ? 'full' : 'reload',
        currentUrl: tab?.url || '',
      });
      return;
    }

    // Handle SPA route changes where status remains complete
    if (changeInfo.url && tab?.status === 'complete' && !sawLoading) {
      finish({
        ok: true,
        navigationMode: 'spa',
        currentUrl: changeInfo.url,
      });
    }
  };

  const promise = new Promise((resolve) => {
    resolvePromise = resolve;

    timeoutTimer = setTimeout(() => {
      finish({
        ok: false,
        status: ERROR_CODES.NAVIGATION_TIMEOUT,
        error: 'Timed out waiting for page navigation to complete.',
      });
    }, NAVIGATION_TIMEOUT_MS);

    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.onRemoved.addListener(onRemoved);

    // For back/forward on SPAs or cached history where no full reload fires
    if (actionType === 'back' || actionType === 'forward') {
      spaTimer = setTimeout(async () => {
        if (settled || sawLoading) return;
        try {
          const tab = await chrome.tabs.get(tabId);
          if (tab && tab.status === 'complete' && tab.url && tab.url !== previousUrl) {
            finish({ ok: true, navigationMode: 'spa', currentUrl: tab.url });
          }
        } catch {
          // Tab may have closed; onRemoved handles it
        }
      }, SPA_SETTLE_DELAY_MS);
    }
  });

  return {
    promise,
    cancel: () => {
      if (!settled) {
        settled = true;
        cleanup();
      }
    },
  };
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
  const startedAt = performance.now();
  const elapsed = () => Math.max(0, Math.round(performance.now() - startedAt));
  const actionId =
    typeof rawAction?.actionId === 'string' && rawAction.actionId.trim()
      ? rawAction.actionId.trim()
      : `action-${Date.now()}`;
  const requestId =
    typeof rawAction?.requestId === 'string' && rawAction.requestId.trim()
      ? rawAction.requestId.trim()
      : null;
  const actionType = rawAction?.type;

  if (!isNavigationActionType(actionType)) {
    return buildNavResult({
      success: false,
      actionId,
      requestId,
      status: ERROR_CODES.INVALID_ACTION,
      actionType: String(actionType || ''),
      durationMs: elapsed(),
      errorMessage: `Unsupported navigation action: "${String(actionType)}".`,
    });
  }

  pruneRecentNavActions();
  if (recentNavActionIds.has(actionId)) {
    return buildNavResult({
      success: false,
      actionId,
      requestId,
      status: ERROR_CODES.INVALID_ACTION,
      actionType,
      durationMs: elapsed(),
      errorMessage: `Duplicate actionId "${actionId}" ignored.`,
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
        requestId,
        status:
          urlCheck.status === 'BLOCKED'
            ? ERROR_CODES.ACTION_BLOCKED
            : ERROR_CODES.INVALID_URL,
        actionType,
        durationMs: elapsed(),
        errorMessage: urlCheck.error,
      });
    }
    validatedUrl = urlCheck.url;
  }

  const activeTab = await resolveActiveBrowserTab();
  if (!activeTab || typeof activeTab.id !== 'number' || activeTab.id < 0) {
    return buildNavResult({
      success: false,
      actionId,
      requestId,
      status: ERROR_CODES.TAB_UNAVAILABLE,
      actionType,
      durationMs: elapsed(),
      errorCode: ERROR_CODES.TAB_UNAVAILABLE,
      errorMessage: 'No active tab found for navigation.',
    });
  }

  const tabId = activeTab.id;
  if (!acquireTabLock(tabId)) {
    return buildNavResult({
      success: false,
      actionId,
      requestId,
      status: ERROR_CODES.EXECUTION_FAILED,
      actionType,
      durationMs: elapsed(),
      errorMessage: 'Another action is already executing on this tab.',
    });
  }

  const previousUrl = activeTab.url || '';

  try {
    const navWaiter = createNavigationWaiter(tabId, actionType, previousUrl);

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
      navWaiter.cancel();
      return buildNavResult({
        success: false,
        actionId,
        requestId,
        status: ERROR_CODES.EXECUTION_FAILED,
        actionType,
        durationMs: elapsed(),
        details: { previousUrl },
        errorMessage: error?.message || `Failed to execute "${actionType}".`,
      });
    }

    const navResult = await navWaiter.promise;
    if (!navResult.ok) {
      return buildNavResult({
        success: false,
        actionId,
        requestId,
        status: navResult.status,
        actionType,
        durationMs: elapsed(),
        details: { previousUrl },
        errorMessage: navResult.error,
      });
    }

    let currentUrl = navResult.currentUrl || validatedUrl || '';
    try {
      const updatedTab = (await waitForTabComplete(tabId)) || (await chrome.tabs.get(tabId));
      if (updatedTab?.url) {
        currentUrl = updatedTab.url;
      }
    } catch (tabError) {
      const errCode = tabError?.code || ERROR_CODES.TAB_UNAVAILABLE;
      return buildNavResult({
        success: false,
        actionId,
        requestId,
        status: errCode,
        actionType,
        durationMs: elapsed(),
        details: { previousUrl },
        errorCode: errCode,
        errorMessage: tabError?.message || 'Tab was closed after navigation.',
      });
    }

    let contentScriptReady = false;
    let contentScriptError = null;
    let recoveryAttempted = false;
    let recoverySucceeded = false;

    const inspectEligibility = checkInspectableUrl(currentUrl);
    if (currentUrl && inspectEligibility.allowed) {
      try {
        await ensureContentScript(tabId);
        contentScriptReady = true;
      } catch (firstErr) {
        // Max 1 controlled reinjection recovery attempt
        recoveryAttempted = true;
        try {
          await ensureContentScript(tabId);
          contentScriptReady = true;
          recoverySucceeded = true;
        } catch (retryErr) {
          contentScriptReady = false;
          contentScriptError = {
            code: retryErr?.code || firstErr?.code || ERROR_CODES.CONTENT_SCRIPT_NOT_INJECTED,
            message: retryErr?.message || firstErr?.message || 'Content script injection failed.',
          };
        }
      }
    }

    return buildNavResult({
      success: true,
      actionId,
      requestId,
      status: 'SUCCESS',
      actionType,
      verified: true,
      recoveryAttempted,
      recoverySucceeded,
      durationMs: elapsed(),
      details: {
        previousUrl,
        currentUrl,
        navigationMode: navResult.navigationMode || actionType,
        contentScriptReady,
        contentScriptError,
      },
    });
  } finally {
    releaseTabLock(tabId);
  }
}
