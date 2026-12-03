import crypto from 'node:crypto';
import { createIntentService } from './intentService.js';
import { createActionPlannerService } from './actionPlannerService.js';
import { createTaskRepository } from './taskRepository.js';
import { AiServiceError } from './geminiService.js';
import {
  TASK_LIFECYCLE_STATES,
  applyStateTransition,
  isTerminalState,
} from './taskStateMachine.js';
import { logger } from '../utils/logger.js';

function buildAssistantSummary(intent, plan, validation, completeness) {
  if (intent?.status === 'UNSUPPORTED' || intent?.status === 'INVALID') {
    return intent.unsupportedReason || 'This task cannot be processed.';
  }

  if (intent?.status === 'NEEDS_CLARIFICATION') {
    return (
      intent.clarificationQuestions?.[0] ||
      'Please provide more details to clarify your request.'
    );
  }

  if (!validation?.valid) {
    return (
      validation?.errors?.[0]?.message ||
      'Generated action plan failed safety validation.'
    );
  }

  if (completeness?.status === 'INCOMPLETE') {
    return `Plan for "${intent.goal}" is incomplete (${plan.totalActions} step(s)): ${completeness.summary}`;
  }

  if (validation.status === 'APPROVAL_REQUIRED') {
    return `Prepared a ${plan.totalActions}-step plan for "${intent.goal}" that requires your explicit approval before execution.`;
  }

  if (completeness?.status === 'VALID_WITH_LIMITATIONS') {
    return `Prepared a ${plan.totalActions}-step plan for "${intent.goal}" (${completeness.limitations.length} limitation(s) noted). Ready for execution.`;
  }

  return `Prepared a validated ${plan.totalActions}-step plan for "${intent.goal}". Ready for execution.`;
}

function assertSessionAccess(task, sessionId) {
  if (task.sessionId && sessionId && task.sessionId !== sessionId) {
    throw new AiServiceError(
      403,
      'SESSION_MISMATCH',
      'Task does not belong to the active session.'
    );
  }
}

/**
 * Phase 5.1 Agent Orchestrator Service.
 * Coordinates Task State Machine, Phase 4 AI services, MongoDB persistence, and Socket.IO events.
 * Does NOT execute browser actions.
 */
export function createAgentOrchestratorService(config, deps = {}) {
  const intentService = deps.intentService || createIntentService(config, deps);
  const actionPlannerService =
    deps.actionPlannerService || createActionPlannerService(config, deps);
  const taskRepository = deps.taskRepository || createTaskRepository(deps);
  const emitTaskEvent =
    typeof deps.emitTaskEvent === 'function' ? deps.emitTaskEvent : () => {};

  const inFlightTasks = new Set();

  function emitForTask(task, eventName, extraPayload = {}) {
    if (!task.sessionId) return;
    emitTaskEvent(task.sessionId, eventName, {
      taskId: task.taskId,
      sessionId: task.sessionId,
      currentState: task.currentState,
      timestamp: new Date().toISOString(),
      ...extraPayload,
    });
  }

  async function persistTransition(task, nextState, reason, updates = {}) {
    const { task: transitioned, changed, transition } = applyStateTransition(
      { ...task, ...updates },
      nextState,
      reason
    );
    const saved = await taskRepository.save(transitioned);
    if (changed && transition) {
      emitForTask(saved, 'task:state-changed', {
        transition,
        approvalStatus: saved.approvalStatus,
      });
    }
    return saved;
  }

  async function failTaskSafely(task, code, message, extraUpdates = {}) {
    if (!task || isTerminalState(task.currentState)) {
      return task;
    }
    const failed = await persistTransition(
      task,
      TASK_LIFECYCLE_STATES.FAILED,
      message,
      {
        ...extraUpdates,
        error: { code, message: String(message || 'Task failed.').slice(0, 500) },
      }
    );
    emitForTask(failed, 'task:failed', {
      error: failed.error,
    });
    return failed;
  }

  async function runPlanningAndValidation(task, intent, pageContext) {
    let current = await persistTransition(
      task,
      TASK_LIFECYCLE_STATES.PLANNING,
      'Intent ready; generating browser action plan.',
      { intentUnderstanding: intent }
    );

    const planResult = await actionPlannerService.generateActionPlan(
      intent,
      pageContext
    );
    const plan = planResult.data;
    const validation = planResult.validation;
    const completeness = planResult.completeness || validation?.completeness || null;

    current = await persistTransition(
      current,
      TASK_LIFECYCLE_STATES.VALIDATING,
      'Action plan generated; validating safety, risk, and completeness.',
      {
        validatedActionPlan: plan,
        riskAssessment: validation,
        completeness,
      }
    );

    const assistantMessage = buildAssistantSummary(
      intent,
      plan,
      validation,
      completeness
    );

    if (!validation.valid || completeness?.status === 'INVALID') {
      return failTaskSafely(
        current,
        'PLAN_VALIDATION_FAILED',
        assistantMessage,
        { assistantMessage }
      );
    }

    if (
      validation.status === 'NEEDS_CLARIFICATION' ||
      completeness?.status === 'NEEDS_CLARIFICATION'
    ) {
      const clarifying = await persistTransition(
        current,
        TASK_LIFECYCLE_STATES.NEEDS_CLARIFICATION,
        'Plan validation requires additional clarification.',
        { assistantMessage }
      );
      emitForTask(clarifying, 'task:clarification-required', {
        clarificationQuestions: intent.clarificationQuestions || [],
        assistantMessage,
      });
      return clarifying;
    }

    if (completeness?.status === 'INCOMPLETE') {
      return failTaskSafely(current, 'PLAN_INCOMPLETE', assistantMessage, {
        assistantMessage,
      });
    }

    if (validation.status === 'APPROVAL_REQUIRED') {
      const awaiting = await persistTransition(
        current,
        TASK_LIFECYCLE_STATES.AWAITING_APPROVAL,
        'Sensitive actions require explicit user approval.',
        {
          approvalStatus: 'PENDING',
          assistantMessage,
        }
      );
      emitForTask(awaiting, 'task:plan-ready', {
        plan,
        completeness,
        approvalStatus: awaiting.approvalStatus,
      });
      emitForTask(awaiting, 'task:approval-required', {
        approvalRequirements: validation.approvalRequirements,
        assistantMessage,
      });
      return awaiting;
    }

    const ready = await persistTransition(
      current,
      TASK_LIFECYCLE_STATES.READY_FOR_EXECUTION,
      'Action plan validated and ready for execution.',
      {
        approvalStatus: 'NOT_REQUIRED',
        assistantMessage,
      }
    );
    emitForTask(ready, 'task:plan-ready', {
      plan,
      completeness,
      approvalStatus: ready.approvalStatus,
    });
    return ready;
  }

  async function submitTask({
    taskId = `task-${crypto.randomUUID()}`,
    sessionId = null,
    instruction,
    pageContext = null,
  }) {
    if (inFlightTasks.has(taskId)) {
      throw new AiServiceError(
        409,
        'DUPLICATE_TASK_SUBMISSION',
        'Task submission is already in progress.'
      );
    }

    const existing = await taskRepository.findByTaskId(taskId);
    if (existing) {
      throw new AiServiceError(
        409,
        'DUPLICATE_TASK_ID',
        `A task with taskId "${taskId}" already exists.`
      );
    }

    inFlightTasks.add(taskId);
    let task = null;

    try {
      const now = new Date().toISOString();
      task = await taskRepository.create({
        taskId,
        sessionId,
        originalInstruction: instruction.trim(),
        currentState: TASK_LIFECYCLE_STATES.RECEIVED,
        intentUnderstanding: null,
        clarificationHistory: [],
        validatedActionPlan: null,
        riskAssessment: null,
        completeness: null,
        approvalStatus: 'NOT_REQUIRED',
        transitionHistory: [
          {
            fromState: TASK_LIFECYCLE_STATES.RECEIVED,
            toState: TASK_LIFECYCLE_STATES.RECEIVED,
            timestamp: now,
            reason: 'Task received by orchestrator.',
          },
        ],
        assistantMessage: null,
        error: null,
        createdAt: now,
        updatedAt: now,
        completedAt: null,
      });

      emitForTask(task, 'task:created', {
        originalInstruction: task.originalInstruction,
      });

      task = await persistTransition(
        task,
        TASK_LIFECYCLE_STATES.UNDERSTANDING,
        'Analyzing natural-language instruction.'
      );

      const intentResult = await intentService.understandIntent(instruction);
      const intent = intentResult.data;

      if (intent.status === 'UNSUPPORTED' || intent.status === 'INVALID') {
        const msg = buildAssistantSummary(intent, null, null, null);
        task = await failTaskSafely(task, 'INTENT_UNSUPPORTED', msg, {
          intentUnderstanding: intent,
          assistantMessage: msg,
        });
        return { data: task, meta: intentResult.meta };
      }

      if (intent.status === 'NEEDS_CLARIFICATION') {
        const msg = buildAssistantSummary(intent, null, null, null);
        const turn = {
          turnNumber: (task.clarificationHistory?.length || 0) + 1,
          questions: intent.clarificationQuestions || [],
          userResponse: null,
          timestamp: new Date().toISOString(),
        };
        task = await persistTransition(
          task,
          TASK_LIFECYCLE_STATES.NEEDS_CLARIFICATION,
          'Intent requires user clarification before planning.',
          {
            intentUnderstanding: intent,
            clarificationHistory: [...(task.clarificationHistory || []), turn],
            assistantMessage: msg,
          }
        );
        emitForTask(task, 'task:clarification-required', {
          clarificationQuestions: intent.clarificationQuestions || [],
          assistantMessage: msg,
        });
        return { data: task, meta: intentResult.meta };
      }

      task = await runPlanningAndValidation(task, intent, pageContext);
      return { data: task, meta: intentResult.meta };
    } catch (error) {
      if (task && !isTerminalState(task.currentState)) {
        const code = error?.code || 'ORCHESTRATION_ERROR';
        const message =
          error instanceof AiServiceError
            ? error.message
            : 'Task orchestration failed.';
        await failTaskSafely(task, code, message);
      }
      throw error;
    } finally {
      inFlightTasks.delete(taskId);
    }
  }

  async function provideClarification({
    taskId,
    sessionId = null,
    response,
    pageContext = null,
  }) {
    if (inFlightTasks.has(taskId)) {
      throw new AiServiceError(
        409,
        'CONCURRENT_TASK_UPDATE',
        'Task is currently processing another update.'
      );
    }

    const existing = await taskRepository.findByTaskId(taskId);
    if (!existing) {
      throw new AiServiceError(404, 'TASK_NOT_FOUND', `Task "${taskId}" was not found.`);
    }

    assertSessionAccess(existing, sessionId);

    if (existing.currentState !== TASK_LIFECYCLE_STATES.NEEDS_CLARIFICATION) {
      const { task } = applyStateTransition(
        existing,
        TASK_LIFECYCLE_STATES.UNDERSTANDING,
        'Attempted clarification.'
      );
      return { data: task };
    }

    inFlightTasks.add(taskId);
    let task = existing;

    try {
      const history = [...(task.clarificationHistory || [])];
      if (history.length > 0 && history[history.length - 1].userResponse === null) {
        history[history.length - 1] = {
          ...history[history.length - 1],
          userResponse: response.trim(),
        };
      } else {
        history.push({
          turnNumber: history.length + 1,
          questions: task.intentUnderstanding?.clarificationQuestions || [],
          userResponse: response.trim(),
          timestamp: new Date().toISOString(),
        });
      }

      task = await persistTransition(
        task,
        TASK_LIFECYCLE_STATES.UNDERSTANDING,
        'Processing user clarification response.',
        { clarificationHistory: history }
      );

      const clarifiedResult = await intentService.clarifyIntent(
        task.intentUnderstanding,
        response
      );
      const intent = clarifiedResult.data;

      if (intent.status === 'UNSUPPORTED' || intent.status === 'INVALID') {
        const msg = buildAssistantSummary(intent, null, null, null);
        task = await failTaskSafely(task, 'INTENT_UNSUPPORTED', msg, {
          intentUnderstanding: intent,
          assistantMessage: msg,
        });
        return { data: task, meta: clarifiedResult.meta };
      }

      if (intent.status === 'NEEDS_CLARIFICATION') {
        const msg = buildAssistantSummary(intent, null, null, null);
        const turn = {
          turnNumber: history.length + 1,
          questions: intent.clarificationQuestions || [],
          userResponse: null,
          timestamp: new Date().toISOString(),
        };
        task = await persistTransition(
          task,
          TASK_LIFECYCLE_STATES.NEEDS_CLARIFICATION,
          'Additional clarification required.',
          {
            intentUnderstanding: intent,
            clarificationHistory: [...history, turn],
            assistantMessage: msg,
          }
        );
        emitForTask(task, 'task:clarification-required', {
          clarificationQuestions: intent.clarificationQuestions || [],
          assistantMessage: msg,
        });
        return { data: task, meta: clarifiedResult.meta };
      }

      task = await runPlanningAndValidation(task, intent, pageContext);
      return { data: task, meta: clarifiedResult.meta };
    } catch (error) {
      if (task && !isTerminalState(task.currentState)) {
        const code = error?.code || 'ORCHESTRATION_ERROR';
        const message =
          error instanceof AiServiceError
            ? error.message
            : 'Clarification processing failed.';
        await failTaskSafely(task, code, message);
      }
      throw error;
    } finally {
      inFlightTasks.delete(taskId);
    }
  }

  async function cancelTask({
    taskId,
    sessionId = null,
    reason = 'Task cancelled by user.',
  }) {
    const existing = await taskRepository.findByTaskId(taskId);
    if (!existing) {
      throw new AiServiceError(404, 'TASK_NOT_FOUND', `Task "${taskId}" was not found.`);
    }

    assertSessionAccess(existing, sessionId);

    const { task: cancelled, changed, transition } = applyStateTransition(
      existing,
      TASK_LIFECYCLE_STATES.CANCELLED,
      reason
    );

    if (!changed) {
      return { data: cancelled, changed: false };
    }

    const saved = await taskRepository.save({
      ...cancelled,
      assistantMessage: reason,
    });

    if (transition) {
      emitForTask(saved, 'task:state-changed', { transition });
    }
    logger.info('Task cancelled', { taskId, sessionId: saved.sessionId });
    return { data: saved, changed: true };
  }

  async function getTask(taskId, sessionId = null) {
    const existing = await taskRepository.findByTaskId(taskId);
    if (!existing) {
      throw new AiServiceError(404, 'TASK_NOT_FOUND', `Task "${taskId}" was not found.`);
    }
    assertSessionAccess(existing, sessionId);
    return existing;
  }

  async function getTaskStatus(taskId, sessionId = null) {
    const task = await getTask(taskId, sessionId);
    return {
      taskId: task.taskId,
      sessionId: task.sessionId,
      currentState: task.currentState,
      approvalStatus: task.approvalStatus,
      transitionHistory: task.transitionHistory,
      error: task.error,
      createdAt: task.createdAt,
      updatedAt: task.updatedAt,
      completedAt: task.completedAt,
    };
  }

  return {
    submitTask,
    provideClarification,
    cancelTask,
    getTask,
    getTaskStatus,
  };
}
