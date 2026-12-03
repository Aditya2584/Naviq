/**
 * Background-owned AI Task State Manager for Naviq.
 * Persists task state in chrome.storage.local so popup closure and MV3 worker restarts
 * do not lose task context, clarification questions, or validated plans.
 */

import { MESSAGE_TYPES, SOCKET_EVENTS } from '../shared/messages.js';
import {
  cancelOrchestratedTask,
  clarifyOrchestratedTask,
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
  transitionHistory: [],
  meta: null,
  error: null,
  updatedAt: null,
};

let inMemoryTaskState = { ...EMPTY_TASK_STATE };
let isProcessing = false;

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
    await persistTaskState(
      {
        ...EMPTY_TASK_STATE,
        taskId,
        sessionId,
        instruction: trimmed,
        status: TASK_STATES.SUBMITTING,
      },
      deps.storage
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

    const nextState = await persistTaskState(
      {
        taskId: result.taskId || taskId,
        sessionId: result.sessionId ?? sessionId,
        instruction: trimmed,
        status: resolvedStatus,
        approvalStatus: result.approvalStatus || 'NOT_REQUIRED',
        assistantMessage: result.assistantMessage || null,
        intent: resolvedIntent,
        clarificationQuestions: resolvedQuestions,
        plan: resolvedPlan,
        validation: resolvedValidation,
        completeness: resolvedCompleteness,
        transitionHistory: result.transitionHistory || [],
        meta: apiRes.meta || null,
        error: resolvedError,
      },
      deps.storage
    );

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

    const nextState = await persistTaskState(
      {
        taskId: result.taskId || current.taskId,
        sessionId: result.sessionId ?? sessionId,
        instruction: current.instruction,
        status: resolvedStatus,
        approvalStatus: result.approvalStatus || current.approvalStatus || 'NOT_REQUIRED',
        assistantMessage: result.assistantMessage || null,
        intent: resolvedIntent,
        clarificationQuestions: resolvedQuestions,
        plan: resolvedPlan,
        validation: resolvedValidation,
        completeness: resolvedCompleteness,
        transitionHistory: result.transitionHistory || current.transitionHistory || [],
        meta: apiRes.meta || null,
        error: resolvedError,
      },
      deps.storage
    );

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

export async function handleTaskSocketEvent(
  eventName,
  payload,
  storage = globalThis.chrome?.storage?.local
) {
  if (!payload?.taskId) return;
  const current = await getActiveTaskState(storage);
  if (current.taskId !== payload.taskId) return;

  if (eventName === SOCKET_EVENTS.TASK_STATE_CHANGED && payload.currentState) {
    await persistTaskState(
      {
        ...current,
        status: payload.currentState,
        approvalStatus: payload.approvalStatus || current.approvalStatus,
        transitionHistory: payload.transition
          ? [...(current.transitionHistory || []), payload.transition]
          : current.transitionHistory,
      },
      storage
    );
  } else if (eventName === SOCKET_EVENTS.TASK_FAILED && payload.error) {
    await persistTaskState(
      {
        ...current,
        status: TASK_STATES.FAILED,
        error: payload.error.message || 'Task failed.',
      },
      storage
    );
  }
}
