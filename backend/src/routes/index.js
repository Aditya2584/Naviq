import { Router } from 'express';
import { createHealthRouter } from './healthRoutes.js';
import { createAiRouter } from './aiRoutes.js';
import { createAiTaskRouter } from './aiTaskRoutes.js';

export function createApiRouter(config, deps = {}) {
  const router = Router();

  router.use('/health', createHealthRouter(config, deps));
  router.use('/ai/tasks', createAiTaskRouter(config, deps));

  if (!config.isProduction || config.enableAiTestEndpoint) {
    router.use('/ai', createAiRouter(config, deps));
  }

  return router;
}
