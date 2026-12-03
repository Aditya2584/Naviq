/**
 * Background-owned AI Task State Manager for Naviq.
 * Persists task state in chrome.storage.local so popup closure and MV3 worker restarts
 * do not lose task context, clarification questions, or validated plans.
 */

import { MESSAGE_TYPES } from '../shared/messages.js';
import { clarifyAiTask, submitAiTask } from '../services/backendApi.js';

export const TASK_STORAGE_KEY = 'naviq_active_task';

export const TASK_STATES = {
  IDLE: 'IDLE',
  SUBMITTING: 'SUBMITTING',
  NEEDS_CLARIFICATION: 'NEEDS_CLARIFICATION',
  AWAITING_APPROVAL: 'AWAITING_APPROVAL',
  INCOMPLETE: 'INCOMPLETE',
  COMPLETED: 'COMPLETED',
  FAILED: 'FAILED',
};

const EMPTY_TASK_STATE = {
  taskId: null,
  instruction: '',
  status: TASK_STATES.IDLE,
  assistantMessage: null,
  intent: null,
  clarificationQuestions: [],
  plan: null,
  validation: null,
  completeness: null,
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
  const submitFn = deps.submitAiTask || submitAiTask;
  const taskId =
    typeof crypto !== 'undefined' && crypto.randomUUID
      ? `task-${crypto.randomUUID()}`
      : `task-${Date.now()}`;

  try {
    await persistTaskState(
      {
        ...EMPTY_TASK_STATE,
        taskId,
        instruction: trimmed,
        status: TASK_STATES.SUBMITTING,
      },
      deps.storage
    );

    const apiRes = await submitFn({
      taskId,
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
    const nextState = await persistTaskState(
      {
        taskId: result.taskId || taskId,
        instruction: trimmed,
        status: result.status || TASK_STATES.COMPLETED,
        assistantMessage: result.assistantMessage || null,
        intent: result.intent || null,
        clarificationQuestions: result.clarificationQuestions || [],
        plan: result.plan || null,
        validation: result.validation || null,
        completeness: result.completeness || result.validation?.completeness || null,
        meta: apiRes.meta || null,
        error:
          result.status === TASK_STATES.FAILED
            ? result.assistantMessage || 'Task could not be planned.'
            : null,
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
  const clarifyFn = deps.clarifyAiTask || clarifyAiTask;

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
    const nextState = await persistTaskState(
      {
        taskId: result.taskId || current.taskId,
        instruction: current.instruction,
        status: result.status || TASK_STATES.COMPLETED,
        assistantMessage: result.assistantMessage || null,
        intent: result.intent || current.intent,
        clarificationQuestions: result.clarificationQuestions || [],
        plan: result.plan || null,
        validation: result.validation || null,
        completeness: result.completeness || result.validation?.completeness || null,
        meta: apiRes.meta || null,
        error:
          result.status === TASK_STATES.FAILED
            ? result.assistantMessage || 'Task could not be planned.'
            : null,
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
