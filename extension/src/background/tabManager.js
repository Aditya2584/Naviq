/**
 * Reusable Chrome tab management module for Naviq.
 * Uses chrome.tabs.create, which does not require the broad "tabs" permission.
 * Stateless across service worker restarts; only coalesces concurrent in-flight calls.
 */

let inFlightCreation = null;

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
 * Coalesces concurrent in-flight calls within the same active execution turn
 * without relying on persistent service worker memory.
 *
 * @param {string} rawUrl
 * @param {{ active?: boolean }} [options]
 * @returns {Promise<{ tabId: number, url: string }>}
 */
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
