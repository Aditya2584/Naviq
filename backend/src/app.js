import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';

import { createApiRouter } from './routes/index.js';
import { createCorsOptions } from './config/cors.js';
import { createApiRateLimiter } from './middleware/rateLimiter.js';
import { notFoundHandler } from './middleware/notFoundHandler.js';
import { createErrorHandler } from './middleware/errorHandler.js';

/**
 * Creates and configures the Express application instance.
 * @param {{ port: number, nodeEnv: string, allowedOrigins: string[], isProduction: boolean, rateLimitWindowMs: number, rateLimitMaxRequests: number }} config
 * @param {{ getDatabaseStatus?: Function, getSocketStatus?: Function }} [deps={}]
 */
export function createApp(config, deps = {}) {
  const app = express();

  app.disable('x-powered-by');
  app.use(helmet());
  app.use(cors(createCorsOptions(config)));

  if (config.nodeEnv !== 'test') {
    app.use(morgan(config.isProduction ? 'combined' : 'dev'));
  }

  app.use(express.json({ limit: '100kb' }));
  app.use(express.urlencoded({ extended: true, limit: '100kb' }));

  app.use('/api', createApiRateLimiter(config), createApiRouter(config, deps));

  app.use(notFoundHandler);
  app.use(createErrorHandler(config));

  return app;
}
