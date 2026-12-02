/**
 * Reusable Chrome tab management module for Naviq.
 * Uses only chrome.tabs.create, which does not require the broad "tabs" permission.
 */

const DUPLICATE_COOLDOWN_MS = 1000;

let inFlightCreation = null;
let lastCreatedUrl = null;
let lastCreatedAt = 0;

/**
 * Validates that a URL string is a safe http/https URL.
 * @param {string} rawUrl
 * @returns {string} Normalized URL string
 */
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

/**
 * Opens a new browser tab at the specified URL.
 * Prevents duplicate tab creation from concurrent or rapid repeated calls.
 *
 * @param {string} rawUrl
 * @param {{ active?: boolean }} [options]
 * @returns {Promise<{ tabId: number, url: string, deduplicated: boolean }>}
 */
export async function openTab(rawUrl, options = {}) {
  const targetUrl = validateHttpUrl(rawUrl);

  if (inFlightCreation) {
    console.info('[Naviq][TabManager] Tab creation already in progress; reusing pending request.');
    return inFlightCreation;
  }

  const now = Date.now();
  if (lastCreatedUrl === targetUrl && now - lastCreatedAt < DUPLICATE_COOLDOWN_MS) {
    throw new Error('Duplicate tab request ignored. Please wait a moment before trying again.');
  }

  inFlightCreation = (async () => {
    try {
      const tab = await chrome.tabs.create({
        url: targetUrl,
        active: options.active ?? true,
      });

      if (!tab || typeof tab.id !== 'number') {
        throw new Error('Chrome did not return a valid tab ID.');
      }

      lastCreatedUrl = targetUrl;
      lastCreatedAt = Date.now();

      const resolvedUrl = tab.url || tab.pendingUrl || targetUrl;
      console.info('[Naviq][TabManager] Created tab:', { tabId: tab.id, url: resolvedUrl });

      return {
        tabId: tab.id,
        url: resolvedUrl,
        deduplicated: false,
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
