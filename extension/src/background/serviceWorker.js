/**
 * Naviq Manifest V3 background service worker.
 * Stateless across wakeups and independent of React.
 */

import {
  DEFAULT_TARGET_URL,
  MESSAGE_TYPES,
  createErrorResponse,
  createSuccessResponse,
} from '../shared/messages.js';
import { ERROR_CODES, createStructuredError } from '../shared/actionErrors.js';
import {
  detectInteractiveElementsOnActiveTab,
  executeActionOnActiveTab,
  getActiveTabInfo,
  inspectActiveTab,
  openTab,
  resolveTargetOnActiveTab,
} from './tabManager.js';
import {
  executeNavigationAction,
  isNavigationActionType,
} from './navigationManager.js';
import {
  connectBackendSocket,
  disconnectBackendSocket,
  emitSocketEvent,
  endTestSession,
  getBackendConnectionSnapshot,
  refreshBackendHealth,
  refreshBackendReadiness,
  registerTaskSocketListener,
  restoreBackendSessionIfPresent,
  startTestSession,
} from './backendSocketManager.js';
import {
  getActiveTaskState,
  handleCancelTask,
  handleClarifyTask,
  handleExecuteNextAction,
  handleExecutePlan,
  handlePauseExecution,
  handleResumeExecution,
  handleSubmitTask,
  handleTaskSocketEvent,
  recoverTaskStateOnStartup,
  resetActiveTaskState,
} from './taskStateManager.js';
import {
  handleExecutionCancelled,
  handleIncomingExecutionRequest,
  handleIncomingObserveRequest,
} from './executionBridge.js';

registerTaskSocketListener((eventName, payload) => {
  if (eventName === 'execution:action-requested') {
    void handleIncomingExecutionRequest(payload, { emitSocket: emitSocketEvent });
    return;
  }
  if (eventName === 'execution:action-cancelled') {
    handleExecutionCancelled(payload);
    return;
  }
  if (eventName === 'execution:observe-requested') {
    void handleIncomingObserveRequest(payload, { emitSocket: emitSocketEvent });
    return;
  }
  void handleTaskSocketEvent(eventName, payload);
});

chrome.runtime.onInstalled.addListener((details) => {
  console.info('[Naviq][SW] Extension installed/updated:', details.reason);
  restoreBackendSessionIfPresent();
  recoverTaskStateOnStartup();
});

chrome.runtime.onStartup.addListener(() => {
  console.info('[Naviq][SW] Browser startup detected.');
  restoreBackendSessionIfPresent();
  recoverTaskStateOnStartup();
});

// Attempt session and task state restoration when an idle MV3 service worker wakes up
restoreBackendSessionIfPresent();
recoverTaskStateOnStartup();

function isValidMessage(message) {
  return (
    typeof message === 'object' &&
    message !== null &&
    typeof message.type === 'string' &&
    message.type.trim().length > 0
  );
}

function parseOpenTabPayload(payload) {
  if (typeof payload !== 'object' || payload === null) {
    throw new Error('Request payload must be an object.');
  }

  const task = typeof payload.task === 'string' ? payload.task.trim() : '';
  if (task.length === 0) {
    throw new Error('Task instruction cannot be empty.');
  }

  const url =
    typeof payload.url === 'string' && payload.url.trim().length > 0
      ? payload.url.trim()
      : DEFAULT_TARGET_URL;

  return { url, task };
}

function getLimitsFromPayload(payload) {
  return typeof payload === 'object' && payload !== null ? payload.limits : undefined;
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  try {
    if (!isValidMessage(message)) {
      console.warn('[Naviq][SW] Received malformed message:', message);
      sendResponse(createErrorResponse('Malformed message format.'));
      return false;
    }

    console.info('[Naviq][SW] Received message:', {
      type: message.type,
      senderId: sender?.id,
    });

    if (message.type === MESSAGE_TYPES.OPEN_BROWSER_TAB) {
      const { url } = parseOpenTabPayload(message.payload);

      openTab(url)
        .then((result) => {
          sendResponse(
            createSuccessResponse({
              tabId: result.tabId,
              url: result.url,
            })
          );
        })
        .catch((error) => {
          console.error('[Naviq][SW] Error handling OPEN_BROWSER_TAB:', error);
          sendResponse(
            createErrorResponse(error?.message || 'Failed to open browser tab.')
          );
        });

      return true;
    }

    if (message.type === MESSAGE_TYPES.GET_ACTIVE_TAB_INFO) {
      getActiveTabInfo()
        .then((tabInfo) => {
          sendResponse(createSuccessResponse(tabInfo));
        })
        .catch((error) => {
          console.error('[Naviq][SW] Error handling GET_ACTIVE_TAB_INFO:', error);
          sendResponse(
            createErrorResponse(error?.message || 'Failed to read active tab info.')
          );
        });

      return true;
    }

    if (message.type === MESSAGE_TYPES.INSPECT_ACTIVE_TAB) {
      inspectActiveTab(getLimitsFromPayload(message.payload))
        .then((inspectionData) => {
          sendResponse(createSuccessResponse(inspectionData));
        })
        .catch((error) => {
          console.error('[Naviq][SW] Error handling INSPECT_ACTIVE_TAB:', error);
          sendResponse(
            createErrorResponse(error?.message || 'Failed to inspect current page.')
          );
        });

      return true;
    }

    if (message.type === MESSAGE_TYPES.DETECT_INTERACTIVE_ELEMENTS) {
      detectInteractiveElementsOnActiveTab(getLimitsFromPayload(message.payload))
        .then((detectionData) => {
          sendResponse(createSuccessResponse(detectionData));
        })
        .catch((error) => {
          console.error(
            '[Naviq][SW] Error handling DETECT_INTERACTIVE_ELEMENTS:',
            error
          );
          sendResponse(
            createErrorResponse(
              error?.message || 'Failed to detect interactive elements.'
            )
          );
        });

      return true;
    }

    if (message.type === MESSAGE_TYPES.RESOLVE_TARGET) {
      const payload =
        typeof message.payload === 'object' && message.payload !== null
          ? message.payload
          : {};

      resolveTargetOnActiveTab(payload.target, payload.options)
        .then((resolutionResult) => {
          sendResponse(resolutionResult);
        })
        .catch((error) => {
          console.error('[Naviq][SW] Error handling RESOLVE_TARGET:', error);
          sendResponse({
            success: false,
            status: 'INVALID_TARGET',
            data: null,
            candidates: [],
            error: error?.message || 'Failed to resolve target element.',
          });
        });

      return true;
    }

    if (message.type === MESSAGE_TYPES.EXECUTE_ACTION) {
      const payload =
        typeof message.payload === 'object' && message.payload !== null
          ? message.payload
          : {};

      const action = payload.action;
      const runner = isNavigationActionType(action?.type)
        ? executeNavigationAction(action)
        : executeActionOnActiveTab(action);

      runner
        .then((executionResult) => {
          sendResponse(executionResult);
        })
        .catch((error) => {
          console.error('[Naviq][SW] Error handling EXECUTE_ACTION:', error);
          const actionId = action?.actionId || 'action-error';
          sendResponse({
            success: false,
            actionId,
            requestId: action?.requestId || null,
            actionType: action?.type || null,
            status: ERROR_CODES.EXECUTION_FAILED,
            verified: false,
            recoveryAttempted: false,
            recoverySucceeded: false,
            durationMs: 0,
            details: null,
            data: null,
            error: createStructuredError(
              ERROR_CODES.EXECUTION_FAILED,
              error?.message || 'Failed to execute browser action.',
              actionId
            ),
          });
        });

      return true;
    }

    if (message.type === MESSAGE_TYPES.BACKEND_GET_STATUS) {
      sendResponse(createSuccessResponse(getBackendConnectionSnapshot()));
      return false;
    }

    if (message.type === MESSAGE_TYPES.BACKEND_CHECK_HEALTH) {
      refreshBackendHealth()
        .then((res) => sendResponse(createSuccessResponse(res)))
        .catch((err) =>
          sendResponse(createErrorResponse(err?.message || 'Health check failed.'))
        );
      return true;
    }

    if (message.type === MESSAGE_TYPES.BACKEND_CHECK_READINESS) {
      refreshBackendReadiness()
        .then((res) => sendResponse(createSuccessResponse(res)))
        .catch((err) =>
          sendResponse(createErrorResponse(err?.message || 'Readiness check failed.'))
        );
      return true;
    }

    if (message.type === MESSAGE_TYPES.BACKEND_CONNECT_SOCKET) {
      connectBackendSocket()
        .then((res) => sendResponse(createSuccessResponse(res)))
        .catch((err) =>
          sendResponse(createErrorResponse(err?.message || 'Socket connect failed.'))
        );
      return true;
    }

    if (message.type === MESSAGE_TYPES.BACKEND_DISCONNECT_SOCKET) {
      disconnectBackendSocket()
        .then((res) => sendResponse(createSuccessResponse(res)))
        .catch((err) =>
          sendResponse(createErrorResponse(err?.message || 'Socket disconnect failed.'))
        );
      return true;
    }

    if (message.type === MESSAGE_TYPES.BACKEND_START_SESSION) {
      startTestSession()
        .then((res) => sendResponse(createSuccessResponse(res)))
        .catch((err) =>
          sendResponse(createErrorResponse(err?.message || 'Start session failed.'))
        );
      return true;
    }

    if (message.type === MESSAGE_TYPES.BACKEND_END_SESSION) {
      endTestSession()
        .then((res) => sendResponse(createSuccessResponse(res)))
        .catch((err) =>
          sendResponse(createErrorResponse(err?.message || 'End session failed.'))
        );
      return true;
    }

    if (message.type === MESSAGE_TYPES.TASK_GET_STATE) {
      getActiveTaskState()
        .then((state) => sendResponse(createSuccessResponse(state)))
        .catch((err) =>
          sendResponse(createErrorResponse(err?.message || 'Failed to read task state.'))
        );
      return true;
    }

    if (message.type === MESSAGE_TYPES.TASK_SUBMIT) {
      const payload =
        typeof message.payload === 'object' && message.payload !== null
          ? message.payload
          : {};
      handleSubmitTask({
        instruction: payload.instruction,
        pageContext: payload.pageContext ?? null,
      })
        .then((res) => {
          if (res.success) {
            sendResponse(createSuccessResponse(res.data));
          } else {
            sendResponse({
              success: false,
              data: res.data || null,
              error: res.error || 'Task submission failed.',
            });
          }
        })
        .catch((err) =>
          sendResponse(createErrorResponse(err?.message || 'Task submission failed.'))
        );
      return true;
    }

    if (message.type === MESSAGE_TYPES.TASK_CLARIFY) {
      const payload =
        typeof message.payload === 'object' && message.payload !== null
          ? message.payload
          : {};
      handleClarifyTask({
        response: payload.response,
        pageContext: payload.pageContext ?? null,
      })
        .then((res) => {
          if (res.success) {
            sendResponse(createSuccessResponse(res.data));
          } else {
            sendResponse({
              success: false,
              data: res.data || null,
              error: res.error || 'Clarification failed.',
            });
          }
        })
        .catch((err) =>
          sendResponse(createErrorResponse(err?.message || 'Clarification failed.'))
        );
      return true;
    }

    if (message.type === MESSAGE_TYPES.TASK_EXECUTE_PLAN) {
      handleExecutePlan()
        .then((res) => {
          if (res.success) {
            sendResponse(createSuccessResponse(res.data));
          } else {
            sendResponse({
              success: false,
              data: res.data || null,
              error: res.error || 'Sequential execution failed.',
            });
          }
        })
        .catch((err) =>
          sendResponse(createErrorResponse(err?.message || 'Sequential execution failed.'))
        );
      return true;
    }

    if (message.type === MESSAGE_TYPES.TASK_PAUSE) {
      const payload =
        typeof message.payload === 'object' && message.payload !== null
          ? message.payload
          : {};
      handlePauseExecution({ reason: payload.reason })
        .then((res) => {
          if (res.success) {
            sendResponse(createSuccessResponse(res.data));
          } else {
            sendResponse(createErrorResponse(res.error || 'Failed to pause execution.'));
          }
        })
        .catch((err) =>
          sendResponse(createErrorResponse(err?.message || 'Failed to pause execution.'))
        );
      return true;
    }

    if (message.type === MESSAGE_TYPES.TASK_RESUME) {
      handleResumeExecution()
        .then((res) => {
          if (res.success) {
            sendResponse(createSuccessResponse(res.data));
          } else {
            sendResponse({
              success: false,
              data: res.data || null,
              error: res.error || 'Failed to resume execution.',
            });
          }
        })
        .catch((err) =>
          sendResponse(createErrorResponse(err?.message || 'Failed to resume execution.'))
        );
      return true;
    }

    if (message.type === MESSAGE_TYPES.TASK_EXECUTE_NEXT) {
      const payload =
        typeof message.payload === 'object' && message.payload !== null
          ? message.payload
          : {};
      handleExecuteNextAction({ actionId: payload.actionId ?? null })
        .then((res) => {
          if (res.success) {
            sendResponse(createSuccessResponse(res.data));
          } else {
            sendResponse({
              success: false,
              data: res.data || null,
              error: res.error || 'Action execution failed.',
            });
          }
        })
        .catch((err) =>
          sendResponse(createErrorResponse(err?.message || 'Action execution failed.'))
        );
      return true;
    }

    if (message.type === MESSAGE_TYPES.TASK_CANCEL) {
      const payload =
        typeof message.payload === 'object' && message.payload !== null
          ? message.payload
          : {};
      handleCancelTask({ reason: payload.reason })
        .then((res) => {
          if (res.success) {
            sendResponse(createSuccessResponse(res.data));
          } else {
            sendResponse(createErrorResponse(res.error || 'Failed to cancel task.'));
          }
        })
        .catch((err) =>
          sendResponse(createErrorResponse(err?.message || 'Failed to cancel task.'))
        );
      return true;
    }

    if (message.type === MESSAGE_TYPES.TASK_RESET) {
      resetActiveTaskState()
        .then((state) => sendResponse(createSuccessResponse(state)))
        .catch((err) =>
          sendResponse(createErrorResponse(err?.message || 'Failed to reset task.'))
        );
      return true;
    }

    console.warn('[Naviq][SW] Unsupported message type:', message.type);
    sendResponse(createErrorResponse(`Unsupported message type: ${message.type}`));
    return false;
  } catch (error) {
    console.error('[Naviq][SW] Unhandled message error:', error);
    sendResponse(createErrorResponse(error?.message || 'Invalid request.'));
    return false;
  }
});
