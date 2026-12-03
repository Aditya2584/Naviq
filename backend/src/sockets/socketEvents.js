import { z } from 'zod';
import { emptyObjectSchema, sessionIdSchema } from '../utils/validationSchemas.js';

/**
 * Centralized Socket.IO event contract and Zod payload validators for Naviq.
 * Note: Development-only session isolation; sessionId is NOT proof of user identity or ownership.
 */

export const MAX_SOCKET_PAYLOAD_BYTES = 4096;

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
  PAYLOAD_TOO_LARGE: 'PAYLOAD_TOO_LARGE',
  RATE_LIMIT_EXCEEDED: 'RATE_LIMIT_EXCEEDED',
  NOT_IN_SESSION: 'NOT_IN_SESSION',
  INTERNAL_SOCKET_ERROR: 'INTERNAL_SOCKET_ERROR',
};

const sessionPayloadSchema = z
  .object({
    sessionId: sessionIdSchema,
  })
  .strict();

export function getSessionRoomName(sessionId) {
  return `session:${sessionId}`;
}

export function checkPayloadSize(payload, maxBytes = MAX_SOCKET_PAYLOAD_BYTES) {
  if (payload === undefined || payload === null) {
    return { valid: true };
  }

  let serialized;
  try {
    serialized = JSON.stringify(payload);
  } catch {
    return {
      valid: false,
      code: SOCKET_ERROR_CODES.INVALID_PAYLOAD,
      message: 'Event payload could not be serialized.',
    };
  }

  if (typeof serialized === 'string' && Buffer.byteLength(serialized, 'utf8') > maxBytes) {
    return {
      valid: false,
      code: SOCKET_ERROR_CODES.PAYLOAD_TOO_LARGE,
      message: `Event payload exceeds maximum size of ${maxBytes} bytes.`,
    };
  }

  return { valid: true };
}

export function validatePingPayload(payload) {
  if (payload === undefined || payload === null) {
    return { valid: true, payload: {} };
  }

  const sizeCheck = checkPayloadSize(payload);
  if (!sizeCheck.valid) return sizeCheck;

  const parsed = emptyObjectSchema.safeParse(payload);
  if (!parsed.success) {
    return {
      valid: false,
      code: SOCKET_ERROR_CODES.INVALID_PAYLOAD,
      message: 'Ping payload must be an empty plain object or omitted.',
    };
  }

  return { valid: true, payload: {} };
}

export function validateSessionPayload(payload) {
  const sizeCheck = checkPayloadSize(payload);
  if (!sizeCheck.valid) return sizeCheck;

  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    return {
      valid: false,
      code: SOCKET_ERROR_CODES.INVALID_PAYLOAD,
      message: 'Session payload must be a plain object.',
    };
  }

  const parsed = sessionPayloadSchema.safeParse(payload);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    const isSessionIdIssue = firstIssue?.path?.[0] === 'sessionId';
    return {
      valid: false,
      code: isSessionIdIssue
        ? SOCKET_ERROR_CODES.INVALID_SESSION_ID
        : SOCKET_ERROR_CODES.INVALID_PAYLOAD,
      message: firstIssue?.message || 'Invalid session payload.',
    };
  }

  return { valid: true, sessionId: parsed.data.sessionId };
}
