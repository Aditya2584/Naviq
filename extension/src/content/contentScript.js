/**
 * Naviq read-only content script.
 * Self-contained classic script (no external chunk imports) with duplicate-init protection.
 */

import { inspectDom } from './domInspector.js';
import { detectInteractiveElements } from './interactiveDetector.js';

const CONTENT_MESSAGE_TYPES = {
  PING: 'NAVIQ_CONTENT_PING',
  INSPECT_DOM: 'NAVIQ_INSPECT_DOM',
  DETECT_INTERACTIVE: 'NAVIQ_DETECT_INTERACTIVE',
};

if (!globalThis.__NAVIQ_CONTENT_SCRIPT_INITIALIZED__) {
  globalThis.__NAVIQ_CONTENT_SCRIPT_INITIALIZED__ = true;

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    try {
      if (
        typeof message !== 'object' ||
        message === null ||
        typeof message.type !== 'string'
      ) {
        sendResponse({
          success: false,
          data: null,
          error: 'Malformed content script message.',
        });
        return false;
      }

      if (message.type === CONTENT_MESSAGE_TYPES.PING) {
        sendResponse({
          success: true,
          data: { initialized: true },
          error: null,
        });
        return false;
      }

      if (message.type === CONTENT_MESSAGE_TYPES.INSPECT_DOM) {
        const inspectionData = inspectDom(message.payload?.limits);
        sendResponse({
          success: true,
          data: inspectionData,
          error: null,
        });
        return false;
      }

      if (message.type === CONTENT_MESSAGE_TYPES.DETECT_INTERACTIVE) {
        const detectionData = detectInteractiveElements(message.payload?.limits);
        sendResponse({
          success: true,
          data: detectionData,
          error: null,
        });
        return false;
      }

      sendResponse({
        success: false,
        data: null,
        error: `Unsupported content script message type: ${message.type}`,
      });
      return false;
    } catch (error) {
      sendResponse({
        success: false,
        data: null,
        error: error?.message || 'Failed to process content script request.',
      });
      return false;
    }
  });
}
