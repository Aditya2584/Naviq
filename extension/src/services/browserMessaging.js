import {
  DEFAULT_TARGET_URL,
  MESSAGE_TYPES,
  createErrorResponse,
} from '../shared/messages.js';

const DEFAULT_TIMEOUT_MS = 10000;

export function sendMessageToBackground(
  type,
  payload = {},
  timeoutMs = DEFAULT_TIMEOUT_MS
) {
  return new Promise((resolve) => {
    if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) {
      resolve(
        createErrorResponse('Chrome extension runtime is unavailable in this context.')
      );
      return;
    }

    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(createErrorResponse('Timed out waiting for background service worker.'));
      }
    }, timeoutMs);

    try {
      chrome.runtime.sendMessage({ type, payload }, (response) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);

        if (chrome.runtime.lastError) {
          resolve(
            createErrorResponse(
              chrome.runtime.lastError.message || 'Background communication error.'
            )
          );
          return;
        }

        if (
          !response ||
          typeof response !== 'object' ||
          typeof response.success !== 'boolean'
        ) {
          resolve(
            createErrorResponse(
              'No valid response received from background service worker.'
            )
          );
          return;
        }

        resolve(response);
      });
    } catch (error) {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve(
          createErrorResponse(
            error?.message || 'Failed to send message to background service worker.'
          )
        );
      }
    }
  });
}

export function openBrowserTab(task, url = DEFAULT_TARGET_URL) {
  return sendMessageToBackground(MESSAGE_TYPES.OPEN_BROWSER_TAB, { url, task });
}

export function fetchActiveTabInfo() {
  return sendMessageToBackground(MESSAGE_TYPES.GET_ACTIVE_TAB_INFO, {});
}

export function inspectCurrentPage(limits) {
  return sendMessageToBackground(MESSAGE_TYPES.INSPECT_ACTIVE_TAB, { limits });
}

export function detectInteractiveElements(limits) {
  return sendMessageToBackground(MESSAGE_TYPES.DETECT_INTERACTIVE_ELEMENTS, {
    limits,
  });
}

export function resolveTargetElement(target, options) {
  return sendMessageToBackground(MESSAGE_TYPES.RESOLVE_TARGET, {
    target,
    options,
  });
}

export function executeBrowserAction(action) {
  const requestId =
    action?.requestId ||
    (typeof crypto !== 'undefined' && crypto.randomUUID
      ? `req-${crypto.randomUUID()}`
      : `req-${Date.now()}`);
  return sendMessageToBackground(
    MESSAGE_TYPES.EXECUTE_ACTION,
    { action: { ...action, requestId } },
    20000
  );
}

export function getBackendStatus() {
  return sendMessageToBackground(MESSAGE_TYPES.BACKEND_GET_STATUS, {});
}

export function checkBackendHealthStatus() {
  return sendMessageToBackground(MESSAGE_TYPES.BACKEND_CHECK_HEALTH, {});
}

export function checkBackendReadinessStatus() {
  return sendMessageToBackground(MESSAGE_TYPES.BACKEND_CHECK_READINESS, {});
}

export function connectBackendSocketClient() {
  return sendMessageToBackground(MESSAGE_TYPES.BACKEND_CONNECT_SOCKET, {});
}

export function disconnectBackendSocketClient() {
  return sendMessageToBackground(MESSAGE_TYPES.BACKEND_DISCONNECT_SOCKET, {});
}

export function startBackendTestSession() {
  return sendMessageToBackground(MESSAGE_TYPES.BACKEND_START_SESSION, {});
}

export function endBackendTestSession() {
  return sendMessageToBackground(MESSAGE_TYPES.BACKEND_END_SESSION, {});
}

export function getAiTaskState() {
  return sendMessageToBackground(MESSAGE_TYPES.TASK_GET_STATE, {});
}

export function submitAiTaskInstruction(instruction, pageContext = null) {
  return sendMessageToBackground(
    MESSAGE_TYPES.TASK_SUBMIT,
    { instruction, pageContext },
    35000
  );
}

export function submitAiTaskClarification(response, pageContext = null) {
  return sendMessageToBackground(
    MESSAGE_TYPES.TASK_CLARIFY,
    { response, pageContext },
    35000
  );
}

export function executeNextTaskAction(actionId = null) {
  return sendMessageToBackground(
    MESSAGE_TYPES.TASK_EXECUTE_NEXT,
    actionId ? { actionId } : {},
    25000
  );
}

export function executeTaskPlan() {
  return sendMessageToBackground(MESSAGE_TYPES.TASK_EXECUTE_PLAN, {}, 125000);
}

export function pauseTaskExecution(reason = 'Execution paused by user.') {
  return sendMessageToBackground(MESSAGE_TYPES.TASK_PAUSE, { reason }, 15000);
}

export function resumeTaskExecution() {
  return sendMessageToBackground(MESSAGE_TYPES.TASK_RESUME, {}, 125000);
}

export function cancelAiTask(reason = 'Cancelled by user.') {
  return sendMessageToBackground(MESSAGE_TYPES.TASK_CANCEL, { reason });
}

export function resetAiTaskState() {
  return sendMessageToBackground(MESSAGE_TYPES.TASK_RESET, {});
}
