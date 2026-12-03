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
import { verifyPlanIntegrity } from '../utils/planIntegrity.js';
import {
  EXECUTION_CONTRACT_VERSION,
  executionActionRequestSchema,
} from '../utils/executionSchemas.js';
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
  const hasSessionClients =
    typeof deps.hasSessionClients === 'function'
      ? deps.hasSessionClients
      : () => true;

  const inFlightTasks = new Set();
  const pendingExecutions = new Map(); // correlationId -> { resolve, timer }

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

    const activeCorrelationId = existing.activeExecution?.correlationId || null;
    const saved = await taskRepository.save({
      ...cancelled,
      activeExecution: null,
      assistantMessage: reason,
    });

    if (activeCorrelationId && saved.sessionId) {
      emitTaskEvent(saved.sessionId, 'execution:action-cancelled', {
        contractVersion: EXECUTION_CONTRACT_VERSION,
        correlationId: activeCorrelationId,
        taskId: saved.taskId,
        sessionId: saved.sessionId,
        actionId: existing.activeExecution.actionId,
        reason,
        timestamp: new Date().toISOString(),
      });
      const pending = pendingExecutions.get(activeCorrelationId);
      if (pending) {
        clearTimeout(pending.timer);
        pendingExecutions.delete(activeCorrelationId);
        pending.resolve(saved);
      }
    }

    if (transition) {
      emitForTask(saved, 'task:state-changed', { transition });
    }
    logger.info('Task cancelled', { taskId, sessionId: saved.sessionId });
    return { data: saved, changed: true };
  }

  function settlePendingExecution(correlationId, task) {
    const pending = pendingExecutions.get(correlationId);
    if (pending) {
      clearTimeout(pending.timer);
      pendingExecutions.delete(correlationId);
      pending.resolve(task);
    }
  }

  async function finalizeActionOutcome(task, outcome) {
    const record = {
      actionId: outcome.actionId,
      stepNumber: outcome.stepNumber ?? task.activeExecution?.stepNumber ?? 1,
      actionType: outcome.actionType ?? task.activeExecution?.actionType ?? null,
      status: outcome.status,
      verified: Boolean(outcome.verified),
      correlationId: outcome.correlationId,
      durationMs: outcome.durationMs ?? 0,
      details: outcome.details ?? null,
      error: outcome.error ?? null,
      executedAt: new Date().toISOString(),
    };

    const executedActions = [...(task.executedActions || []), record];

    let verifying = await persistTransition(
      task,
      TASK_LIFECYCLE_STATES.VERIFYING,
      `Verifying execution result (${record.status}) for action "${record.actionId}".`,
      {
        executedActions,
        activeExecution: null,
      }
    );

    // Uncertain or unverified success is never treated as SUCCESS
    const isVerifiedSuccess = record.status === 'SUCCESS' && record.verified === true;

    if (isVerifiedSuccess) {
      const nextIndex = Math.max(
        (verifying.currentActionIndex || 0) + 1,
        executedActions.filter((a) => a.status === 'SUCCESS').length
      );
      const ready = await persistTransition(
        verifying,
        TASK_LIFECYCLE_STATES.READY_FOR_EXECUTION,
        `Action "${record.actionId}" succeeded and verified. Task ready for next controlled step.`,
        {
          currentActionIndex: nextIndex,
          assistantMessage: `Executed step ${record.stepNumber} (${record.actionType || record.actionId}) successfully.`,
        }
      );
      settlePendingExecution(outcome.correlationId, ready);
      return ready;
    }

    const effectiveStatus =
      record.status === 'SUCCESS' && !record.verified ? 'UNKNOWN' : record.status;
    const errMsg =
      record.error?.message ||
      `Action "${record.actionId}" finished with status ${effectiveStatus}.`;
    const failed = await failTaskSafely(
      verifying,
      record.error?.code || `EXECUTION_${effectiveStatus}`,
      errMsg,
      { assistantMessage: errMsg }
    );
    settlePendingExecution(outcome.correlationId, failed);
    return failed;
  }

  async function dispatchNextAction({
    taskId,
    sessionId = null,
    actionId = null,
    timeoutMs = 15000,
  }) {
    const existing = await taskRepository.findByTaskId(taskId);
    if (!existing) {
      throw new AiServiceError(404, 'TASK_NOT_FOUND', `Task "${taskId}" was not found.`);
    }

    assertSessionAccess(existing, sessionId);
    const effectiveSessionId = existing.sessionId || sessionId;
    if (!effectiveSessionId) {
      throw new AiServiceError(
        400,
        'SESSION_REQUIRED',
        'An active extension sessionId is required to dispatch browser actions.'
      );
    }

    if (!hasSessionClients(effectiveSessionId)) {
      throw new AiServiceError(
        503,
        'EXTENSION_DISCONNECTED',
        'Chrome extension is not connected to the active session.'
      );
    }

    if (existing.activeExecution || existing.currentState === TASK_LIFECYCLE_STATES.EXECUTING) {
      throw new AiServiceError(
        409,
        'EXECUTION_IN_PROGRESS',
        'An action is already executing for this task.'
      );
    }

    if (existing.currentState === TASK_LIFECYCLE_STATES.AWAITING_APPROVAL) {
      throw new AiServiceError(
        403,
        'APPROVAL_REQUIRED',
        'Explicit user approval is required before executing this task.'
      );
    }

    if (existing.currentState !== TASK_LIFECYCLE_STATES.READY_FOR_EXECUTION) {
      applyStateTransition(
        existing,
        TASK_LIFECYCLE_STATES.EXECUTING,
        'Cannot dispatch action in current state.'
      );
    }

    const plan = existing.validatedActionPlan;
    const planHash = existing.riskAssessment?.integrity?.hash;
    if (!plan || !existing.riskAssessment?.valid || existing.completeness?.complete === false) {
      throw new AiServiceError(
        409,
        'PLAN_NOT_EXECUTABLE',
        'Task does not have a valid, complete action plan.'
      );
    }

    if (!verifyPlanIntegrity(plan, planHash)) {
      throw new AiServiceError(
        409,
        'PLAN_HASH_MISMATCH',
        'Stored action plan failed integrity verification.'
      );
    }

    const actions = plan.actions || [];
    const targetAction = actionId
      ? actions.find((a) => a.actionId === actionId)
      : actions[existing.currentActionIndex || 0];

    if (!targetAction) {
      throw new AiServiceError(
        409,
        'NO_PENDING_ACTIONS',
        'No pending action is available for dispatch.'
      );
    }

    if (
      (existing.executedActions || []).some(
        (a) => a.actionId === targetAction.actionId && a.status === 'SUCCESS'
      )
    ) {
      throw new AiServiceError(
        409,
        'DUPLICATE_ACTION_DISPATCH',
        `Action "${targetAction.actionId}" has already been executed.`
      );
    }

    // Mandatory safety & approval gate (APPROVED_FOR_REVIEW is never treated as user approval)
    const requiresExplicitApproval =
      Boolean(targetAction.requiresApproval) ||
      targetAction.riskLevel === 'HIGH' ||
      targetAction.riskLevel === 'CRITICAL';
    if (requiresExplicitApproval) {
      const approved =
        existing.approvalStatus === 'APPROVED' &&
        existing.approvalRecord?.approvedPlanHash === planHash &&
        Array.isArray(existing.approvalRecord?.approvedActionIds) &&
        existing.approvalRecord.approvedActionIds.includes(targetAction.actionId);

      if (!approved) {
        throw new AiServiceError(
          403,
          'APPROVAL_REQUIRED',
          `Action "${targetAction.actionId}" (${targetAction.riskLevel}) requires explicit user approval.`
        );
      }
    }

    const now = Date.now();
    const correlationId = `exec-${crypto.randomUUID()}`;
    const dispatchPayload = executionActionRequestSchema.parse({
      contractVersion: EXECUTION_CONTRACT_VERSION,
      correlationId,
      taskId: existing.taskId,
      sessionId: effectiveSessionId,
      planId: plan.planId,
      planHash,
      actionId: targetAction.actionId,
      stepNumber: targetAction.stepNumber,
      actionType: targetAction.actionType,
      parameters: targetAction.input ?? null,
      target: targetAction.target ?? null,
      expectedOutcome: targetAction.expectedOutcome,
      verificationCriteria: targetAction.verificationRequirement,
      riskLevel: targetAction.riskLevel,
      requiresApproval: Boolean(targetAction.requiresApproval),
      timestamp: new Date(now).toISOString(),
      expiresAt: new Date(now + timeoutMs).toISOString(),
    });

    const executingTask = await persistTransition(
      existing,
      TASK_LIFECYCLE_STATES.EXECUTING,
      `Dispatching action "${targetAction.actionId}" (${targetAction.actionType}).`,
      {
        activeExecution: {
          correlationId,
          actionId: targetAction.actionId,
          stepNumber: targetAction.stepNumber,
          actionType: targetAction.actionType,
          dispatchedAt: dispatchPayload.timestamp,
          expiresAt: dispatchPayload.expiresAt,
        },
        assistantMessage: `Executing step ${targetAction.stepNumber}: ${targetAction.description}`,
      }
    );

    const waitPromise = new Promise((resolve) => {
      const timer = setTimeout(async () => {
        pendingExecutions.delete(correlationId);
        try {
          const latest = await taskRepository.findByTaskId(taskId);
          if (
            latest &&
            latest.currentState === TASK_LIFECYCLE_STATES.EXECUTING &&
            latest.activeExecution?.correlationId === correlationId
          ) {
            const timedOut = await finalizeActionOutcome(latest, {
              correlationId,
              actionId: targetAction.actionId,
              stepNumber: targetAction.stepNumber,
              actionType: targetAction.actionType,
              status: 'TIMEOUT',
              verified: false,
              durationMs: timeoutMs,
              error: {
                code: 'EXECUTION_TIMEOUT',
                message: `Extension did not return an execution result within ${timeoutMs}ms.`,
              },
            });
            resolve(timedOut);
            return;
          }
          resolve(latest || executingTask);
        } catch {
          resolve(executingTask);
        }
      }, timeoutMs);
      if (typeof timer.unref === 'function') timer.unref();
      pendingExecutions.set(correlationId, { resolve, timer });
    });

    emitTaskEvent(
      effectiveSessionId,
      'execution:action-requested',
      dispatchPayload
    );

    const finalTask = await waitPromise;
    return { data: finalTask };
  }

  async function handleExecutionAccepted(payload) {
    const task = await taskRepository.findByTaskId(payload.taskId);
    if (!task) {
      throw new AiServiceError(404, 'TASK_NOT_FOUND', `Task "${payload.taskId}" not found.`);
    }
    assertSessionAccess(task, payload.sessionId);
    if (task.activeExecution?.correlationId !== payload.correlationId) {
      throw new AiServiceError(409, 'STALE_EXECUTION', 'Correlation ID does not match active execution.');
    }

    const updated = await taskRepository.save({
      ...task,
      activeExecution: {
        ...task.activeExecution,
        acceptedAt: payload.timestamp,
      },
    });
    return { data: updated };
  }

  async function handleExecutionRejected(payload) {
    const task = await taskRepository.findByTaskId(payload.taskId);
    if (!task) {
      throw new AiServiceError(404, 'TASK_NOT_FOUND', `Task "${payload.taskId}" not found.`);
    }
    assertSessionAccess(task, payload.sessionId);
    if (task.activeExecution?.correlationId !== payload.correlationId) {
      throw new AiServiceError(409, 'STALE_EXECUTION', 'Correlation ID does not match active execution.');
    }

    const finalized = await finalizeActionOutcome(task, {
      correlationId: payload.correlationId,
      actionId: payload.actionId,
      status: 'REJECTED',
      verified: false,
      durationMs: 0,
      error: {
        code: payload.reasonCode,
        message: payload.message,
      },
    });
    return { data: finalized };
  }

  async function handleExecutionResult(payload) {
    const task = await taskRepository.findByTaskId(payload.taskId);
    if (!task) {
      throw new AiServiceError(404, 'TASK_NOT_FOUND', `Task "${payload.taskId}" not found.`);
    }
    assertSessionAccess(task, payload.sessionId);
    if (task.activeExecution?.correlationId !== payload.correlationId) {
      throw new AiServiceError(409, 'STALE_EXECUTION', 'Correlation ID does not match active execution.');
    }

    const expectedHash = task.riskAssessment?.integrity?.hash;
    if (
      task.validatedActionPlan?.planId !== payload.planId ||
      expectedHash !== payload.planHash
    ) {
      throw new AiServiceError(409, 'PLAN_HASH_MISMATCH', 'Execution result planHash/planId mismatch.');
    }

    const finalized = await finalizeActionOutcome(task, payload);
    return { data: finalized };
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
    dispatchNextAction,
    handleExecutionAccepted,
    handleExecutionRejected,
    handleExecutionResult,
  };
}
