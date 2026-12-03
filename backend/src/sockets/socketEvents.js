import { z } from 'zod';
import {
  emptyObjectSchema,
  safeNonEmptyString,
  sessionIdSchema,
} from '../utils/validationSchemas.js';
import {
  executionActionAcceptedSchema,
  executionActionRejectedSchema,
  executionActionResultSchema,
} from '../utils/executionSchemas.js';

/**
 * Centralized Socket.IO event contract and Zod payload validators for Naviq.
 * Note: Development-only session isolation; sessionId is NOT proof of user identity or ownership.
 */

export const MAX_SOCKET_PAYLOAD_BYTES = 4096;
export const MAX_EXECUTION_PAYLOAD_BYTES = 16384;

export const SOCKET_EVENTS = {
  // Client -> Server
  CLIENT_PING: 'client:ping',
  CLIENT_JOIN_SESSION: 'client:join-session',
  CLIENT_LEAVE_SESSION: 'client:leave-session',
  TASK_SUBMIT: 'task:submit',
  TASK_CLARIFICATION_RESPONSE: 'task:clarification-response',
  TASK_CANCEL: 'task:cancel',
  EXECUTION_ACTION_ACCEPTED: 'execution:action-accepted',
  EXECUTION_ACTION_REJECTED: 'execution:action-rejected',
  EXECUTION_ACTION_RESULT: 'execution:action-result',
  EXECUTION_OBSERVE_RESULT: 'execution:observe-result',

  // Server -> Client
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
  TASK_RECOVERY_STARTED: 'task:recovery-started',
  TASK_RECOVERY_ATTEMPTED: 'task:recovery-attempted',
  TASK_RECOVERY_SUCCEEDED: 'task:recovery-succeeded',
  TASK_RECOVERY_FAILED: 'task:recovery-failed',
  EXECUTION_ACTION_REQUESTED: 'execution:action-requested',
  EXECUTION_ACTION_CANCELLED: 'execution:action-cancelled',
  EXECUTION_PROGRESS: 'execution:progress',
  EXECUTION_OBSERVE_REQUESTED: 'execution:observe-requested',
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

const taskSubmitSocketSchema = z
  .object({
    taskId: safeNonEmptyString({ min: 4, max: 80, field: 'taskId' }).optional(),
    sessionId: sessionIdSchema,
    instruction: safeNonEmptyString({ min: 1, max: 2000, field: 'instruction' }),
  })
  .strict();

const taskClarifySocketSchema = z
  .object({
    taskId: safeNonEmptyString({ min: 4, max: 80, field: 'taskId' }),
    sessionId: sessionIdSchema,
    response: safeNonEmptyString({ min: 1, max: 2000, field: 'response' }),
  })
  .strict();

const taskCancelSocketSchema = z
  .object({
    taskId: safeNonEmptyString({ min: 4, max: 80, field: 'taskId' }),
    sessionId: sessionIdSchema,
    reason: safeNonEmptyString({ min: 1, max: 300, field: 'reason' }).optional(),
  })
  .strict();

function validateWithSchema(
  schema,
  payload,
  label,
  maxBytes = MAX_SOCKET_PAYLOAD_BYTES
) {
  const sizeCheck = checkPayloadSize(payload, maxBytes);
  if (!sizeCheck.valid) return sizeCheck;

  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    return {
      valid: false,
      code: SOCKET_ERROR_CODES.INVALID_PAYLOAD,
      message: `${label} payload must be a plain object.`,
    };
  }

  const parsed = schema.safeParse(payload);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    const isSessionIdIssue = firstIssue?.path?.[0] === 'sessionId';
    return {
      valid: false,
      code: isSessionIdIssue
        ? SOCKET_ERROR_CODES.INVALID_SESSION_ID
        : SOCKET_ERROR_CODES.INVALID_PAYLOAD,
      message: firstIssue?.message || `Invalid ${label} payload.`,
    };
  }

  return { valid: true, data: parsed.data };
}

export function validateTaskSubmitSocketPayload(payload) {
  return validateWithSchema(taskSubmitSocketSchema, payload, 'task:submit');
}

export function validateTaskClarifySocketPayload(payload) {
  return validateWithSchema(taskClarifySocketSchema, payload, 'task:clarification-response');
}

export function validateTaskCancelSocketPayload(payload) {
  return validateWithSchema(taskCancelSocketSchema, payload, 'task:cancel');
}

export function validateExecutionAcceptedPayload(payload) {
  return validateWithSchema(
    executionActionAcceptedSchema,
    payload,
    'execution:action-accepted',
    MAX_EXECUTION_PAYLOAD_BYTES
  );
}

export function validateExecutionRejectedPayload(payload) {
  return validateWithSchema(
    executionActionRejectedSchema,
    payload,
    'execution:action-rejected',
    MAX_EXECUTION_PAYLOAD_BYTES
  );
}

export function validateExecutionResultPayload(payload) {
  return validateWithSchema(
    executionActionResultSchema,
    payload,
    'execution:action-result',
    MAX_EXECUTION_PAYLOAD_BYTES
  );
}

const observeResultSocketSchema = z
  .object({
    correlationId: safeNonEmptyString({ min: 4, max: 80, field: 'correlationId' }),
    taskId: safeNonEmptyString({ min: 4, max: 80, field: 'taskId' }),
    sessionId: sessionIdSchema,
    success: z.boolean(),
    pageContext: z.record(z.any()).nullable().optional().default(null),
    error: safeNonEmptyString({ min: 1, max: 300, field: 'error' })
      .nullable()
      .optional()
      .default(null),
    timestamp: safeNonEmptyString({ min: 10, max: 40, field: 'timestamp' }),
  })
  .strict();

export function validateObserveResultPayload(payload) {
  return validateWithSchema(
    observeResultSocketSchema,
    payload,
    'execution:observe-result',
    MAX_EXECUTION_PAYLOAD_BYTES
  );
}
