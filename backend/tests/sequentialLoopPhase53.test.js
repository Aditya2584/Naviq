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

async function startLoopServer(config, deps = {}) {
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

function makeThreeStepPlanClient() {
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
              confidence: 0.97,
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
            explanation: 'Navigate to Wikipedia, type TypeScript, and click search.',
            expectedFinalOutcome: 'TypeScript article/results shown.',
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
                description: 'Type TypeScript into search box',
                target: { role: 'searchbox', accessibleName: 'Search Wikipedia', category: 'text-input' },
                input: { text: 'TypeScript' },
                preconditions: ['Wikipedia loaded'],
                expectedOutcome: 'Search input contains TypeScript',
                verificationRequirement: 'Input value matches TypeScript',
                riskLevel: 'LOW',
                requiresApproval: false,
                approvalReason: null,
                status: 'PENDING',
              },
              {
                actionId: 'act-3',
                stepNumber: 3,
                actionType: 'CLICK',
                description: 'Click search button',
                target: { role: 'button', accessibleName: 'Search', category: 'clickable' },
                input: null,
                preconditions: ['Search query entered'],
                expectedOutcome: 'Search submitted',
                verificationRequirement: 'Results page loads',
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

test('Phase 5.3: sequential loop executes multi-step plan in order, verifies each step, and transitions to COMPLETED', async () => {
  const config = loadEnvConfig({ NODE_ENV: 'test', GEMINI_API_KEY: 'test-key' });
  const { server, baseUrl, orchestrator } = await startLoopServer(config, {
    createClient: () => makeThreeStepPlanClient(),
  });

  const client = ioClient(baseUrl, { transports: ['websocket'] });
  try {
    await new Promise((r) => client.on('connect', r));
    await new Promise((r) =>
      client.emit('client:join-session', { sessionId: 'sess_53_ok' }, r)
    );

    const dispatchedOrder = [];
    const progressEvents = [];
    let completedEvent = null;

    client.on('execution:progress', (p) => progressEvents.push(p.executionProgress));
    client.on('task:completed', (p) => {
      completedEvent = p;
    });

    client.on('execution:action-requested', (req) => {
      dispatchedOrder.push({ actionId: req.actionId, stepNumber: req.stepNumber });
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
        durationMs: 25,
        details: { step: req.stepNumber },
        error: null,
        timestamp: new Date().toISOString(),
      });
    });

    const sub = await orchestrator.submitTask({
      taskId: 'task-53-ok',
      sessionId: 'sess_53_ok',
      instruction: 'Search Wikipedia for TypeScript.',
    });
    assert.equal(sub.data.currentState, 'READY_FOR_EXECUTION');

    const execRes = await fetch(`${baseUrl}/api/tasks/task-53-ok/execute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: 'sess_53_ok', perActionTimeoutMs: 5000 }),
    });
    assert.equal(execRes.status, 200);
    const body = await execRes.json();

    assert.equal(body.data.currentState, 'COMPLETED');
    assert.equal(body.data.currentActionIndex, 3);
    assert.equal(body.data.executedActions.length, 3);
    assert.deepEqual(
      dispatchedOrder.map((d) => d.actionId),
      ['act-1', 'act-2', 'act-3']
    );
    assert.equal(body.data.executionProgress.executionStatus, 'COMPLETED');
    assert.equal(body.data.executionProgress.completedCount, 3);
    assert.ok(progressEvents.length >= 3);
    assert.ok(completedEvent);
  } finally {
    client.disconnect();
    await closeSocketServer();
    await new Promise((r) => server.close(r));
  }
});

test('Phase 5.3: failure on step 2 (stale target / failed verification) stops loop and never dispatches step 3', async () => {
  const config = loadEnvConfig({ NODE_ENV: 'test', GEMINI_API_KEY: 'test-key' });
  const { server, baseUrl, orchestrator } = await startLoopServer(config, {
    createClient: () => makeThreeStepPlanClient(),
  });

  const client = ioClient(baseUrl, { transports: ['websocket'] });
  try {
    await new Promise((r) => client.on('connect', r));
    await new Promise((r) =>
      client.emit('client:join-session', { sessionId: 'sess_53_fail' }, r)
    );

    const dispatched = [];
    client.on('execution:action-requested', (req) => {
      dispatched.push(req.actionId);
      if (req.actionId === 'act-2') {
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
          durationMs: 12,
          error: { code: 'VERIFICATION_FAILED', message: 'Post-action verification failed.' },
          timestamp: new Date().toISOString(),
        });
        return;
      }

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
        durationMs: 15,
        error: null,
        timestamp: new Date().toISOString(),
      });
    });

    await orchestrator.submitTask({
      taskId: 'task-53-fail',
      sessionId: 'sess_53_fail',
      instruction: 'Search Wikipedia for TypeScript.',
    });

    const res = await orchestrator.runSequentialExecution({
      taskId: 'task-53-fail',
      sessionId: 'sess_53_fail',
      perActionTimeoutMs: 5000,
    });

    assert.equal(res.data.currentState, 'FAILED');
    assert.equal(res.data.error.code, 'VERIFICATION_FAILED');
    assert.deepEqual(dispatched, ['act-1', 'act-2']);
    assert.equal(res.data.executedActions.length, 2);
  } finally {
    client.disconnect();
    await closeSocketServer();
    await new Promise((r) => server.close(r));
  }
});

test('Phase 5.3: pause and resume continue from currentActionIndex without repeating earlier steps', async () => {
  const config = loadEnvConfig({ NODE_ENV: 'test', GEMINI_API_KEY: 'test-key' });
  const { server, baseUrl, orchestrator } = await startLoopServer(config, {
    createClient: () => makeThreeStepPlanClient(),
  });

  const client = ioClient(baseUrl, { transports: ['websocket'] });
  try {
    await new Promise((r) => client.on('connect', r));
    await new Promise((r) =>
      client.emit('client:join-session', { sessionId: 'sess_53_pause' }, r)
    );

    const dispatched = [];
    client.on('execution:action-requested', async (req) => {
      dispatched.push(req.actionId);
      if (req.actionId === 'act-1') {
        // Request pause while step 1 is in flight
        await fetch(`${baseUrl}/api/tasks/task-53-pause/pause`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ sessionId: 'sess_53_pause', reason: 'Pause after step 1' }),
        });
      }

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
        durationMs: 20,
        error: null,
        timestamp: new Date().toISOString(),
      });
    });

    await orchestrator.submitTask({
      taskId: 'task-53-pause',
      sessionId: 'sess_53_pause',
      instruction: 'Search Wikipedia for TypeScript.',
    });

    const pausedRun = await fetch(`${baseUrl}/api/tasks/task-53-pause/execute`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: 'sess_53_pause', perActionTimeoutMs: 5000 }),
    });
    const pausedBody = await pausedRun.json();

    assert.equal(pausedBody.data.currentState, 'READY_FOR_EXECUTION');
    assert.equal(pausedBody.data.executionProgress.executionStatus, 'PAUSED');
    assert.equal(pausedBody.data.currentActionIndex, 1);
    assert.deepEqual(dispatched, ['act-1']);

    // Resume -> completes steps 2 and 3 without re-running step 1
    const resumedRun = await fetch(`${baseUrl}/api/tasks/task-53-pause/resume`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: 'sess_53_pause', perActionTimeoutMs: 5000 }),
    });
    const resumedBody = await resumedRun.json();
    assert.equal(resumedBody.data.currentState, 'COMPLETED');
    assert.deepEqual(dispatched, ['act-1', 'act-2', 'act-3']);
  } finally {
    client.disconnect();
    await closeSocketServer();
    await new Promise((r) => server.close(r));
  }
});

test('Phase 5.3: mid-plan unapproved sensitive step transitions to AWAITING_APPROVAL and blocks execution', async () => {
  const config = loadEnvConfig({ NODE_ENV: 'test', GEMINI_API_KEY: 'test-key' });
  const { server, baseUrl, repo, orchestrator } = await startLoopServer(config, {
    createClient: () => makeThreeStepPlanClient(),
  });

  const client = ioClient(baseUrl, { transports: ['websocket'] });
  try {
    await new Promise((r) => client.on('connect', r));
    await new Promise((r) =>
      client.emit('client:join-session', { sessionId: 'sess_53_appr' }, r)
    );

    const sub = await orchestrator.submitTask({
      taskId: 'task-53-appr',
      sessionId: 'sess_53_appr',
      instruction: 'Search Wikipedia for TypeScript.',
    });

    // Simulate step 2 requiring approval while task is at index 1
    const stored = await repo.findByTaskId('task-53-appr');
    stored.currentActionIndex = 1;
    stored.validatedActionPlan.actions[1].riskLevel = 'CRITICAL';
    stored.validatedActionPlan.actions[1].requiresApproval = true;
    await repo.save(stored);
    void sub;

    const res = await orchestrator.runSequentialExecution({
      taskId: 'task-53-appr',
      sessionId: 'sess_53_appr',
      perActionTimeoutMs: 5000,
    });

    assert.equal(res.data.currentState, 'AWAITING_APPROVAL');
    assert.equal(res.data.approvalStatus, 'PENDING');
    assert.equal(res.data.executionProgress.executionStatus, 'AWAITING_APPROVAL');
  } finally {
    client.disconnect();
    await closeSocketServer();
    await new Promise((r) => server.close(r));
  }
});
