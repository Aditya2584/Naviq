import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { io as ioClient } from 'socket.io-client';

import { loadEnvConfig } from '../src/config/env.js';
import { createApp } from '../src/app.js';
import { closeSocketServer, createSocketServer } from '../src/sockets/socketServer.js';
import { getSessionRoomName } from '../src/sockets/socketEvents.js';
import {
  InvalidStateTransitionError,
  TASK_LIFECYCLE_STATES,
  VALID_STATE_TRANSITIONS,
  applyStateTransition,
  canTransition,
  isTerminalState,
} from '../src/services/taskStateMachine.js';
import { createTaskRepository } from '../src/services/taskRepository.js';
import { createAgentOrchestratorService } from '../src/services/agentOrchestratorService.js';

async function startServerWithSockets(config, deps = {}) {
  let io = null;
  const orchestrator =
    deps.orchestrator ||
    createAgentOrchestratorService(config, {
      ...deps,
      emitTaskEvent(sessionId, eventName, payload) {
        if (io && sessionId) {
          io.to(getSessionRoomName(sessionId)).emit(eventName, payload);
        }
      },
    });
  const app = createApp(config, { ...deps, orchestrator });
  const server = http.createServer(app);
  io = createSocketServer(server, config, { orchestrator });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return {
    server,
    io,
    orchestrator,
    baseUrl: `http://127.0.0.1:${server.address().port}`,
  };
}

function makeReadyClient(overrides = {}) {
  let call = 0;
  return {
    models: {
      async generateContent() {
        call += 1;
        if (overrides.failAt === call) {
          throw new Error('Upstream Gemini failure');
        }
        if (call === 1) {
          return {
            text: JSON.stringify(
              overrides.intent || {
                goal: 'Open GitHub',
                category: 'NAVIGATE',
                expectedOutcome: 'NAVIGATION',
                confidence: 0.98,
                entities: [{ name: 'website', value: 'GitHub', confidence: 0.99 }],
                constraints: [],
                missingInformation: [],
                ambiguities: [],
                unsupportedReason: null,
              }
            ),
          };
        }
        return {
          text: JSON.stringify(
            overrides.plan || {
              explanation: 'Navigate to GitHub.',
              expectedFinalOutcome: 'GitHub homepage is open.',
              limitations: [],
              planStatusHint: 'READY',
              actions: [
                {
                  actionId: 'act-1',
                  stepNumber: 1,
                  actionType: 'NAVIGATE',
                  description: 'Open GitHub',
                  target: null,
                  input: { url: 'https://github.com' },
                  preconditions: ['Browser ready'],
                  expectedOutcome: 'GitHub loads',
                  verificationRequirement: 'URL is github.com',
                  riskLevel: 'LOW',
                  requiresApproval: false,
                  approvalReason: null,
                  status: 'PENDING',
                },
              ],
            }
          ),
        };
      },
    },
  };
}

test('Task State Machine validates all valid transitions, rejects invalid transitions, and protects terminal states', () => {
  // Check every declared transition in VALID_STATE_TRANSITIONS
  for (const [from, allowedSet] of Object.entries(VALID_STATE_TRANSITIONS)) {
    for (const to of allowedSet) {
      assert.equal(canTransition(from, to), true, `${from} -> ${to} should be valid`);
      const res = applyStateTransition(
        { currentState: from, transitionHistory: [] },
        to,
        `Test ${from} to ${to}`
      );
      assert.equal(res.changed, true);
      assert.equal(res.task.currentState, to);
      assert.equal(res.transition.fromState, from);
      assert.equal(res.transition.toState, to);
    }
  }

  // Idempotent repeated transition
  const same = applyStateTransition(
    { currentState: TASK_LIFECYCLE_STATES.PLANNING, transitionHistory: [] },
    TASK_LIFECYCLE_STATES.PLANNING,
    'Repeat'
  );
  assert.equal(same.changed, false);

  // Invalid transition: RECEIVED -> COMPLETED
  assert.throws(
    () =>
      applyStateTransition(
        { currentState: TASK_LIFECYCLE_STATES.RECEIVED, transitionHistory: [] },
        TASK_LIFECYCLE_STATES.COMPLETED,
        'Skip lifecycle'
      ),
    (err) => err instanceof InvalidStateTransitionError && err.statusCode === 409
  );

  // Terminal-state protection: COMPLETED, FAILED, CANCELLED cannot return to active states
  for (const term of [
    TASK_LIFECYCLE_STATES.COMPLETED,
    TASK_LIFECYCLE_STATES.FAILED,
    TASK_LIFECYCLE_STATES.CANCELLED,
  ]) {
    assert.equal(isTerminalState(term), true);
    assert.throws(
      () =>
        applyStateTransition(
          { currentState: term, transitionHistory: [] },
          TASK_LIFECYCLE_STATES.UNDERSTANDING,
          'Reopen'
        ),
      (err) => err instanceof InvalidStateTransitionError && err.statusCode === 409
    );
  }
});

test('Agent Orchestrator persists tasks across simulated backend restart and never marks plan-ready tasks COMPLETED', async () => {
  const config = loadEnvConfig({ NODE_ENV: 'test', GEMINI_API_KEY: 'test-key' });
  const sharedMemoryStore = new Map();

  const repo1 = createTaskRepository({ memoryStore: sharedMemoryStore, useDatabase: false });
  const orch1 = createAgentOrchestratorService(config, {
    taskRepository: repo1,
    createClient: () => makeReadyClient(),
  });

  const submitted = await orch1.submitTask({
    taskId: 'task-persist-1',
    sessionId: 'sess_persist_01',
    instruction: 'Open GitHub.',
  });

  assert.equal(submitted.data.currentState, TASK_LIFECYCLE_STATES.READY_FOR_EXECUTION);
  assert.notEqual(submitted.data.currentState, TASK_LIFECYCLE_STATES.COMPLETED);
  assert.equal(submitted.data.approvalStatus, 'NOT_REQUIRED');
  assert.ok(submitted.data.transitionHistory.length >= 4);

  // Simulate backend restart with a fresh repository/orchestrator pointing at the same store
  const repo2 = createTaskRepository({ memoryStore: sharedMemoryStore, useDatabase: false });
  const orch2 = createAgentOrchestratorService(config, {
    taskRepository: repo2,
    createClient: () => makeReadyClient(),
  });

  const restored = await orch2.getTask('task-persist-1', 'sess_persist_01');
  assert.equal(restored.currentState, TASK_LIFECYCLE_STATES.READY_FOR_EXECUTION);
  assert.equal(restored.originalInstruction, 'Open GitHub.');
  assert.equal(restored.validatedActionPlan.totalActions, 1);
});

test('REST API supports submit, status, details, clarification resumption, duplicate rejection, approval-required, validation failure, and cancellation', async () => {
  const config = loadEnvConfig({ NODE_ENV: 'test', GEMINI_API_KEY: 'test-key' });

  let mode = 'clarify';
  let step = 0;
  const dynamicClient = {
    models: {
      async generateContent() {
        step += 1;
        if (mode === 'clarify') {
          if (step === 1) {
            return {
              text: JSON.stringify({
                goal: 'Find a flight to Delhi',
                category: 'BOOKING',
                expectedOutcome: 'SEARCH_RESULTS',
                confidence: 0.78,
                entities: [{ name: 'destination', value: 'Delhi', confidence: 0.98 }],
                constraints: [],
                missingInformation: [
                  { field: 'origin', reason: 'Origin required', blocksPlanning: true, optional: false },
                ],
                ambiguities: [],
                unsupportedReason: null,
              }),
            };
          }
          if (step === 2) {
            return {
              text: JSON.stringify({
                goal: 'Find a flight from Bengaluru to Delhi',
                category: 'BOOKING',
                expectedOutcome: 'SEARCH_RESULTS',
                confidence: 0.95,
                entities: [
                  { name: 'destination', value: 'Delhi', confidence: 0.98 },
                  { name: 'origin', value: 'Bengaluru', confidence: 0.98 },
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
              explanation: 'Open Google Flights and search Bengaluru to Delhi.',
              expectedFinalOutcome: 'Flights shown.',
              limitations: [],
              planStatusHint: 'READY',
              actions: [
                {
                  actionId: 'act-1',
                  stepNumber: 1,
                  actionType: 'NAVIGATE',
                  description: 'Open Google Flights',
                  target: null,
                  input: { url: 'https://www.google.com/travel/flights' },
                  preconditions: ['Browser ready'],
                  expectedOutcome: 'Google Flights loads',
                  verificationRequirement: 'URL is google.com/travel/flights',
                  riskLevel: 'LOW',
                  requiresApproval: false,
                  approvalReason: null,
                  status: 'PENDING',
                },
                {
                  actionId: 'act-2',
                  stepNumber: 2,
                  actionType: 'TYPE',
                  description: 'Search Bengaluru to Delhi',
                  target: { role: 'searchbox', category: 'text-input' },
                  input: { text: 'Bengaluru to Delhi' },
                  preconditions: ['Google Flights loaded'],
                  expectedOutcome: 'Search entered',
                  verificationRequirement: 'Input shows Bengaluru to Delhi',
                  riskLevel: 'LOW',
                  requiresApproval: false,
                  approvalReason: null,
                  status: 'PENDING',
                },
              ],
            }),
          };
        }

        if (mode === 'approval') {
          if (step === 1) {
            return {
              text: JSON.stringify({
                goal: 'Delete my account',
                category: 'DATA_MANAGEMENT',
                expectedOutcome: 'ACTION_PREPARATION',
                confidence: 0.96,
                entities: [],
                constraints: [],
                missingInformation: [],
                ambiguities: [],
                unsupportedReason: null,
              }),
            };
          }
          return {
            text: JSON.stringify({
              explanation: 'Require explicit approval before deleting account.',
              expectedFinalOutcome: 'Awaiting approval for account deletion.',
              limitations: [],
              planStatusHint: 'READY',
              actions: [
                {
                  actionId: 'act-1',
                  stepNumber: 1,
                  actionType: 'CLICK',
                  description: 'Delete my account permanently',
                  target: { role: 'button', accessibleName: 'Delete account', category: 'clickable' },
                  input: null,
                  preconditions: ['Account settings open'],
                  expectedOutcome: 'Account deleted',
                  verificationRequirement: 'Deletion confirmed',
                  riskLevel: 'CRITICAL',
                  requiresApproval: true,
                  approvalReason: 'Account deletion is irreversible.',
                  status: 'APPROVAL_REQUIRED',
                },
              ],
            }),
          };
        }

        // mode === 'incomplete'
        if (step === 1) {
          return {
            text: JSON.stringify({
              goal: 'Compare iPhone 17 and Samsung Galaxy S25',
              category: 'COMPARE',
              expectedOutcome: 'COMPARISON',
              confidence: 0.95,
              entities: [
                { name: 'product_1', value: 'iPhone 17', confidence: 0.98 },
                { name: 'product_2', value: 'Samsung Galaxy S25', confidence: 0.98 },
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
            explanation: 'Open Google.',
            expectedFinalOutcome: 'Google opens.',
            limitations: [],
            planStatusHint: 'READY',
            actions: [
              {
                actionId: 'act-1',
                stepNumber: 1,
                actionType: 'NAVIGATE',
                description: 'Open Google',
                target: null,
                input: { url: 'https://www.google.com' },
                preconditions: ['Browser ready'],
                expectedOutcome: 'Google loads',
                verificationRequirement: 'URL is google.com',
                riskLevel: 'LOW',
                requiresApproval: false,
                approvalReason: null,
                status: 'PENDING',
              },
            ],
          }),
        };
      },
    },
  };

  const { server, baseUrl } = await startServerWithSockets(config, {
    createClient: () => dynamicClient,
  });

  try {
    // 1. Clarification flow -> READY_FOR_EXECUTION
    const s1 = await fetch(`${baseUrl}/api/tasks`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        taskId: 'task-api-1',
        sessionId: 'sess_api_01',
        instruction: 'Find a flight to Delhi.',
      }),
    });
    assert.equal(s1.status, 201);
    const b1 = await s1.json();
    assert.equal(b1.data.currentState, 'NEEDS_CLARIFICATION');

    // Duplicate taskId rejected with 409
    const dup = await fetch(`${baseUrl}/api/tasks`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        taskId: 'task-api-1',
        sessionId: 'sess_api_01',
        instruction: 'Find a flight to Delhi.',
      }),
    });
    assert.equal(dup.status, 409);

    // Clarify -> READY_FOR_EXECUTION
    const c1 = await fetch(`${baseUrl}/api/tasks/task-api-1/clarify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sessionId: 'sess_api_01',
        response: 'From Bengaluru.',
      }),
    });
    assert.equal(c1.status, 200);
    assert.equal((await c1.json()).data.currentState, 'READY_FOR_EXECUTION');

    // Status & details retrieval
    const st = await fetch(`${baseUrl}/api/tasks/task-api-1/status?sessionId=sess_api_01`);
    assert.equal(st.status, 200);
    assert.equal((await st.json()).data.currentState, 'READY_FOR_EXECUTION');

    const dt = await fetch(`${baseUrl}/api/tasks/task-api-1?sessionId=sess_api_01`);
    assert.equal(dt.status, 200);
    assert.equal((await dt.json()).data.validatedActionPlan.totalActions, 2);

    // Explicit cancellation -> CANCELLED, then terminal state prevents further transitions
    const can = await fetch(`${baseUrl}/api/tasks/task-api-1/cancel`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: 'sess_api_01', reason: 'No longer needed' }),
    });
    assert.equal(can.status, 200);
    assert.equal((await can.json()).data.currentState, 'CANCELLED');

    // 2. Approval-required task stays AWAITING_APPROVAL
    mode = 'approval';
    step = 0;
    const ap = await fetch(`${baseUrl}/api/tasks`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        taskId: 'task-api-approval',
        sessionId: 'sess_api_01',
        instruction: 'Delete my account.',
      }),
    });
    assert.equal(ap.status, 201);
    const apBody = await ap.json();
    assert.equal(apBody.data.currentState, 'AWAITING_APPROVAL');
    assert.equal(apBody.data.approvalStatus, 'PENDING');

    // 3. Incomplete plan -> FAILED (PLAN_INCOMPLETE)
    mode = 'incomplete';
    step = 0;
    const inc = await fetch(`${baseUrl}/api/tasks`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        taskId: 'task-api-incomplete',
        sessionId: 'sess_api_01',
        instruction: 'Compare iPhone 17 and Samsung Galaxy S25.',
      }),
    });
    assert.equal(inc.status, 201);
    const incBody = await inc.json();
    assert.equal(incBody.data.currentState, 'FAILED');
    assert.equal(incBody.data.error.code, 'PLAN_INCOMPLETE');
  } finally {
    await closeSocketServer();
    await new Promise((r) => server.close(r));
  }
});

test('Socket.IO delivers task lifecycle events only to the owning session room and rejects unauthorized/unjoined clients', async () => {
  const config = loadEnvConfig({ NODE_ENV: 'test', GEMINI_API_KEY: 'test-key' });
  const { server, baseUrl } = await startServerWithSockets(config, {
    createClient: () => makeReadyClient(),
  });

  const clientA = ioClient(baseUrl, { transports: ['websocket'] });
  const clientB = ioClient(baseUrl, { transports: ['websocket'] });

  try {
    await Promise.all([
      new Promise((r) => clientA.on('connect', r)),
      new Promise((r) => clientB.on('connect', r)),
    ]);

    // Submitting without joining session room is rejected with NOT_IN_SESSION
    const unjoinedAck = await new Promise((resolve) => {
      clientA.emit(
        'task:submit',
        { taskId: 'sock-unjoined', sessionId: 'sess_sock_a', instruction: 'Open GitHub.' },
        resolve
      );
    });
    assert.equal(unjoinedAck.success, false);
    assert.equal(unjoinedAck.error.code, 'NOT_IN_SESSION');

    // Join separate session rooms
    await new Promise((resolve) =>
      clientA.emit('client:join-session', { sessionId: 'sess_sock_a' }, resolve)
    );
    await new Promise((resolve) =>
      clientB.emit('client:join-session', { sessionId: 'sess_sock_b' }, resolve)
    );

    const eventsA = [];
    const eventsB = [];
    for (const ev of ['task:created', 'task:state-changed', 'task:plan-ready']) {
      clientA.on(ev, (p) => eventsA.push({ ev, p }));
      clientB.on(ev, (p) => eventsB.push({ ev, p }));
    }

    const submitAck = await new Promise((resolve) => {
      clientA.emit(
        'task:submit',
        { taskId: 'sock-task-1', sessionId: 'sess_sock_a', instruction: 'Open GitHub.' },
        resolve
      );
    });
    assert.equal(submitAck.success, true);
    assert.equal(submitAck.data.currentState, 'READY_FOR_EXECUTION');

    await new Promise((r) => setTimeout(r, 80));
    assert.ok(eventsA.some((e) => e.ev === 'task:created'));
    assert.ok(eventsA.some((e) => e.ev === 'task:state-changed'));
    assert.ok(eventsA.some((e) => e.ev === 'task:plan-ready'));
    assert.equal(eventsB.length, 0, 'Unrelated session must not receive private task events');
  } finally {
    clientA.disconnect();
    clientB.disconnect();
    await closeSocketServer();
    await new Promise((r) => server.close(r));
  }
});
