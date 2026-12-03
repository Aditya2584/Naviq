import { Router } from 'express';
import { z } from 'zod';
import { createTaskController } from '../controllers/taskController.js';
import { validateRequest } from '../middleware/validateRequest.js';
import {
  emptyObjectSchema,
  safeNonEmptyString,
  sessionIdSchema,
} from '../utils/validationSchemas.js';
import { pageContextSchema } from '../utils/planSchemas.js';

const taskIdParamsSchema = z
  .object({
    taskId: safeNonEmptyString({ min: 4, max: 80, field: 'taskId' }),
  })
  .strict();

const taskQuerySchema = z
  .object({
    sessionId: sessionIdSchema.optional(),
  })
  .strict();

const createTaskBodySchema = z
  .object({
    taskId: safeNonEmptyString({ min: 4, max: 80, field: 'taskId' }).optional(),
    sessionId: sessionIdSchema.nullable().optional().default(null),
    instruction: safeNonEmptyString({ min: 1, max: 2000, field: 'instruction' }),
    pageContext: pageContextSchema.nullable().optional().default(null),
  })
  .strict();

const clarifyTaskBodySchema = z
  .object({
    sessionId: sessionIdSchema.nullable().optional().default(null),
    response: safeNonEmptyString({ min: 1, max: 2000, field: 'response' }),
    pageContext: pageContextSchema.nullable().optional().default(null),
  })
  .strict();

const cancelTaskBodySchema = z
  .object({
    sessionId: sessionIdSchema.nullable().optional().default(null),
    reason: safeNonEmptyString({ min: 1, max: 300, field: 'reason' }).optional(),
  })
  .strict();

const executeNextBodySchema = z
  .object({
    sessionId: sessionIdSchema.nullable().optional().default(null),
    actionId: safeNonEmptyString({ min: 1, max: 64, field: 'actionId' }).optional(),
    timeoutMs: z.number().int().min(1000).max(60000).optional(),
  })
  .strict();

const executeSequentialBodySchema = z
  .object({
    sessionId: sessionIdSchema.nullable().optional().default(null),
    perActionTimeoutMs: z.number().int().min(1000).max(60000).optional(),
  })
  .strict();

export function createTaskRouter(config, deps = {}) {
  const router = Router();
  const controller = createTaskController(config, deps);

  router.post(
    '/',
    validateRequest({
      query: emptyObjectSchema,
      body: createTaskBodySchema,
    }),
    controller.submitTask
  );

  router.get(
    '/:taskId',
    validateRequest({
      params: taskIdParamsSchema,
      query: taskQuerySchema,
    }),
    controller.getTask
  );

  router.get(
    '/:taskId/status',
    validateRequest({
      params: taskIdParamsSchema,
      query: taskQuerySchema,
    }),
    controller.getTaskStatus
  );

  router.post(
    '/:taskId/clarify',
    validateRequest({
      params: taskIdParamsSchema,
      query: emptyObjectSchema,
      body: clarifyTaskBodySchema,
    }),
    controller.clarifyTask
  );

  router.post(
    '/:taskId/cancel',
    validateRequest({
      params: taskIdParamsSchema,
      query: emptyObjectSchema,
      body: cancelTaskBodySchema,
    }),
    controller.cancelTask
  );

  router.post(
    '/:taskId/execute-next',
    validateRequest({
      params: taskIdParamsSchema,
      query: emptyObjectSchema,
      body: executeNextBodySchema,
    }),
    controller.executeNextAction
  );

  router.post(
    '/:taskId/execute',
    validateRequest({
      params: taskIdParamsSchema,
      query: emptyObjectSchema,
      body: executeSequentialBodySchema,
    }),
    controller.executeSequential
  );

  router.post(
    '/:taskId/pause',
    validateRequest({
      params: taskIdParamsSchema,
      query: emptyObjectSchema,
      body: cancelTaskBodySchema,
    }),
    controller.pauseExecution
  );

  router.post(
    '/:taskId/resume',
    validateRequest({
      params: taskIdParamsSchema,
      query: emptyObjectSchema,
      body: executeSequentialBodySchema,
    }),
    controller.resumeExecution
  );

  return router;
}
