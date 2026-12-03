import http from 'http';
import { loadEnvConfig } from './config/env.js';
import { connectDatabase, disconnectDatabase } from './config/database.js';
import { closeSocketServer, createSocketServer } from './sockets/socketServer.js';
import { createApp } from './app.js';
import { logger } from './utils/logger.js';
import { createAgentOrchestratorService } from './services/agentOrchestratorService.js';
import { getSessionRoomName } from './sockets/socketEvents.js';

let config;
try {
  config = loadEnvConfig(process.env, { requireDatabase: true });
} catch (error) {
  logger.error('Invalid environment configuration', { message: error.message });
  process.exit(1);
}

let io = null;
const orchestrator = createAgentOrchestratorService(config, {
  emitTaskEvent(sessionId, eventName, payload) {
    if (!io || !sessionId) return;
    io.to(getSessionRoomName(sessionId)).emit(eventName, payload);
  },
  hasSessionClients(sessionId) {
    if (!io || !sessionId) return false;
    const room = io.sockets.adapter.rooms.get(getSessionRoomName(sessionId));
    return Boolean(room && room.size > 0);
  },
});

const app = createApp(config, { orchestrator });
const server = http.createServer(app);
io = createSocketServer(server, config, { orchestrator });

let isShuttingDown = false;

async function closeResources() {
  await closeSocketServer(io);

  if (server.listening) {
    await new Promise((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
    logger.info('HTTP server closed cleanly.');
  }

  await disconnectDatabase();
  logger.info('Database connection closed cleanly.');
}

function shutdown(signal, exitCode = 0) {
  if (isShuttingDown) return;
  isShuttingDown = true;

  logger.info(`Received ${signal}. Starting graceful shutdown...`);

  const forceExitTimer = setTimeout(() => {
    logger.error('Forced shutdown after timeout.');
    process.exit(1);
  }, 8000);
  forceExitTimer.unref();

  closeResources()
    .then(() => {
      clearTimeout(forceExitTimer);
      process.exit(exitCode);
    })
    .catch((err) => {
      clearTimeout(forceExitTimer);
      logger.error('Error during graceful shutdown', {
        message: err?.message || String(err),
      });
      process.exit(1);
    });
}

server.on('error', (error) => {
  if (error.code === 'EADDRINUSE') {
    logger.error(`Port ${config.port} is already in use.`);
  } else if (error.code === 'EACCES') {
    logger.error(`Insufficient permissions to bind to port ${config.port}.`);
  } else {
    logger.error('HTTP server startup error', { message: error.message });
  }
  shutdown('serverError', 1);
});

process.on('SIGINT', () => shutdown('SIGINT', 0));
process.on('SIGTERM', () => shutdown('SIGTERM', 0));

process.on('uncaughtException', (error) => {
  logger.error('Uncaught exception', { message: error?.message || String(error) });
  shutdown('uncaughtException', 1);
});

process.on('unhandledRejection', (reason) => {
  const message = reason instanceof Error ? reason.message : String(reason);
  logger.error('Unhandled promise rejection', { message });
  shutdown('unhandledRejection', 1);
});

async function startServer() {
  try {
    await connectDatabase(config.mongoUri);
  } catch (error) {
    logger.error(
      'Database connection failed. Refusing to start HTTP server.',
      { message: error?.message || 'Unable to connect to MongoDB.' }
    );
    await closeSocketServer(io);
    process.exit(1);
  }

  server.listen(config.port, () => {
    logger.info('Naviq backend started', {
      port: config.port,
      environment: config.nodeEnv,
    });
  });
}

startServer();
