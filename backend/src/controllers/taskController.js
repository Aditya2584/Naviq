import { createAgentOrchestratorService } from '../services/agentOrchestratorService.js';

export function createTaskController(config, deps = {}) {
  const orchestrator =
    deps.orchestrator || createAgentOrchestratorService(config, deps);

  return {
    async submitTask(req, res, next) {
      try {
        const { taskId, sessionId, instruction, pageContext } = req.body;
        const result = await orchestrator.submitTask({
          taskId,
          sessionId,
          instruction,
          pageContext,
        });
        res.status(201).json({
          success: true,
          data: result.data,
          meta: result.meta || null,
        });
      } catch (error) {
        next(error);
      }
    },

    async getTask(req, res, next) {
      try {
        const sessionId = req.query.sessionId || null;
        const task = await orchestrator.getTask(req.params.taskId, sessionId);
        res.status(200).json({
          success: true,
          data: task,
        });
      } catch (error) {
        next(error);
      }
    },

    async getTaskStatus(req, res, next) {
      try {
        const sessionId = req.query.sessionId || null;
        const status = await orchestrator.getTaskStatus(
          req.params.taskId,
          sessionId
        );
        res.status(200).json({
          success: true,
          data: status,
        });
      } catch (error) {
        next(error);
      }
    },

    async clarifyTask(req, res, next) {
      try {
        const { sessionId, response, pageContext } = req.body;
        const result = await orchestrator.provideClarification({
          taskId: req.params.taskId,
          sessionId,
          response,
          pageContext,
        });
        res.status(200).json({
          success: true,
          data: result.data,
          meta: result.meta || null,
        });
      } catch (error) {
        next(error);
      }
    },

    async cancelTask(req, res, next) {
      try {
        const { sessionId, reason } = req.body || {};
        const result = await orchestrator.cancelTask({
          taskId: req.params.taskId,
          sessionId,
          reason,
        });
        res.status(200).json({
          success: true,
          data: result.data,
        });
      } catch (error) {
        next(error);
      }
    },

    async executeNextAction(req, res, next) {
      try {
        const { sessionId, actionId, timeoutMs } = req.body || {};
        const result = await orchestrator.dispatchNextAction({
          taskId: req.params.taskId,
          sessionId,
          actionId,
          timeoutMs,
        });
        res.status(200).json({
          success: true,
          data: result.data,
        });
      } catch (error) {
        next(error);
      }
    },

    async executeSequential(req, res, next) {
      try {
        const { sessionId, perActionTimeoutMs } = req.body || {};
        const result = await orchestrator.runSequentialExecution({
          taskId: req.params.taskId,
          sessionId,
          perActionTimeoutMs,
        });
        res.status(200).json({
          success: true,
          data: result.data,
        });
      } catch (error) {
        next(error);
      }
    },

    async pauseExecution(req, res, next) {
      try {
        const { sessionId, reason } = req.body || {};
        const result = await orchestrator.pauseExecution({
          taskId: req.params.taskId,
          sessionId,
          reason,
        });
        res.status(200).json({
          success: true,
          data: result.data,
        });
      } catch (error) {
        next(error);
      }
    },

    async resumeExecution(req, res, next) {
      try {
        const { sessionId, perActionTimeoutMs } = req.body || {};
        const result = await orchestrator.resumeExecution({
          taskId: req.params.taskId,
          sessionId,
          perActionTimeoutMs,
        });
        res.status(200).json({
          success: true,
          data: result.data,
        });
      } catch (error) {
        next(error);
      }
    },
  };
}
