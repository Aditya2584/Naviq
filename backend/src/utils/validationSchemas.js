import { z } from 'zod';

/**
 * Reusable Zod schemas for current and future Naviq API endpoints.
 */

export const sessionIdSchema = z
  .string({ required_error: 'sessionId is required' })
  .trim()
  .regex(
    /^[a-zA-Z0-9_-]{4,64}$/,
    'sessionId must be 4-64 alphanumeric, underscore, or hyphen characters'
  );

export const emptyObjectSchema = z.object({}).strict();

export function safeNonEmptyString({ min = 1, max = 500, field = 'value' } = {}) {
  return z
    .string({ required_error: `${field} is required` })
    .trim()
    .min(min, `${field} must be at least ${min} character(s)`)
    .max(max, `${field} must not exceed ${max} characters`);
}

export const paginationQuerySchema = z
  .object({
    page: z.coerce.number().int().min(1).max(1000).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(20),
  })
  .strict();
