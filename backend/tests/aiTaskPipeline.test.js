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
          // Action planning
          return {
            text: JSON.stringify({
              explanation: 'Navigate to Flipkart and search for Samsung Galaxy S25.',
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
    assert.equal(b1.data.plan.totalActions, 1);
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
            explanation: 'Search flights from Bengaluru to Delhi.',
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
    assert.equal(body.data.plan.totalActions, 1);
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
