import { Router } from 'express';
import { createHealthController } from '../controllers/healthController.js';

export function createHealthRouter(config, deps = {}) {
  const router = Router();
  const controller = createHealthController(config, deps);

  router.get('/', controller.getHealth);
  router.get('/ready', controller.getReadiness);

  return router;
}
