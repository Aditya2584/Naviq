import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';

import { createApiRouter } from './routes/index.js';
import { notFoundHandler } from './middleware/notFoundHandler.js';
import { createErrorHandler } from './middleware/errorHandler.js';

function createCorsOptions(config) {
  const allowlist = new Set(config.allowedOrigins);

  return {
    origin(origin, callback) {
      // Allow non-browser / same-origin requests with no Origin header (e.g. curl, health probes)
      if (!origin) {
        return callback(null, true);
      }

      if (allowlist.has(origin)) {
        return callback(null, true);
      }

      // In development/test with no explicit CLIENT_ORIGIN set, allow local dev origins
      if (!config.isProduction && allowlist.size === 0) {
        try {
          const parsed = new URL(origin);
          if (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1') {
            return callback(null, true);
          }
        } catch {
          // Fall through to reject
        }
      }

      const corsError = new Error('Not allowed by CORS');
      corsError.statusCode = 403;
      corsError.code = 'CORS_FORBIDDEN';
      return callback(corsError);
    },
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
  };
}

/**
 * Creates and configures the Express application instance.
 * @param {{ port: number, nodeEnv: string, allowedOrigins: string[], isProduction: boolean }} config
 * @param {{ getDatabaseStatus?: Function }} [deps={}]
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

  app.use('/api', createApiRouter(config, deps));

  app.use(notFoundHandler);
  app.use(createErrorHandler(config));

  return app;
}
