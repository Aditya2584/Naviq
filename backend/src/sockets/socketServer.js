import { Server } from 'socket.io';
import { createCorsOptions } from '../config/cors.js';
import { logger } from '../utils/logger.js';
import { registerSocketHandlers } from './socketHandlers.js';

let activeIo = null;

/**
 * Attaches a Socket.IO server to an existing HTTP server.
 * @param {import('http').Server} httpServer
 * @param {object} config
 * @returns {Server}
 */
export function createSocketServer(httpServer, config, deps = {}) {
  if (activeIo) {
    return activeIo;
  }

  const maxConnectionsPerIp = config.socketMaxConnectionsPerIp ?? 20;
  const connectionsByIp = new Map();

  const io = new Server(httpServer, {
    cors: createCorsOptions(config),
    maxHttpBufferSize: 16 * 1024, // 16 KB transport limit
    pingTimeout: 20000,
    pingInterval: 25000,
    connectTimeout: 10000,
  });

  io.use((socket, next) => {
    const ip = socket.handshake.address || 'unknown';
    const currentCount = connectionsByIp.get(ip) || 0;
    if (currentCount >= maxConnectionsPerIp) {
      logger.warn('Socket connection rate/concurrency limit exceeded', { ip });
      const err = new Error('Too many concurrent connections.');
      err.data = { code: 'RATE_LIMIT_EXCEEDED' };
      return next(err);
    }

    connectionsByIp.set(ip, currentCount + 1);
    socket.once('disconnect', () => {
      const remaining = (connectionsByIp.get(ip) || 1) - 1;
      if (remaining <= 0) {
        connectionsByIp.delete(ip);
      } else {
        connectionsByIp.set(ip, remaining);
      }
    });

    return next();
  });

  io.on('connection', (socket) => {
    registerSocketHandlers(socket, config, deps);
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
