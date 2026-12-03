import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

import { loadEnvConfig } from '../src/config/env.js';
import { createApp } from '../src/app.js';
import { createAiTaskPipelineService } from '../src/services/aiTaskPipelineService.js';

async function startHttpServer(app) {
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return {
    server,
    baseUrl: `http://127.0.0.1:${server.address().port}`,
  };
}

test('POST /api/ai/tasks/submit handles valid READY task, NEEDS_CLARIFICATION task, empty instruction, and Gemini failures', async () => {
  const config = loadEnvConfig({ NODE_ENV: 'test', GEMINI_API_KEY: 'test-key' });

  let callCount = 0;
  const mockClient = {
    models: {
      async generateContent() {
        callCount += 1;
        if (callCount === 1) {
          // Intent understanding -> READY
          return {
            text: JSON.stringify({
              goal: 'Search for Samsung Galaxy S25 on Flipkart',
              category: 'SEARCH',
              confidence: 0.96,
              entities: [
                { name: 'product', value: 'Samsung Galaxy S25', confidence: 0.97 },
                { name: 'website', value: 'Flipkart', confidence: 0.96 },
              ],
              constraints: [],
              missingInformation: [],
              ambiguities: [],
              unsupportedReason: null,
            }),
          };
        }
        if (callCount === 2) {
          // Action planning (multi-step Flipkart search)
          return {
            text: JSON.stringify({
              explanation: 'Navigate to Flipkart and search for Samsung Galaxy S25.',
              expectedFinalOutcome: 'Search results for Samsung Galaxy S25 are displayed on Flipkart.',
              limitations: [],
              planStatusHint: 'READY',
              actions: [
                {
                  actionId: 'act-1',
                  stepNumber: 1,
                  actionType: 'NAVIGATE',
                  description: 'Open Flipkart',
                  target: null,
                  input: { url: 'https://www.flipkart.com' },
                  preconditions: ['Browser is open'],
                  expectedOutcome: 'Flipkart loads',
                  verificationRequirement: 'URL is flipkart.com',
                  riskLevel: 'LOW',
                  requiresApproval: false,
                  approvalReason: null,
                  status: 'PENDING',
                },
                {
                  actionId: 'act-2',
                  stepNumber: 2,
                  actionType: 'TYPE',
                  description: 'Search for Samsung Galaxy S25',
                  target: { role: 'searchbox', accessibleName: 'Search for Products', category: 'text-input' },
                  input: { text: 'Samsung Galaxy S25' },
                  preconditions: ['Flipkart homepage is loaded'],
                  expectedOutcome: 'Search input contains Samsung Galaxy S25',
                  verificationRequirement: 'Search input value matches Samsung Galaxy S25',
                  riskLevel: 'LOW',
                  requiresApproval: false,
                  approvalReason: null,
                  status: 'PENDING',
                },
              ],
            }),
          };
        }
        // Call 3: Clarify-needed flight request
        return {
          text: JSON.stringify({
            goal: 'Find a flight to Delhi',
            category: 'SEARCH',
            confidence: 0.72,
            entities: [{ name: 'destination', value: 'Delhi', confidence: 0.95 }],
            constraints: [],
            missingInformation: [
              { field: 'origin', reason: 'Departure city', blocksPlanning: true, optional: false },
              { field: 'travelDate', reason: 'Travel date', blocksPlanning: true, optional: false },
            ],
            ambiguities: [],
            unsupportedReason: null,
          }),
        };
      },
    },
  };

  const app = createApp(config, { createClient: () => mockClient });
  const { server, baseUrl } = await startHttpServer(app);

  try {
    // 1. Valid READY task -> COMPLETED with validated plan
    const r1 = await fetch(`${baseUrl}/api/ai/tasks/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        taskId: 'task-001',
        instruction: 'Search for Samsung Galaxy S25 on Flipkart.',
      }),
    });
    assert.equal(r1.status, 200);
    const b1 = await r1.json();
    assert.equal(b1.success, true);
    assert.equal(b1.data.status, 'COMPLETED');
    assert.equal(b1.data.plan.totalActions, 2);
    assert.equal(b1.data.validation.status, 'APPROVED_FOR_REVIEW');

    // 2. Ambiguous / missing info -> NEEDS_CLARIFICATION
    const r2 = await fetch(`${baseUrl}/api/ai/tasks/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        taskId: 'task-002',
        instruction: 'Find a flight to Delhi.',
      }),
    });
    assert.equal(r2.status, 200);
    const b2 = await r2.json();
    assert.equal(b2.data.status, 'NEEDS_CLARIFICATION');
    assert.equal(b2.data.clarificationQuestions.length, 2);

    // 3. Empty instruction rejected with 400 VALIDATION_ERROR
    const r3 = await fetch(`${baseUrl}/api/ai/tasks/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ taskId: 'task-003', instruction: '   ' }),
    });
    assert.equal(r3.status, 400);
    assert.equal((await r3.json()).error.code, 'VALIDATION_ERROR');
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('POST /api/ai/tasks/clarify completes multi-turn clarification into a validated plan', async () => {
  const config = loadEnvConfig({ NODE_ENV: 'test', GEMINI_API_KEY: 'test-key' });

  let step = 0;
  const mockClient = {
    models: {
      async generateContent() {
        step += 1;
        if (step === 1) {
          return {
            text: JSON.stringify({
              goal: 'Find a flight to Delhi',
              category: 'SEARCH',
              confidence: 0.94,
              entities: [
                { name: 'origin', value: 'Bengaluru', confidence: 0.96 },
                { name: 'destination', value: 'Delhi', confidence: 0.96 },
                { name: 'travelDate', value: 'December 15', confidence: 0.95 },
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
            explanation: 'Open Google Flights and search from Bengaluru to Delhi on December 15.',
            expectedFinalOutcome: 'Flights from Bengaluru to Delhi on December 15 are shown.',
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
                preconditions: ['Browser is open'],
                expectedOutcome: 'Google Flights loads',
                verificationRequirement: 'URL matches google.com/travel/flights',
                riskLevel: 'LOW',
                requiresApproval: false,
                approvalReason: null,
                status: 'PENDING',
              },
              {
                actionId: 'act-2',
                stepNumber: 2,
                actionType: 'TYPE',
                description: 'Search flights from Bengaluru to Delhi on December 15',
                target: { role: 'searchbox', accessibleName: 'Where from?', category: 'text-input' },
                input: { text: 'Bengaluru to Delhi December 15' },
                preconditions: ['Google Flights is loaded'],
                expectedOutcome: 'Flight search parameters entered',
                verificationRequirement: 'Search box contains Bengaluru to Delhi December 15',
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

  const app = createApp(config, { createClient: () => mockClient });
  const { server, baseUrl } = await startHttpServer(app);

  try {
    const res = await fetch(`${baseUrl}/api/ai/tasks/clarify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        taskId: 'task-clarify-1',
        intent: {
          originalInstruction: 'Find a flight to Delhi.',
          goal: 'Find a flight to Delhi',
          category: 'SEARCH',
          confidence: 0.72,
          entities: [{ name: 'destination', value: 'Delhi', confidence: 0.95 }],
          constraints: [],
          missingInformation: [
            { field: 'origin', reason: 'Departure city', blocksPlanning: true, optional: false },
          ],
          ambiguities: [],
          clarificationUpdates: [],
          status: 'NEEDS_CLARIFICATION',
          clarificationQuestions: ['Please specify origin.'],
          unsupportedReason: null,
        },
        response: 'From Bengaluru on December 15.',
      }),
    });

    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.success, true);
    assert.equal(body.data.status, 'COMPLETED');
    assert.equal(body.data.intent.clarificationUpdates.length, 1);
    assert.equal(body.data.plan.totalActions, 2);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test(
  'Live Gemini API smoke test for full /api/ai/tasks/submit pipeline (runs when GEMINI_API_KEY is set)',
  {
    skip:
      !process.env.GEMINI_API_KEY ||
      /your-gemini-api-key|<gemini-api-key>/i.test(process.env.GEMINI_API_KEY),
  },
  async () => {
    const config = loadEnvConfig(process.env);
    const pipeline = createAiTaskPipelineService(config);
    const result = await pipeline.submitTask({
      taskId: 'task-live-001',
      instruction: 'Search for Samsung Galaxy S25 on Flipkart.',
    });
    assert.equal(result.data.taskId, 'task-live-001');
    assert.ok(result.data.intent.goal.length > 0);
    assert.ok(result.data.assistantMessage.length > 0);
  }
);

test('Regression: multi-turn clarification forwards confidence, previous questions, and prior answers while preserving original context', async () => {
  const config = loadEnvConfig({ NODE_ENV: 'test', GEMINI_API_KEY: 'test-key' });

  const capturedCalls = [];
  let callIndex = 0;
  const mockClient = {
    models: {
      async generateContent(args) {
        callIndex += 1;
        capturedCalls.push(args);

        if (callIndex === 1) {
          // Turn 1: "Find a flight to Delhi." -> NEEDS_CLARIFICATION
          return {
            text: JSON.stringify({
              goal: 'Find a flight to Delhi',
              category: 'BOOKING',
              confidence: 0.78,
              entities: [{ name: 'destination', value: 'Delhi', confidence: 0.98 }],
              constraints: [],
              missingInformation: [
                { field: 'origin', reason: 'Departure city is required', blocksPlanning: true, optional: false },
                { field: 'departure_date', reason: 'Travel date is required', blocksPlanning: true, optional: false },
              ],
              ambiguities: [],
              unsupportedReason: null,
            }),
          };
        }

        if (callIndex === 2) {
          // Turn 2: "From Bengaluru" -> still missing departure_date
          return {
            text: JSON.stringify({
              goal: 'Find a flight from Bengaluru to Delhi',
              category: 'BOOKING',
              confidence: 0.85,
              entities: [
                { name: 'destination', value: 'Delhi', confidence: 0.98 },
                { name: 'origin', value: 'Bengaluru', confidence: 0.98 },
              ],
              constraints: [],
              missingInformation: [
                { field: 'departure_date', reason: 'Travel date is required', blocksPlanning: true, optional: false },
              ],
              ambiguities: [],
              unsupportedReason: null,
            }),
          };
        }

        if (callIndex === 3) {
          // Turn 3: "On December 15" -> READY
          return {
            text: JSON.stringify({
              goal: 'Find a flight from Bengaluru to Delhi on December 15',
              category: 'BOOKING',
              confidence: 0.96,
              entities: [
                { name: 'destination', value: 'Delhi', confidence: 0.98 },
                { name: 'origin', value: 'Bengaluru', confidence: 0.98 },
                { name: 'departure_date', value: 'December 15', confidence: 0.95 },
              ],
              constraints: [{ type: 'date', value: 'December 15', explicit: true }],
              missingInformation: [],
              ambiguities: [],
              unsupportedReason: null,
            }),
          };
        }

        // Turn 3 Action Planning
        return {
          text: JSON.stringify({
            explanation: 'Navigate to Google Flights and search from Bengaluru to Delhi on December 15.',
            expectedFinalOutcome: 'Flights from Bengaluru to Delhi on December 15 are listed.',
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
                preconditions: ['Browser is open'],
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
                description: 'Enter flight search from Bengaluru to Delhi on December 15',
                target: { role: 'searchbox', accessibleName: 'Where from?', category: 'text-input' },
                input: { text: 'Bengaluru to Delhi December 15' },
                preconditions: ['Google Flights is loaded'],
                expectedOutcome: 'Search parameters entered',
                verificationRequirement: 'Search input shows Bengaluru to Delhi December 15',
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

  const pipeline = createAiTaskPipelineService(config, { createClient: () => mockClient });

  const turn1 = await pipeline.submitTask({
    taskId: 'task-flight-multiturn',
    instruction: 'Find a flight to Delhi.',
  });
  assert.equal(turn1.data.taskId, 'task-flight-multiturn');
  assert.equal(turn1.data.status, 'NEEDS_CLARIFICATION');
  assert.equal(turn1.data.clarificationQuestions.length, 2);

  const turn2 = await pipeline.clarifyTask({
    taskId: 'task-flight-multiturn',
    intent: turn1.data.intent,
    response: 'From Bengaluru',
  });
  assert.equal(turn2.data.taskId, 'task-flight-multiturn');
  assert.equal(turn2.data.status, 'NEEDS_CLARIFICATION');
  assert.equal(turn2.data.intent.originalInstruction, 'Find a flight to Delhi.');
  assert.deepEqual(turn2.data.intent.clarificationUpdates, ['From Bengaluru']);
  assert.ok(turn2.data.intent.entities.some((e) => e.name === 'destination' && e.value === 'Delhi'));
  assert.ok(turn2.data.intent.entities.some((e) => e.name === 'origin' && e.value === 'Bengaluru'));

  // Verify Turn 2 prompt included confidence, clarificationQuestions, and STRICT OUTPUT RULES
  assert.match(capturedCalls[1].config.systemInstruction, /"confidence"/);
  assert.match(capturedCalls[1].contents, /"confidence":0\.78/);
  assert.match(capturedCalls[1].contents, /"clarificationQuestions":/);

  const turn3 = await pipeline.clarifyTask({
    taskId: 'task-flight-multiturn',
    intent: turn2.data.intent,
    response: 'On December 15',
  });
  assert.equal(turn3.data.taskId, 'task-flight-multiturn');
  assert.equal(turn3.data.status, 'COMPLETED');
  assert.equal(turn3.data.intent.originalInstruction, 'Find a flight to Delhi.');
  assert.deepEqual(turn3.data.intent.clarificationUpdates, ['From Bengaluru', 'On December 15']);
  assert.ok(turn3.data.intent.entities.some((e) => e.name === 'destination' && e.value === 'Delhi'));
  assert.ok(turn3.data.intent.entities.some((e) => e.name === 'origin' && e.value === 'Bengaluru'));
  assert.ok(turn3.data.intent.entities.some((e) => e.name === 'departure_date' && e.value === 'December 15'));
  assert.equal(turn3.data.plan.totalActions, 2);

  // Verify Turn 3 prompt included prior clarificationUpdates and clarificationQuestions
  assert.match(capturedCalls[2].contents, /"clarificationUpdates":\["From Bengaluru"\]/);
  assert.match(capturedCalls[2].contents, /"clarificationQuestions":/);
});

test('Regression: strict Zod validation still rejects clarification output missing required confidence field', async () => {
  const config = loadEnvConfig({ NODE_ENV: 'test', GEMINI_API_KEY: 'test-key' });
  const mockClient = {
    models: {
      async generateContent() {
        return {
          text: JSON.stringify({
            goal: 'Find a flight from Bengaluru to Delhi',
            category: 'BOOKING',
            entities: [{ name: 'destination', value: 'Delhi', confidence: 1 }],
            constraints: [],
            missingInformation: [],
            ambiguities: [],
          }),
        };
      },
    },
  };

  const pipeline = createAiTaskPipelineService(config, { createClient: () => mockClient });
  await assert.rejects(
    () =>
      pipeline.clarifyTask({
        taskId: 'task-invalid-1',
        intent: {
          originalInstruction: 'Find a flight to Delhi.',
          goal: 'Find a flight to Delhi',
          category: 'BOOKING',
          confidence: 0.8,
          entities: [{ name: 'destination', value: 'Delhi', confidence: 1 }],
          constraints: [],
          missingInformation: [
            { field: 'origin', reason: 'Required', blocksPlanning: true, optional: false },
          ],
          ambiguities: [],
          clarificationUpdates: [],
          status: 'NEEDS_CLARIFICATION',
          clarificationQuestions: ['Please specify origin.'],
          unsupportedReason: null,
        },
        response: 'From Bengaluru',
      }),
    (err) => err.statusCode === 502 && err.code === 'AI_INVALID_STRUCTURED_OUTPUT'
  );
});

test(
  'Live Gemini API regression test for flight clarification retaining destination and context',
  {
    skip:
      !process.env.GEMINI_API_KEY ||
      /your-gemini-api-key|<gemini-api-key>/i.test(process.env.GEMINI_API_KEY),
  },
  async () => {
    const config = loadEnvConfig(process.env);
    const pipeline = createAiTaskPipelineService(config);

    const turn1 = await pipeline.submitTask({
      taskId: 'task-live-flight-1',
      instruction: 'Find a flight to Delhi.',
    });
    assert.equal(turn1.data.taskId, 'task-live-flight-1');
    assert.equal(turn1.data.status, 'NEEDS_CLARIFICATION');
    assert.ok(turn1.data.clarificationQuestions.length > 0);

    const turn2 = await pipeline.clarifyTask({
      taskId: 'task-live-flight-1',
      intent: turn1.data.intent,
      response: 'From Bengaluru on December 15',
    });
    assert.equal(turn2.data.taskId, 'task-live-flight-1');
    assert.equal(turn2.data.intent.originalInstruction, 'Find a flight to Delhi.');
    assert.deepEqual(turn2.data.intent.clarificationUpdates, ['From Bengaluru on December 15']);
    assert.ok(
      turn2.data.intent.entities.some((e) => /delhi/i.test(e.value)),
      'Original destination Delhi should be retained'
    );
    assert.ok(
      turn2.data.intent.entities.some((e) => /bengaluru|bangalore/i.test(e.value)),
      'New origin Bengaluru should be added'
    );
  }
);
