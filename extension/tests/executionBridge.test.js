import test from 'node:test';
import assert from 'node:assert/strict';

import {
  EXECUTION_CONTRACT_VERSION,
  EXECUTION_RESULT_STATUSES,
  validateExecutionRequestContract,
} from '../src/shared/executionContract.js';
import {
  handleIncomingExecutionRequest,
  handleIncomingObserveRequest,
} from '../src/background/executionBridge.js';
import {
  TASK_STATES,
  TASK_STORAGE_KEY,
  getActiveTaskState,
  handleTaskSocketEvent,
  resetActiveTaskState,
} from '../src/background/taskStateManager.js';
import { SOCKET_EVENTS } from '../src/shared/messages.js';

function createMockStorage() {
  const store = new Map();
  return {
    async get(key) {
      return key ? { [key]: store.get(key) } : Object.fromEntries(store);
    },
    async set(entries) {
      for (const [k, v] of Object.entries(entries)) store.set(k, v);
    },
    async remove(key) {
      store.delete(key);
    },
  };
}

function makeValidRequest(overrides = {}) {
  return {
    contractVersion: EXECUTION_CONTRACT_VERSION,
    correlationId: 'exec-corr-1',
    taskId: 'task-ext-52',
    sessionId: 'sess_ext_52',
    planId: 'plan-ext-52',
    planHash: 'a'.repeat(64),
    actionId: 'act-1',
    stepNumber: 1,
    actionType: 'TYPE',
    parameters: { text: 'Node.js' },
    target: { role: 'searchbox', accessibleName: 'Search', category: 'text-input' },
    expectedOutcome: 'Search box contains Node.js',
    verificationCriteria: 'Input value matches Node.js',
    riskLevel: 'LOW',
    requiresApproval: false,
    timestamp: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 30000).toISOString(),
    ...overrides,
  };
}

async function seedStoredTask(storage, overrides = {}) {
  await resetActiveTaskState(storage);
  await storage.set({
    [TASK_STORAGE_KEY]: {
      taskId: 'task-ext-52',
      sessionId: 'sess_ext_52',
      instruction: 'Search Wikipedia',
      status: TASK_STATES.READY_FOR_EXECUTION,
      approvalStatus: 'NOT_REQUIRED',
      plan: {
        planId: 'plan-ext-52',
        actions: [
          {
            actionId: 'act-1',
            stepNumber: 1,
            actionType: 'TYPE',
            riskLevel: 'LOW',
            requiresApproval: false,
          },
        ],
      },
      validation: {
        valid: true,
        integrity: { algorithm: 'sha256', hash: 'a'.repeat(64) },
      },
      executedActions: [],
      ...overrides,
    },
  });
}

test('Execution contract rejects unsupported actions, missing parameters, invalid URLs, password typing, script keys, and expired requests', () => {
  assert.equal(validateExecutionRequestContract(makeValidRequest()).valid, true);
  assert.equal(
    validateExecutionRequestContract(makeValidRequest({ actionType: 'EXTRACT' })).reasonCode,
    'UNSUPPORTED_ACTION_TYPE'
  );
  assert.equal(
    validateExecutionRequestContract(makeValidRequest({ parameters: { text: '' } })).reasonCode,
    'MISSING_PARAMETERS'
  );
  assert.equal(
    validateExecutionRequestContract(
      makeValidRequest({
        actionType: 'NAVIGATE',
        target: null,
        parameters: { url: 'javascript:alert(1)' },
      })
    ).reasonCode,
    'ACTION_BLOCKED'
  );
  assert.equal(
    validateExecutionRequestContract(
      makeValidRequest({
        actionType: 'NAVIGATE',
        target: null,
        parameters: { url: 'not-a-valid-url' },
      })
    ).reasonCode,
    'INVALID_URL'
  );
  assert.equal(
    validateExecutionRequestContract(
      makeValidRequest({
        target: { role: 'textbox', inputType: 'password', category: 'text-input' },
      })
    ).reasonCode,
    'ACTION_BLOCKED'
  );
  assert.equal(
    validateExecutionRequestContract(
      makeValidRequest({ parameters: { text: 'hi', script: 'alert(1)' } })
    ).reasonCode,
    'ACTION_BLOCKED'
  );
  assert.equal(
    validateExecutionRequestContract(
      makeValidRequest({ expiresAt: new Date(Date.now() - 1000).toISOString() })
    ).reasonCode,
    'EXPIRED_ACTION_REQUEST'
  );
});

test('Execution bridge enforces task/session/planHash match, duplicate guard, and approval gate', async () => {
  const storage = createMockStorage();
  await seedStoredTask(storage);

  const emitted = [];
  const emitSocket = (ev, payload) => emitted.push({ ev, payload });

  // 1. Plan hash mismatch
  const hashMismatch = await handleIncomingExecutionRequest(
    makeValidRequest({ planHash: 'b'.repeat(64) }),
    { storage, emitSocket }
  );
  assert.equal(hashMismatch.accepted, false);
  assert.equal(hashMismatch.reasonCode, 'PLAN_HASH_MISMATCH');

  // 2. Duplicate actionId
  await seedStoredTask(storage, {
    executedActions: [{ actionId: 'act-1', status: 'SUCCESS' }],
  });
  const dup = await handleIncomingExecutionRequest(makeValidRequest(), {
    storage,
    emitSocket,
  });
  assert.equal(dup.accepted, false);
  assert.equal(dup.reasonCode, 'DUPLICATE_ACTION_ID');

  // 3. Approval required for CRITICAL action without approvalStatus === 'APPROVED'
  await seedStoredTask(storage, {
    approvalStatus: 'PENDING',
    plan: {
      planId: 'plan-ext-52',
      actions: [
        {
          actionId: 'act-1',
          stepNumber: 1,
          actionType: 'TYPE',
          riskLevel: 'CRITICAL',
          requiresApproval: true,
        },
      ],
    },
  });
  const unapproved = await handleIncomingExecutionRequest(
    makeValidRequest({ riskLevel: 'CRITICAL', requiresApproval: true }),
    { storage, emitSocket }
  );
  assert.equal(unapproved.accepted, false);
  assert.equal(unapproved.reasonCode, 'APPROVAL_REQUIRED');
});

test('Execution bridge handles missing tab, restricted tab URL, content script failure, and verified Phase 2 execution', async () => {
  const storage = createMockStorage();
  await seedStoredTask(storage);
  const emitted = [];
  const emitSocket = (ev, payload) => emitted.push({ ev, payload });

  // 1. Missing tab
  const missingTab = await handleIncomingExecutionRequest(makeValidRequest(), {
    storage,
    emitSocket,
    getActiveTabInfo: async () => null,
  });
  assert.equal(missingTab.accepted, true);
  assert.equal(missingTab.result.status, EXECUTION_RESULT_STATUSES.FAILED);
  assert.equal(missingTab.result.error.code, 'MISSING_TAB');

  // 2. Restricted URL (chrome://extensions)
  const restricted = await handleIncomingExecutionRequest(makeValidRequest(), {
    storage,
    emitSocket,
    getActiveTabInfo: async () => ({ tabId: 10, url: 'chrome://extensions' }),
  });
  assert.equal(restricted.result.status, EXECUTION_RESULT_STATUSES.BLOCKED);

  // 3. Content script failure / tab closed during execution
  const csFail = await handleIncomingExecutionRequest(makeValidRequest(), {
    storage,
    emitSocket,
    getActiveTabInfo: async () => ({ tabId: 10, url: 'https://www.wikipedia.org' }),
    executeActionOnActiveTab: async () => {
      throw new Error('Receiving end does not exist.');
    },
  });
  assert.equal(csFail.result.status, EXECUTION_RESULT_STATUSES.FAILED);
  assert.equal(csFail.result.error.code, 'EXECUTION_BRIDGE_ERROR');

  // 4. Verified Phase 2 DOM execution -> SUCCESS
  emitted.length = 0;
  const success = await handleIncomingExecutionRequest(makeValidRequest(), {
    storage,
    emitSocket,
    getActiveTabInfo: async () => ({ tabId: 10, url: 'https://www.wikipedia.org' }),
    executeActionOnActiveTab: async (phase2Action) => {
      assert.equal(phase2Action.type, 'type');
      assert.equal(phase2Action.parameters.text, 'Node.js');
      return { success: true, verified: true, durationMs: 28, details: { typed: true } };
    },
  });
  assert.equal(success.accepted, true);
  assert.equal(success.result.status, EXECUTION_RESULT_STATUSES.SUCCESS);
  assert.equal(success.result.verified, true);
  assert.ok(emitted.some((e) => e.ev === 'execution:action-accepted'));
  assert.ok(emitted.some((e) => e.ev === 'execution:action-result'));
});

test('Phase 5.4: handleIncomingObserveRequest returns sanitized pageContext and recovery socket events update recoveryStatus', async () => {
  const storage = createMockStorage();
  await seedStoredTask(storage);

  const emitted = [];
  const obsRes = await handleIncomingObserveRequest(
    {
      correlationId: 'obs-1',
      taskId: 'task-ext-52',
      sessionId: 'sess_ext_52',
    },
    {
      emitSocket: (ev, payload) => emitted.push({ ev, payload }),
      inspectActiveTab: async () => ({
        page: { url: 'https://www.wikipedia.org', title: 'Wikipedia' },
      }),
    }
  );
  assert.equal(obsRes.success, true);
  assert.equal(emitted[0].ev, SOCKET_EVENTS.EXECUTION_OBSERVE_RESULT);
  assert.equal(emitted[0].payload.pageContext.page.title, 'Wikipedia');

  await handleTaskSocketEvent(
    SOCKET_EVENTS.TASK_RECOVERY_STARTED,
    {
      taskId: 'task-ext-52',
      sessionId: 'sess_ext_52',
      category: 'ELEMENT_STALE',
      strategy: 'RETRY_ACTION',
      message: 'Action failed; inspecting the page again.',
    },
    storage
  );
  let state = await getActiveTaskState(storage);
  assert.equal(state.recoveryStatus.state, 'STARTED');

  await handleTaskSocketEvent(
    SOCKET_EVENTS.TASK_RECOVERY_SUCCEEDED,
    {
      taskId: 'task-ext-52',
      sessionId: 'sess_ext_52',
      strategy: 'RETRY_ACTION',
      message: 'Recovery succeeded; continuing the task.',
    },
    storage
  );
  state = await getActiveTaskState(storage);
  assert.equal(state.recoveryStatus.state, 'SUCCEEDED');
});
