import { logger } from '../utils/logger.js';
import {
  SOCKET_ERROR_CODES,
  SOCKET_EVENTS,
  getSessionRoomName,
  validatePingPayload,
  validateSessionPayload,
} from './socketEvents.js';

function sendAck(ack, response) {
  if (typeof ack === 'function') {
    ack(response);
  }
}

function emitSocketError(socket, ack, code, message) {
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

/**
 * Registers connection lifecycle and validated event handlers on a Socket.IO socket.
 * @param {import('socket.io').Socket} socket
 */
export function registerSocketHandlers(socket) {
  logger.info('Socket client connected', { socketId: socket.id });

  socket.emit(SOCKET_EVENTS.SERVER_CONNECTED, {
    socketId: socket.id,
    timestamp: new Date().toISOString(),
    authenticated: false,
    note: 'Development-only session isolation; authentication is not yet implemented.',
  });

  socket.on(SOCKET_EVENTS.CLIENT_PING, (payload, ack) => {
    try {
      // Handle case where client omits payload and passes ack as first arg
      let actualPayload = payload;
      let actualAck = ack;
      if (typeof payload === 'function') {
        actualAck = payload;
        actualPayload = undefined;
      }

      const validation = validatePingPayload(actualPayload);
      if (!validation.valid) {
        emitSocketError(socket, actualAck, validation.code, validation.message);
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
        typeof ack === 'function' ? ack : undefined,
        SOCKET_ERROR_CODES.INTERNAL_SOCKET_ERROR,
        'Failed to process ping.'
      );
    }
  });

  socket.on(SOCKET_EVENTS.CLIENT_JOIN_SESSION, async (payload, ack) => {
    try {
      const validation = validateSessionPayload(payload);
      if (!validation.valid) {
        emitSocketError(socket, ack, validation.code, validation.message);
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
        'Failed to join session.'
      );
    }
  });

  socket.on(SOCKET_EVENTS.CLIENT_LEAVE_SESSION, async (payload, ack) => {
    try {
      const validation = validateSessionPayload(payload);
      if (!validation.valid) {
        emitSocketError(socket, ack, validation.code, validation.message);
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
          `Socket is not currently in session "${sessionId}".`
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
        'Failed to leave session.'
      );
    }
  });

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
