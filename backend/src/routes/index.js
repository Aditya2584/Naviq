import { Router } from 'express';
import { createHealthRouter } from './healthRoutes.js';

export function createApiRouter(config, deps = {}) {
  const router = Router();

  router.use('/health', createHealthRouter(config, deps));

  return router;
}
