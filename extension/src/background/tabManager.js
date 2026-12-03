/**
 * Reusable Chrome tab management and active-tab inspection module for Naviq.
 * Uses chrome.tabs.create, chrome.tabs.query (activeTab), and chrome.scripting.executeScript.
 * Stateless across service worker restarts.
 */

import { CONTENT_MESSAGE_TYPES } from '../shared/messages.js';
import { ERROR_CODES, createStructuredError } from '../shared/actionErrors.js';

const CONTENT_SCRIPT_FILE = 'content/contentScript.js';
const TAB_MESSAGE_TIMEOUT_MS = 8000;
const TAB_LOAD_SETTLE_TIMEOUT_MS = 5000;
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
  'blob:',
]);

const RESTRICTED_HOSTS = new Set([
  'chrome.google.com',
  'chromewebstore.google.com',
  'microsoftedge.microsoft.com',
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

function makeCodedError(code, message) {
  const err = new Error(message);
  err.code = code;
  return err;
}

function classifyInjectionError(error) {
  const msg = String(error?.message || '');
  if (/cannot access a chrome:\/\/|cannot access contents of url.*chrome|extensions gallery|web store/i.test(msg)) {
    return makeCodedError(
      ERROR_CODES.RESTRICTED_BROWSER_PAGE,
      'Cannot inspect this page. Chrome restricts access to internal or special browser pages.'
    );
  }
  if (/must request permission|host permission|cannot access contents of/i.test(msg)) {
    return makeCodedError(
      ERROR_CODES.HOST_PERMISSION_MISSING,
      msg || 'Extension lacks host permission to inspect this page.'
    );
  }
  if (/no tab with id|tab was closed|invalid tab/i.test(msg)) {
    return makeCodedError(
      ERROR_CODES.TAB_UNAVAILABLE,
      msg || 'The target browser tab is no longer available.'
    );
  }
  return makeCodedError(
    ERROR_CODES.CONTENT_SCRIPT_NOT_INJECTED,
    msg || 'Failed to inject content script into the active page.'
  );
}

export function checkInspectableUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || rawUrl.trim().length === 0) {
    return {
      allowed: false,
      code: ERROR_CODES.TAB_UNAVAILABLE,
      reason: 'Active tab URL is unavailable. Ensure the tab is loaded and tabs permission is granted.',
    };
  }

  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return {
      allowed: false,
      code: ERROR_CODES.RESTRICTED_BROWSER_PAGE,
      reason: 'Cannot inspect this page because its URL is not supported.',
    };
  }

  if (RESTRICTED_PROTOCOLS.has(parsed.protocol)) {
    return {
      allowed: false,
      code: ERROR_CODES.RESTRICTED_BROWSER_PAGE,
      reason: `Cannot inspect "${parsed.protocol}//" pages. Chrome restricts extensions on browser-internal pages.`,
    };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      allowed: false,
      code: ERROR_CODES.RESTRICTED_BROWSER_PAGE,
      reason: 'Only standard http:// and https:// webpages can be inspected.',
    };
  }

  if (
    RESTRICTED_HOSTS.has(parsed.hostname) &&
    (parsed.hostname === 'chromewebstore.google.com' ||
      parsed.pathname.startsWith('/webstore') ||
      parsed.pathname.startsWith('/addons'))
  ) {
    return {
      allowed: false,
      code: ERROR_CODES.RESTRICTED_BROWSER_PAGE,
      reason: 'Cannot inspect browser extension store pages. Extensions are restricted on store pages.',
    };
  }

  return { allowed: true, code: null, reason: null, url: parsed.toString() };
}

function sendMessageToTab(tabId, message, timeoutMs = TAB_MESSAGE_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        reject(
          makeCodedError(
            ERROR_CODES.CONTENT_SCRIPT_TIMEOUT,
            'Timed out waiting for the content script to respond.'
          )
        );
      }
    }, timeoutMs);

    try {
      chrome.tabs.sendMessage(tabId, message, (response) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);

        if (chrome.runtime.lastError) {
          const msg = chrome.runtime.lastError.message || 'Message delivery failed.';
          const code = /receiving end does not exist|could not establish connection/i.test(msg)
            ? ERROR_CODES.CONTENT_SCRIPT_NOT_INJECTED
            : ERROR_CODES.CONTENT_SCRIPT_COMMUNICATION_FAILED;
          reject(makeCodedError(code, msg));
          return;
        }

        resolve(response);
      });
    } catch (error) {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(
          makeCodedError(
            ERROR_CODES.CONTENT_SCRIPT_COMMUNICATION_FAILED,
            error?.message || 'Content script communication failed.'
          )
        );
      }
    }
  });
}

export async function resolveActiveBrowserTab() {
  if (typeof chrome === 'undefined' || !chrome.tabs?.query) {
    throw makeCodedError(ERROR_CODES.TAB_UNAVAILABLE, 'Chrome tabs API is unavailable.');
  }

  const lastFocused = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (lastFocused?.[0] && typeof lastFocused[0].id === 'number' && lastFocused[0].id >= 0) {
    return lastFocused[0];
  }

  const currentWin = await chrome.tabs.query({ active: true, currentWindow: true });
  if (currentWin?.[0] && typeof currentWin[0].id === 'number' && currentWin[0].id >= 0) {
    return currentWin[0];
  }

  const normalWin = await chrome.tabs.query({ active: true, windowType: 'normal' });
  if (normalWin?.[0] && typeof normalWin[0].id === 'number' && normalWin[0].id >= 0) {
    return normalWin[0];
  }

  return null;
}

export async function waitForTabComplete(tabId, timeoutMs = TAB_LOAD_SETTLE_TIMEOUT_MS) {
  if (typeof chrome === 'undefined' || !chrome.tabs?.get) {
    return null;
  }

  let tab;
  try {
    tab = await chrome.tabs.get(tabId);
  } catch {
    throw makeCodedError(ERROR_CODES.TAB_UNAVAILABLE, 'The active browser tab was closed.');
  }

  if (!tab) {
    throw makeCodedError(ERROR_CODES.TAB_UNAVAILABLE, 'The active browser tab is unavailable.');
  }

  if (tab.status !== 'loading' || !chrome.tabs.onUpdated) {
    return tab;
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    let timer = null;

    const cleanup = () => {
      if (timer) clearTimeout(timer);
      chrome.tabs.onUpdated?.removeListener(onUpdated);
      chrome.tabs.onRemoved?.removeListener(onRemoved);
    };

    const onUpdated = (updatedTabId, changeInfo, updatedTab) => {
      if (updatedTabId !== tabId) return;
      if (changeInfo.status === 'complete' || updatedTab?.status === 'complete') {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(updatedTab || { ...tab, status: 'complete' });
      }
    };

    const onRemoved = (removedTabId) => {
      if (removedTabId !== tabId || settled) return;
      settled = true;
      cleanup();
      reject(makeCodedError(ERROR_CODES.TAB_UNAVAILABLE, 'Tab was closed while loading.'));
    };

    timer = setTimeout(async () => {
      if (settled) return;
      settled = true;
      cleanup();
      try {
        const latest = await chrome.tabs.get(tabId);
        if (latest?.status === 'complete') {
          resolve(latest);
          return;
        }
      } catch {
        reject(makeCodedError(ERROR_CODES.TAB_UNAVAILABLE, 'The active browser tab was closed.'));
        return;
      }
      reject(
        makeCodedError(
          ERROR_CODES.NAVIGATION_NOT_COMPLETE,
          'Page navigation has not completed yet.'
        )
      );
    }, timeoutMs);

    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.onRemoved?.addListener(onRemoved);
  });
}

export async function ensureContentScript(tabId) {
  if (typeof chrome !== 'undefined' && chrome.tabs?.get) {
    let tab;
    try {
      tab = await chrome.tabs.get(tabId);
    } catch {
      throw makeCodedError(ERROR_CODES.TAB_UNAVAILABLE, 'Target tab is unavailable.');
    }
    if (tab?.url) {
      const urlCheck = checkInspectableUrl(tab.url);
      if (!urlCheck.allowed) {
        throw makeCodedError(urlCheck.code, urlCheck.reason);
      }
    }
  }

  let isInitialized = false;
  try {
    const pingResponse = await sendMessageToTab(
      tabId,
      { type: CONTENT_MESSAGE_TYPES.PING },
      1200
    );
    isInitialized = Boolean(pingResponse?.success);
  } catch {
    isInitialized = false;
  }

  if (!isInitialized) {
    try {
      await chrome.scripting.executeScript({
        target: { tabId },
        files: [CONTENT_SCRIPT_FILE],
      });
      console.info('[Naviq][TabManager] Injected content script into tab:', tabId);
    } catch (error) {
      throw classifyInjectionError(error);
    }

    const verifyPing = await sendMessageToTab(
      tabId,
      { type: CONTENT_MESSAGE_TYPES.PING },
      1500
    );
    if (!verifyPing?.success) {
      throw makeCodedError(
        ERROR_CODES.CONTENT_SCRIPT_COMMUNICATION_FAILED,
        'Content script was injected but did not respond to ping.'
      );
    }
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
    throw makeCodedError(
      ERROR_CODES.TAB_UNAVAILABLE,
      'Required Chrome scripting or tabs APIs are unavailable.'
    );
  }

  const activeTab = await resolveActiveBrowserTab();
  if (!activeTab || typeof activeTab.id !== 'number' || activeTab.id < 0) {
    throw makeCodedError(ERROR_CODES.TAB_UNAVAILABLE, 'No active browser tab found to inspect.');
  }

  const tabId = activeTab.id;
  const readyTab = (await waitForTabComplete(tabId)) || activeTab;
  const effectiveUrl = readyTab.url || readyTab.pendingUrl || activeTab.url || '';

  const urlCheck = checkInspectableUrl(effectiveUrl);
  if (!urlCheck.allowed) {
    throw makeCodedError(urlCheck.code, urlCheck.reason);
  }

  try {
    await ensureContentScript(tabId);
  } catch (error) {
    console.error('[Naviq][TabManager] Content script injection failed:', {
      tabId,
      code: error?.code,
      message: error?.message,
    });
    if (error?.code) throw error;
    throw makeCodedError(
      ERROR_CODES.CONTENT_SCRIPT_NOT_INJECTED,
      error?.message || 'Unable to inject inspector into this page.'
    );
  }

  let response;
  try {
    response = await sendMessageToTab(tabId, {
      type: contentMessageType,
      payload,
    });
  } catch (error) {
    if (
      error?.code === ERROR_CODES.CONTENT_SCRIPT_NOT_INJECTED ||
      error?.code === ERROR_CODES.CONTENT_SCRIPT_COMMUNICATION_FAILED
    ) {
      await ensureContentScript(tabId);
      response = await sendMessageToTab(tabId, {
        type: contentMessageType,
        payload,
      });
    } else {
      console.error('[Naviq][TabManager] Content script messaging failed:', {
        tabId,
        code: error?.code,
        message: error?.message,
      });
      throw error;
    }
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
  const activeTab = await resolveActiveBrowserTab();
  if (!activeTab) {
    throw makeCodedError(ERROR_CODES.TAB_UNAVAILABLE, 'No active browser tab found.');
  }
  const url = activeTab.url || activeTab.pendingUrl || '';
  const inspectCheck = checkInspectableUrl(url);
  return {
    tabId: activeTab.id,
    title: activeTab.title || '',
    url,
    status: activeTab.status || 'complete',
    inspectable: inspectCheck.allowed,
    inspectCode: inspectCheck.code,
    inspectReason: inspectCheck.reason,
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

  const activeTab = await resolveActiveBrowserTab();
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
    const readyTab = (await waitForTabComplete(tabId)) || activeTab;
    const effectiveUrl = readyTab.url || readyTab.pendingUrl || activeTab.url || '';
    const urlCheck = checkInspectableUrl(effectiveUrl);
    if (!urlCheck.allowed) {
      const errStatus =
        urlCheck.code === ERROR_CODES.RESTRICTED_BROWSER_PAGE
          ? ERROR_CODES.ACTION_BLOCKED
          : urlCheck.code;
      return {
        success: false,
        actionId,
        requestId,
        actionType: action?.type || null,
        status: errStatus,
        verified: false,
        recoveryAttempted: false,
        recoverySucceeded: false,
        durationMs: Math.round(performance.now() - startedAt),
        details: null,
        data: null,
        error: createStructuredError(
          urlCheck.code,
          urlCheck.reason,
          actionId
        ),
      };
    }

    try {
      await ensureContentScript(tabId);
    } catch (error) {
      const errCode = error?.code || ERROR_CODES.CONTENT_SCRIPT_NOT_INJECTED;
      return {
        success: false,
        actionId,
        requestId,
        actionType: action?.type || null,
        status: errCode,
        verified: false,
        recoveryAttempted: false,
        recoverySucceeded: false,
        durationMs: Math.round(performance.now() - startedAt),
        details: null,
        data: null,
        error: createStructuredError(
          errCode,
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
      // Safe max-1 retry ONLY if the content script was not injected / unavailable before delivery
      if (
        error?.code === ERROR_CODES.CONTENT_SCRIPT_NOT_INJECTED ||
        error?.code === ERROR_CODES.CONTENT_SCRIPT_UNAVAILABLE ||
        error?.code === ERROR_CODES.CONTENT_SCRIPT_COMMUNICATION_FAILED
      ) {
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
