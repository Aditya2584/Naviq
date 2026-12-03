import { logger } from '../utils/logger.js';

/**
 * Express middleware factory for validating req.body, req.query, and req.params with Zod.
 * @param {{ body?: import('zod').ZodTypeAny, query?: import('zod').ZodTypeAny, params?: import('zod').ZodTypeAny }} schemas
 */
export function validateRequest(schemas = {}) {
  return function requestValidator(req, _res, next) {
    const targets = [
      { key: 'params', schema: schemas.params, value: req.params },
      { key: 'query', schema: schemas.query, value: req.query },
      { key: 'body', schema: schemas.body, value: req.body ?? {} },
    ];

    const issues = [];

    for (const target of targets) {
      if (!target.schema) continue;

      const parsed = target.schema.safeParse(target.value);
      if (!parsed.success) {
        for (const issue of parsed.error.issues) {
          issues.push({
            location: target.key,
            path: issue.path.join('.') || target.key,
            message: issue.message,
          });
        }
      } else if (target.key === 'body') {
        req.body = parsed.data;
      }
    }

    if (issues.length > 0) {
      logger.warn('HTTP request validation failed', {
        method: req.method,
        path: req.originalUrl,
        issueCount: issues.length,
      });

      const validationError = new Error(issues[0].message || 'Invalid request input.');
      validationError.statusCode = 400;
      validationError.code = 'VALIDATION_ERROR';
      validationError.details = issues;
      return next(validationError);
    }

    return next();
  };
}
