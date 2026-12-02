export const MESSAGE_TYPES = {
  OPEN_BROWSER_TAB: 'NAVIQ_OPEN_BROWSER_TAB',
};

export const DEFAULT_TARGET_URL = 'https://www.google.com';

/**
 * Creates a standardized success response envelope.
 * @param {object} [data={}]
 * @returns {{ success: true, data: object, error: null }}
 */
export function createSuccessResponse(data = {}) {
  return {
    success: true,
    data,
    error: null,
  };
}

/**
 * Creates a standardized error response envelope.
 * @param {string} message
 * @returns {{ success: false, data: null, error: string }}
 */
export function createErrorResponse(message) {
  return {
    success: false,
    data: null,
    error: message || 'An unexpected error occurred.',
  };
}
