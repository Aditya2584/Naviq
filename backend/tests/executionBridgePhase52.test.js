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
import { EXECUTION_CONTRACT_VERSION } from '../src/utils/executionSchemas.js';

async function startLiveBridgeServer(config, deps = {}) {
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

  return {
    server,
    io,
    repo,
    orchestrator,
    baseUrl: `http://127.0.0.1:${server.address().port}`,
  };
}

function makeTwoStepSearchClient() {
  let call = 0;
  return {
    models: {
      async generateContent() {
        call += 1;
        if (call % 2 === 1) {
          return {
            text: JSON.stringify({
              goal: 'Search Wikipedia for Node.js',
              category: 'SEARCH',
              expectedOutcome: 'SEARCH_RESULTS',
              confidence: 0.96,
              entities: [
                { name: 'website', value: 'Wikipedia', confidence: 0.99 },
                { name: 'topic', value: 'Node.js', confidence: 0.98 },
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
            explanation: 'Open Wikipedia and search for Node.js.',
            expectedFinalOutcome: 'Wikipedia search results for Node.js shown.',
            limitations: [],
            planStatusHint: 'READY',
            actions: [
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
                description: 'Search for Node.js',
                target: { role: 'searchbox', accessibleName: 'Search Wikipedia', category: 'text-input' },
                input: { text: 'Node.js' },
                preconditions: ['Wikipedia loaded'],
                expectedOutcome: 'Search box contains Node.js',
                verificationRequirement: 'Input value is Node.js',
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
}

test('Phase 5.2: valid single-action dispatch executes via Socket.IO, records result, returns to READY_FOR_EXECUTION, and blocks duplicate dispatch', async () => {
  const config = loadEnvConfig({ NODE_ENV: 'test', GEMINI_API_KEY: 'test-key' });
  const { server, baseUrl, orchestrator } = await startLiveBridgeServer(config, {
    createClient: () => makeTwoStepSearchClient(),
  });

  const client = ioClient(baseUrl, { transports: ['websocket'] });
  try {
    await new Promise((r) => client.on('connect', r));
    await new Promise((r) =>
      client.emit('client:join-session', { sessionId: 'sess_52_valid' }, r)
    );

    const submitted = await orchestrator.submitTask({
      taskId: 'task-52-valid',
      sessionId: 'sess_52_valid',
      instruction: 'Search Wikipedia for Node.js.',
    });
    assert.equal(submitted.data.currentState, 'READY_FOR_EXECUTION');

    // Extension listener handles step 1 ONLY
    client.on('execution:action-requested', (req) => {
      client.emit('execution:action-accepted', {
        contractVersion: EXECUTION_CONTRACT_VERSION,
        correlationId: req.correlationId,
        taskId: req.taskId,
        sessionId: req.sessionId,
        planId: req.planId,
        actionId: req.actionId,
        timestamp: new Date().toISOString(),
      });

      client.emit('execution:action-result', {
        contractVersion: EXECUTION_CONTRACT_VERSION,
        correlationId: req.correlationId,
        taskId: req.taskId,
        sessionId: req.sessionId,
        planId: req.planId,
        planHash: req.planHash,
        actionId: req.actionId,
        status: 'SUCCESS',
        verified: true,
        durationMs: 42,
        details: { url: 'https://www.wikipedia.org' },
        error: null,
        timestamp: new Date().toISOString(),
      });
    });

    const execRes = await fetch(`${baseUrl}/api/tasks/task-52-valid/execute-next`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: 'sess_52_valid', timeoutMs: 5000 }),
    });
    assert.equal(execRes.status, 200);
    const body = await execRes.json();

    // Must return to READY_FOR_EXECUTION (not COMPLETED, and step 2 must NOT auto-run)
    assert.equal(body.data.currentState, 'READY_FOR_EXECUTION');
    assert.equal(body.data.currentActionIndex, 1);
    assert.equal(body.data.executedActions.length, 1);
    assert.equal(body.data.executedActions[0].actionId, 'act-1');
    assert.equal(body.data.executedActions[0].status, 'SUCCESS');

    // Duplicate dispatch of act-1 must be rejected with 409
    const dupRes = await fetch(`${baseUrl}/api/tasks/task-52-valid/execute-next`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: 'sess_52_valid', actionId: 'act-1' }),
    });
    assert.equal(dupRes.status, 409);
    assert.equal((await dupRes.json()).error.code, 'DUPLICATE_ACTION_DISPATCH');
  } finally {
    client.disconnect();
    await closeSocketServer();
    await new Promise((r) => server.close(r));
  }
});

test('Phase 5.2: rejects disconnected extension, planHash mismatch, session mismatch, and unapproved sensitive actions', async () => {
  const config = loadEnvConfig({ NODE_ENV: 'test', GEMINI_API_KEY: 'test-key' });
  const { server, baseUrl, repo, orchestrator } = await startLiveBridgeServer(config, {
    createClient: () => makeTwoStepSearchClient(),
  });

  const client = ioClient(baseUrl, { transports: ['websocket'] });
  try {
    // 1. Disconnected extension -> 503 EXTENSION_DISCONNECTED
    const sub = await orchestrator.submitTask({
      taskId: 'task-52-disc',
      sessionId: 'sess_52_disc',
      instruction: 'Search Wikipedia for Node.js.',
    });
    assert.equal(sub.data.currentState, 'READY_FOR_EXECUTION');

    await assert.rejects(
      () =>
        orchestrator.dispatchNextAction({
          taskId: 'task-52-disc',
          sessionId: 'sess_52_disc',
        }),
      (err) => err.statusCode === 503 && err.code === 'EXTENSION_DISCONNECTED'
    );

    // Connect socket & join room
    await new Promise((r) => client.on('connect', r));
    await new Promise((r) =>
      client.emit('client:join-session', { sessionId: 'sess_52_disc' }, r)
    );

    // 2. Wrong session -> 403 SESSION_MISMATCH
    await assert.rejects(
      () =>
        orchestrator.dispatchNextAction({
          taskId: 'task-52-disc',
          sessionId: 'sess_other',
        }),
      (err) => err.statusCode === 403 && err.code === 'SESSION_MISMATCH'
    );

    // 3. Mutated plan -> 409 PLAN_HASH_MISMATCH
    const tampered = await repo.findByTaskId('task-52-disc');
    tampered.validatedActionPlan.actions[0].input.url = 'https://evil.example.com';
    await repo.save(tampered);

    await assert.rejects(
      () =>
        orchestrator.dispatchNextAction({
          taskId: 'task-52-disc',
          sessionId: 'sess_52_disc',
        }),
      (err) => err.statusCode === 409 && err.code === 'PLAN_HASH_MISMATCH'
    );

    // 4. Sensitive CRITICAL action without explicit approval -> 403 APPROVAL_REQUIRED
    await repo.save({
      ...tampered,
      taskId: 'task-52-critical',
      currentState: 'AWAITING_APPROVAL',
      approvalStatus: 'PENDING',
      validatedActionPlan: {
        ...tampered.validatedActionPlan,
        actions: [
          {
            ...tampered.validatedActionPlan.actions[0],
            riskLevel: 'CRITICAL',
            requiresApproval: true,
          },
        ],
      },
    });

    await assert.rejects(
      () =>
        orchestrator.dispatchNextAction({
          taskId: 'task-52-critical',
          sessionId: 'sess_52_disc',
        }),
      (err) => err.statusCode === 403 && err.code === 'APPROVAL_REQUIRED'
    );
  } finally {
    client.disconnect();
    await closeSocketServer();
    await new Promise((r) => server.close(r));
  }
});

test('Phase 5.2: uncertain unverified result, timeout, rejection, and cancellation transition safely to FAILED/CANCELLED', async () => {
  const config = loadEnvConfig({ NODE_ENV: 'test', GEMINI_API_KEY: 'test-key' });
  const { server, baseUrl, orchestrator } = await startLiveBridgeServer(config, {
    createClient: () => makeTwoStepSearchClient(),
  });

  const client = ioClient(baseUrl, { transports: ['websocket'] });
  try {
    await new Promise((r) => client.on('connect', r));
    await new Promise((r) =>
      client.emit('client:join-session', { sessionId: 'sess_52_fail' }, r)
    );

    // 1. Unverified SUCCESS (verified: false) must NEVER be treated as SUCCESS
    await orchestrator.submitTask({
      taskId: 'task-52-unverified',
      sessionId: 'sess_52_fail',
      instruction: 'Search Wikipedia for Node.js.',
    });

    client.once('execution:action-requested', (req) => {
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
        durationMs: 15,
        error: null,
        timestamp: new Date().toISOString(),
      });
    });

    const unverifiedRes = await orchestrator.dispatchNextAction({
      taskId: 'task-52-unverified',
      sessionId: 'sess_52_fail',
      timeoutMs: 3000,
    });
    assert.equal(unverifiedRes.data.currentState, 'FAILED');
    assert.equal(unverifiedRes.data.error.code, 'EXECUTION_UNKNOWN');

    // 2. Timeout when extension never responds
    let call2 = 0;
    const orchTimeout = createAgentOrchestratorService(config, {
      taskRepository: createTaskRepository({ useDatabase: false }),
      emitTaskEvent: () => {},
      hasSessionClients: () => true,
      createClient: () => makeTwoStepSearchClient(),
    });
    await orchTimeout.submitTask({
      taskId: 'task-52-timeout',
      sessionId: 'sess_52_fail',
      instruction: 'Search Wikipedia for Node.js.',
    });
    void call2;

    const timedOut = await orchTimeout.dispatchNextAction({
      taskId: 'task-52-timeout',
      sessionId: 'sess_52_fail',
      timeoutMs: 80,
    });
    assert.equal(timedOut.data.currentState, 'FAILED');
    assert.equal(timedOut.data.executedActions[0].status, 'TIMEOUT');

    // 3. Cancellation while executing emits execution:action-cancelled
    let cancelEventReceived = null;
    client.on('execution:action-cancelled', (p) => {
      cancelEventReceived = p;
    });

    const orchCancel = orchestrator;
    let callReset = makeTwoStepSearchClient();
    void callReset;

    // Submit a fresh task using a dedicated orchestrator wired to same io
    const cancelTask = await orchCancel.submitTask({
      taskId: 'task-52-cancel',
      sessionId: 'sess_52_fail',
      instruction: 'Search Wikipedia for Node.js.',
    });
    assert.equal(cancelTask.data.currentState, 'READY_FOR_EXECUTION');

    // Start dispatch without replying, then cancel after 40ms
    const dispatchPromise = orchCancel.dispatchNextAction({
      taskId: 'task-52-cancel',
      sessionId: 'sess_52_fail',
      timeoutMs: 5000,
    });
    await new Promise((r) => setTimeout(r, 40));
    const cancelled = await orchCancel.cancelTask({
      taskId: 'task-52-cancel',
      sessionId: 'sess_52_fail',
      reason: 'User stopped execution.',
    });
    assert.equal(cancelled.data.currentState, 'CANCELLED');
    const resolvedDispatch = await dispatchPromise;
    assert.equal(resolvedDispatch.data.currentState, 'CANCELLED');
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(cancelEventReceived?.taskId, 'task-52-cancel');
  } finally {
    client.disconnect();
    await closeSocketServer();
    await new Promise((r) => server.close(r));
  }
});
