/**
 * Centralized Socket.IO event contract and payload validators for Naviq.
 */

export const SOCKET_EVENTS = {
  // Client -> Server
  CLIENT_PING: 'client:ping',
  CLIENT_JOIN_SESSION: 'client:join-session',
  CLIENT_LEAVE_SESSION: 'client:leave-session',

  // Server -> Client
  SERVER_PONG: 'server:pong',
  SERVER_CONNECTED: 'server:connected',
  SERVER_ERROR: 'server:error',
  SESSION_JOINED: 'session:joined',
  SESSION_LEFT: 'session:left',
};

export const SOCKET_ERROR_CODES = {
  INVALID_PAYLOAD: 'INVALID_PAYLOAD',
  INVALID_SESSION_ID: 'INVALID_SESSION_ID',
  NOT_IN_SESSION: 'NOT_IN_SESSION',
  INTERNAL_SOCKET_ERROR: 'INTERNAL_SOCKET_ERROR',
};

const SESSION_ID_REGEX = /^[a-zA-Z0-9_-]{4,64}$/;

export function getSessionRoomName(sessionId) {
  return `session:${sessionId}`;
}

export function validatePingPayload(payload) {
  if (payload === undefined || payload === null) {
    return { valid: true, payload: {} };
  }

  if (typeof payload !== 'object' || Array.isArray(payload)) {
    return {
      valid: false,
      code: SOCKET_ERROR_CODES.INVALID_PAYLOAD,
      message: 'Ping payload must be a plain object or omitted.',
    };
  }

  return { valid: true, payload: {} };
}

/**
 * Validates join/leave session payloads.
 * Note: Development-only session isolation; sessionId is NOT proof of identity or ownership.
 * @param {unknown} payload
 */
export function validateSessionPayload(payload) {
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    return {
      valid: false,
      code: SOCKET_ERROR_CODES.INVALID_PAYLOAD,
      message: 'Session payload must be a plain object.',
    };
  }

  const rawSessionId = payload.sessionId;
  if (typeof rawSessionId !== 'string') {
    return {
      valid: false,
      code: SOCKET_ERROR_CODES.INVALID_SESSION_ID,
      message: 'sessionId must be a string.',
    };
  }

  const sessionId = rawSessionId.trim();
  if (!SESSION_ID_REGEX.test(sessionId)) {
    return {
      valid: false,
      code: SOCKET_ERROR_CODES.INVALID_SESSION_ID,
      message:
        'Invalid sessionId format. Use 4-64 alphanumeric, underscore, or hyphen characters.',
    };
  }

  return { valid: true, sessionId };
}
