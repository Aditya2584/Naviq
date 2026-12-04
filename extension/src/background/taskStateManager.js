/**
 * Background-owned AI Task State Manager for Naviq.
 * Persists task state in chrome.storage.local so popup closure and MV3 worker restarts
 * do not lose task context, clarification questions, or validated plans.
 */

import { MESSAGE_TYPES, SOCKET_EVENTS } from '../shared/messages.js';
import {
  cancelOrchestratedTask,
  clarifyOrchestratedTask,
  executeNextOrchestratedAction,
  executeSequentialOrchestratedPlan,
  pauseOrchestratedExecution,
  resumeOrchestratedExecution,
  submitOrchestratedTask,
} from '../services/backendApi.js';
import { getActiveSessionId } from './backendSocketManager.js';

export const TASK_STORAGE_KEY = 'naviq_active_task';

export const TASK_STATES = {
  IDLE: 'IDLE',
  SUBMITTING: 'SUBMITTING',
  RECEIVED: 'RECEIVED',
  UNDERSTANDING: 'UNDERSTANDING',
  NEEDS_CLARIFICATION: 'NEEDS_CLARIFICATION',
  PLANNING: 'PLANNING',
  VALIDATING: 'VALIDATING',
  AWAITING_APPROVAL: 'AWAITING_APPROVAL',
  READY_FOR_EXECUTION: 'READY_FOR_EXECUTION',
  EXECUTING: 'EXECUTING',
  VERIFYING: 'VERIFYING',
  RECOVERING: 'RECOVERING',
  INCOMPLETE: 'INCOMPLETE',
  COMPLETED: 'COMPLETED',
  FAILED: 'FAILED',
  CANCELLED: 'CANCELLED',
};

const EMPTY_TASK_STATE = {
  taskId: null,
  sessionId: null,
  instruction: '',
  status: TASK_STATES.IDLE,
  approvalStatus: 'NOT_REQUIRED',
  assistantMessage: null,
  intent: null,
  clarificationQuestions: [],
  plan: null,
  validation: null,
  completeness: null,
  currentActionIndex: 0,
  executedActions: [],
  executionProgress: null,
  lastExecutionResult: null,
  recoveryStatus: null,
  transitionHistory: [],
  meta: null,
  error: null,
  updatedAt: null,
};

let inMemoryTaskState = { ...EMPTY_TASK_STATE };
let isProcessing = false;
let stateMutationQueue = Promise.resolve();

const TERMINAL_TASK_STATES = new Set([
  TASK_STATES.COMPLETED,
  TASK_STATES.FAILED,
  TASK_STATES.CANCELLED,
]);

const STATE_ORDER_RANK = {
  [TASK_STATES.IDLE]: 0,
  [TASK_STATES.SUBMITTING]: 1,
  [TASK_STATES.RECEIVED]: 2,
  [TASK_STATES.UNDERSTANDING]: 3,
  [TASK_STATES.PLANNING]: 4,
  [TASK_STATES.VALIDATING]: 5,
  [TASK_STATES.NEEDS_CLARIFICATION]: 6,
  [TASK_STATES.AWAITING_APPROVAL]: 6,
  [TASK_STATES.READY_FOR_EXECUTION]: 7,
  [TASK_STATES.EXECUTING]: 8,
  [TASK_STATES.VERIFYING]: 9,
  [TASK_STATES.RECOVERING]: 9,
  [TASK_STATES.INCOMPLETE]: 10,
  [TASK_STATES.COMPLETED]: 11,
  [TASK_STATES.FAILED]: 11,
  [TASK_STATES.CANCELLED]: 11,
};

function enqueueStateMutation(fn) {
  const run = stateMutationQueue.then(fn, fn);
  stateMutationQueue = run.catch(() => {});
  return run;
}

function mergeTransitionHistory(existing = [], incomingTransition = null) {
  if (!incomingTransition) return existing;
  const alreadyPresent = existing.some(
    (t) =>
      t.fromState === incomingTransition.fromState &&
      t.toState === incomingTransition.toState &&
      t.timestamp === incomingTransition.timestamp
  );
  return alreadyPresent ? existing : [...existing, incomingTransition];
}

function cloneState(state) {
  return structuredClone(state);
}

function broadcastTaskState(state) {
  if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) return;
  try {
    chrome.runtime.sendMessage(
      {
        type: MESSAGE_TYPES.TASK_STATE_UPDATED,
        payload: cloneState(state),
      },
      () => {
        void chrome.runtime.lastError;
      }
    );
  } catch {
    // Ignore when popup is closed
  }
}

async function persistTaskState(nextState, storage = globalThis.chrome?.storage?.local) {
  inMemoryTaskState = {
    ...nextState,
    updatedAt: new Date().toISOString(),
  };

  if (storage?.set) {
    try {
      await storage.set({ [TASK_STORAGE_KEY]: inMemoryTaskState });
    } catch {
      // Non-fatal storage error
    }
  }

  broadcastTaskState(inMemoryTaskState);
  return cloneState(inMemoryTaskState);
}

export async function getActiveTaskState(storage = globalThis.chrome?.storage?.local) {
  if (storage?.get) {
    try {
      const stored = await storage.get(TASK_STORAGE_KEY);
      if (stored?.[TASK_STORAGE_KEY]) {
        inMemoryTaskState = stored[TASK_STORAGE_KEY];
      }
    } catch {
      // Fall back to in-memory state
    }
  }
  return cloneState(inMemoryTaskState);
}

export async function recoverTaskStateOnStartup(
  storage = globalThis.chrome?.storage?.local
) {
  const current = await getActiveTaskState(storage);
  if (current.status === TASK_STATES.SUBMITTING && !isProcessing) {
    return persistTaskState(
      {
        ...current,
        status: TASK_STATES.FAILED,
        error: 'Extension service worker restarted while processing. Please retry your task.',
      },
      storage
    );
  }
  if (
    (current.status === TASK_STATES.EXECUTING ||
      current.status === TASK_STATES.VERIFYING) &&
    !isProcessing
  ) {
    return persistTaskState(
      {
        ...current,
        status: TASK_STATES.FAILED,
        error:
          'Extension service worker restarted during action execution. Execution stopped safely.',
      },
      storage
    );
  }
  return current;
}

export async function resetActiveTaskState(storage = globalThis.chrome?.storage?.local) {
  isProcessing = false;
  if (storage?.remove) {
    try {
      await storage.remove(TASK_STORAGE_KEY);
    } catch {
      // Ignore
    }
  }
  inMemoryTaskState = { ...EMPTY_TASK_STATE };
  broadcastTaskState(inMemoryTaskState);
  return cloneState(inMemoryTaskState);
}

export async function handleSubmitTask(
  { instruction, pageContext = null },
  deps = {}
) {
  const trimmed = typeof instruction === 'string' ? instruction.trim() : '';
  if (!trimmed) {
    return {
      success: false,
      data: await getActiveTaskState(deps.storage),
      error: 'Task instruction cannot be empty.',
    };
  }

  if (isProcessing) {
    return {
      success: false,
      data: await getActiveTaskState(deps.storage),
      error: 'A task request is already being processed. Please wait.',
    };
  }

  isProcessing = true;
  const submitFn = deps.submitAiTask || submitOrchestratedTask;
  const sessionId =
    deps.sessionId !== undefined ? deps.sessionId : await getActiveSessionId();
  const taskId =
    typeof crypto !== 'undefined' && crypto.randomUUID
      ? `task-${crypto.randomUUID()}`
      : `task-${Date.now()}`;

  try {
    await enqueueStateMutation(() =>
      persistTaskState(
        {
          ...EMPTY_TASK_STATE,
          taskId,
          sessionId,
          instruction: trimmed,
          status: TASK_STATES.SUBMITTING,
        },
        deps.storage
      )
    );

    const apiRes = await submitFn({
      taskId,
      sessionId,
      instruction: trimmed,
      pageContext,
    });

    if (!apiRes.success || !apiRes.data) {
      const failedState = await persistTaskState(
        {
          ...inMemoryTaskState,
          status: TASK_STATES.FAILED,
          error: apiRes.error || 'Failed to process task.',
        },
        deps.storage
      );
      return { success: false, data: failedState, error: failedState.error };
    }

    const result = apiRes.data;
    const resolvedStatus =
      result.currentState || result.status || TASK_STATES.READY_FOR_EXECUTION;
    const resolvedIntent = result.intentUnderstanding || result.intent || null;
    const resolvedPlan = result.validatedActionPlan || result.plan || null;
    const resolvedValidation = result.riskAssessment || result.validation || null;
    const resolvedCompleteness =
      result.completeness || resolvedValidation?.completeness || null;
    const resolvedQuestions =
      result.clarificationQuestions ||
      resolvedIntent?.clarificationQuestions ||
      [];
    const resolvedError =
      result.error?.message ||
      (resolvedStatus === TASK_STATES.FAILED
        ? result.assistantMessage || 'Task could not be planned.'
        : null);

    const nextState = await enqueueStateMutation(async () => {
      const latest = await getActiveTaskState(deps.storage);
      if (latest.taskId && latest.taskId !== (result.taskId || taskId)) {
        return latest;
      }
      return persistTaskState(
        {
          ...latest,
          taskId: result.taskId || taskId,
          sessionId: result.sessionId ?? sessionId ?? latest.sessionId,
          instruction: trimmed,
          status: resolvedStatus,
          approvalStatus: result.approvalStatus || latest.approvalStatus || 'NOT_REQUIRED',
          assistantMessage: result.assistantMessage || latest.assistantMessage || null,
          intent: resolvedIntent ?? latest.intent ?? null,
          clarificationQuestions:
            resolvedQuestions.length > 0
              ? resolvedQuestions
              : latest.clarificationQuestions || [],
          plan: resolvedPlan ?? latest.plan ?? null,
          validation: resolvedValidation ?? latest.validation ?? null,
          completeness: resolvedCompleteness ?? latest.completeness ?? null,
          currentActionIndex:
            result.currentActionIndex ?? latest.currentActionIndex ?? 0,
          executedActions:
            Array.isArray(result.executedActions) && result.executedActions.length > 0
              ? result.executedActions
              : latest.executedActions || [],
          lastExecutionResult:
            Array.isArray(result.executedActions) && result.executedActions.length > 0
              ? result.executedActions[result.executedActions.length - 1]
              : latest.lastExecutionResult ?? null,
          transitionHistory:
            Array.isArray(result.transitionHistory) && result.transitionHistory.length > 0
              ? result.transitionHistory
              : latest.transitionHistory || [],
          meta: apiRes.meta || latest.meta || null,
          error: resolvedError,
        },
        deps.storage
      );
    });

    return {
      success: nextState.status !== TASK_STATES.FAILED,
      data: nextState,
      error: nextState.error,
    };
  } finally {
    isProcessing = false;
  }
}

export async function handleClarifyTask(
  { response, pageContext = null },
  deps = {}
) {
  const trimmedResponse = typeof response === 'string' ? response.trim() : '';
  if (!trimmedResponse) {
    return {
      success: false,
      data: await getActiveTaskState(deps.storage),
      error: 'Clarification response cannot be empty.',
    };
  }

  if (isProcessing) {
    return {
      success: false,
      data: await getActiveTaskState(deps.storage),
      error: 'A task request is already being processed. Please wait.',
    };
  }

  const current = await getActiveTaskState(deps.storage);
  if (!current.taskId || !current.intent) {
    return {
      success: false,
      data: current,
      error: 'No active task requiring clarification.',
    };
  }

  isProcessing = true;
  const clarifyFn = deps.clarifyAiTask || clarifyOrchestratedTask;
  const sessionId =
    deps.sessionId !== undefined
      ? deps.sessionId
      : current.sessionId ?? (await getActiveSessionId());

  try {
    await persistTaskState(
      {
        ...current,
        status: TASK_STATES.SUBMITTING,
        error: null,
      },
      deps.storage
    );

    const apiRes = await clarifyFn({
      taskId: current.taskId,
      sessionId,
      intent: current.intent,
      response: trimmedResponse,
      pageContext,
    });

    if (!apiRes.success || !apiRes.data) {
      // Preserve intent so the user can retry clarification
      const failedState = await persistTaskState(
        {
          ...current,
          status: TASK_STATES.NEEDS_CLARIFICATION,
          error: apiRes.error || 'Failed to submit clarification.',
        },
        deps.storage
      );
      return { success: false, data: failedState, error: failedState.error };
    }

    const result = apiRes.data;
    const resolvedStatus =
      result.currentState || result.status || TASK_STATES.READY_FOR_EXECUTION;
    const resolvedIntent =
      result.intentUnderstanding || result.intent || current.intent;
    const resolvedPlan = result.validatedActionPlan || result.plan || null;
    const resolvedValidation = result.riskAssessment || result.validation || null;
    const resolvedCompleteness =
      result.completeness || resolvedValidation?.completeness || null;
    const resolvedQuestions =
      result.clarificationQuestions ||
      resolvedIntent?.clarificationQuestions ||
      [];
    const resolvedError =
      result.error?.message ||
      (resolvedStatus === TASK_STATES.FAILED
        ? result.assistantMessage || 'Task could not be planned.'
        : null);

    const nextState = await enqueueStateMutation(async () => {
      const latest = await getActiveTaskState(deps.storage);
      return persistTaskState(
        {
          ...latest,
          taskId: result.taskId || current.taskId,
          sessionId: result.sessionId ?? sessionId ?? latest.sessionId,
          instruction: current.instruction,
          status: resolvedStatus,
          approvalStatus:
            result.approvalStatus || latest.approvalStatus || current.approvalStatus || 'NOT_REQUIRED',
          assistantMessage: result.assistantMessage || latest.assistantMessage || null,
          intent: resolvedIntent ?? latest.intent,
          clarificationQuestions: resolvedQuestions,
          plan: resolvedPlan ?? latest.plan ?? null,
          validation: resolvedValidation ?? latest.validation ?? null,
          completeness: resolvedCompleteness ?? latest.completeness ?? null,
          transitionHistory:
            Array.isArray(result.transitionHistory) && result.transitionHistory.length > 0
              ? result.transitionHistory
              : latest.transitionHistory || current.transitionHistory || [],
          meta: apiRes.meta || latest.meta || null,
          error: resolvedError,
        },
        deps.storage
      );
    });

    return {
      success: nextState.status !== TASK_STATES.FAILED,
      data: nextState,
      error: nextState.error,
    };
  } finally {
    isProcessing = false;
  }
}

export async function handleCancelTask(
  { reason = 'Cancelled by user.' } = {},
  deps = {}
) {
  const current = await getActiveTaskState(deps.storage);
  if (!current.taskId) {
    return {
      success: false,
      data: current,
      error: 'No active task to cancel.',
    };
  }

  const cancelFn = deps.cancelTask || cancelOrchestratedTask;
  const sessionId =
    deps.sessionId !== undefined
      ? deps.sessionId
      : current.sessionId ?? (await getActiveSessionId());

  const apiRes = await cancelFn({
    taskId: current.taskId,
    sessionId,
    reason,
  });

  if (!apiRes.success || !apiRes.data) {
    return {
      success: false,
      data: current,
      error: apiRes.error || 'Failed to cancel task.',
    };
  }

  const result = apiRes.data;
  const nextState = await persistTaskState(
    {
      ...current,
      status: result.currentState || TASK_STATES.CANCELLED,
      assistantMessage: result.assistantMessage || reason,
      transitionHistory: result.transitionHistory || current.transitionHistory || [],
      error: null,
    },
    deps.storage
  );

  return {
    success: true,
    data: nextState,
    error: null,
  };
}

export async function recordLocalExecutionOutcome(
  resultPayload,
  storage = globalThis.chrome?.storage?.local
) {
  return enqueueStateMutation(async () => {
    const current = await getActiveTaskState(storage);
    if (!current.taskId || current.taskId !== resultPayload?.taskId) {
      return current;
    }
    if (
      current.sessionId &&
      resultPayload?.sessionId &&
      current.sessionId !== resultPayload.sessionId
    ) {
      return current;
    }
    const executedActions = [...(current.executedActions || []), resultPayload];
    return persistTaskState(
      {
        ...current,
        executedActions,
        lastExecutionResult: resultPayload,
      },
      storage
    );
  });
}

export async function handleExecuteNextAction(
  { actionId = null, timeoutMs = 15000 } = {},
  deps = {}
) {
  const current = await getActiveTaskState(deps.storage);
  if (!current.taskId) {
    return {
      success: false,
      data: current,
      error: 'No active task to execute.',
    };
  }

  const executeFn = deps.executeNextAction || executeNextOrchestratedAction;
  const sessionId =
    deps.sessionId !== undefined
      ? deps.sessionId
      : current.sessionId ?? (await getActiveSessionId());

  const apiRes = await executeFn({
    taskId: current.taskId,
    sessionId,
    actionId,
    timeoutMs,
  });

  if (!apiRes.success || !apiRes.data) {
    const failed = await persistTaskState(
      {
        ...current,
        error: apiRes.error || 'Failed to execute action.',
      },
      deps.storage
    );
    return {
      success: false,
      data: failed,
      error: failed.error,
    };
  }

  const result = apiRes.data;
  const executedActions = result.executedActions || current.executedActions || [];
  const lastExecutionResult =
    executedActions.length > 0
      ? executedActions[executedActions.length - 1]
      : current.lastExecutionResult;

  const nextState = await persistTaskState(
    {
      ...current,
      status: result.currentState || current.status,
      approvalStatus: result.approvalStatus || current.approvalStatus,
      currentActionIndex: result.currentActionIndex ?? current.currentActionIndex ?? 0,
      executedActions,
      executionProgress: result.executionProgress ?? current.executionProgress ?? null,
      lastExecutionResult,
      assistantMessage: result.assistantMessage || current.assistantMessage,
      transitionHistory: result.transitionHistory || current.transitionHistory || [],
      error: result.error?.message || null,
    },
    deps.storage
  );

  return {
    success: nextState.status !== TASK_STATES.FAILED,
    data: nextState,
    error: nextState.error,
  };
}

async function runPlanLoopAction(actionFn, deps = {}) {
  const current = await getActiveTaskState(deps.storage);
  if (!current.taskId) {
    return {
      success: false,
      data: current,
      error: 'No active task to execute.',
    };
  }

  const sessionId =
    deps.sessionId !== undefined
      ? deps.sessionId
      : current.sessionId ?? (await getActiveSessionId());

  const apiRes = await actionFn({
    taskId: current.taskId,
    sessionId,
    perActionTimeoutMs: deps.perActionTimeoutMs ?? 15000,
  });

  if (!apiRes.success || !apiRes.data) {
    const failed = await enqueueStateMutation(async () => {
      const latest = await getActiveTaskState(deps.storage);
      return persistTaskState(
        {
          ...latest,
          error: apiRes.error || 'Failed to update task execution.',
        },
        deps.storage
      );
    });
    return {
      success: false,
      data: failed,
      error: failed.error,
    };
  }

  const result = apiRes.data;
  const nextState = await enqueueStateMutation(async () => {
    const latest = await getActiveTaskState(deps.storage);
    const executedActions = result.executedActions || latest.executedActions || [];
    const lastExecutionResult =
      executedActions.length > 0
        ? executedActions[executedActions.length - 1]
        : latest.lastExecutionResult;

    return persistTaskState(
      {
        ...latest,
        status: result.currentState || latest.status,
        approvalStatus: result.approvalStatus || latest.approvalStatus,
        currentActionIndex: result.currentActionIndex ?? latest.currentActionIndex ?? 0,
        executedActions,
        executionProgress: result.executionProgress ?? latest.executionProgress ?? null,
        lastExecutionResult,
        assistantMessage: result.assistantMessage || latest.assistantMessage,
        transitionHistory: result.transitionHistory || latest.transitionHistory || [],
        error: result.error?.message || null,
      },
      deps.storage
    );
  });

  return {
    success: nextState.status !== TASK_STATES.FAILED,
    data: nextState,
    error: nextState.error,
  };
}

export function handleExecutePlan(deps = {}) {
  return runPlanLoopAction(
    deps.executePlan || executeSequentialOrchestratedPlan,
    deps
  );
}

export async function handlePauseExecution(
  { reason = 'Execution paused by user.' } = {},
  deps = {}
) {
  const current = await getActiveTaskState(deps.storage);
  if (!current.taskId) {
    return {
      success: false,
      data: current,
      error: 'No active task to pause.',
    };
  }

  const pauseFn = deps.pauseExecution || pauseOrchestratedExecution;
  const sessionId =
    deps.sessionId !== undefined
      ? deps.sessionId
      : current.sessionId ?? (await getActiveSessionId());

  const apiRes = await pauseFn({
    taskId: current.taskId,
    sessionId,
    reason,
  });

  if (!apiRes.success || !apiRes.data) {
    return {
      success: false,
      data: current,
      error: apiRes.error || 'Failed to pause execution.',
    };
  }

  const result = apiRes.data;
  const nextState = await enqueueStateMutation(async () => {
    const latest = await getActiveTaskState(deps.storage);
    return persistTaskState(
      {
        ...latest,
        executionProgress: result.executionProgress ?? latest.executionProgress ?? null,
        assistantMessage: result.assistantMessage || reason,
      },
      deps.storage
    );
  });

  return {
    success: true,
    data: nextState,
    error: null,
  };
}

export function handleResumeExecution(deps = {}) {
  return runPlanLoopAction(
    deps.resumeExecution || resumeOrchestratedExecution,
    deps
  );
}

export async function handleTaskSocketEvent(
  eventName,
  payload,
  storage = globalThis.chrome?.storage?.local
) {
  if (!payload?.taskId) return null;

  return enqueueStateMutation(async () => {
    const current = await getActiveTaskState(storage);
    if (!current.taskId || current.taskId !== payload.taskId) {
      return current;
    }

    if (
      current.sessionId &&
      payload.sessionId &&
      current.sessionId !== payload.sessionId
    ) {
      return current;
    }

    if (eventName === SOCKET_EVENTS.TASK_STATE_CHANGED && payload.currentState) {
      // Never transition out of a terminal state, and never regress to an earlier stage
      if (TERMINAL_TASK_STATES.has(current.status)) {
        return current;
      }
      const currentRank = STATE_ORDER_RANK[current.status] ?? 0;
      const nextRank = STATE_ORDER_RANK[payload.currentState] ?? 0;
      const isClarifyReentry =
        current.status === TASK_STATES.NEEDS_CLARIFICATION &&
        payload.currentState === TASK_STATES.UNDERSTANDING;
      const isNextStepLoop =
        current.status === TASK_STATES.VERIFYING &&
        payload.currentState === TASK_STATES.READY_FOR_EXECUTION;
      const isApprovalPause =
        payload.currentState === TASK_STATES.AWAITING_APPROVAL &&
        [
          TASK_STATES.VALIDATING,
          TASK_STATES.EXECUTING,
          TASK_STATES.READY_FOR_EXECUTION,
          TASK_STATES.RECOVERING,
        ].includes(current.status);
      const isRecoveryResume =
        current.status === TASK_STATES.RECOVERING &&
        [
          TASK_STATES.READY_FOR_EXECUTION,
          TASK_STATES.PLANNING,
          TASK_STATES.NEEDS_CLARIFICATION,
          TASK_STATES.AWAITING_APPROVAL,
        ].includes(payload.currentState);

      if (
        !isClarifyReentry &&
        !isNextStepLoop &&
        !isApprovalPause &&
        !isRecoveryResume &&
        nextRank < currentRank &&
        !TERMINAL_TASK_STATES.has(payload.currentState)
      ) {
        return current;
      }

      return persistTaskState(
        {
          ...current,
          status: payload.currentState,
          approvalStatus: payload.approvalStatus || current.approvalStatus,
          transitionHistory: mergeTransitionHistory(
            current.transitionHistory,
            payload.transition
          ),
        },
        storage
      );
    }

    if (eventName === SOCKET_EVENTS.TASK_PLAN_READY) {
      const incomingPlan = payload.plan ?? null;
      const incomingValidation = payload.validation ?? null;
      const incomingHash =
        payload.planHash ??
        incomingValidation?.integrity?.hash ??
        null;

      // Ignore stale plan-ready events for a different plan once current task completed
      if (
        TERMINAL_TASK_STATES.has(current.status) &&
        current.plan?.planId &&
        incomingPlan?.planId &&
        current.plan.planId !== incomingPlan.planId
      ) {
        return current;
      }

      const isNewPlan =
        Boolean(incomingPlan?.planId) &&
        Boolean(current.plan?.planId) &&
        incomingPlan.planId !== current.plan.planId;

      const nextValidation = incomingValidation
        ? incomingValidation
        : incomingHash
          ? {
              ...(current.validation || {}),
              integrity: { algorithm: 'sha256', hash: incomingHash },
            }
          : current.validation;

      return persistTaskState(
        {
          ...current,
          status: payload.currentState || current.status,
          plan: incomingPlan ?? current.plan,
          validation: nextValidation,
          completeness: payload.completeness ?? current.completeness,
          approvalStatus: payload.approvalStatus || current.approvalStatus,
          currentActionIndex: isNewPlan ? 0 : current.currentActionIndex,
          executedActions: isNewPlan ? [] : current.executedActions,
        },
        storage
      );
    }

    if (eventName === SOCKET_EVENTS.TASK_CLARIFICATION_REQUIRED) {
      return persistTaskState(
        {
          ...current,
          status: payload.currentState || TASK_STATES.NEEDS_CLARIFICATION,
          clarificationQuestions: Array.isArray(payload.clarificationQuestions)
            ? payload.clarificationQuestions
            : current.clarificationQuestions,
          assistantMessage: payload.assistantMessage || current.assistantMessage,
        },
        storage
      );
    }

    if (eventName === SOCKET_EVENTS.TASK_APPROVAL_REQUIRED) {
      return persistTaskState(
        {
          ...current,
          status: payload.currentState || TASK_STATES.AWAITING_APPROVAL,
          approvalStatus: 'PENDING',
          assistantMessage: payload.assistantMessage || current.assistantMessage,
        },
        storage
      );
    }

    if (eventName === SOCKET_EVENTS.TASK_FAILED && payload.error) {
      return persistTaskState(
        {
          ...current,
          status: TASK_STATES.FAILED,
          error: payload.error.message || 'Task failed.',
        },
        storage
      );
    }

    if (eventName === SOCKET_EVENTS.EXECUTION_PROGRESS && payload.executionProgress) {
      return persistTaskState(
        {
          ...current,
          currentActionIndex:
            payload.executionProgress.currentActionIndex ?? current.currentActionIndex,
          executionProgress: payload.executionProgress,
        },
        storage
      );
    }

    if (eventName === SOCKET_EVENTS.TASK_COMPLETED) {
      return persistTaskState(
        {
          ...current,
          status: TASK_STATES.COMPLETED,
          executionProgress: payload.executionProgress ?? current.executionProgress,
          executedActions: payload.executedActions ?? current.executedActions,
          assistantMessage: payload.assistantMessage || current.assistantMessage,
          error: null,
        },
        storage
      );
    }

    if (eventName === SOCKET_EVENTS.TASK_RECOVERY_STARTED) {
      return persistTaskState(
        {
          ...current,
          recoveryStatus: {
            state: 'STARTED',
            category: payload.category || null,
            strategy: payload.strategy || null,
            message: payload.message || 'Action failed; inspecting the page again.',
          },
        },
        storage
      );
    }

    if (eventName === SOCKET_EVENTS.TASK_RECOVERY_ATTEMPTED) {
      return persistTaskState(
        {
          ...current,
          recoveryStatus: {
            state: 'ATTEMPTED',
            strategy: payload.strategy || null,
            attemptNumber: payload.attemptNumber ?? 1,
            message: payload.message || 'Target refreshed; retrying the action.',
          },
        },
        storage
      );
    }

    if (eventName === SOCKET_EVENTS.TASK_RECOVERY_SUCCEEDED) {
      return persistTaskState(
        {
          ...current,
          recoveryStatus: {
            state: 'SUCCEEDED',
            strategy: payload.strategy || null,
            message: payload.message || 'Recovery succeeded; continuing the task.',
          },
        },
        storage
      );
    }

    if (eventName === SOCKET_EVENTS.TASK_RECOVERY_FAILED) {
      return persistTaskState(
        {
          ...current,
          recoveryStatus: {
            state: 'FAILED',
            category: payload.category || null,
            requiresUserIntervention: Boolean(payload.requiresUserIntervention),
            message: payload.message || 'Recovery failed.',
          },
        },
        storage
      );
    }

    return current;
  });
}
