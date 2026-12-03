import { Router } from 'express';
import { createHealthRouter } from './healthRoutes.js';

export function createApiRouter(config) {
  const router = Router();

  router.use('/health', createHealthRouter(config));

  return router;
}
