/**
 * Reusable Chrome tab management and active-tab inspection module for Naviq.
 * Uses chrome.tabs.create, chrome.tabs.query (activeTab), and chrome.scripting.executeScript.
 * Stateless across service worker restarts.
 */

import { CONTENT_MESSAGE_TYPES } from '../shared/messages.js';
import { ERROR_CODES, createStructuredError } from '../shared/actionErrors.js';

const CONTENT_SCRIPT_FILE = 'content/contentScript.js';
const TAB_MESSAGE_TIMEOUT_MS = 8000;
const activeTabLocks = new Set();

export function acquireTabLock(tabId) {
  if (activeTabLocks.has(tabId)) return false;
  activeTabLocks.add(tabId);
  return true;
}

export function releaseTabLock(tabId) {
  activeTabLocks.delete(tabId);
}

const RESTRICTED_PROTOCOLS = new Set([
  'chrome:',
  'chrome-extension:',
  'devtools:',
  'edge:',
  'about:',
  'view-source:',
  'data:',
  'javascript:',
  'file:',
]);

const RESTRICTED_HOSTS = new Set([
  'chrome.google.com',
  'chromewebstore.google.com',
]);

let inFlightCreation = null;

function validateHttpUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || rawUrl.trim().length === 0) {
    throw new Error('A valid target URL is required.');
  }

  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('Invalid URL format.');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http and https URLs are supported.');
  }

  return parsed.toString();
}

export function checkInspectableUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || rawUrl.trim().length === 0) {
    return {
      allowed: false,
      reason: 'Cannot inspect this page. Chrome restricts access to internal or special browser pages.',
    };
  }

  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return {
      allowed: false,
      reason: 'Cannot inspect this page because its URL is not supported.',
    };
  }

  if (RESTRICTED_PROTOCOLS.has(parsed.protocol)) {
    return {
      allowed: false,
      reason: `Cannot inspect "${parsed.protocol}//" pages. Chrome restricts extensions on browser-internal pages.`,
    };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      allowed: false,
      reason: 'Only standard http:// and https:// webpages can be inspected.',
    };
  }

  if (
    RESTRICTED_HOSTS.has(parsed.hostname) &&
    (parsed.hostname === 'chromewebstore.google.com' ||
      parsed.pathname.startsWith('/webstore'))
  ) {
    return {
      allowed: false,
      reason: 'Cannot inspect the Chrome Web Store. Extensions are restricted on store pages.',
    };
  }

  return { allowed: true };
}

function sendMessageToTab(tabId, message, timeoutMs = TAB_MESSAGE_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        const err = new Error('Timed out waiting for the page to respond.');
        err.code = ERROR_CODES.MESSAGE_TIMEOUT;
        reject(err);
      }
    }, timeoutMs);

    try {
      chrome.tabs.sendMessage(tabId, message, (response) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);

        if (chrome.runtime.lastError) {
          const msg = chrome.runtime.lastError.message || 'Message delivery failed.';
          const err = new Error(msg);
          err.code = /receiving end does not exist/i.test(msg)
            ? ERROR_CODES.CONTENT_SCRIPT_UNAVAILABLE
            : ERROR_CODES.MESSAGE_DELIVERY_FAILED;
          reject(err);
          return;
        }

        resolve(response);
      });
    } catch (error) {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        const err = new Error(error?.message || 'Message delivery failed.');
        err.code = ERROR_CODES.MESSAGE_DELIVERY_FAILED;
        reject(err);
      }
    }
  });
}

export async function ensureContentScript(tabId) {
  let isInitialized = false;
  try {
    const pingResponse = await sendMessageToTab(
      tabId,
      { type: CONTENT_MESSAGE_TYPES.PING },
      1500
    );
    isInitialized = Boolean(pingResponse?.success);
  } catch {
    isInitialized = false;
  }

  if (!isInitialized) {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: [CONTENT_SCRIPT_FILE],
    });
    console.info('[Naviq][TabManager] Injected content script into tab:', tabId);
  }

  return true;
}

/**
 * Ensures the content script is active in the current tab and executes a read-only action.
 * @param {string} contentMessageType
 * @param {object} [payload]
 * @returns {Promise<object>}
 */
async function runContentScriptAction(
  contentMessageType,
  payload = {},
  { passThrough = false } = {}
) {
  if (typeof chrome === 'undefined' || !chrome.tabs?.query || !chrome.scripting?.executeScript) {
    throw new Error('Required Chrome scripting or tabs APIs are unavailable.');
  }

  const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });

  if (!activeTab || typeof activeTab.id !== 'number' || activeTab.id < 0) {
    throw new Error('No active browser tab found to inspect.');
  }

  const urlCheck = checkInspectableUrl(activeTab.url);
  if (!urlCheck.allowed) {
    throw new Error(urlCheck.reason);
  }

  const tabId = activeTab.id;

  try {
    await ensureContentScript(tabId);
  } catch (error) {
    console.error('[Naviq][TabManager] Content script injection failed:', error);
    throw new Error(
      error?.message || 'Unable to inject inspector into this page. Permissions may be restricted.'
    );
  }

  let response;
  try {
    response = await sendMessageToTab(tabId, {
      type: contentMessageType,
      payload,
    });
  } catch (error) {
    console.error('[Naviq][TabManager] Content script messaging failed:', error);
    throw new Error(
      error?.message || 'Lost connection to the page during inspection.'
    );
  }

  if (!response || typeof response !== 'object') {
    throw new Error('Received an invalid response from the page inspector.');
  }

  if (passThrough) {
    return response;
  }

  if (!response.success || !response.data) {
    throw new Error(response.error || 'Page inspection failed on the active tab.');
  }

  return response.data;
}

export async function openTab(rawUrl, options = {}) {
  if (typeof chrome === 'undefined' || !chrome.tabs?.create) {
    throw new Error('Chrome tabs API is unavailable.');
  }

  const targetUrl = validateHttpUrl(rawUrl);

  if (inFlightCreation) {
    console.info('[Naviq][TabManager] Tab creation already in progress; coalescing request.');
    return inFlightCreation;
  }

  inFlightCreation = (async () => {
    try {
      const tab = await chrome.tabs.create({
        url: targetUrl,
        active: options.active ?? true,
      });

      if (!tab || typeof tab.id !== 'number' || tab.id < 0) {
        throw new Error('Chrome did not return a valid tab ID.');
      }

      const resolvedUrl = tab.url || tab.pendingUrl || targetUrl;
      console.info('[Naviq][TabManager] Created tab:', { tabId: tab.id, url: resolvedUrl });

      return {
        tabId: tab.id,
        url: resolvedUrl,
      };
    } catch (error) {
      console.error('[Naviq][TabManager] Failed to create tab:', error);
      throw new Error(error?.message || 'Failed to create browser tab.');
    } finally {
      inFlightCreation = null;
    }
  })();

  return inFlightCreation;
}

export async function getActiveTabInfo() {
  if (typeof chrome === 'undefined' || !chrome.tabs?.query) {
    throw new Error('Chrome tabs API is unavailable.');
  }
  const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!activeTab) {
    throw new Error('No active browser tab found.');
  }
  const url = activeTab.url || '';
  const inspectCheck = checkInspectableUrl(url);
  return {
    tabId: activeTab.id,
    title: activeTab.title || '',
    url,
    inspectable: inspectCheck.allowed,
  };
}

export function inspectActiveTab(limits) {
  return runContentScriptAction(CONTENT_MESSAGE_TYPES.INSPECT_DOM, { limits });
}

export function detectInteractiveElementsOnActiveTab(limits) {
  return runContentScriptAction(CONTENT_MESSAGE_TYPES.DETECT_INTERACTIVE, { limits });
}

export function resolveTargetOnActiveTab(target, options) {
  return runContentScriptAction(
    CONTENT_MESSAGE_TYPES.RESOLVE_TARGET,
    { target, options },
    { passThrough: true }
  );
}

export async function executeActionOnActiveTab(action) {
  const startedAt = performance.now();
  const actionId = action?.actionId || `action-${Date.now()}`;
  const requestId = action?.requestId || null;

  const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!activeTab || typeof activeTab.id !== 'number' || activeTab.id < 0) {
    return {
      success: false,
      actionId,
      requestId,
      actionType: action?.type || null,
      status: ERROR_CODES.TAB_NOT_FOUND,
      verified: false,
      recoveryAttempted: false,
      recoverySucceeded: false,
      durationMs: Math.round(performance.now() - startedAt),
      details: null,
      data: null,
      error: createStructuredError(
        ERROR_CODES.TAB_NOT_FOUND,
        'No active tab found.',
        actionId
      ),
    };
  }

  const tabId = activeTab.id;
  if (!acquireTabLock(tabId)) {
    return {
      success: false,
      actionId,
      requestId,
      actionType: action?.type || null,
      status: ERROR_CODES.EXECUTION_FAILED,
      verified: false,
      recoveryAttempted: false,
      recoverySucceeded: false,
      durationMs: Math.round(performance.now() - startedAt),
      details: null,
      data: null,
      error: createStructuredError(
        ERROR_CODES.EXECUTION_FAILED,
        'Another action is already executing on this tab.',
        actionId
      ),
    };
  }

  let recoveryAttempted = false;
  let recoverySucceeded = false;

  try {
    const urlCheck = checkInspectableUrl(activeTab.url);
    if (!urlCheck.allowed) {
      return {
        success: false,
        actionId,
        requestId,
        actionType: action?.type || null,
        status: ERROR_CODES.ACTION_BLOCKED,
        verified: false,
        recoveryAttempted: false,
        recoverySucceeded: false,
        durationMs: Math.round(performance.now() - startedAt),
        details: null,
        data: null,
        error: createStructuredError(
          ERROR_CODES.ACTION_BLOCKED,
          urlCheck.reason,
          actionId
        ),
      };
    }

    try {
      await ensureContentScript(tabId);
    } catch (error) {
      return {
        success: false,
        actionId,
        requestId,
        actionType: action?.type || null,
        status: ERROR_CODES.CONTENT_SCRIPT_UNAVAILABLE,
        verified: false,
        recoveryAttempted: false,
        recoverySucceeded: false,
        durationMs: Math.round(performance.now() - startedAt),
        details: null,
        data: null,
        error: createStructuredError(
          ERROR_CODES.CONTENT_SCRIPT_UNAVAILABLE,
          error?.message || 'Unable to inject content script into this page.',
          actionId
        ),
      };
    }

    try {
      return await sendMessageToTab(tabId, {
        type: CONTENT_MESSAGE_TYPES.EXECUTE_ACTION,
        payload: { action },
      });
    } catch (error) {
      // Safe max-1 retry ONLY if the content script was unavailable before delivery
      if (error?.code === ERROR_CODES.CONTENT_SCRIPT_UNAVAILABLE) {
        recoveryAttempted = true;
        try {
          await ensureContentScript(tabId);
          const retryResult = await sendMessageToTab(tabId, {
            type: CONTENT_MESSAGE_TYPES.EXECUTE_ACTION,
            payload: { action },
          });
          recoverySucceeded = true;
          return {
            ...retryResult,
            recoveryAttempted: true,
            recoverySucceeded: Boolean(retryResult?.success),
          };
        } catch (retryError) {
          return {
            success: false,
            actionId,
            requestId,
            actionType: action?.type || null,
            status: retryError?.code || ERROR_CODES.CONTENT_SCRIPT_UNAVAILABLE,
            verified: false,
            recoveryAttempted: true,
            recoverySucceeded: false,
            durationMs: Math.round(performance.now() - startedAt),
            details: null,
            data: null,
            error: createStructuredError(
              retryError?.code || ERROR_CODES.CONTENT_SCRIPT_UNAVAILABLE,
              retryError?.message || 'Content script unavailable after retry.',
              actionId
            ),
          };
        }
      }

      const code = error?.code || ERROR_CODES.MESSAGE_DELIVERY_FAILED;
      return {
        success: false,
        actionId,
        requestId,
        actionType: action?.type || null,
        status: code,
        verified: false,
        recoveryAttempted,
        recoverySucceeded,
        durationMs: Math.round(performance.now() - startedAt),
        details: null,
        data: null,
        error: createStructuredError(
          code,
          error?.message || 'Message delivery failed.',
          actionId
        ),
      };
    }
  } finally {
    releaseTabLock(tabId);
  }
}
