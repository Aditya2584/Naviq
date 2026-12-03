import { Router } from 'express';
import { createAiController } from '../controllers/aiController.js';
import { validateRequest } from '../middleware/validateRequest.js';
import {
  aiTestRequestSchema,
  analyzeTaskRequestSchema,
  emptyObjectSchema,
} from '../utils/validationSchemas.js';
import {
  clarifyTestRequestSchema,
  understandTestRequestSchema,
} from '../utils/intentSchemas.js';

export function createAiRouter(config, deps = {}) {
  const router = Router();
  const controller = createAiController(config, deps);

  router.post(
    '/test',
    validateRequest({
      query: emptyObjectSchema,
      body: aiTestRequestSchema,
    }),
    controller.testPrompt
  );

  router.post(
    '/analyze-test',
    validateRequest({
      query: emptyObjectSchema,
      body: analyzeTaskRequestSchema,
    }),
    controller.analyzeTaskTest
  );

  router.post(
    '/understand-test',
    validateRequest({
      query: emptyObjectSchema,
      body: understandTestRequestSchema,
    }),
    controller.understandTest
  );

  router.post(
    '/clarify-test',
    validateRequest({
      query: emptyObjectSchema,
      body: clarifyTestRequestSchema,
    }),
    controller.clarifyTest
  );

  return router;
}
