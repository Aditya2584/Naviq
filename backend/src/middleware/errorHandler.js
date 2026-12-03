import { logger } from '../utils/logger.js';

export function createErrorHandler(config) {
  // eslint-disable-next-line no-unused-vars
  return function errorHandler(err, req, res, _next) {
    let statusCode = 500;
    let code = 'INTERNAL_SERVER_ERROR';
    let message = 'An internal server error occurred.';

    if (err?.type === 'entity.too.large' || err?.status === 413) {
      statusCode = 413;
      code = 'PAYLOAD_TOO_LARGE';
      message = 'Request payload exceeds the maximum allowed size.';
    } else if (
      err?.type === 'entity.parse.failed' ||
      (err instanceof SyntaxError && err?.status === 400)
    ) {
      statusCode = 400;
      code = 'INVALID_JSON';
      message = 'Malformed JSON in request body.';
    } else if (err?.message === 'Not allowed by CORS' || err?.code === 'CORS_FORBIDDEN') {
      statusCode = 403;
      code = 'CORS_FORBIDDEN';
      message = 'Origin not allowed by CORS.';
    } else if (
      err?.isOperational === true &&
      Number.isInteger(err?.statusCode) &&
      err.statusCode >= 400 &&
      err.statusCode < 600
    ) {
      statusCode = err.statusCode;
      code = err.code || 'BAD_REQUEST';
      message = err.message || 'Request failed.';
    } else if (
      Number.isInteger(err?.statusCode) &&
      err.statusCode >= 400 &&
      err.statusCode < 500
    ) {
      statusCode = err.statusCode;
      code = err.code || 'BAD_REQUEST';
      message = err.message || 'Invalid request.';
    }

    logger.error('Request error', {
      method: req.method,
      path: req.originalUrl,
      statusCode,
      code,
    });

    const responseBody = {
      success: false,
      error: {
        code,
        message:
          statusCode >= 500 && config.isProduction && !err?.isOperational
            ? 'An internal server error occurred.'
            : message,
      },
    };

    if (code === 'VALIDATION_ERROR' && Array.isArray(err?.details)) {
      responseBody.error.details = err.details;
    }

    res.status(statusCode).json(responseBody);
  };
}
