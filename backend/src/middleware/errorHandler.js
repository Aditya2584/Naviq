import { logger } from '../utils/logger.js';

export function createErrorHandler(config) {
  // eslint-disable-next-line no-unused-vars
  return function errorHandler(err, req, res, _next) {
    const statusCode =
      Number.isInteger(err?.statusCode) && err.statusCode >= 400 && err.statusCode < 600
        ? err.statusCode
        : err?.message === 'Not allowed by CORS'
          ? 403
          : 500;

    const code =
      err?.code ||
      (statusCode === 403
        ? 'CORS_FORBIDDEN'
        : statusCode >= 500
          ? 'INTERNAL_SERVER_ERROR'
          : 'BAD_REQUEST');

    logger.error('Request error', {
      method: req.method,
      path: req.originalUrl,
      statusCode,
      code,
    });

    const message =
      statusCode >= 500 && config.isProduction
        ? 'An internal server error occurred.'
        : statusCode >= 500
          ? 'An internal server error occurred.'
          : err?.message || 'Request failed.';

    res.status(statusCode).json({
      success: false,
      error: {
        code,
        message,
      },
    });
  };
}
