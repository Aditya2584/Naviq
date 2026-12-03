import rateLimit from 'express-rate-limit';
import { logger } from '../utils/logger.js';

/**
 * Creates HTTP rate-limiting middleware for Naviq API routes.
 * @param {{ rateLimitWindowMs: number, rateLimitMaxRequests: number }} config
 */
export function createApiRateLimiter(config) {
  return rateLimit({
    windowMs: config.rateLimitWindowMs,
    limit: config.rateLimitMaxRequests,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    handler(req, res) {
      logger.warn('HTTP rate limit exceeded', {
        method: req.method,
        path: req.originalUrl,
        ip: req.ip,
      });

      res.status(429).json({
        success: false,
        error: {
          code: 'RATE_LIMIT_EXCEEDED',
          message: 'Too many requests. Please try again later.',
        },
      });
    },
  });
}
