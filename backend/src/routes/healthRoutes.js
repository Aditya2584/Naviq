import { Router } from 'express';
import { createHealthController } from '../controllers/healthController.js';
import { validateRequest } from '../middleware/validateRequest.js';
import { emptyObjectSchema } from '../utils/validationSchemas.js';

export function createHealthRouter(config, deps = {}) {
  const router = Router();
  const controller = createHealthController(config, deps);
  const validateHealthRequest = validateRequest({
    query: emptyObjectSchema,
    body: emptyObjectSchema,
  });

  router.get('/', validateHealthRequest, controller.getHealth);
  router.get('/ready', validateHealthRequest, controller.getReadiness);

  return router;
}
