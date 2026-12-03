import http from 'http';
import { loadEnvConfig } from './config/env.js';
import { createApp } from './app.js';
import { logger } from './utils/logger.js';

let config;
try {
  config = loadEnvConfig();
} catch (error) {
  logger.error('Invalid environment configuration', { message: error.message });
  process.exit(1);
}

const app = createApp(config);
const server = http.createServer(app);

let isShuttingDown = false;

function shutdown(signal, exitCode = 0) {
  if (isShuttingDown) return;
  isShuttingDown = true;

  logger.info(`Received ${signal}. Closing HTTP server gracefully...`);

  const forceExitTimer = setTimeout(() => {
    logger.error('Forced shutdown after timeout.');
    process.exit(1);
  }, 5000);
  forceExitTimer.unref();

  server.close((err) => {
    clearTimeout(forceExitTimer);
    if (err) {
      logger.error('Error while closing HTTP server', { message: err.message });
      process.exit(1);
    }
    logger.info('HTTP server closed cleanly.');
    process.exit(exitCode);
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
  process.exit(1);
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

server.listen(config.port, () => {
  logger.info('Naviq backend started', {
    port: config.port,
    environment: config.nodeEnv,
  });
});
