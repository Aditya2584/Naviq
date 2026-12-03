import { createAiTaskPipelineService } from '../services/aiTaskPipelineService.js';

export function createAiTaskController(config, deps = {}) {
  const pipeline =
    deps.aiTaskPipelineService || createAiTaskPipelineService(config, deps);

  return {
    async submitTask(req, res, next) {
      try {
        const { taskId, instruction, pageContext } = req.body;
        const result = await pipeline.submitTask({
          taskId,
          instruction,
          pageContext,
        });

        res.status(200).json({
          success: true,
          data: result.data,
          meta: result.meta,
        });
      } catch (error) {
        next(error);
      }
    },

    async clarifyTask(req, res, next) {
      try {
        const { taskId, intent, response, pageContext } = req.body;
        const result = await pipeline.clarifyTask({
          taskId,
          intent,
          response,
          pageContext,
        });

        res.status(200).json({
          success: true,
          data: result.data,
          meta: result.meta,
        });
      } catch (error) {
        next(error);
      }
    },
  };
}
