export const MESSAGE_TYPES = {
  OPEN_BROWSER_TAB: 'NAVIQ_OPEN_BROWSER_TAB',
  GET_ACTIVE_TAB_INFO: 'NAVIQ_GET_ACTIVE_TAB_INFO',
  INSPECT_ACTIVE_TAB: 'NAVIQ_INSPECT_ACTIVE_TAB',
  DETECT_INTERACTIVE_ELEMENTS: 'NAVIQ_DETECT_INTERACTIVE_ELEMENTS',
  RESOLVE_TARGET: 'NAVIQ_RESOLVE_TARGET',
  EXECUTE_ACTION: 'NAVIQ_EXECUTE_ACTION',
  BACKEND_CHECK_HEALTH: 'NAVIQ_BACKEND_CHECK_HEALTH',
  BACKEND_CHECK_READINESS: 'NAVIQ_BACKEND_CHECK_READINESS',
  BACKEND_CONNECT_SOCKET: 'NAVIQ_BACKEND_CONNECT_SOCKET',
  BACKEND_DISCONNECT_SOCKET: 'NAVIQ_BACKEND_DISCONNECT_SOCKET',
  BACKEND_START_SESSION: 'NAVIQ_BACKEND_START_SESSION',
  BACKEND_END_SESSION: 'NAVIQ_BACKEND_END_SESSION',
  BACKEND_GET_STATUS: 'NAVIQ_BACKEND_GET_STATUS',
  BACKEND_STATUS_UPDATED: 'NAVIQ_BACKEND_STATUS_UPDATED',
  TASK_SUBMIT: 'NAVIQ_TASK_SUBMIT',
  TASK_CLARIFY: 'NAVIQ_TASK_CLARIFY',
  TASK_CANCEL: 'NAVIQ_TASK_CANCEL',
  TASK_GET_STATE: 'NAVIQ_TASK_GET_STATE',
  TASK_RESET: 'NAVIQ_TASK_RESET',
  TASK_STATE_UPDATED: 'NAVIQ_TASK_STATE_UPDATED',
};

export const SOCKET_EVENTS = {
  CLIENT_PING: 'client:ping',
  CLIENT_JOIN_SESSION: 'client:join-session',
  CLIENT_LEAVE_SESSION: 'client:leave-session',
  TASK_SUBMIT: 'task:submit',
  TASK_CLARIFICATION_RESPONSE: 'task:clarification-response',
  TASK_CANCEL: 'task:cancel',
  SERVER_PONG: 'server:pong',
  SERVER_CONNECTED: 'server:connected',
  SERVER_ERROR: 'server:error',
  SESSION_JOINED: 'session:joined',
  SESSION_LEFT: 'session:left',
  TASK_CREATED: 'task:created',
  TASK_STATE_CHANGED: 'task:state-changed',
  TASK_CLARIFICATION_REQUIRED: 'task:clarification-required',
  TASK_PLAN_READY: 'task:plan-ready',
  TASK_APPROVAL_REQUIRED: 'task:approval-required',
  TASK_FAILED: 'task:failed',
  TASK_COMPLETED: 'task:completed',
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
