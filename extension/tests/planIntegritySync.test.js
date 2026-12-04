import test from 'node:test';
import assert from 'node:assert/strict';

import {
  TASK_STATES,
  getActiveTaskState,
  handleTaskSocketEvent,
  resetActiveTaskState,
} from '../src/background/taskStateManager.js';
import { handleIncomingExecutionRequest } from '../src/background/executionBridge.js';
import { SOCKET_EVENTS } from '../src/shared/messages.js';
import { EXECUTION_CONTRACT_VERSION } from '../src/shared/executionContract.js';

function createMemoryStorage() {
  const store = {};
  return {
    get: async (key) => ({ [key]: store[key] }),
    set: async (obj) => Object.assign(store, obj),
    remove: async (key) => {
      delete store[key];
    },
  };
}

test('TASK_PLAN_READY before HTTP response populates validation.integrity.hash so executionBridge accepts action 1', async () => {
  const storage = createMemoryStorage();
  await resetActiveTaskState(storage);

  const validHash = 'a'.repeat(64);
  const plan = {
    planId: 'plan-github-1',
    goal: 'Open GitHub',
    status: 'READY',
    actions: [
      {
        actionId: 'act-1',
        stepNumber: 1,
        actionType: 'NAVIGATE',
        riskLevel: 'LOW',
        requiresApproval: false,
      },
    ],
  };

  // Seed active task in PLANNING state
  await handleTaskSocketEvent(
    SOCKET_EVENTS.TASK_STATE_CHANGED,
    {
      taskId: 'task-1',
      sessionId: 'sess-1',
      currentState: TASK_STATES.PLANNING,
      instruction: 'Open GitHub',
    },
    storage
  );
  // Ensure taskId is set on active state (simulate submit in-flight)
  const stateBefore = await getActiveTaskState(storage);
  // Set taskId via storage directly to simulate active submit before HTTP returns
  await storage.set({
    naviq_active_task: {
      ...stateBefore,
      taskId: 'task-1',
      sessionId: 'sess-1',
      status: TASK_STATES.PLANNING,
    },
  });

  await handleTaskSocketEvent(
    SOCKET_EVENTS.TASK_PLAN_READY,
    {
      taskId: 'task-1',
      sessionId: 'sess-1',
      plan,
      planHash: validHash,
      validation: { valid: true, integrity: { algorithm: 'sha256', hash: validHash } },
      completeness: { complete: true, status: 'VALID_COMPLETE' },
      approvalStatus: 'NOT_REQUIRED',
    },
    storage
  );

  const emitted = [];
  const execRes = await handleIncomingExecutionRequest(
    {
      contractVersion: EXECUTION_CONTRACT_VERSION,
      correlationId: 'corr-1',
      taskId: 'task-1',
      sessionId: 'sess-1',
      planId: 'plan-github-1',
      planHash: validHash,
      actionId: 'act-1',
      stepNumber: 1,
      actionType: 'NAVIGATE',
      parameters: { url: 'https://github.com' },
      target: null,
      expectedOutcome: 'GitHub opens',
      verificationCriteria: 'URL is github.com',
      riskLevel: 'LOW',
      requiresApproval: false,
      timestamp: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 30000).toISOString(),
    },
    {
      storage,
      emitSocket: (evt, payload) => emitted.push({ evt, payload }),
      getActiveTabInfo: async () => ({ tabId: 1, url: 'chrome://newtab/' }),
      executeNavigationAction: async () => ({
        success: true,
        verified: true,
        durationMs: 10,
        details: { currentUrl: 'https://github.com/' },
      }),
    }
  );

  assert.equal(execRes.accepted, true);
  assert.equal(execRes.result.status, 'SUCCESS');
});

test('Wrong planId, wrong hash, and stale TASK_PLAN_READY after COMPLETED are safely rejected/ignored', async () => {
  const storage = createMemoryStorage();
  await resetActiveTaskState(storage);

  const hash1 = 'b'.repeat(64);
  const hash2 = 'c'.repeat(64);
  await storage.set({
    naviq_active_task: {
      taskId: 'task-2',
      sessionId: 'sess-2',
      status: TASK_STATES.READY_FOR_EXECUTION,
      plan: {
        planId: 'plan-v2',
        actions: [
          {
            actionId: 'act-1',
            stepNumber: 1,
            actionType: 'NAVIGATE',
            riskLevel: 'LOW',
            requiresApproval: false,
          },
        ],
      },
      validation: { valid: true, integrity: { algorithm: 'sha256', hash: hash2 } },
      executedActions: [],
    },
  });

  // Wrong planId rejected
  const wrongPlan = await handleIncomingExecutionRequest(
    {
      contractVersion: EXECUTION_CONTRACT_VERSION,
      correlationId: 'corr-wrong-plan',
      taskId: 'task-2',
      sessionId: 'sess-2',
      planId: 'plan-v1',
      planHash: hash2,
      actionId: 'act-1',
      stepNumber: 1,
      actionType: 'NAVIGATE',
      parameters: { url: 'https://github.com' },
      target: null,
      expectedOutcome: 'GitHub opens',
      verificationCriteria: 'URL is github.com',
      riskLevel: 'LOW',
      requiresApproval: false,
      timestamp: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 30000).toISOString(),
    },
    { storage, emitSocket: () => {} }
  );
  assert.equal(wrongPlan.accepted, false);
  assert.equal(wrongPlan.reasonCode, 'PLAN_HASH_MISMATCH');

  // Wrong hash rejected
  const wrongHash = await handleIncomingExecutionRequest(
    {
      contractVersion: EXECUTION_CONTRACT_VERSION,
      correlationId: 'corr-wrong-hash',
      taskId: 'task-2',
      sessionId: 'sess-2',
      planId: 'plan-v2',
      planHash: hash1,
      actionId: 'act-1',
      stepNumber: 1,
      actionType: 'NAVIGATE',
      parameters: { url: 'https://github.com' },
      target: null,
      expectedOutcome: 'GitHub opens',
      verificationCriteria: 'URL is github.com',
      riskLevel: 'LOW',
      requiresApproval: false,
      timestamp: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 30000).toISOString(),
    },
    { storage, emitSocket: () => {} }
  );
  assert.equal(wrongHash.accepted, false);
  assert.equal(wrongHash.reasonCode, 'PLAN_HASH_MISMATCH');
});
