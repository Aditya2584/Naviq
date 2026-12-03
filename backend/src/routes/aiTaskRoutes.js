import { Router } from 'express';
import { z } from 'zod';
import { createAiTaskController } from '../controllers/aiTaskController.js';
import { validateRequest } from '../middleware/validateRequest.js';
import {
  emptyObjectSchema,
  safeNonEmptyString,
  taskSubmitRequestSchema,
} from '../utils/validationSchemas.js';
import { intentRepresentationSchema } from '../utils/intentSchemas.js';
import { pageContextSchema } from '../utils/planSchemas.js';

const taskClarifySchema = z
  .object({
    taskId: safeNonEmptyString({ min: 4, max: 80, field: 'taskId' }),
    intent: intentRepresentationSchema,
    response: safeNonEmptyString({ min: 1, max: 2000, field: 'response' }),
    pageContext: pageContextSchema.nullable().optional().default(null),
  })
  .strict();

export function createAiTaskRouter(config, deps = {}) {
  const router = Router();
  const controller = createAiTaskController(config, deps);

  router.post(
    '/submit',
    validateRequest({
      query: emptyObjectSchema,
      body: taskSubmitRequestSchema,
    }),
    controller.submitTask
  );

  router.post(
    '/clarify',
    validateRequest({
      query: emptyObjectSchema,
      body: taskClarifySchema,
    }),
    controller.clarifyTask
  );

  return router;
}
