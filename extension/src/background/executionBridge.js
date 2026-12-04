/**
 * Controlled Extension Execution Bridge for Naviq (Phase 5.2).
 * Validates backend action dispatch requests, enforces local plan integrity & safety gates,
 * delegates single-action execution to Phase 2 (navigationManager / tabManager -> actionExecutor),
 * and reports structured execution results back to the backend over Socket.IO.
 */

import { ERROR_CODES } from '../shared/actionErrors.js';
import { SOCKET_EVENTS } from '../shared/messages.js';
import {
  EXECUTION_CONTRACT_VERSION,
  EXECUTION_RESULT_STATUSES,
  mapExecutionRequestToPhase2Action,
  mapPhase2ResultToExecutionStatus,
  validateExecutionRequestContract,
} from '../shared/executionContract.js';
import {
  checkInspectableUrl,
  executeActionOnActiveTab,
  getActiveTabInfo,
  inspectActiveTab,
} from './tabManager.js';
import {
  executeNavigationAction,
  isNavigationActionType,
} from './navigationManager.js';
import { getActiveTaskState, recordLocalExecutionOutcome } from './taskStateManager.js';

let activeCorrelationId = null;
const cancelledCorrelationIds = new Set();

function makeRejectedPayload(raw, reasonCode, message) {
  return {
    contractVersion: EXECUTION_CONTRACT_VERSION,
    correlationId: raw?.correlationId || 'unknown',
    taskId: raw?.taskId || 'unknown',
    sessionId: raw?.sessionId || 'unknown',
    planId: raw?.planId || 'unknown',
    actionId: raw?.actionId || 'unknown',
    reasonCode,
    message: String(message || 'Execution request rejected.').slice(0, 500),
    timestamp: new Date().toISOString(),
  };
}

function makeResultPayload(request, { status, verified, durationMs, details, error }) {
  return {
    contractVersion: EXECUTION_CONTRACT_VERSION,
    correlationId: request.correlationId,
    taskId: request.taskId,
    sessionId: request.sessionId,
    planId: request.planId,
    planHash: request.planHash,
    actionId: request.actionId,
    status,
    verified: Boolean(verified),
    durationMs: Math.max(0, Number(durationMs) || 0),
    details: details ?? null,
    error: error
      ? {
          code: String(error.code || 'EXECUTION_FAILED').slice(0, 80),
          message: String(error.message || 'Execution failed.').slice(0, 500),
        }
      : null,
    timestamp: new Date().toISOString(),
  };
}

export function handleExecutionCancelled(payload) {
  if (payload?.correlationId) {
    cancelledCorrelationIds.add(payload.correlationId);
    if (activeCorrelationId === payload.correlationId) {
      activeCorrelationId = null;
    }
  }
}

export async function handleIncomingExecutionRequest(rawPayload, deps = {}) {
  const emitSocket = deps.emitSocket || (() => false);
  const storage = deps.storage ?? globalThis.chrome?.storage?.local;
  const getTabInfoFn = deps.getActiveTabInfo || getActiveTabInfo;
  const checkUrlFn = deps.checkInspectableUrl || checkInspectableUrl;
  const execNavFn = deps.executeNavigationAction || executeNavigationAction;
  const execTabFn = deps.executeActionOnActiveTab || executeActionOnActiveTab;

  // 1. Validate message contract
  const contractCheck = validateExecutionRequestContract(rawPayload, {
    nowMs: deps.nowMs,
  });
  if (!contractCheck.valid) {
    emitSocket(
      SOCKET_EVENTS.EXECUTION_ACTION_REJECTED,
      makeRejectedPayload(rawPayload, contractCheck.reasonCode, contractCheck.message)
    );
    return { accepted: false, reasonCode: contractCheck.reasonCode };
  }

  const request = contractCheck.request;

  // 2. Enforce single-action-at-a-time concurrency
  if (activeCorrelationId && activeCorrelationId !== request.correlationId) {
    const msg = 'Another action is currently executing in the extension.';
    emitSocket(
      SOCKET_EVENTS.EXECUTION_ACTION_REJECTED,
      makeRejectedPayload(request, 'EXECUTION_IN_PROGRESS', msg)
    );
    return { accepted: false, reasonCode: 'EXECUTION_IN_PROGRESS' };
  }

  // 3. Verify against persisted active task, planId, planHash, and duplicate actionId
  const taskState = await getActiveTaskState(storage);
  if (!taskState.taskId || taskState.taskId !== request.taskId) {
    const msg = 'Execution request taskId does not match the active extension task.';
    emitSocket(
      SOCKET_EVENTS.EXECUTION_ACTION_REJECTED,
      makeRejectedPayload(request, 'TASK_MISMATCH', msg)
    );
    return { accepted: false, reasonCode: 'TASK_MISMATCH' };
  }

  if (taskState.sessionId && taskState.sessionId !== request.sessionId) {
    const msg = 'Execution request sessionId does not match the active session.';
    emitSocket(
      SOCKET_EVENTS.EXECUTION_ACTION_REJECTED,
      makeRejectedPayload(request, 'SESSION_MISMATCH', msg)
    );
    return { accepted: false, reasonCode: 'SESSION_MISMATCH' };
  }

  const storedPlan = taskState.plan;
  const storedHash = taskState.validation?.integrity?.hash || taskState.planHash || null;
  if (!storedPlan || storedPlan.planId !== request.planId) {
    console.warn('[Naviq][ExecutionBridge] Plan ID mismatch:', {
      taskId: request.taskId,
      expectedPlanId: storedPlan?.planId || null,
      receivedPlanId: request.planId,
      actionId: request.actionId,
    });
    const msg = 'Plan ID mismatch.';
    emitSocket(
      SOCKET_EVENTS.EXECUTION_ACTION_REJECTED,
      makeRejectedPayload(request, 'PLAN_HASH_MISMATCH', msg)
    );
    return { accepted: false, reasonCode: 'PLAN_HASH_MISMATCH' };
  }

  if (!storedHash || storedHash !== request.planHash) {
    console.warn('[Naviq][ExecutionBridge] Plan integrity hash mismatch:', {
      taskId: request.taskId,
      planId: request.planId,
      actionId: request.actionId,
      expectedHashPrefix: storedHash ? storedHash.slice(0, 8) : null,
      receivedHashPrefix: request.planHash ? request.planHash.slice(0, 8) : null,
    });
    const msg = 'Plan ID or integrity hash mismatch.';
    emitSocket(
      SOCKET_EVENTS.EXECUTION_ACTION_REJECTED,
      makeRejectedPayload(request, 'PLAN_HASH_MISMATCH', msg)
    );
    return { accepted: false, reasonCode: 'PLAN_HASH_MISMATCH' };
  }

  const matchedAction = (storedPlan.actions || []).find(
    (a) =>
      a.actionId === request.actionId &&
      a.actionType === request.actionType &&
      a.stepNumber === request.stepNumber
  );
  if (!matchedAction) {
    const msg = 'Requested action does not belong to the validated plan.';
    emitSocket(
      SOCKET_EVENTS.EXECUTION_ACTION_REJECTED,
      makeRejectedPayload(request, 'ACTION_NOT_IN_PLAN', msg)
    );
    return { accepted: false, reasonCode: 'ACTION_NOT_IN_PLAN' };
  }

  const alreadyExecuted = (taskState.executedActions || []).some(
    (a) => a.actionId === request.actionId && a.status === EXECUTION_RESULT_STATUSES.SUCCESS
  );
  if (alreadyExecuted) {
    const msg = `Action "${request.actionId}" has already been executed.`;
    emitSocket(
      SOCKET_EVENTS.EXECUTION_ACTION_REJECTED,
      makeRejectedPayload(request, 'DUPLICATE_ACTION_ID', msg)
    );
    return { accepted: false, reasonCode: 'DUPLICATE_ACTION_ID' };
  }

  // 4. Mandatory approval & risk check
  const requiresApproval =
    Boolean(matchedAction.requiresApproval) ||
    matchedAction.riskLevel === 'HIGH' ||
    matchedAction.riskLevel === 'CRITICAL';
  if (requiresApproval && taskState.approvalStatus !== 'APPROVED') {
    const msg = `Action "${request.actionId}" (${matchedAction.riskLevel}) requires explicit user approval.`;
    emitSocket(
      SOCKET_EVENTS.EXECUTION_ACTION_REJECTED,
      makeRejectedPayload(request, 'APPROVAL_REQUIRED', msg)
    );
    return { accepted: false, reasonCode: 'APPROVAL_REQUIRED' };
  }

  // 5. Accept request & verify browser tab eligibility
  activeCorrelationId = request.correlationId;
  emitSocket(SOCKET_EVENTS.EXECUTION_ACTION_ACCEPTED, {
    contractVersion: EXECUTION_CONTRACT_VERSION,
    correlationId: request.correlationId,
    taskId: request.taskId,
    sessionId: request.sessionId,
    planId: request.planId,
    actionId: request.actionId,
    timestamp: new Date().toISOString(),
  });

  const startMs = Date.now();
  try {
    const tabInfo = await getTabInfoFn();
    if (!tabInfo || !tabInfo.tabId) {
      const resultPayload = makeResultPayload(request, {
        status: EXECUTION_RESULT_STATUSES.FAILED,
        verified: false,
        durationMs: Date.now() - startMs,
        error: {
          code: 'MISSING_TAB',
          message: 'No active browser tab is available for execution.',
        },
      });
      await recordLocalExecutionOutcome(resultPayload, storage);
      emitSocket(SOCKET_EVENTS.EXECUTION_ACTION_RESULT, resultPayload);
      return { accepted: true, result: resultPayload };
    }

    const phase2Action = mapExecutionRequestToPhase2Action(request);
    const isNav = isNavigationActionType(phase2Action.type);

    if (!isNav && tabInfo.status !== 'loading') {
      const urlCheck = checkUrlFn(tabInfo.url);
      if (!urlCheck.allowed) {
        const isRestricted =
          !urlCheck.code || urlCheck.code === ERROR_CODES.RESTRICTED_BROWSER_PAGE;
        const resultPayload = makeResultPayload(request, {
          status: isRestricted
            ? EXECUTION_RESULT_STATUSES.BLOCKED
            : EXECUTION_RESULT_STATUSES.FAILED,
          verified: false,
          durationMs: Date.now() - startMs,
          error: {
            code: urlCheck.code || ERROR_CODES.RESTRICTED_BROWSER_PAGE,
            message: urlCheck.reason || 'Active tab URL is not inspectable.',
          },
        });
        await recordLocalExecutionOutcome(resultPayload, storage);
        emitSocket(SOCKET_EVENTS.EXECUTION_ACTION_RESULT, resultPayload);
        return { accepted: true, result: resultPayload };
      }
    }

    // 6. Delegate to Phase 2 executor
    const phase2Result = isNav
      ? await execNavFn(phase2Action)
      : await execTabFn(phase2Action);

    if (cancelledCorrelationIds.has(request.correlationId)) {
      cancelledCorrelationIds.delete(request.correlationId);
      return { accepted: true, cancelled: true };
    }

    const mappedStatus = mapPhase2ResultToExecutionStatus(phase2Result);
    const resultPayload = makeResultPayload(request, {
      status: mappedStatus,
      verified: mappedStatus === EXECUTION_RESULT_STATUSES.SUCCESS,
      durationMs: phase2Result?.durationMs ?? Date.now() - startMs,
      details: phase2Result?.details || phase2Result?.data || null,
      error:
        mappedStatus === EXECUTION_RESULT_STATUSES.SUCCESS
          ? null
          : phase2Result?.error || {
              code: phase2Result?.status || `EXECUTION_${mappedStatus}`,
              message:
                phase2Result?.error?.message ||
                `Action finished with status ${mappedStatus}.`,
            },
    });

    await recordLocalExecutionOutcome(resultPayload, storage);
    emitSocket(SOCKET_EVENTS.EXECUTION_ACTION_RESULT, resultPayload);
    return { accepted: true, result: resultPayload };
  } catch (err) {
    const resultPayload = makeResultPayload(request, {
      status: EXECUTION_RESULT_STATUSES.FAILED,
      verified: false,
      durationMs: Date.now() - startMs,
      error: {
        code: err?.code || 'EXECUTION_BRIDGE_ERROR',
        message: err?.message || 'Unexpected error during browser action execution.',
      },
    });
    await recordLocalExecutionOutcome(resultPayload, storage);
    emitSocket(SOCKET_EVENTS.EXECUTION_ACTION_RESULT, resultPayload);
    return { accepted: true, result: resultPayload };
  } finally {
    if (activeCorrelationId === request.correlationId) {
      activeCorrelationId = null;
    }
  }
}

export async function handleIncomingObserveRequest(rawPayload, deps = {}) {
  const emitSocket = deps.emitSocket || (() => false);
  const inspectFn = deps.inspectActiveTab || inspectActiveTab;
  if (!rawPayload?.correlationId || !rawPayload?.taskId || !rawPayload?.sessionId) {
    return { success: false };
  }

  try {
    const pageContext = await inspectFn();
    emitSocket(SOCKET_EVENTS.EXECUTION_OBSERVE_RESULT, {
      correlationId: rawPayload.correlationId,
      taskId: rawPayload.taskId,
      sessionId: rawPayload.sessionId,
      success: true,
      pageContext: pageContext ?? null,
      error: null,
      timestamp: new Date().toISOString(),
    });
    return { success: true, pageContext };
  } catch (err) {
    emitSocket(SOCKET_EVENTS.EXECUTION_OBSERVE_RESULT, {
      correlationId: rawPayload.correlationId,
      taskId: rawPayload.taskId,
      sessionId: rawPayload.sessionId,
      success: false,
      pageContext: null,
      errorCode: err?.code || null,
      error: err?.message || 'Failed to inspect active tab.',
      timestamp: new Date().toISOString(),
    });
    return { success: false };
  }
}
