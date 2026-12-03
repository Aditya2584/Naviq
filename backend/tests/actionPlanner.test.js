import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

import { loadEnvConfig } from '../src/config/env.js';
import { createApp } from '../src/app.js';
import { validateAndNormalizePlan } from '../src/services/planValidator.js';
import { createActionPlannerService } from '../src/services/actionPlannerService.js';

async function startHttpServer(app) {
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return {
    server,
    baseUrl: `http://127.0.0.1:${server.address().port}`,
  };
}

const READY_SEARCH_INTENT = {
  originalInstruction: 'Search for Samsung phones on Google.',
  goal: 'Search for Samsung phones on Google',
  category: 'SEARCH',
  confidence: 0.95,
  entities: [
    { name: 'website', value: 'Google', confidence: 0.96 },
    { name: 'query', value: 'Samsung phones', confidence: 0.95 },
  ],
  constraints: [],
  missingInformation: [],
  ambiguities: [],
  clarificationUpdates: [],
  status: 'READY',
  clarificationQuestions: [],
  unsupportedReason: null,
};

function makeValidAction(overrides = {}) {
  return {
    actionId: 'act-1',
    stepNumber: 1,
    actionType: 'NAVIGATE',
    description: 'Open Google homepage',
    target: null,
    input: { url: 'https://www.google.com' },
    preconditions: ['Browser tab is available'],
    expectedOutcome: 'Google homepage loads',
    verificationRequirement: 'URL is https://www.google.com and tab status is complete',
    riskLevel: 'LOW',
    requiresApproval: false,
    approvalReason: null,
    status: 'PENDING',
    ...overrides,
  };
}

test('POST /api/ai/plan-test rejects NEEDS_CLARIFICATION, UNSUPPORTED, and invalid intents', async () => {
  const config = loadEnvConfig({ NODE_ENV: 'test', GEMINI_API_KEY: 'test-key' });
  const app = createApp(config);
  const { server, baseUrl } = await startHttpServer(app);

  try {
    const clarifyRes = await fetch(`${baseUrl}/api/ai/plan-test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        intent: { ...READY_SEARCH_INTENT, status: 'NEEDS_CLARIFICATION' },
      }),
    });
    assert.equal(clarifyRes.status, 400);
    assert.equal((await clarifyRes.json()).error.code, 'INTENT_NOT_READY');

    const unsupportedRes = await fetch(`${baseUrl}/api/ai/plan-test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        intent: {
          ...READY_SEARCH_INTENT,
          status: 'UNSUPPORTED',
          unsupportedReason: 'Not supported',
        },
      }),
    });
    assert.equal(unsupportedRes.status, 400);
    assert.equal((await unsupportedRes.json()).error.code, 'INTENT_UNSUPPORTED');

    const invalidRes = await fetch(`${baseUrl}/api/ai/plan-test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ intent: { goal: 'Incomplete' } }),
    });
    assert.equal(invalidRes.status, 400);
    assert.equal((await invalidRes.json()).error.code, 'VALIDATION_ERROR');
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('POST /api/ai/plan-test generates a validated multi-step search plan with mocked Gemini', async () => {
  const config = loadEnvConfig({ NODE_ENV: 'test', GEMINI_API_KEY: 'test-key' });

  const mockPlanResponse = {
    explanation: 'Navigate to Google, type the search query, and submit search.',
    planStatusHint: 'READY',
    actions: [
      makeValidAction({ actionId: 'act-1', stepNumber: 1 }),
      makeValidAction({
        actionId: 'act-2',
        stepNumber: 2,
        actionType: 'TYPE',
        description: 'Type Samsung phones into the search box',
        target: { accessibleName: 'Search', category: 'text-input' },
        input: { text: 'Samsung phones' },
        preconditions: ['Search input is visible and enabled'],
        expectedOutcome: 'Search box contains "Samsung phones"',
        verificationRequirement: 'Input value matches intended query',
      }),
      makeValidAction({
        actionId: 'act-3',
        stepNumber: 3,
        actionType: 'CLICK',
        description: 'Click the Google Search button',
        target: { accessibleName: 'Google Search', category: 'clickable' },
        input: null,
        preconditions: ['Google Search button is visible and enabled'],
        expectedOutcome: 'Search results page loads',
        verificationRequirement: 'Navigation or search results appear',
      }),
    ],
  };

  const app = createApp(config, {
    createClient: () => ({
      models: {
        async generateContent() {
          return { text: JSON.stringify(mockPlanResponse) };
        },
      },
    }),
  });
  const { server, baseUrl } = await startHttpServer(app);

  try {
    const res = await fetch(`${baseUrl}/api/ai/plan-test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        intent: READY_SEARCH_INTENT,
        pageContext: { page: { title: 'New Tab', url: 'https://www.google.com' } },
      }),
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.success, true);
    assert.equal(body.data.status, 'READY');
    assert.equal(body.data.totalActions, 3);
    assert.equal(body.data.stoppedAtApprovalBoundary, false);
    assert.equal(body.data.actions[0].status, 'READY');
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('planValidator rejects invalid ordering, missing targets, invalid URLs, duplicate/contradictory actions, JS, and CSS selectors', () => {
  // Invalid ordering
  assert.throws(
    () =>
      validateAndNormalizePlan(
        {
          explanation: 'Bad order',
          planStatusHint: 'READY',
          actions: [makeValidAction({ stepNumber: 2 })],
        },
        READY_SEARCH_INTENT
      ),
    (err) => err.code === 'AI_INVALID_PLAN'
  );

  // Missing target on CLICK
  assert.throws(
    () =>
      validateAndNormalizePlan(
        {
          explanation: 'Missing target',
          planStatusHint: 'READY',
          actions: [makeValidAction({ actionType: 'CLICK', target: null, input: null })],
        },
        READY_SEARCH_INTENT
      ),
    (err) => err.code === 'AI_INVALID_PLAN'
  );

  // Invalid javascript: URL
  assert.throws(
    () =>
      validateAndNormalizePlan(
        {
          explanation: 'Bad URL',
          planStatusHint: 'READY',
          actions: [makeValidAction({ input: { url: 'javascript:alert(1)' } })],
        },
        READY_SEARCH_INTENT
      ),
    (err) => err.code === 'AI_UNSAFE_PLAN'
  );

  // Arbitrary JavaScript in description / text
  assert.throws(
    () =>
      validateAndNormalizePlan(
        {
          explanation: 'Script injection',
          planStatusHint: 'READY',
          actions: [
            makeValidAction({
              actionType: 'TYPE',
              target: { accessibleName: 'Search', category: 'text-input' },
              input: { text: '<script>alert(1)</script>' },
            }),
          ],
        },
        READY_SEARCH_INTENT
      ),
    (err) => err.code === 'AI_UNSAFE_PLAN'
  );

  // Brittle CSS/XPath selector syntax in target
  assert.throws(
    () =>
      validateAndNormalizePlan(
        {
          explanation: 'XPath in target',
          planStatusHint: 'READY',
          actions: [
            makeValidAction({
              actionType: 'CLICK',
              target: { accessibleName: '//div[@id="main"]/button[1]' },
              input: null,
            }),
          ],
        },
        READY_SEARCH_INTENT
      ),
    (err) => err.code === 'AI_UNSAFE_PLAN'
  );

  // Consecutive duplicate actions
  assert.throws(
    () =>
      validateAndNormalizePlan(
        {
          explanation: 'Duplicate',
          planStatusHint: 'READY',
          actions: [
            makeValidAction({ actionId: 'a1', stepNumber: 1 }),
            makeValidAction({ actionId: 'a2', stepNumber: 2 }),
          ],
        },
        READY_SEARCH_INTENT
      ),
    (err) => err.code === 'AI_INVALID_PLAN'
  );

  // Contradictory TYPE followed immediately by CLEAR
  assert.throws(
    () =>
      validateAndNormalizePlan(
        {
          explanation: 'Contradictory',
          planStatusHint: 'READY',
          actions: [
            makeValidAction({
              actionId: 'a1',
              stepNumber: 1,
              actionType: 'TYPE',
              target: { accessibleName: 'Search' },
              input: { text: 'Laptop' },
            }),
            makeValidAction({
              actionId: 'a2',
              stepNumber: 2,
              actionType: 'CLEAR',
              target: { accessibleName: 'Search' },
              input: null,
            }),
          ],
        },
        READY_SEARCH_INTENT
      ),
    (err) => err.code === 'AI_INVALID_PLAN'
  );
});

test('planValidator enforces CRITICAL risk, APPROVAL_REQUIRED, and stops at the approval boundary', () => {
  const plan = validateAndNormalizePlan(
    {
      explanation: 'Proceed to checkout and pay',
      planStatusHint: 'READY',
      actions: [
        makeValidAction({
          actionId: 'act-1',
          stepNumber: 1,
          actionType: 'CLICK',
          description: 'Click Complete Payment button',
          target: { accessibleName: 'Complete Payment', category: 'clickable' },
          input: null,
          // Even if the model incorrectly marked LOW / requiresApproval: false
          riskLevel: 'LOW',
          requiresApproval: false,
        }),
        makeValidAction({
          actionId: 'act-2',
          stepNumber: 2,
          actionType: 'NAVIGATE',
          description: 'Navigate to confirmation page',
        }),
      ],
    },
    READY_SEARCH_INTENT
  );

  assert.equal(plan.status, 'AWAITING_APPROVAL');
  assert.equal(plan.stoppedAtApprovalBoundary, true);
  assert.equal(plan.totalActions, 1);
  assert.equal(plan.actions[0].riskLevel, 'CRITICAL');
  assert.equal(plan.actions[0].requiresApproval, true);
  assert.equal(plan.actions[0].status, 'APPROVAL_REQUIRED');
});

test('POST /api/ai/plan-test is disabled in production by default', async () => {
  const prodConfig = loadEnvConfig({
    NODE_ENV: 'production',
    GEMINI_API_KEY: 'test-key',
    ENABLE_AI_TEST_ENDPOINT: 'false',
  });
  const app = createApp(prodConfig);
  const { server, baseUrl } = await startHttpServer(app);

  try {
    const res = await fetch(`${baseUrl}/api/ai/plan-test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ intent: READY_SEARCH_INTENT }),
    });
    assert.equal(res.status, 404);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test(
  'Live Gemini API smoke test for action planning (runs only when GEMINI_API_KEY is set)',
  {
    skip:
      !process.env.GEMINI_API_KEY ||
      /your-gemini-api-key|<gemini-api-key>/i.test(process.env.GEMINI_API_KEY),
  },
  async () => {
    const config = loadEnvConfig(process.env);
    const planner = createActionPlannerService(config);
    const result = await planner.generateActionPlan(READY_SEARCH_INTENT, null);
    assert.ok(result.data.planId.startsWith('plan-'));
    assert.ok(result.data.actions.length >= 1);
    assert.equal(result.data.status === 'READY' || result.data.status === 'NEEDS_CONTEXT', true);
  }
);
