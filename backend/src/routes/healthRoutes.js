import { Router } from 'express';
import { createHealthController } from '../controllers/healthController.js';

export function createHealthRouter(config) {
  const router = Router();
  const controller = createHealthController(config);

  router.get('/', controller.getHealth);
  router.get('/ready', controller.getReadiness);

  return router;
}
