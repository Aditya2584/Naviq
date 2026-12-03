import { Router } from 'express';
import { createHealthRouter } from './healthRoutes.js';
import { createAiRouter } from './aiRoutes.js';

export function createApiRouter(config, deps = {}) {
  const router = Router();

  router.use('/health', createHealthRouter(config, deps));

  if (!config.isProduction || config.enableAiTestEndpoint) {
    router.use('/ai', createAiRouter(config, deps));
  }

  return router;
}
