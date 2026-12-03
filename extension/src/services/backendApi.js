/**
 * Reusable HTTP client for communicating with the Naviq backend API.
 * Used exclusively by the background service worker (never called directly from popup).
 */

import { BACKEND_CONFIG } from '../config/backendConfig.js';

export async function requestBackend(
  path,
  {
    method = 'GET',
    body = null,
    timeoutMs = BACKEND_CONFIG.requestTimeoutMs,
    baseUrl = BACKEND_CONFIG.baseUrl,
    fetchImpl = globalThis.fetch,
  } = {}
) {
  if (typeof fetchImpl !== 'function') {
    return {
      success: false,
      statusCode: 0,
      data: null,
      error: 'Fetch API is unavailable in this environment.',
    };
  }

  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const url = `${baseUrl.replace(/\/+$/, '')}${normalizedPath}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetchImpl(url, {
      method,
      headers: {
        Accept: 'application/json',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });

    let parsedBody = null;
    try {
      parsedBody = await response.json();
    } catch {
      return {
        success: false,
        statusCode: response.status,
        data: null,
        error: `Invalid JSON response from backend (HTTP ${response.status}).`,
      };
    }

    if (!parsedBody || typeof parsedBody !== 'object') {
      return {
        success: false,
        statusCode: response.status,
        data: null,
        error: 'Malformed response payload from backend.',
      };
    }

    if (!response.ok) {
      return {
        success: false,
        statusCode: response.status,
        data: parsedBody,
        error:
          parsedBody?.error?.message ||
          parsedBody?.message ||
          `Backend returned HTTP ${response.status}.`,
      };
    }

    return {
      success: true,
      statusCode: response.status,
      data: parsedBody,
      error: null,
    };
  } catch (error) {
    if (error?.name === 'AbortError') {
      return {
        success: false,
        statusCode: 0,
        data: null,
        error: `Backend request timed out after ${timeoutMs}ms.`,
      };
    }

    return {
      success: false,
      statusCode: 0,
      data: null,
      error: 'Unable to reach Naviq backend. Ensure the server is running.',
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function checkBackendHealth(options = {}) {
  const res = await requestBackend('/api/health', options);
  if (!res.success) {
    return {
      success: false,
      backendStatus: 'disconnected',
      data: null,
      error: res.error,
    };
  }

  return {
    success: true,
    backendStatus: 'connected',
    data: res.data,
    error: null,
  };
}

export async function checkBackendReadiness(options = {}) {
  const res = await requestBackend('/api/health/ready', options);

  // HTTP 503 with valid checks JSON still tells us the server is reachable while DB/socket is unavailable
  if (res.statusCode === 503 && res.data?.checks) {
    return {
      success: false,
      backendStatus: res.data.checks.server === 'ready' ? 'connected' : 'disconnected',
      databaseStatus: res.data.checks.database === 'connected' ? 'ready' : 'unavailable',
      socketServerStatus: res.data.checks.socket === 'ready' ? 'ready' : 'unavailable',
      data: res.data,
      error: res.data.message || 'Backend is not ready.',
    };
  }

  if (!res.success) {
    return {
      success: false,
      backendStatus: 'disconnected',
      databaseStatus: 'unknown',
      socketServerStatus: 'unknown',
      data: null,
      error: res.error,
    };
  }

  const checks = res.data?.checks || {};
  return {
    success: true,
    backendStatus: 'connected',
    databaseStatus: checks.database === 'connected' ? 'ready' : 'unavailable',
    socketServerStatus: checks.socket === 'ready' ? 'ready' : 'unavailable',
    data: res.data,
    error: null,
  };
}

export async function submitAiTask(
  { taskId, instruction, pageContext = null },
  options = {}
) {
  const res = await requestBackend('/api/ai/tasks/submit', {
    method: 'POST',
    body: { taskId, instruction, pageContext },
    timeoutMs: options.timeoutMs ?? 30000,
    ...options,
  });

  if (!res.success || !res.data?.data) {
    return {
      success: false,
      data: null,
      error: res.error || 'Failed to submit task to Naviq AI backend.',
    };
  }

  return {
    success: true,
    data: res.data.data,
    meta: res.data.meta || null,
    error: null,
  };
}

export async function clarifyAiTask(
  { taskId, intent, response, pageContext = null },
  options = {}
) {
  const res = await requestBackend('/api/ai/tasks/clarify', {
    method: 'POST',
    body: { taskId, intent, response, pageContext },
    timeoutMs: options.timeoutMs ?? 30000,
    ...options,
  });

  if (!res.success || !res.data?.data) {
    return {
      success: false,
      data: null,
      error: res.error || 'Failed to submit clarification to Naviq AI backend.',
    };
  }

  return {
    success: true,
    data: res.data.data,
    meta: res.data.meta || null,
    error: null,
  };
}

export async function submitOrchestratedTask(
  { taskId, sessionId = null, instruction, pageContext = null },
  options = {}
) {
  const res = await requestBackend('/api/tasks', {
    method: 'POST',
    body: { taskId, sessionId, instruction, pageContext },
    timeoutMs: options.timeoutMs ?? 30000,
    ...options,
  });

  if (!res.success || !res.data?.data) {
    return {
      success: false,
      data: null,
      error: res.error || 'Failed to submit task to Naviq orchestrator.',
    };
  }

  return {
    success: true,
    data: res.data.data,
    meta: res.data.meta || null,
    error: null,
  };
}

export async function clarifyOrchestratedTask(
  { taskId, sessionId = null, response, pageContext = null },
  options = {}
) {
  const res = await requestBackend(`/api/tasks/${encodeURIComponent(taskId)}/clarify`, {
    method: 'POST',
    body: { sessionId, response, pageContext },
    timeoutMs: options.timeoutMs ?? 30000,
    ...options,
  });

  if (!res.success || !res.data?.data) {
    return {
      success: false,
      data: null,
      error: res.error || 'Failed to submit clarification to Naviq orchestrator.',
    };
  }

  return {
    success: true,
    data: res.data.data,
    meta: res.data.meta || null,
    error: null,
  };
}

export async function cancelOrchestratedTask(
  { taskId, sessionId = null, reason = 'Cancelled by user.' },
  options = {}
) {
  const res = await requestBackend(`/api/tasks/${encodeURIComponent(taskId)}/cancel`, {
    method: 'POST',
    body: { sessionId, reason },
    timeoutMs: options.timeoutMs ?? 15000,
    ...options,
  });

  if (!res.success || !res.data?.data) {
    return {
      success: false,
      data: null,
      error: res.error || 'Failed to cancel task.',
    };
  }

  return {
    success: true,
    data: res.data.data,
    error: null,
  };
}

export async function executeNextOrchestratedAction(
  { taskId, sessionId = null, actionId = undefined, timeoutMs = 15000 },
  options = {}
) {
  const body = { sessionId, timeoutMs };
  if (actionId) body.actionId = actionId;

  const res = await requestBackend(`/api/tasks/${encodeURIComponent(taskId)}/execute-next`, {
    method: 'POST',
    body,
    timeoutMs: options.timeoutMs ?? timeoutMs + 5000,
    ...options,
  });

  if (!res.success || !res.data?.data) {
    return {
      success: false,
      data: null,
      error: res.error || 'Failed to execute next action.',
    };
  }

  return {
    success: true,
    data: res.data.data,
    error: null,
  };
}

export async function executeSequentialOrchestratedPlan(
  { taskId, sessionId = null, perActionTimeoutMs = 15000 },
  options = {}
) {
  const res = await requestBackend(`/api/tasks/${encodeURIComponent(taskId)}/execute`, {
    method: 'POST',
    body: { sessionId, perActionTimeoutMs },
    timeoutMs: options.timeoutMs ?? 120000,
    ...options,
  });

  if (!res.success || !res.data?.data) {
    return {
      success: false,
      data: null,
      error: res.error || 'Failed to execute task plan.',
    };
  }

  return {
    success: true,
    data: res.data.data,
    error: null,
  };
}

export async function pauseOrchestratedExecution(
  { taskId, sessionId = null, reason = 'Execution paused by user.' },
  options = {}
) {
  const res = await requestBackend(`/api/tasks/${encodeURIComponent(taskId)}/pause`, {
    method: 'POST',
    body: { sessionId, reason },
    timeoutMs: options.timeoutMs ?? 15000,
    ...options,
  });

  if (!res.success || !res.data?.data) {
    return {
      success: false,
      data: null,
      error: res.error || 'Failed to pause execution.',
    };
  }

  return {
    success: true,
    data: res.data.data,
    error: null,
  };
}

export async function resumeOrchestratedExecution(
  { taskId, sessionId = null, perActionTimeoutMs = 15000 },
  options = {}
) {
  const res = await requestBackend(`/api/tasks/${encodeURIComponent(taskId)}/resume`, {
    method: 'POST',
    body: { sessionId, perActionTimeoutMs },
    timeoutMs: options.timeoutMs ?? 120000,
    ...options,
  });

  if (!res.success || !res.data?.data) {
    return {
      success: false,
      data: null,
      error: res.error || 'Failed to resume execution.',
    };
  }

  return {
    success: true,
    data: res.data.data,
    error: null,
  };
}
