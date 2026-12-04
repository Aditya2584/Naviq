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
import { classifyExecutionFailure } from './failureClassifier.js';
import {
  RECOVERY_STRATEGIES,
  decideRecoveryStrategy,
} from './recoveryPolicyService.js';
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
  const activeAiControllers = new Map(); // taskId -> AbortController
  const pendingExecutions = new Map(); // correlationId -> { resolve, timer }
  const pendingObservations = new Map(); // correlationId -> { resolve, timer }
  const activeLoopTasks = new Set();

  async function observeActivePage(task, timeoutMs = 4000) {
    if (typeof deps.observePageContext === 'function') {
      try {
        return await deps.observePageContext(task);
      } catch {
        return null;
      }
    }
    if (!task?.sessionId || !hasSessionClients(task.sessionId)) {
      return null;
    }

    const correlationId = `obs-${crypto.randomUUID()}`;
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        pendingObservations.delete(correlationId);
        resolve(null);
      }, timeoutMs);
      if (typeof timer.unref === 'function') timer.unref();

      pendingObservations.set(correlationId, { resolve, timer });
      emitTaskEvent(task.sessionId, 'execution:observe-requested', {
        correlationId,
        taskId: task.taskId,
        sessionId: task.sessionId,
        timestamp: new Date().toISOString(),
      });
    });
  }

  async function handleObserveResult(payload) {
    const pending = pendingObservations.get(payload.correlationId);
    if (pending) {
      clearTimeout(pending.timer);
      pendingObservations.delete(payload.correlationId);
      pending.resolve(payload.success ? payload.pageContext ?? null : null);
    }
    return { data: { received: true } };
  }

  function computeExecutionProgress(task, executionStatusOverride = null) {
    const totalActions = task.validatedActionPlan?.actions?.length || 0;
    const executed = task.executedActions || [];
    const completedCount = executed.filter(
      (a) => a.status === 'SUCCESS' && a.verified
    ).length;
    const failedCount = executed.filter(
      (a) => a.status !== 'SUCCESS' || !a.verified
    ).length;
    const currentActionIndex = task.currentActionIndex ?? 0;
    const pendingCount = Math.max(0, totalActions - completedCount);
    const executionStatus =
      executionStatusOverride ||
      (task.currentState === TASK_LIFECYCLE_STATES.COMPLETED
        ? 'COMPLETED'
        : task.currentState === TASK_LIFECYCLE_STATES.FAILED
          ? 'FAILED'
          : task.currentState === TASK_LIFECYCLE_STATES.CANCELLED
            ? 'CANCELLED'
            : task.currentState === TASK_LIFECYCLE_STATES.AWAITING_APPROVAL
              ? 'AWAITING_APPROVAL'
              : task.pauseRequested
                ? 'PAUSED'
                : task.currentState === TASK_LIFECYCLE_STATES.EXECUTING ||
                    task.currentState === TASK_LIFECYCLE_STATES.VERIFYING
                  ? 'RUNNING'
                  : 'IDLE');

    return {
      totalActions,
      currentActionIndex,
      completedCount,
      failedCount,
      pendingCount,
      executionStatus,
      lastVerified:
        executed.length > 0 ? Boolean(executed[executed.length - 1].verified) : null,
    };
  }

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

  async function runPlanningAndValidation(task, intent, pageContext, aiOptions = {}) {
    if (aiOptions.signal?.aborted) {
      throw new AiServiceError(499, 'AI_CANCELLED', 'Task was cancelled before planning.');
    }

    let current = await persistTransition(
      task,
      TASK_LIFECYCLE_STATES.PLANNING,
      'Intent ready; generating browser action plan.',
      { intentUnderstanding: intent }
    );

    const planResult = await actionPlannerService.generateActionPlan(
      intent,
      pageContext,
      { taskId: task.taskId, signal: aiOptions.signal }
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
        validation,
        planHash: validation?.integrity?.hash || null,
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
      validation,
      planHash: validation?.integrity?.hash || null,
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
    const aiController = new AbortController();
    activeAiControllers.set(taskId, aiController);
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

      const intentResult = await intentService.understandIntent(instruction, {
        taskId,
        signal: aiController.signal,
      });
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

      task = await runPlanningAndValidation(task, intent, pageContext, {
        signal: aiController.signal,
      });
      return { data: task, meta: intentResult.meta };
    } catch (error) {
      const latestStored = await taskRepository.findByTaskId(taskId).catch(() => null);
      if (latestStored && isTerminalState(latestStored.currentState)) {
        throw error;
      }
      if (task && !isTerminalState(task.currentState) && error?.code !== 'AI_CANCELLED') {
        const code = error?.code || 'ORCHESTRATION_ERROR';
        const message =
          error instanceof AiServiceError
            ? error.message
            : 'Task orchestration failed.';
        await failTaskSafely(task, code, message);
      }
      throw error;
    } finally {
      activeAiControllers.delete(taskId);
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
    const aiController = new AbortController();
    activeAiControllers.set(taskId, aiController);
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
        response,
        { taskId, signal: aiController.signal }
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

      task = await runPlanningAndValidation(task, intent, pageContext, {
        signal: aiController.signal,
      });
      return { data: task, meta: clarifiedResult.meta };
    } catch (error) {
      const latestStored = await taskRepository.findByTaskId(taskId).catch(() => null);
      if (latestStored && isTerminalState(latestStored.currentState)) {
        throw error;
      }
      if (task && !isTerminalState(task.currentState) && error?.code !== 'AI_CANCELLED') {
        const code = error?.code || 'ORCHESTRATION_ERROR';
        const message =
          error instanceof AiServiceError
            ? error.message
            : 'Clarification processing failed.';
        await failTaskSafely(task, code, message);
      }
      throw error;
    } finally {
      activeAiControllers.delete(taskId);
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

    const activeAi = activeAiControllers.get(taskId);
    if (activeAi) {
      activeAi.abort();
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
    const totalActions = verifying.validatedActionPlan?.actions?.length || 0;

    if (isVerifiedSuccess) {
      const wasRecoveringAction = (verifying.recoveryHistory || []).some(
        (r) => r.actionId === record.actionId && r.status === 'ATTEMPTED'
      );
      if (wasRecoveringAction) {
        emitForTask(verifying, 'task:recovery-succeeded', {
          actionId: record.actionId,
          strategy: RECOVERY_STRATEGIES.RETRY_ACTION,
          message: 'Recovery succeeded; continuing the task.',
        });
      }

      const nextIndex = Math.max(
        (verifying.currentActionIndex || 0) + 1,
        executedActions.filter((a) => a.status === 'SUCCESS' && a.verified).length
      );
      const allCompleted = totalActions > 0 && nextIndex >= totalActions;

      if (allCompleted) {
        const progress = computeExecutionProgress(
          { ...verifying, currentActionIndex: nextIndex },
          'COMPLETED'
        );
        const completed = await persistTransition(
          verifying,
          TASK_LIFECYCLE_STATES.COMPLETED,
          `All ${totalActions} planned browser action(s) executed and verified.`,
          {
            currentActionIndex: nextIndex,
            pauseRequested: false,
            executionProgress: progress,
            assistantMessage: `Completed all ${totalActions} action(s) for "${verifying.intentUnderstanding?.goal || verifying.originalInstruction}".`,
          }
        );
        emitForTask(completed, 'execution:progress', { executionProgress: progress });
        emitForTask(completed, 'task:completed', {
          executionProgress: progress,
          executedActions: completed.executedActions,
          assistantMessage: completed.assistantMessage,
        });
        settlePendingExecution(outcome.correlationId, completed);
        return completed;
      }

      const nextExecStatus = verifying.pauseRequested ? 'PAUSED' : 'IDLE';
      const progress = computeExecutionProgress(
        { ...verifying, currentActionIndex: nextIndex },
        nextExecStatus
      );
      const ready = await persistTransition(
        verifying,
        TASK_LIFECYCLE_STATES.READY_FOR_EXECUTION,
        `Action "${record.actionId}" succeeded and verified. Task ready for next controlled step.`,
        {
          currentActionIndex: nextIndex,
          executionProgress: progress,
          assistantMessage: `Executed step ${record.stepNumber} (${record.actionType || record.actionId}) successfully.`,
        }
      );
      emitForTask(ready, 'execution:progress', { executionProgress: progress });
      settlePendingExecution(outcome.correlationId, ready);
      return ready;
    }

    const effectiveStatus =
      record.status === 'SUCCESS' && !record.verified ? 'UNKNOWN' : record.status;
    const failedAction =
      (verifying.validatedActionPlan?.actions || []).find(
        (a) => a.actionId === record.actionId
      ) || null;
    const classification = classifyExecutionFailure({
      action: failedAction,
      status: effectiveStatus,
      error: record.error,
      verified: record.verified,
    });
    const recoveryStats = verifying.recoveryStats || {
      replanCount: 0,
      retriesByAction: {},
    };
    const decision = outcome.allowRecovery
      ? decideRecoveryStrategy({
          classification,
          action: failedAction,
          recoveryStats,
        })
      : {
          strategy: RECOVERY_STRATEGIES.TERMINATE_FAILED,
          refreshObservation: false,
          reason: classification.message,
          userMessage: classification.message,
        };

    if (decision.strategy === RECOVERY_STRATEGIES.TERMINATE_FAILED) {
      const errMsg = record.error?.message || decision.userMessage;
      const failProgress = computeExecutionProgress(verifying, 'FAILED');
      const failed = await failTaskSafely(
        verifying,
        record.error?.code || classification.code || `EXECUTION_${effectiveStatus}`,
        errMsg,
        {
          assistantMessage: errMsg,
          executionProgress: failProgress,
          recoveryHistory: [
            ...(verifying.recoveryHistory || []),
            {
              actionId: record.actionId,
              category: classification.category,
              strategy: RECOVERY_STRATEGIES.TERMINATE_FAILED,
              status: 'FAILED',
              reason: decision.reason,
              timestamp: new Date().toISOString(),
            },
          ],
        }
      );
      emitForTask(failed, 'task:recovery-failed', {
        actionId: record.actionId,
        category: classification.category,
        reason: decision.reason,
        requiresUserIntervention: false,
        message: decision.userMessage,
      });
      emitForTask(failed, 'execution:progress', { executionProgress: failProgress });
      settlePendingExecution(outcome.correlationId, failed);
      return failed;
    }

    // Enter RECOVERING state
    let recovering = await persistTransition(
      verifying,
      TASK_LIFECYCLE_STATES.RECOVERING,
      decision.reason,
      {
        assistantMessage: decision.userMessage,
      }
    );
    emitForTask(recovering, 'task:recovery-started', {
      actionId: record.actionId,
      category: classification.category,
      strategy: decision.strategy,
      message: decision.userMessage,
    });

    const freshPageContext = decision.refreshObservation
      ? await observeActivePage(recovering)
      : null;

    if (decision.strategy === RECOVERY_STRATEGIES.REQUEST_CLARIFICATION) {
      const detailSuffix =
        record.error?.message && /multiple matching elements/i.test(record.error.message)
          ? ` ${record.error.message}`
          : '';
      const question = `Multiple targets matched step ${record.stepNumber} ("${failedAction?.description || record.actionId}").${detailSuffix} Please clarify which element to interact with.`;
      const prevIntent = recovering.intentUnderstanding || {};
      const updatedIntent = {
        ...prevIntent,
        status: 'NEEDS_CLARIFICATION',
        clarificationQuestions: [question],
      };
      const recEntry = {
        actionId: record.actionId,
        category: classification.category,
        strategy: RECOVERY_STRATEGIES.REQUEST_CLARIFICATION,
        status: 'USER_INTERVENTION_REQUIRED',
        reason: decision.reason,
        timestamp: new Date().toISOString(),
      };
      const clarifying = await persistTransition(
        recovering,
        TASK_LIFECYCLE_STATES.NEEDS_CLARIFICATION,
        decision.reason,
        {
          intentUnderstanding: updatedIntent,
          recoveryHistory: [...(recovering.recoveryHistory || []), recEntry],
          assistantMessage: decision.userMessage,
        }
      );
      emitForTask(clarifying, 'task:clarification-required', {
        clarificationQuestions: [question],
        assistantMessage: decision.userMessage,
      });
      emitForTask(clarifying, 'task:recovery-failed', {
        actionId: record.actionId,
        category: classification.category,
        reason: decision.reason,
        requiresUserIntervention: true,
        message: decision.userMessage,
      });
      settlePendingExecution(outcome.correlationId, clarifying);
      return clarifying;
    }

    if (decision.strategy === RECOVERY_STRATEGIES.REQUIRE_APPROVAL) {
      const recEntry = {
        actionId: record.actionId,
        category: classification.category,
        strategy: RECOVERY_STRATEGIES.REQUIRE_APPROVAL,
        status: 'USER_INTERVENTION_REQUIRED',
        reason: decision.reason,
        timestamp: new Date().toISOString(),
      };
      const awaiting = await persistTransition(
        recovering,
        TASK_LIFECYCLE_STATES.AWAITING_APPROVAL,
        decision.reason,
        {
          approvalStatus: 'PENDING',
          recoveryHistory: [...(recovering.recoveryHistory || []), recEntry],
          assistantMessage: decision.userMessage,
        }
      );
      emitForTask(awaiting, 'task:approval-required', {
        approvalRequirements: awaiting.riskAssessment?.approvalRequirements || null,
        assistantMessage: decision.userMessage,
      });
      emitForTask(awaiting, 'task:recovery-failed', {
        actionId: record.actionId,
        category: classification.category,
        reason: decision.reason,
        requiresUserIntervention: true,
        message: decision.userMessage,
      });
      settlePendingExecution(outcome.correlationId, awaiting);
      return awaiting;
    }

    if (decision.strategy === RECOVERY_STRATEGIES.RETRY_ACTION) {
      const nextRetries = {
        ...(recoveryStats.retriesByAction || {}),
        [record.actionId]: ((recoveryStats.retriesByAction || {})[record.actionId] || 0) + 1,
      };
      const nextStats = { ...recoveryStats, retriesByAction: nextRetries };
      const recEntry = {
        actionId: record.actionId,
        category: classification.category,
        strategy: RECOVERY_STRATEGIES.RETRY_ACTION,
        status: 'ATTEMPTED',
        attemptNumber: nextRetries[record.actionId],
        reason: decision.reason,
        timestamp: new Date().toISOString(),
      };
      const retryProgress = computeExecutionProgress(recovering, 'RECOVERING');
      const readyRetry = await persistTransition(
        recovering,
        TASK_LIFECYCLE_STATES.READY_FOR_EXECUTION,
        'Target refreshed; retrying failed action once.',
        {
          recoveryStats: nextStats,
          recoveryHistory: [...(recovering.recoveryHistory || []), recEntry],
          executionProgress: retryProgress,
          assistantMessage: 'Target refreshed; retrying the action.',
        }
      );
      emitForTask(readyRetry, 'task:recovery-attempted', {
        actionId: record.actionId,
        strategy: RECOVERY_STRATEGIES.RETRY_ACTION,
        attemptNumber: nextRetries[record.actionId],
        message: 'Target refreshed; retrying the action.',
      });
      settlePendingExecution(outcome.correlationId, readyRetry);
      return readyRetry;
    }

    // RECOVERY_STRATEGIES.REPLAN_TASK (max 1 per task)
    if (decision.refreshObservation && !freshPageContext) {
      const failedObs = await failTaskSafely(
        recovering,
        'OBSERVATION_UNAVAILABLE',
        'Unable to observe the active page for recovery replanning.'
      );
      emitForTask(failedObs, 'task:recovery-failed', {
        actionId: record.actionId,
        category: classification.category,
        reason: 'Fresh page observation was unavailable for replanning.',
        requiresUserIntervention: false,
        message: 'Could not inspect the active page to replan safely.',
      });
      settlePendingExecution(outcome.correlationId, failedObs);
      return failedObs;
    }

    const nextStats = {
      ...recoveryStats,
      replanCount: (recoveryStats.replanCount || 0) + 1,
    };
    const recEntry = {
      actionId: record.actionId,
      category: classification.category,
      strategy: RECOVERY_STRATEGIES.REPLAN_TASK,
      status: 'ATTEMPTED',
      attemptNumber: nextStats.replanCount,
      reason: decision.reason,
      timestamp: new Date().toISOString(),
    };
    emitForTask(recovering, 'task:recovery-attempted', {
      actionId: record.actionId,
      strategy: RECOVERY_STRATEGIES.REPLAN_TASK,
      attemptNumber: nextStats.replanCount,
      message: 'Refreshing context and replanning remaining steps.',
    });

    const replanController = new AbortController();
    activeAiControllers.set(recovering.taskId, replanController);
    try {
      const replannedTask = await runPlanningAndValidation(
        {
          ...recovering,
          currentActionIndex: 0,
          executedActions: [],
          recoveryStats: nextStats,
          recoveryHistory: [...(recovering.recoveryHistory || []), recEntry],
        },
        recovering.intentUnderstanding,
        freshPageContext,
        { signal: replanController.signal }
      );
      if (replannedTask.currentState === TASK_LIFECYCLE_STATES.READY_FOR_EXECUTION) {
        emitForTask(replannedTask, 'task:recovery-succeeded', {
          actionId: record.actionId,
          strategy: RECOVERY_STRATEGIES.REPLAN_TASK,
          message: 'Recovery replanning succeeded; continuing the task.',
        });
      }
      settlePendingExecution(outcome.correlationId, replannedTask);
      return replannedTask;
    } catch (replanErr) {
      const latestStored = await taskRepository.findByTaskId(recovering.taskId).catch(() => null);
      if (latestStored && isTerminalState(latestStored.currentState)) {
        settlePendingExecution(outcome.correlationId, latestStored);
        return latestStored;
      }
      // Preserve existing validated plan & execution records if replanning fails (e.g., AI timeout)
      const failed = await failTaskSafely(
        {
          ...recovering,
          recoveryStats: nextStats,
          recoveryHistory: [...(recovering.recoveryHistory || []), recEntry],
        },
        replanErr?.code || 'RECOVERY_REPLAN_FAILED',
        replanErr?.message || 'Recovery replanning failed.'
      );
      emitForTask(failed, 'task:recovery-failed', {
        actionId: record.actionId,
        category: classification.category,
        reason: 'Recovery replanning failed.',
        requiresUserIntervention: false,
        message: failed.error?.message || 'Recovery replanning failed.',
      });
      settlePendingExecution(outcome.correlationId, failed);
      return failed;
    } finally {
      activeAiControllers.delete(recovering.taskId);
    }
  }

  async function dispatchNextAction({
    taskId,
    sessionId = null,
    actionId = null,
    timeoutMs = 15000,
    allowRecovery = false,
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
        (a) => a.actionId === targetAction.actionId && a.status === 'SUCCESS' && a.verified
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
      taskContext: {
        originalInstruction: existing.originalInstruction || null,
        goal: existing.intentUnderstanding?.goal || null,
        actionDescription: targetAction.description || null,
        constraints: Array.isArray(existing.intentUnderstanding?.constraints)
          ? existing.intentUnderstanding.constraints
              .map((c) => c?.value || c?.raw || '')
              .filter(Boolean)
              .slice(0, 10)
          : [],
      },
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
          allowRecovery,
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
              allowRecovery,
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

    const finalized = await finalizeActionOutcome(task, {
      ...payload,
      allowRecovery: Boolean(task.activeExecution?.allowRecovery),
    });
    return { data: finalized };
  }

  async function runSequentialExecution({
    taskId,
    sessionId = null,
    perActionTimeoutMs = 15000,
  }) {
    if (activeLoopTasks.has(taskId)) {
      throw new AiServiceError(
        409,
        'EXECUTION_IN_PROGRESS',
        'Sequential execution loop is already running for this task.'
      );
    }

    const initial = await taskRepository.findByTaskId(taskId);
    if (!initial) {
      throw new AiServiceError(404, 'TASK_NOT_FOUND', `Task "${taskId}" was not found.`);
    }
    assertSessionAccess(initial, sessionId);

    const effectiveSessionId = initial.sessionId || sessionId;
    if (!effectiveSessionId) {
      throw new AiServiceError(
        400,
        'SESSION_REQUIRED',
        'An active extension sessionId is required for sequential execution.'
      );
    }
    if (!hasSessionClients(effectiveSessionId)) {
      throw new AiServiceError(
        503,
        'EXTENSION_DISCONNECTED',
        'Chrome extension is not connected to the active session.'
      );
    }
    if (initial.currentState !== TASK_LIFECYCLE_STATES.READY_FOR_EXECUTION) {
      applyStateTransition(
        initial,
        TASK_LIFECYCLE_STATES.EXECUTING,
        'Task is not ready for sequential execution.'
      );
    }

    activeLoopTasks.add(taskId);
    try {
      while (true) {
        const latest = await taskRepository.findByTaskId(taskId);
        if (!latest || isTerminalState(latest.currentState)) {
          break;
        }

        if (latest.pauseRequested) {
          const pausedProgress = computeExecutionProgress(latest, 'PAUSED');
          const paused = await taskRepository.save({
            ...latest,
            pauseRequested: false,
            executionProgress: pausedProgress,
            assistantMessage: 'Execution paused cleanly. Ready to resume.',
          });
          emitForTask(paused, 'execution:progress', { executionProgress: pausedProgress });
          emitForTask(paused, 'task:state-changed', {
            executionProgress: pausedProgress,
          });
          break;
        }

        const actions = latest.validatedActionPlan?.actions || [];
        const idx = latest.currentActionIndex || 0;
        if (idx >= actions.length) {
          break;
        }

        const nextAction = actions[idx];
        const planHash = latest.riskAssessment?.integrity?.hash;
        const needsApproval =
          Boolean(nextAction.requiresApproval) ||
          nextAction.riskLevel === 'HIGH' ||
          nextAction.riskLevel === 'CRITICAL';
        if (needsApproval) {
          const approved =
            latest.approvalStatus === 'APPROVED' &&
            latest.approvalRecord?.approvedPlanHash === planHash &&
            Array.isArray(latest.approvalRecord?.approvedActionIds) &&
            latest.approvalRecord.approvedActionIds.includes(nextAction.actionId);

          if (!approved) {
            const approvalProgress = computeExecutionProgress(
              latest,
              'AWAITING_APPROVAL'
            );
            const awaiting = await persistTransition(
              latest,
              TASK_LIFECYCLE_STATES.AWAITING_APPROVAL,
              `Step ${nextAction.stepNumber} (${nextAction.riskLevel}) requires explicit user approval.`,
              {
                approvalStatus: 'PENDING',
                executionProgress: approvalProgress,
                assistantMessage: `Paused before step ${nextAction.stepNumber}: explicit approval required.`,
              }
            );
            emitForTask(awaiting, 'execution:progress', {
              executionProgress: approvalProgress,
            });
            emitForTask(awaiting, 'task:approval-required', {
              approvalRequirements: latest.riskAssessment?.approvalRequirements || null,
              assistantMessage: awaiting.assistantMessage,
            });
            break;
          }
        }

        const runningProgress = computeExecutionProgress(latest, 'RUNNING');
        emitForTask(latest, 'execution:progress', {
          executionProgress: runningProgress,
        });

        const stepResult = await dispatchNextAction({
          taskId,
          sessionId: effectiveSessionId,
          timeoutMs: perActionTimeoutMs,
          allowRecovery: true,
        });

        const afterStep = stepResult.data;
        if (
          !afterStep ||
          afterStep.currentState !== TASK_LIFECYCLE_STATES.READY_FOR_EXECUTION
        ) {
          break;
        }

        // Refresh page observation after navigation or trigger clicks when remaining steps exist
        const lastExecuted = afterStep.executedActions?.[afterStep.executedActions.length - 1];
        const hasRemainingSteps = (afterStep.currentActionIndex || 0) < actions.length;
        const isMaterialPageChange =
          lastExecuted?.status === 'SUCCESS' &&
          (lastExecuted.actionType === 'NAVIGATE' ||
            lastExecuted.actionType === 'BACK' ||
            lastExecuted.actionType === 'FORWARD' ||
            lastExecuted.actionType === 'RELOAD' ||
            (lastExecuted.actionType === 'CLICK' &&
              /\b(search|menu|dialog|modal|expand|open)\b/i.test(nextAction?.description || '')));

        const shouldProactivelyObserve =
          hasRemainingSteps &&
          isMaterialPageChange &&
          (deps.enablePostActionObservation === true ||
            (typeof deps.observePageContext !== 'function' && config?.env !== 'test'));

        if (shouldProactivelyObserve) {
          const freshCtx = await observeActivePage(
            afterStep,
            deps.postActionObserveTimeoutMs ?? 2000
          );
          if (freshCtx) {
            await taskRepository.save({
              ...afterStep,
              lastObservedContext: freshCtx,
            });
          }
        }

        if (afterStep.pauseRequested) {
          const pausedProgress = computeExecutionProgress(afterStep, 'PAUSED');
          const paused = await taskRepository.save({
            ...afterStep,
            pauseRequested: false,
            executionProgress: pausedProgress,
            assistantMessage: `Paused after step ${afterStep.currentActionIndex} of ${actions.length}.`,
          });
          emitForTask(paused, 'execution:progress', { executionProgress: pausedProgress });
          emitForTask(paused, 'task:state-changed', {
            executionProgress: pausedProgress,
          });
          break;
        }
      }

      const finalTask = await taskRepository.findByTaskId(taskId);
      return { data: finalTask };
    } finally {
      activeLoopTasks.delete(taskId);
    }
  }

  async function pauseExecution({
    taskId,
    sessionId = null,
    reason = 'Execution paused by user.',
  }) {
    const existing = await taskRepository.findByTaskId(taskId);
    if (!existing) {
      throw new AiServiceError(404, 'TASK_NOT_FOUND', `Task "${taskId}" was not found.`);
    }
    assertSessionAccess(existing, sessionId);

    if (isTerminalState(existing.currentState)) {
      applyStateTransition(
        existing,
        TASK_LIFECYCLE_STATES.READY_FOR_EXECUTION,
        'Cannot pause a completed, failed, or cancelled task.'
      );
    }

    const statusLabel =
      existing.currentState === TASK_LIFECYCLE_STATES.READY_FOR_EXECUTION
        ? 'PAUSED'
        : 'PAUSING';
    const progress = computeExecutionProgress(existing, statusLabel);
    const saved = await taskRepository.save({
      ...existing,
      pauseRequested: true,
      executionProgress: progress,
      assistantMessage: reason,
    });

    emitForTask(saved, 'execution:progress', { executionProgress: progress });
    emitForTask(saved, 'task:state-changed', { executionProgress: progress });
    return { data: saved };
  }

  async function resumeExecution({
    taskId,
    sessionId = null,
    perActionTimeoutMs = 15000,
  }) {
    const existing = await taskRepository.findByTaskId(taskId);
    if (!existing) {
      throw new AiServiceError(404, 'TASK_NOT_FOUND', `Task "${taskId}" was not found.`);
    }
    assertSessionAccess(existing, sessionId);

    if (existing.currentState !== TASK_LIFECYCLE_STATES.READY_FOR_EXECUTION) {
      applyStateTransition(
        existing,
        TASK_LIFECYCLE_STATES.EXECUTING,
        'Task cannot be resumed in its current state.'
      );
    }

    await taskRepository.save({
      ...existing,
      pauseRequested: false,
      executionProgress: computeExecutionProgress(existing, 'RUNNING'),
    });

    return runSequentialExecution({ taskId, sessionId, perActionTimeoutMs });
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
    runSequentialExecution,
    pauseExecution,
    resumeExecution,
    handleExecutionAccepted,
    handleExecutionRejected,
    handleExecutionResult,
    handleObserveResult,
  };
}
