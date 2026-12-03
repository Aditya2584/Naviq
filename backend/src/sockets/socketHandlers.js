import { logger } from '../utils/logger.js';
import {
  SOCKET_ERROR_CODES,
  SOCKET_EVENTS,
  getSessionRoomName,
  validateExecutionAcceptedPayload,
  validateExecutionRejectedPayload,
  validateExecutionResultPayload,
  validateObserveResultPayload,
  validatePingPayload,
  validateSessionPayload,
  validateTaskCancelSocketPayload,
  validateTaskClarifySocketPayload,
  validateTaskSubmitSocketPayload,
} from './socketEvents.js';

function sendAck(ack, response) {
  if (typeof ack === 'function') {
    ack(response);
  }
}

function emitSocketError(socket, ack, code, message, eventName) {
  logger.warn('Socket event rejected', {
    socketId: socket.id,
    event: eventName,
    code,
  });

  const errorPayload = {
    code,
    message,
    timestamp: new Date().toISOString(),
  };

  socket.emit(SOCKET_EVENTS.SERVER_ERROR, errorPayload);
  sendAck(ack, {
    success: false,
    error: { code, message },
    timestamp: errorPayload.timestamp,
  });
}

function createEventRateLimiter(windowMs, maxEvents) {
  const timestamps = [];
  return function allowEvent() {
    const now = Date.now();
    while (timestamps.length > 0 && now - timestamps[0] >= windowMs) {
      timestamps.shift();
    }
    if (timestamps.length >= maxEvents) {
      return false;
    }
    timestamps.push(now);
    return true;
  };
}

/**
 * Registers connection lifecycle and validated event handlers on a Socket.IO socket.
 * @param {import('socket.io').Socket} socket
 * @param {{ socketRateLimitWindowMs?: number, socketRateLimitMaxEvents?: number }} [config={}]
 */
export function registerSocketHandlers(socket, config = {}, deps = {}) {
  const windowMs = config.socketRateLimitWindowMs ?? 10000;
  const maxEvents = config.socketRateLimitMaxEvents ?? 30;
  const allowEvent = createEventRateLimiter(windowMs, maxEvents);
  const orchestrator = deps.orchestrator || null;

  logger.info('Socket client connected', { socketId: socket.id });

  socket.emit(SOCKET_EVENTS.SERVER_CONNECTED, {
    socketId: socket.id,
    timestamp: new Date().toISOString(),
    authenticated: false,
    note: 'Development-only session isolation; authentication is not yet implemented.',
  });

  socket.on(SOCKET_EVENTS.CLIENT_PING, (payload, ack) => {
    let actualPayload = payload;
    let actualAck = ack;
    if (typeof payload === 'function') {
      actualAck = payload;
      actualPayload = undefined;
    }

    if (!allowEvent()) {
      emitSocketError(
        socket,
        actualAck,
        SOCKET_ERROR_CODES.RATE_LIMIT_EXCEEDED,
        'Socket event rate limit exceeded. Please slow down.',
        SOCKET_EVENTS.CLIENT_PING
      );
      return;
    }

    try {
      const validation = validatePingPayload(actualPayload);
      if (!validation.valid) {
        emitSocketError(
          socket,
          actualAck,
          validation.code,
          validation.message,
          SOCKET_EVENTS.CLIENT_PING
        );
        return;
      }

      const timestamp = new Date().toISOString();
      socket.emit(SOCKET_EVENTS.SERVER_PONG, { timestamp });
      sendAck(actualAck, {
        success: true,
        timestamp,
      });
    } catch (error) {
      logger.error('Error handling client:ping', {
        socketId: socket.id,
        message: error?.message,
      });
      emitSocketError(
        socket,
        actualAck,
        SOCKET_ERROR_CODES.INTERNAL_SOCKET_ERROR,
        'Failed to process ping.',
        SOCKET_EVENTS.CLIENT_PING
      );
    }
  });

  socket.on(SOCKET_EVENTS.CLIENT_JOIN_SESSION, async (payload, ack) => {
    if (!allowEvent()) {
      emitSocketError(
        socket,
        ack,
        SOCKET_ERROR_CODES.RATE_LIMIT_EXCEEDED,
        'Socket event rate limit exceeded. Please slow down.',
        SOCKET_EVENTS.CLIENT_JOIN_SESSION
      );
      return;
    }

    try {
      const validation = validateSessionPayload(payload);
      if (!validation.valid) {
        emitSocketError(
          socket,
          ack,
          validation.code,
          validation.message,
          SOCKET_EVENTS.CLIENT_JOIN_SESSION
        );
        return;
      }

      const { sessionId } = validation;
      const roomName = getSessionRoomName(sessionId);
      const timestamp = new Date().toISOString();

      if (socket.rooms.has(roomName)) {
        sendAck(ack, {
          success: true,
          alreadyJoined: true,
          sessionId,
          timestamp,
        });
        return;
      }

      await socket.join(roomName);
      logger.info('Socket joined session room', { socketId: socket.id, sessionId });

      const joinedPayload = { sessionId, timestamp };
      socket.emit(SOCKET_EVENTS.SESSION_JOINED, joinedPayload);
      sendAck(ack, {
        success: true,
        alreadyJoined: false,
        ...joinedPayload,
      });
    } catch (error) {
      logger.error('Error handling client:join-session', {
        socketId: socket.id,
        message: error?.message,
      });
      emitSocketError(
        socket,
        ack,
        SOCKET_ERROR_CODES.INTERNAL_SOCKET_ERROR,
        'Failed to join session.',
        SOCKET_EVENTS.CLIENT_JOIN_SESSION
      );
    }
  });

  socket.on(SOCKET_EVENTS.CLIENT_LEAVE_SESSION, async (payload, ack) => {
    if (!allowEvent()) {
      emitSocketError(
        socket,
        ack,
        SOCKET_ERROR_CODES.RATE_LIMIT_EXCEEDED,
        'Socket event rate limit exceeded. Please slow down.',
        SOCKET_EVENTS.CLIENT_LEAVE_SESSION
      );
      return;
    }

    try {
      const validation = validateSessionPayload(payload);
      if (!validation.valid) {
        emitSocketError(
          socket,
          ack,
          validation.code,
          validation.message,
          SOCKET_EVENTS.CLIENT_LEAVE_SESSION
        );
        return;
      }

      const { sessionId } = validation;
      const roomName = getSessionRoomName(sessionId);
      const timestamp = new Date().toISOString();

      if (!socket.rooms.has(roomName)) {
        emitSocketError(
          socket,
          ack,
          SOCKET_ERROR_CODES.NOT_IN_SESSION,
          `Socket is not currently in session "${sessionId}".`,
          SOCKET_EVENTS.CLIENT_LEAVE_SESSION
        );
        return;
      }

      await socket.leave(roomName);
      logger.info('Socket left session room', { socketId: socket.id, sessionId });

      const leftPayload = { sessionId, timestamp };
      socket.emit(SOCKET_EVENTS.SESSION_LEFT, leftPayload);
      sendAck(ack, {
        success: true,
        ...leftPayload,
      });
    } catch (error) {
      logger.error('Error handling client:leave-session', {
        socketId: socket.id,
        message: error?.message,
      });
      emitSocketError(
        socket,
        ack,
        SOCKET_ERROR_CODES.INTERNAL_SOCKET_ERROR,
        'Failed to leave session.',
        SOCKET_EVENTS.CLIENT_LEAVE_SESSION
      );
    }
  });

  async function handleTaskSocketEvent(eventName, validator, payload, ack, handler) {
    if (!allowEvent()) {
      emitSocketError(
        socket,
        ack,
        SOCKET_ERROR_CODES.RATE_LIMIT_EXCEEDED,
        'Socket event rate limit exceeded. Please slow down.',
        eventName
      );
      return;
    }

    if (!orchestrator) {
      emitSocketError(
        socket,
        ack,
        SOCKET_ERROR_CODES.INTERNAL_SOCKET_ERROR,
        'Task orchestrator is unavailable.',
        eventName
      );
      return;
    }

    const validation = validator(payload);
    if (!validation.valid) {
      emitSocketError(socket, ack, validation.code, validation.message, eventName);
      return;
    }

    const roomName = getSessionRoomName(validation.data.sessionId);
    if (!socket.rooms.has(roomName)) {
      emitSocketError(
        socket,
        ack,
        SOCKET_ERROR_CODES.NOT_IN_SESSION,
        'Join the session room before submitting or updating tasks.',
        eventName
      );
      return;
    }

    try {
      const result = await handler(validation.data);
      sendAck(ack, {
        success: true,
        data: result.data,
        timestamp: new Date().toISOString(),
      });
    } catch (error) {
      const code = error?.code || SOCKET_ERROR_CODES.INTERNAL_SOCKET_ERROR;
      const message = error?.isOperational
        ? error.message
        : 'Failed to process task event.';
      emitSocketError(socket, ack, code, message, eventName);
    }
  }

  socket.on(SOCKET_EVENTS.TASK_SUBMIT, (payload, ack) =>
    handleTaskSocketEvent(
      SOCKET_EVENTS.TASK_SUBMIT,
      validateTaskSubmitSocketPayload,
      payload,
      ack,
      (data) => orchestrator.submitTask(data)
    )
  );

  socket.on(SOCKET_EVENTS.TASK_CLARIFICATION_RESPONSE, (payload, ack) =>
    handleTaskSocketEvent(
      SOCKET_EVENTS.TASK_CLARIFICATION_RESPONSE,
      validateTaskClarifySocketPayload,
      payload,
      ack,
      (data) => orchestrator.provideClarification(data)
    )
  );

  socket.on(SOCKET_EVENTS.TASK_CANCEL, (payload, ack) =>
    handleTaskSocketEvent(
      SOCKET_EVENTS.TASK_CANCEL,
      validateTaskCancelSocketPayload,
      payload,
      ack,
      (data) => orchestrator.cancelTask(data)
    )
  );

  socket.on(SOCKET_EVENTS.EXECUTION_ACTION_ACCEPTED, (payload, ack) =>
    handleTaskSocketEvent(
      SOCKET_EVENTS.EXECUTION_ACTION_ACCEPTED,
      validateExecutionAcceptedPayload,
      payload,
      ack,
      (data) => orchestrator.handleExecutionAccepted(data)
    )
  );

  socket.on(SOCKET_EVENTS.EXECUTION_ACTION_REJECTED, (payload, ack) =>
    handleTaskSocketEvent(
      SOCKET_EVENTS.EXECUTION_ACTION_REJECTED,
      validateExecutionRejectedPayload,
      payload,
      ack,
      (data) => orchestrator.handleExecutionRejected(data)
    )
  );

  socket.on(SOCKET_EVENTS.EXECUTION_ACTION_RESULT, (payload, ack) =>
    handleTaskSocketEvent(
      SOCKET_EVENTS.EXECUTION_ACTION_RESULT,
      validateExecutionResultPayload,
      payload,
      ack,
      (data) => orchestrator.handleExecutionResult(data)
    )
  );

  socket.on(SOCKET_EVENTS.EXECUTION_OBSERVE_RESULT, (payload, ack) =>
    handleTaskSocketEvent(
      SOCKET_EVENTS.EXECUTION_OBSERVE_RESULT,
      validateObserveResultPayload,
      payload,
      ack,
      (data) => orchestrator.handleObserveResult(data)
    )
  );

  socket.on('error', (error) => {
    logger.error('Socket error', {
      socketId: socket.id,
      message: error?.message || 'Unknown socket error',
    });
  });

  socket.on('disconnect', (reason) => {
    logger.info('Socket client disconnected', {
      socketId: socket.id,
      reason,
    });
  });
}
