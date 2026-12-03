import test from 'node:test';
import assert from 'node:assert/strict';

import {
  clarifyAiTask,
  submitAiTask,
} from '../src/services/backendApi.js';
import {
  TASK_STATES,
  TASK_STORAGE_KEY,
  getActiveTaskState,
  handleCancelTask,
  handleClarifyTask,
  handleSubmitTask,
  handleTaskSocketEvent,
  recoverTaskStateOnStartup,
  resetActiveTaskState,
} from '../src/background/taskStateManager.js';
import { SOCKET_EVENTS } from '../src/shared/messages.js';

function createMockStorage() {
  const store = new Map();
  return {
    async get(key) {
      return store.has(key) ? { [key]: store.get(key) } : {};
    },
    async set(obj) {
      for (const [k, v] of Object.entries(obj)) {
        store.set(k, v);
      }
    },
    async remove(key) {
      store.delete(key);
    },
  };
}

test('submitAiTask and clarifyAiTask handle success, backend unavailable, and invalid responses', async () => {
  const okFetch = async () => ({
    ok: true,
    status: 200,
    async json() {
      return {
        success: true,
        data: { taskId: 'task-1', status: 'COMPLETED', assistantMessage: 'Done' },
      };
    },
  });

  const okRes = await submitAiTask(
    { taskId: 'task-1', instruction: 'Search phones' },
    { fetchImpl: okFetch }
  );
  assert.equal(okRes.success, true);
  assert.equal(okRes.data.status, 'COMPLETED');

  const downFetch = async () => {
    throw new Error('ECONNREFUSED');
  };
  const downRes = await submitAiTask(
    { taskId: 'task-2', instruction: 'Search phones' },
    { fetchImpl: downFetch }
  );
  assert.equal(downRes.success, false);
  assert.match(downRes.error, /Unable to reach Naviq backend/);

  const badClarify = await clarifyAiTask(
    { taskId: 'task-2', intent: {}, response: 'Delhi' },
    {
      fetchImpl: async () => ({
        ok: true,
        status: 200,
        async json() {
          return { unexpected: true };
        },
      }),
    }
  );
  assert.equal(badClarify.success, false);
});

test('taskStateManager rejects empty input, guards duplicate submissions, persists state, and recovers on SW restart', async () => {
  const storage = createMockStorage();
  await resetActiveTaskState(storage);

  // Empty instruction rejected
  const emptyRes = await handleSubmitTask({ instruction: '   ' }, { storage });
  assert.equal(emptyRes.success, false);
  assert.match(emptyRes.error, /cannot be empty/);

  // Duplicate concurrent submission guard + popup closure persistence
  let resolveSlow;
  const slowPromise = new Promise((r) => {
    resolveSlow = r;
  });

  const firstSubmitPromise = handleSubmitTask(
    { instruction: 'Find a flight to Delhi' },
    {
      storage,
      submitAiTask: async ({ taskId }) => {
        await slowPromise;
        return {
          success: true,
          data: {
            taskId,
            status: TASK_STATES.NEEDS_CLARIFICATION,
            assistantMessage: 'Where are you flying from?',
            intent: { goal: 'Find flight to Delhi', status: 'NEEDS_CLARIFICATION' },
            clarificationQuestions: ['Where are you flying from?'],
          },
        };
      },
    }
  );

  // Wait one microtask so first submit acquires isProcessing
  await new Promise((r) => setTimeout(r, 10));
  const dupRes = await handleSubmitTask(
    { instruction: 'Another task' },
    { storage }
  );
  assert.equal(dupRes.success, false);
  assert.match(dupRes.error, /already being processed/);

  resolveSlow();
  const firstRes = await firstSubmitPromise;
  assert.equal(firstRes.success, true);
  assert.equal(firstRes.data.status, TASK_STATES.NEEDS_CLARIFICATION);

  // Simulate popup reopen reading persisted state
  const persisted = await getActiveTaskState(storage);
  assert.equal(persisted.status, TASK_STATES.NEEDS_CLARIFICATION);

  // Successful clarification submission
  const clarifyRes = await handleClarifyTask(
    { response: 'From Bengaluru on Dec 15' },
    {
      storage,
      clarifyAiTask: async ({ taskId }) => ({
        success: true,
        data: {
          taskId,
          status: TASK_STATES.COMPLETED,
          assistantMessage: 'Plan ready.',
          intent: { goal: 'Find flight to Delhi', status: 'READY' },
          plan: { totalActions: 1, actions: [] },
        },
      }),
    }
  );
  assert.equal(clarifyRes.success, true);
  assert.equal(clarifyRes.data.status, TASK_STATES.COMPLETED);

  // Simulate MV3 service worker restart while SUBMITTING
  await storage.set({
    [TASK_STORAGE_KEY]: {
      taskId: 'task-crashed',
      instruction: 'Test crash',
      status: TASK_STATES.SUBMITTING,
    },
  });
  const recovered = await recoverTaskStateOnStartup(storage);
  assert.equal(recovered.status, TASK_STATES.FAILED);
  assert.match(recovered.error, /service worker restarted/);
});

test('taskStateManager preserves taskId, originalInstruction, entities, and clarificationUpdates across multiple clarification turns', async () => {
  const storage = createMockStorage();
  await resetActiveTaskState(storage);

  const clarifyPayloads = [];
  await handleSubmitTask(
    { instruction: 'Find a flight to Delhi.' },
    {
      storage,
      submitAiTask: async ({ taskId }) => ({
        success: true,
        data: {
          taskId,
          status: TASK_STATES.NEEDS_CLARIFICATION,
          assistantMessage: 'Please specify origin.',
          intent: {
            originalInstruction: 'Find a flight to Delhi.',
            goal: 'Find a flight to Delhi',
            category: 'BOOKING',
            confidence: 0.8,
            entities: [{ name: 'destination', value: 'Delhi', confidence: 1 }],
            constraints: [],
            missingInformation: [
              { field: 'origin', reason: 'Required', blocksPlanning: true, optional: false },
              { field: 'date', reason: 'Required', blocksPlanning: true, optional: false },
            ],
            ambiguities: [],
            clarificationUpdates: [],
            status: 'NEEDS_CLARIFICATION',
            clarificationQuestions: ['Please specify origin.', 'Please specify date.'],
            unsupportedReason: null,
          },
          clarificationQuestions: ['Please specify origin.', 'Please specify date.'],
        },
      }),
    }
  );

  const turn2 = await handleClarifyTask(
    { response: 'From Bengaluru' },
    {
      storage,
      clarifyAiTask: async (payload) => {
        clarifyPayloads.push(payload);
        return {
          success: true,
          data: {
            taskId: payload.taskId,
            status: TASK_STATES.NEEDS_CLARIFICATION,
            assistantMessage: 'Please specify date.',
            intent: {
              ...payload.intent,
              entities: [
                ...payload.intent.entities,
                { name: 'origin', value: 'Bengaluru', confidence: 1 },
              ],
              clarificationUpdates: ['From Bengaluru'],
              clarificationQuestions: ['Please specify date.'],
            },
            clarificationQuestions: ['Please specify date.'],
          },
        };
      },
    }
  );
  assert.equal(turn2.success, true);
  assert.equal(turn2.data.status, TASK_STATES.NEEDS_CLARIFICATION);

  const turn3 = await handleClarifyTask(
    { response: 'On December 15' },
    {
      storage,
      clarifyAiTask: async (payload) => {
        clarifyPayloads.push(payload);
        return {
          success: true,
          data: {
            taskId: payload.taskId,
            status: TASK_STATES.COMPLETED,
            assistantMessage: 'Plan ready.',
            intent: {
              ...payload.intent,
              status: 'READY',
              entities: [
                ...payload.intent.entities,
                { name: 'date', value: 'December 15', confidence: 0.95 },
              ],
              clarificationUpdates: ['From Bengaluru', 'On December 15'],
              clarificationQuestions: [],
            },
            clarificationQuestions: [],
            plan: { totalActions: 1, actions: [] },
          },
        };
      },
    }
  );

  assert.equal(turn3.success, true);
  assert.equal(turn3.data.status, TASK_STATES.COMPLETED);
  assert.equal(clarifyPayloads.length, 2);
  assert.equal(clarifyPayloads[0].taskId, clarifyPayloads[1].taskId);
  assert.equal(clarifyPayloads[1].intent.originalInstruction, 'Find a flight to Delhi.');
  assert.deepEqual(clarifyPayloads[1].intent.clarificationUpdates, ['From Bengaluru']);
  assert.deepEqual(clarifyPayloads[1].intent.clarificationQuestions, ['Please specify date.']);
  assert.equal(turn3.data.intent.entities.length, 3);
});

test('Phase 5.1: handleCancelTask and handleTaskSocketEvent synchronize orchestrated task states', async () => {
  const storage = createMockStorage();
  await resetActiveTaskState(storage);

  const submitted = await handleSubmitTask(
    { instruction: 'Open GitHub.' },
    {
      storage,
      sessionId: 'sess_ext_01',
      submitAiTask: async ({ taskId, sessionId }) => ({
        success: true,
        data: {
          taskId,
          sessionId,
          currentState: TASK_STATES.READY_FOR_EXECUTION,
          approvalStatus: 'NOT_REQUIRED',
          assistantMessage: 'Ready for execution.',
          intentUnderstanding: { goal: 'Open GitHub', category: 'NAVIGATE' },
          validatedActionPlan: { totalActions: 1, actions: [] },
          riskAssessment: { valid: true, status: 'APPROVED_FOR_REVIEW' },
          transitionHistory: [],
        },
      }),
    }
  );
  assert.equal(submitted.success, true);
  assert.equal(submitted.data.status, TASK_STATES.READY_FOR_EXECUTION);
  assert.equal(submitted.data.sessionId, 'sess_ext_01');

  await handleTaskSocketEvent(
    SOCKET_EVENTS.TASK_STATE_CHANGED,
    {
      taskId: submitted.data.taskId,
      currentState: TASK_STATES.AWAITING_APPROVAL,
      approvalStatus: 'PENDING',
    },
    storage
  );
  const afterSocket = await getActiveTaskState(storage);
  assert.equal(afterSocket.status, TASK_STATES.AWAITING_APPROVAL);

  const cancelled = await handleCancelTask(
    { reason: 'User cancelled' },
    {
      storage,
      sessionId: 'sess_ext_01',
      cancelTask: async () => ({
        success: true,
        data: {
          taskId: submitted.data.taskId,
          currentState: TASK_STATES.CANCELLED,
          assistantMessage: 'User cancelled',
          transitionHistory: [],
        },
      }),
    }
  );
  assert.equal(cancelled.success, true);
  assert.equal(cancelled.data.status, TASK_STATES.CANCELLED);
});
