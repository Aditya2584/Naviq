/**
 * Naviq Manifest V3 background service worker.
 * Stateless across wakeups and independent of React.
 */

import {
  DEFAULT_TARGET_URL,
  MESSAGE_TYPES,
  createErrorResponse,
  createSuccessResponse,
} from '../shared/messages.js';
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
    message.type.trim().length > 0
  );
}

/**
 * Validates the payload for OPEN_BROWSER_TAB requests.
 * @param {unknown} payload
 * @returns {{ url: string, task: string }}
 */
function parseOpenTabPayload(payload) {
  if (typeof payload !== 'object' || payload === null) {
    throw new Error('Request payload must be an object.');
  }

  const task = typeof payload.task === 'string' ? payload.task.trim() : '';
  if (task.length === 0) {
    throw new Error('Task instruction cannot be empty.');
  }

  const url =
    typeof payload.url === 'string' && payload.url.trim().length > 0
      ? payload.url.trim()
      : DEFAULT_TARGET_URL;

  return { url, task };
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  try {
    if (!isValidMessage(message)) {
      console.warn('[Naviq][SW] Received malformed message:', message);
      sendResponse(createErrorResponse('Malformed message format.'));
      return false;
    }

    console.info('[Naviq][SW] Received message:', {
      type: message.type,
      senderId: sender?.id,
    });

    if (message.type === MESSAGE_TYPES.OPEN_BROWSER_TAB) {
      const { url } = parseOpenTabPayload(message.payload);

      openTab(url)
        .then((result) => {
          sendResponse(
            createSuccessResponse({
              tabId: result.tabId,
              url: result.url,
            })
          );
        })
        .catch((error) => {
          console.error('[Naviq][SW] Error handling OPEN_BROWSER_TAB:', error);
          sendResponse(
            createErrorResponse(error?.message || 'Failed to open browser tab.')
          );
        });

      // Keep the message channel open for the asynchronous response.
      return true;
    }

    console.warn('[Naviq][SW] Unsupported message type:', message.type);
    sendResponse(createErrorResponse(`Unsupported message type: ${message.type}`));
    return false;
  } catch (error) {
    console.error('[Naviq][SW] Unhandled message error:', error);
    sendResponse(createErrorResponse(error?.message || 'Invalid request.'));
    return false;
  }
});
