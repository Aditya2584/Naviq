import { Router } from 'express';
import { createHealthRouter } from './healthRoutes.js';
import { createAiRouter } from './aiRoutes.js';
import { createAiTaskRouter } from './aiTaskRoutes.js';
import { createTaskRouter } from './taskRoutes.js';
import { createAgentOrchestratorService } from '../services/agentOrchestratorService.js';

export function createApiRouter(config, deps = {}) {
  const router = Router();
  const orchestrator =
    deps.orchestrator || createAgentOrchestratorService(config, deps);
  const sharedDeps = { ...deps, orchestrator };

  router.use('/health', createHealthRouter(config, sharedDeps));
  router.use('/tasks', createTaskRouter(config, sharedDeps));
  router.use('/ai/tasks', createAiTaskRouter(config, sharedDeps));

  if (!config.isProduction || config.enableAiTestEndpoint) {
    router.use('/ai', createAiRouter(config, sharedDeps));
  }

  return router;
}
