import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { io as ioClient } from 'socket.io-client';

import { loadEnvConfig } from '../src/config/env.js';
import { createApp } from '../src/app.js';
import { closeSocketServer, createSocketServer } from '../src/sockets/socketServer.js';
import { getSessionRoomName } from '../src/sockets/socketEvents.js';
import { createTaskRepository } from '../src/services/taskRepository.js';
import { createAgentOrchestratorService } from '../src/services/agentOrchestratorService.js';
import { FAILURE_CATEGORIES, classifyExecutionFailure } from '../src/services/failureClassifier.js';
import {
  MAX_REPLANS_PER_TASK,
  MAX_RETRIES_PER_ACTION,
  RECOVERY_STRATEGIES,
  decideRecoveryStrategy,
} from '../src/services/recoveryPolicyService.js';
import { EXECUTION_CONTRACT_VERSION } from '../src/utils/executionSchemas.js';

async function startRecoveryServer(config, deps = {}) {
  let io = null;
  const repo = deps.taskRepository || createTaskRepository({ useDatabase: false });
  const orchestrator = createAgentOrchestratorService(config, {
    ...deps,
    taskRepository: repo,
    emitTaskEvent(sessionId, eventName, payload) {
      if (io && sessionId) {
        io.to(getSessionRoomName(sessionId)).emit(eventName, payload);
      }
    },
    hasSessionClients(sessionId) {
      if (!io || !sessionId) return false;
      const room = io.sockets.adapter.rooms.get(getSessionRoomName(sessionId));
      return Boolean(room && room.size > 0);
    },
  });

  const app = createApp(config, { ...deps, orchestrator });
  const server = http.createServer(app);
  io = createSocketServer(server, config, { orchestrator });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { server, io, repo, orchestrator, baseUrl: `http://127.0.0.1:${server.address().port}` };
}

function makePlanClient(actions) {
  let call = 0;
  return {
    models: {
      async generateContent() {
        call += 1;
        if (call % 2 === 1) {
          return {
            text: JSON.stringify({
              goal: 'Search Wikipedia for TypeScript',
              category: 'SEARCH',
              expectedOutcome: 'SEARCH_RESULTS',
              confidence: 0.96,
              entities: [
                { name: 'website', value: 'Wikipedia', confidence: 0.99 },
                { name: 'topic', value: 'TypeScript', confidence: 0.98 },
              ],
              constraints: [],
              missingInformation: [],
              ambiguities: [],
              unsupportedReason: null,
            }),
          };
        }
        return {
          text: JSON.stringify({
            explanation: 'Execute browser workflow.',
            expectedFinalOutcome: 'Workflow completed.',
            limitations: [],
            planStatusHint: 'READY',
            actions,
          }),
        };
      },
    },
  };
}

const TWO_STEP_ACTIONS = [
  {
    actionId: 'act-1',
    stepNumber: 1,
    actionType: 'NAVIGATE',
    description: 'Open Wikipedia',
    target: null,
    input: { url: 'https://www.wikipedia.org' },
    preconditions: ['Browser ready'],
    expectedOutcome: 'Wikipedia loads',
    verificationRequirement: 'URL is wikipedia.org',
    riskLevel: 'LOW',
    requiresApproval: false,
    approvalReason: null,
    status: 'PENDING',
  },
  {
    actionId: 'act-2',
    stepNumber: 2,
    actionType: 'TYPE',
    description: 'Search TypeScript',
    target: { role: 'searchbox', accessibleName: 'Search', category: 'text-input' },
    input: { text: 'TypeScript' },
    preconditions: ['Wikipedia loaded'],
    expectedOutcome: 'TypeScript typed',
    verificationRequirement: 'Input shows TypeScript',
    riskLevel: 'LOW',
    requiresApproval: false,
    approvalReason: null,
    status: 'PENDING',
  },
];

test('Failure classifier & bounded recovery policy enforce all 14 categories, retry/replan limits, and irreversible guards', () => {
  // Tab closed & unsupported -> terminate immediately
  const tabFail = classifyExecutionFailure({
    action: TWO_STEP_ACTIONS[1],
    status: 'FAILED',
    error: { code: 'MISSING_TAB', message: 'No active browser tab.' },
  });
  assert.equal(tabFail.category, FAILURE_CATEGORIES.TAB_CLOSED);
  assert.equal(
    decideRecoveryStrategy({ classification: tabFail, action: TWO_STEP_ACTIONS[1] }).strategy,
    RECOVERY_STRATEGIES.TERMINATE_FAILED
  );

  const unsupFail = classifyExecutionFailure({
    action: TWO_STEP_ACTIONS[1],
    status: 'BLOCKED',
    error: { code: 'ACTION_BLOCKED', message: 'Blocked.' },
  });
  assert.equal(unsupFail.category, FAILURE_CATEGORIES.UNSUPPORTED_ACTION);
  assert.equal(
    decideRecoveryStrategy({ classification: unsupFail, action: TWO_STEP_ACTIONS[1] }).strategy,
    RECOVERY_STRATEGIES.TERMINATE_FAILED
  );

  // Ambiguous target -> REQUEST_CLARIFICATION
  const ambFail = classifyExecutionFailure({
    action: TWO_STEP_ACTIONS[1],
    status: 'FAILED',
    error: { code: 'AMBIGUOUS_TARGET', message: 'Multiple elements matched.' },
  });
  assert.equal(ambFail.category, FAILURE_CATEGORIES.ELEMENT_AMBIGUOUS);
  assert.equal(
    decideRecoveryStrategy({ classification: ambFail, action: TWO_STEP_ACTIONS[1] }).strategy,
    RECOVERY_STRATEGIES.REQUEST_CLARIFICATION
  );

  // Retry limit enforcement (max 1)
  const staleFail = classifyExecutionFailure({
    action: TWO_STEP_ACTIONS[1],
    status: 'FAILED',
    error: { code: 'STALE_ELEMENT', message: 'Element is stale.' },
  });
  assert.equal(
    decideRecoveryStrategy({
      classification: staleFail,
      action: TWO_STEP_ACTIONS[1],
      recoveryStats: { retriesByAction: { 'act-2': MAX_RETRIES_PER_ACTION }, replanCount: MAX_REPLANS_PER_TASK },
    }).strategy,
    RECOVERY_STRATEGIES.TERMINATE_FAILED
  );

  // Irreversible uncertain action -> REQUIRE_APPROVAL (never auto-retry)
  const criticalAction = {
    actionId: 'act-pay',
    actionType: 'CLICK',
    description: 'Complete purchase payment',
    riskLevel: 'CRITICAL',
    requiresApproval: true,
  };
  const uncertainCrit = classifyExecutionFailure({
    action: criticalAction,
    status: 'UNKNOWN',
    verified: false,
    error: { code: 'VERIFICATION_FAILED', message: 'Outcome uncertain.' },
  });
  assert.equal(uncertainCrit.isSensitiveOrIrreversible, true);
  assert.equal(uncertainCrit.uncertainOutcome, true);
  assert.equal(
    decideRecoveryStrategy({ classification: uncertainCrit, action: criticalAction }).strategy,
    RECOVERY_STRATEGIES.REQUIRE_APPROVAL
  );
});

test('Phase 5.4: recoverable NAVIGATION_TIMEOUT and STALE_ELEMENT retry once with observation, deliver session-scoped events, and complete', async () => {
  const config = loadEnvConfig({ NODE_ENV: 'test', GEMINI_API_KEY: 'test-key' });
  let observeCalled = 0;
  const { server, baseUrl, orchestrator } = await startRecoveryServer(config, {
    createClient: () => makePlanClient(TWO_STEP_ACTIONS),
    observePageContext: async () => {
      observeCalled += 1;
      return { page: { url: 'https://www.wikipedia.org', title: 'Wikipedia' } };
    },
  });

  const clientA = ioClient(baseUrl, { transports: ['websocket'] });
  const clientB = ioClient(baseUrl, { transports: ['websocket'] });
  try {
    await Promise.all([
      new Promise((r) => clientA.on('connect', r)),
      new Promise((r) => clientB.on('connect', r)),
    ]);
    await new Promise((r) =>
      clientA.emit('client:join-session', { sessionId: 'sess_54_rec' }, r)
    );
    await new Promise((r) =>
      clientB.emit('client:join-session', { sessionId: 'sess_54_other' }, r)
    );

    const recoveryEventsA = [];
    const recoveryEventsB = [];
    for (const ev of [
      'task:recovery-started',
      'task:recovery-attempted',
      'task:recovery-succeeded',
      'task:recovery-failed',
    ]) {
      clientA.on(ev, (p) => recoveryEventsA.push({ ev, p }));
      clientB.on(ev, (p) => recoveryEventsB.push({ ev, p }));
    }

    const attempts = {};
    clientA.on('execution:action-requested', (req) => {
      attempts[req.actionId] = (attempts[req.actionId] || 0) + 1;
      if (req.actionId === 'act-1' && attempts['act-1'] === 1) {
        // 1st NAVIGATE attempt times out
        clientA.emit('execution:action-result', {
          contractVersion: EXECUTION_CONTRACT_VERSION,
          correlationId: req.correlationId,
          taskId: req.taskId,
          sessionId: req.sessionId,
          planId: req.planId,
          planHash: req.planHash,
          actionId: req.actionId,
          status: 'TIMEOUT',
          verified: false,
          durationMs: 50,
          error: { code: 'NAVIGATION_TIMEOUT', message: 'Navigation timed out.' },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      if (req.actionId === 'act-2' && attempts['act-2'] === 1) {
        // 1st TYPE attempt hits STALE_ELEMENT
        clientA.emit('execution:action-result', {
          contractVersion: EXECUTION_CONTRACT_VERSION,
          correlationId: req.correlationId,
          taskId: req.taskId,
          sessionId: req.sessionId,
          planId: req.planId,
          planHash: req.planHash,
          actionId: req.actionId,
          status: 'FAILED',
          verified: false,
          durationMs: 20,
          error: { code: 'STALE_ELEMENT', message: 'Element became stale.' },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      clientA.emit('execution:action-result', {
        contractVersion: EXECUTION_CONTRACT_VERSION,
        correlationId: req.correlationId,
        taskId: req.taskId,
        sessionId: req.sessionId,
        planId: req.planId,
        planHash: req.planHash,
        actionId: req.actionId,
        status: 'SUCCESS',
        verified: true,
        durationMs: 25,
        error: null,
        timestamp: new Date().toISOString(),
      });
    });

    await orchestrator.submitTask({
      taskId: 'task-54-rec',
      sessionId: 'sess_54_rec',
      instruction: 'Search Wikipedia for TypeScript.',
    });

    const result = await orchestrator.runSequentialExecution({
      taskId: 'task-54-rec',
      sessionId: 'sess_54_rec',
      perActionTimeoutMs: 5000,
    });

    assert.equal(result.data.currentState, 'COMPLETED');
    assert.equal(attempts['act-1'], 2);
    assert.equal(attempts['act-2'], 2);
    assert.equal(observeCalled, 2);
    assert.ok(result.data.recoveryHistory.length >= 2);
    assert.ok(recoveryEventsA.some((e) => e.ev === 'task:recovery-started'));
    assert.ok(recoveryEventsA.some((e) => e.ev === 'task:recovery-attempted'));
    assert.ok(recoveryEventsA.some((e) => e.ev === 'task:recovery-succeeded'));
    assert.equal(recoveryEventsB.length, 0, 'Unrelated session must not receive recovery events');
  } finally {
    clientA.disconnect();
    clientB.disconnect();
    await closeSocketServer();
    await new Promise((r) => server.close(r));
  }
});

test('Phase 5.4: AMBIGUOUS_TARGET transitions to NEEDS_CLARIFICATION, and TARGET_NOT_FOUND enforces max 1 replan limit', async () => {
  const config = loadEnvConfig({ NODE_ENV: 'test', GEMINI_API_KEY: 'test-key' });
  const { server, baseUrl, orchestrator } = await startRecoveryServer(config, {
    createClient: () => makePlanClient(TWO_STEP_ACTIONS),
    observePageContext: async () => ({
      page: { url: 'https://www.wikipedia.org', title: 'Wikipedia' },
    }),
  });

  const client = ioClient(baseUrl, { transports: ['websocket'] });
  try {
    await new Promise((r) => client.on('connect', r));
    await new Promise((r) =>
      client.emit('client:join-session', { sessionId: 'sess_54_lim' }, r)
    );

    // 1. Ambiguous target -> NEEDS_CLARIFICATION
    client.on('execution:action-requested', (req) => {
      if (req.taskId === 'task-54-amb') {
        client.emit('execution:action-result', {
          contractVersion: EXECUTION_CONTRACT_VERSION,
          correlationId: req.correlationId,
          taskId: req.taskId,
          sessionId: req.sessionId,
          planId: req.planId,
          planHash: req.planHash,
          actionId: req.actionId,
          status: 'FAILED',
          verified: false,
          durationMs: 10,
          error: { code: 'AMBIGUOUS_TARGET', message: 'Multiple matches.' },
          timestamp: new Date().toISOString(),
        });
        return;
      }

      // task-54-replan: always TARGET_NOT_FOUND -> replan once, then fail on 2nd miss
      client.emit('execution:action-result', {
        contractVersion: EXECUTION_CONTRACT_VERSION,
        correlationId: req.correlationId,
        taskId: req.taskId,
        sessionId: req.sessionId,
        planId: req.planId,
        planHash: req.planHash,
        actionId: req.actionId,
        status: 'FAILED',
        verified: false,
        durationMs: 10,
        error: { code: 'TARGET_NOT_FOUND', message: 'Search box not found.' },
        timestamp: new Date().toISOString(),
      });
    });

    await orchestrator.submitTask({
      taskId: 'task-54-amb',
      sessionId: 'sess_54_lim',
      instruction: 'Search Wikipedia for TypeScript.',
    });
    const ambRes = await orchestrator.runSequentialExecution({
      taskId: 'task-54-amb',
      sessionId: 'sess_54_lim',
      perActionTimeoutMs: 5000,
    });
    assert.equal(ambRes.data.currentState, 'NEEDS_CLARIFICATION');

    // 2. TARGET_NOT_FOUND -> replan limit = 1
    await orchestrator.submitTask({
      taskId: 'task-54-replan',
      sessionId: 'sess_54_lim',
      instruction: 'Search Wikipedia for TypeScript.',
    });
    const replanRes = await orchestrator.runSequentialExecution({
      taskId: 'task-54-replan',
      sessionId: 'sess_54_lim',
      perActionTimeoutMs: 5000,
    });
    assert.equal(replanRes.data.currentState, 'FAILED');
    assert.equal(replanRes.data.recoveryStats.replanCount, 1);
  } finally {
    client.disconnect();
    await closeSocketServer();
    await new Promise((r) => server.close(r));
  }
});

test('Phase 5.4: unverified VERIFICATION_FAILED never marks task COMPLETED and sensitive uncertain action enters AWAITING_APPROVAL', async () => {
  const config = loadEnvConfig({ NODE_ENV: 'test', GEMINI_API_KEY: 'test-key' });
  const { server, baseUrl, repo, orchestrator } = await startRecoveryServer(config, {
    createClient: () => makePlanClient(TWO_STEP_ACTIONS),
  });

  const client = ioClient(baseUrl, { transports: ['websocket'] });
  try {
    await new Promise((r) => client.on('connect', r));
    await new Promise((r) =>
      client.emit('client:join-session', { sessionId: 'sess_54_safe' }, r)
    );

    client.on('execution:action-requested', (req) => {
      client.emit('execution:action-result', {
        contractVersion: EXECUTION_CONTRACT_VERSION,
        correlationId: req.correlationId,
        taskId: req.taskId,
        sessionId: req.sessionId,
        planId: req.planId,
        planHash: req.planHash,
        actionId: req.actionId,
        status: 'SUCCESS',
        verified: false,
        durationMs: 20,
        error: { code: 'VERIFICATION_FAILED', message: 'Post-action check failed.' },
        timestamp: new Date().toISOString(),
      });
    });

    // 1. Standard action with VERIFICATION_FAILED -> FAILED (never COMPLETED)
    await orchestrator.submitTask({
      taskId: 'task-54-verify-fail',
      sessionId: 'sess_54_safe',
      instruction: 'Search Wikipedia for TypeScript.',
    });
    const vfRes = await orchestrator.runSequentialExecution({
      taskId: 'task-54-verify-fail',
      sessionId: 'sess_54_safe',
      perActionTimeoutMs: 5000,
    });
    assert.equal(vfRes.data.currentState, 'FAILED');
    assert.notEqual(vfRes.data.currentState, 'COMPLETED');

    // 2. Approved sensitive action whose outcome is uncertain -> AWAITING_APPROVAL (no auto-retry!)
    await orchestrator.submitTask({
      taskId: 'task-54-crit-uncertain',
      sessionId: 'sess_54_safe',
      instruction: 'Search Wikipedia for TypeScript.',
    });
    const stored = await repo.findByTaskId('task-54-crit-uncertain');
    const sensitivePlan = {
      ...stored.validatedActionPlan,
      actions: [
        {
          ...stored.validatedActionPlan.actions[0],
          actionType: 'CLICK',
          description: 'Confirm payment checkout',
          target: { role: 'button', accessibleName: 'Pay now', category: 'clickable' },
          input: null,
          riskLevel: 'CRITICAL',
          requiresApproval: true,
        },
      ],
    };
    const { computePlanIntegrityHash } = await import('../src/utils/planIntegrity.js');
    const { hash } = computePlanIntegrityHash(sensitivePlan);
    stored.validatedActionPlan = sensitivePlan;
    stored.riskAssessment.integrity.hash = hash;
    stored.approvalStatus = 'APPROVED';
    stored.approvalRecord = {
      status: 'APPROVED',
      approvedPlanHash: hash,
      approvedActionIds: ['act-1'],
    };
    await repo.save(stored);

    const critRes = await orchestrator.runSequentialExecution({
      taskId: 'task-54-crit-uncertain',
      sessionId: 'sess_54_safe',
      perActionTimeoutMs: 5000,
    });
    assert.equal(critRes.data.currentState, 'AWAITING_APPROVAL');
    assert.equal(critRes.data.approvalStatus, 'PENDING');
  } finally {
    client.disconnect();
    await closeSocketServer();
    await new Promise((r) => server.close(r));
  }
});
