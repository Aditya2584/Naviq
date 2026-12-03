export const MESSAGE_TYPES = {
  OPEN_BROWSER_TAB: 'NAVIQ_OPEN_BROWSER_TAB',
  GET_ACTIVE_TAB_INFO: 'NAVIQ_GET_ACTIVE_TAB_INFO',
  INSPECT_ACTIVE_TAB: 'NAVIQ_INSPECT_ACTIVE_TAB',
  DETECT_INTERACTIVE_ELEMENTS: 'NAVIQ_DETECT_INTERACTIVE_ELEMENTS',
  RESOLVE_TARGET: 'NAVIQ_RESOLVE_TARGET',
  EXECUTE_ACTION: 'NAVIQ_EXECUTE_ACTION',
};

export const CONTENT_MESSAGE_TYPES = {
  PING: 'NAVIQ_CONTENT_PING',
  INSPECT_DOM: 'NAVIQ_INSPECT_DOM',
  DETECT_INTERACTIVE: 'NAVIQ_DETECT_INTERACTIVE',
  RESOLVE_TARGET: 'NAVIQ_RESOLVE_TARGET',
  EXECUTE_ACTION: 'NAVIQ_EXECUTE_ACTION',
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
