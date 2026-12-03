/**
 * Centralized Failure Classification System for Naviq (Phase 5.4).
 * Maps Phase 2 executor errors, navigation/tab errors, and verification outcomes
 * into standardized diagnostic categories with retryability and uncertainty metadata.
 */

export const FAILURE_CATEGORIES = {
  ELEMENT_NOT_FOUND: 'ELEMENT_NOT_FOUND',
  ELEMENT_AMBIGUOUS: 'ELEMENT_AMBIGUOUS',
  ELEMENT_NOT_INTERACTABLE: 'ELEMENT_NOT_INTERACTABLE',
  ELEMENT_STALE: 'ELEMENT_STALE',
  NAVIGATION_TIMEOUT: 'NAVIGATION_TIMEOUT',
  PAGE_LOAD_FAILED: 'PAGE_LOAD_FAILED',
  ACTION_EXECUTION_FAILED: 'ACTION_EXECUTION_FAILED',
  VERIFICATION_FAILED: 'VERIFICATION_FAILED',
  CONTENT_SCRIPT_UNAVAILABLE: 'CONTENT_SCRIPT_UNAVAILABLE',
  TAB_CLOSED: 'TAB_CLOSED',
  NETWORK_ERROR: 'NETWORK_ERROR',
  BACKEND_ERROR: 'BACKEND_ERROR',
  UNSUPPORTED_ACTION: 'UNSUPPORTED_ACTION',
  UNKNOWN_ERROR: 'UNKNOWN_ERROR',
};

const SENSITIVE_ACTION_PATTERN =
  /\b(pay|payment|checkout|purchase|buy\s*now|place\s*order|complete\s*order|confirm\s*booking|book\s*now|delete|remove\s*account|close\s*account|deactivate|send\s*email|send\s*message|submit\s*form|transfer)\b/i;

function sanitizeDiagnosticMessage(rawMessage) {
  const text = typeof rawMessage === 'string' ? rawMessage.trim() : '';
  if (!text) return 'Browser action failed.';
  return text.slice(0, 300);
}

export function isSensitiveOrIrreversibleAction(action) {
  if (!action || typeof action !== 'object') return false;
  if (action.requiresApproval) return true;
  if (action.riskLevel === 'HIGH' || action.riskLevel === 'CRITICAL') return true;
  const text = [
    action.description,
    action.expectedOutcome,
    action.target?.accessibleName,
    action.target?.text,
  ]
    .filter(Boolean)
    .join(' ');
  return SENSITIVE_ACTION_PATTERN.test(text);
}

function resolveCategory({ status, code, message, verified }) {
  const upperCode = String(code || '').toUpperCase();
  const upperStatus = String(status || '').toUpperCase();
  const msg = String(message || '').toLowerCase();

  if (
    upperCode === 'TAB_NOT_FOUND' ||
    upperCode === 'TAB_UNAVAILABLE' ||
    upperCode === 'MISSING_TAB' ||
    /no tab with id|tab was closed|missing tab|no active browser tab|tab url is unavailable/i.test(msg)
  ) {
    return FAILURE_CATEGORIES.TAB_CLOSED;
  }

  if (
    upperCode === 'UNSUPPORTED_ACTION_TYPE' ||
    upperCode === 'INVALID_ACTION' ||
    upperCode === 'ACTION_BLOCKED' ||
    upperCode === 'RESTRICTED_BROWSER_PAGE' ||
    upperCode === 'HOST_PERMISSION_MISSING' ||
    upperStatus === 'BLOCKED' ||
    upperStatus === 'REJECTED'
  ) {
    return FAILURE_CATEGORIES.UNSUPPORTED_ACTION;
  }

  if (upperCode === 'AMBIGUOUS_TARGET' || /ambiguous/i.test(msg)) {
    return FAILURE_CATEGORIES.ELEMENT_AMBIGUOUS;
  }

  if (upperCode === 'STALE_ELEMENT' || upperCode === 'STALE_TARGET' || /stale/i.test(msg)) {
    return FAILURE_CATEGORIES.ELEMENT_STALE;
  }

  if (upperCode === 'TARGET_NOT_FOUND' || upperCode === 'INVALID_TARGET' || /not found|could not find/i.test(msg)) {
    return FAILURE_CATEGORIES.ELEMENT_NOT_FOUND;
  }

  if (
    upperCode === 'ELEMENT_NOT_VISIBLE' ||
    upperCode === 'ELEMENT_DISABLED' ||
    upperCode === 'ELEMENT_OBSTRUCTED' ||
    upperCode === 'SCROLL_NOT_POSSIBLE'
  ) {
    return FAILURE_CATEGORIES.ELEMENT_NOT_INTERACTABLE;
  }

  if (
    upperCode === 'NAVIGATION_TIMEOUT' ||
    upperCode === 'EXECUTION_TIMEOUT' ||
    upperCode === 'CONTENT_SCRIPT_TIMEOUT' ||
    upperCode === 'MESSAGE_TIMEOUT' ||
    upperStatus === 'TIMEOUT' ||
    /timed out|timeout/i.test(msg)
  ) {
    return FAILURE_CATEGORIES.NAVIGATION_TIMEOUT;
  }

  if (
    upperCode === 'CONTENT_SCRIPT_UNAVAILABLE' ||
    upperCode === 'CONTENT_SCRIPT_NOT_INJECTED' ||
    upperCode === 'CONTENT_SCRIPT_COMMUNICATION_FAILED' ||
    upperCode === 'NAVIGATION_NOT_COMPLETE' ||
    upperCode === 'MESSAGE_DELIVERY_FAILED' ||
    /receiving end does not exist|content script/i.test(msg)
  ) {
    return FAILURE_CATEGORIES.CONTENT_SCRIPT_UNAVAILABLE;
  }

  if (/net::err_|internet_disconnected|econnrefused|network/i.test(msg) || upperCode === 'NETWORK_ERROR') {
    return FAILURE_CATEGORIES.NETWORK_ERROR;
  }

  if (upperCode === 'PAGE_LOAD_FAILED' || /page failed to load|navigation failed/i.test(msg)) {
    return FAILURE_CATEGORIES.PAGE_LOAD_FAILED;
  }

  if (
    upperCode === 'VERIFICATION_FAILED' ||
    upperCode === 'EXECUTION_UNKNOWN' ||
    (upperStatus === 'SUCCESS' && verified === false)
  ) {
    return FAILURE_CATEGORIES.VERIFICATION_FAILED;
  }

  if (/ai_|backend|orchestrat/i.test(upperCode)) {
    return FAILURE_CATEGORIES.BACKEND_ERROR;
  }

  if (upperCode === 'EXECUTION_FAILED' || upperStatus === 'FAILED') {
    return FAILURE_CATEGORIES.ACTION_EXECUTION_FAILED;
  }

  return FAILURE_CATEGORIES.UNKNOWN_ERROR;
}

const RETRYABLE_CATEGORIES = new Set([
  FAILURE_CATEGORIES.ELEMENT_STALE,
  FAILURE_CATEGORIES.NAVIGATION_TIMEOUT,
  FAILURE_CATEGORIES.CONTENT_SCRIPT_UNAVAILABLE,
  FAILURE_CATEGORIES.ELEMENT_NOT_INTERACTABLE,
]);

/**
 * Classifies a browser action execution failure into a structured diagnostic record.
 */
export function classifyExecutionFailure({
  action = null,
  status = 'FAILED',
  error = null,
  verified = false,
}) {
  const code = error?.code || `EXECUTION_${String(status || 'FAILED').toUpperCase()}`;
  const message = sanitizeDiagnosticMessage(error?.message);
  const category = resolveCategory({ status, code, message, verified });
  const sensitive = isSensitiveOrIrreversibleAction(action);

  const uncertainOutcome =
    String(status || '').toUpperCase() === 'UNKNOWN' ||
    (String(status || '').toUpperCase() === 'SUCCESS' && verified !== true) ||
    category === FAILURE_CATEGORIES.VERIFICATION_FAILED ||
    (category === FAILURE_CATEGORIES.NAVIGATION_TIMEOUT &&
      action?.actionType !== 'NAVIGATE');

  const retryable =
    !sensitive &&
    !uncertainOutcome &&
    RETRYABLE_CATEGORIES.has(category);

  return {
    category,
    actionId: action?.actionId || null,
    actionType: action?.actionType || null,
    code,
    message,
    retryable,
    uncertainOutcome,
    isSensitiveOrIrreversible: sensitive,
    timestamp: new Date().toISOString(),
  };
}
