import { Server } from 'socket.io';
import { createCorsOptions } from '../config/cors.js';
import { logger } from '../utils/logger.js';
import { registerSocketHandlers } from './socketHandlers.js';

let activeIo = null;

/**
 * Attaches a Socket.IO server to an existing HTTP server.
 * @param {import('http').Server} httpServer
 * @param {{ allowedOrigins: string[], isProduction: boolean }} config
 * @returns {Server}
 */
export function createSocketServer(httpServer, config) {
  if (activeIo) {
    return activeIo;
  }

  const io = new Server(httpServer, {
    cors: createCorsOptions(config),
    pingTimeout: 20000,
    pingInterval: 25000,
    connectTimeout: 10000,
  });

  io.on('connection', (socket) => {
    registerSocketHandlers(socket);
  });

  io.engine.on('connection_error', (err) => {
    logger.warn('Socket.IO engine connection error', {
      code: err?.code,
      message: err?.message,
    });
  });

  activeIo = io;
  logger.info('Socket.IO server initialized');
  return io;
}

/**
 * Closes the Socket.IO server gracefully.
 * @param {Server | null} [ioInstance=activeIo]
 */
export async function closeSocketServer(ioInstance = activeIo) {
  const target = ioInstance || activeIo;
  if (!target) return;

  await new Promise((resolve) => {
    target.close(() => resolve());
  });

  if (target === activeIo) {
    activeIo = null;
  }
  logger.info('Socket.IO server closed cleanly.');
}

/**
 * Returns safe Socket.IO readiness status (no socket IDs or session IDs exposed).
 * @returns {{ ready: boolean, status: 'ready' | 'unavailable' }}
 */
export function getSocketStatus() {
  const ready = Boolean(activeIo);
  return {
    ready,
    status: ready ? 'ready' : 'unavailable',
  };
}
