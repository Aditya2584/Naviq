/**
 * Naviq Manifest V3 background service worker.
 * Independent of React; handles extension lifecycle and popup-to-background messages.
 */

import { DEFAULT_TARGET_URL, MESSAGE_TYPES } from '../shared/messages.js';
import { openTab } from './tabManager.js';

chrome.runtime.onInstalled.addListener((details) => {
  console.info('[Naviq][SW] Extension installed/updated:', details.reason);
});

/**
 * Validates that an incoming runtime message is a well-formed object with a string type.
 * @param {unknown} message
 * @returns {boolean}
 */
function isValidMessage(message) {
  return (
    typeof message === 'object' &&
    message !== null &&
    typeof message.type === 'string' &&
    message.type.length > 0
  );
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!isValidMessage(message)) {
    console.warn('[Naviq][SW] Received malformed message:', message);
    sendResponse({ ok: false, error: 'Malformed message format.' });
    return false;
  }

  console.info('[Naviq][SW] Received message:', {
    type: message.type,
    senderId: sender?.id,
  });

  if (message.type === MESSAGE_TYPES.OPEN_BROWSER_TAB) {
    const payload =
      typeof message.payload === 'object' && message.payload !== null
        ? message.payload
        : {};
    const targetUrl =
      typeof payload.url === 'string' && payload.url.trim().length > 0
        ? payload.url
        : DEFAULT_TARGET_URL;

    openTab(targetUrl)
      .then((result) => {
        sendResponse({
          ok: true,
          data: {
            tabId: result.tabId,
            url: result.url,
          },
        });
      })
      .catch((error) => {
        console.error('[Naviq][SW] Error handling OPEN_BROWSER_TAB:', error);
        sendResponse({
          ok: false,
          error: error?.message || 'Failed to open browser tab.',
        });
      });

    // Keep the message channel open for the asynchronous response.
    return true;
  }

  console.warn('[Naviq][SW] Unsupported message type:', message.type);
  sendResponse({
    ok: false,
    error: `Unsupported message type: ${message.type}`,
  });
  return false;
});
