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

export const aiTestRequestSchema = z
  .object({
    prompt: safeNonEmptyString({ min: 1, max: 2000, field: 'prompt' }),
  })
  .strict();

export const aiTestResponseSchema = z
  .object({
    message: z.string().trim().min(1),
    status: z.enum(['success', 'needs_clarification']),
  })
  .strict();

export const taskSubmitRequestSchema = z
  .object({
    taskId: safeNonEmptyString({ min: 4, max: 80, field: 'taskId' }),
    instruction: safeNonEmptyString({ min: 1, max: 2000, field: 'instruction' }),
    pageContext: z.record(z.any()).nullable().optional().default(null),
  })
  .strict();

export const analyzeTaskRequestSchema = z
  .object({
    task: safeNonEmptyString({ min: 1, max: 2000, field: 'task' }),
  })
  .strict();

export const taskEntitySchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    value: z.string().trim().min(1).max(200),
  })
  .strict();

export const taskSummarySchema = z
  .object({
    goal: z.string().trim().min(1).max(300),
    entities: z.array(taskEntitySchema).max(30),
    constraints: z.array(z.string().trim().min(1).max(200)).max(20),
    missingInformation: z.array(z.string().trim().min(1).max(200)).max(20),
    requiresClarification: z.boolean(),
  })
  .strict();

export function normalizeTaskSummary(summary) {
  const uniqueConstraints = Array.from(new Set(summary.constraints));
  const uniqueMissing = Array.from(new Set(summary.missingInformation));

  return {
    goal: summary.goal,
    entities: summary.entities,
    constraints: uniqueConstraints,
    missingInformation: uniqueMissing,
    requiresClarification:
      Boolean(summary.requiresClarification) || uniqueMissing.length > 0,
  };
}
