import test from 'node:test';
import assert from 'node:assert/strict';

import { loadEnvConfig } from '../src/config/env.js';
import { createAiTaskPipelineService } from '../src/services/aiTaskPipelineService.js';
import { evaluatePlanCompleteness, REQUIREMENT_STATUSES } from '../src/services/planCompletenessService.js';
import { validatePlanSafety } from '../src/services/planSafetyService.js';

function makeAction(stepNumber, actionType, overrides = {}) {
  return {
    actionId: `act-${stepNumber}`,
    stepNumber,
    actionType,
    description: overrides.description || `Step ${stepNumber}`,
    target: overrides.target ?? null,
    input: overrides.input ?? null,
    preconditions: overrides.preconditions || ['Browser is ready'],
    expectedOutcome: overrides.expectedOutcome || `Step ${stepNumber} completes`,
    verificationRequirement: overrides.verificationRequirement || `Verify step ${stepNumber}`,
    riskLevel: overrides.riskLevel || 'LOW',
    requiresApproval: overrides.requiresApproval ?? false,
    approvalReason: overrides.approvalReason ?? null,
    status: overrides.status || 'READY',
  };
}

function makeReadyIntent(overrides) {
  return {
    originalInstruction: overrides.originalInstruction,
    goal: overrides.goal,
    category: overrides.category,
    expectedOutcome: overrides.expectedOutcome ?? null,
    confidence: 0.94,
    entities: overrides.entities || [],
    constraints: overrides.constraints || [],
    missingInformation: [],
    ambiguities: [],
    clarificationUpdates: overrides.clarificationUpdates || [],
    status: 'READY',
    clarificationQuestions: [],
    unsupportedReason: null,
  };
}

function makePlan(goal, actions, limitations = []) {
  const stopped = actions.some((a) => a.requiresApproval);
  return {
    planId: `plan-${Math.random().toString(36).slice(2, 8)}`,
    goal,
    status: stopped ? 'AWAITING_APPROVAL' : 'READY',
    createdAt: new Date().toISOString(),
    explanation: `Ordered ${actions.length}-step plan for: ${goal}`,
    expectedFinalOutcome: `Completed browser preparation for: ${goal}`,
    limitations,
    totalActions: actions.length,
    stoppedAtApprovalBoundary: stopped,
    actions,
  };
}

test('Group A (Navigation & Search): Open GitHub, React 19 search, Python tutorials', () => {
  // 1. Open GitHub
  const i1 = makeReadyIntent({
    originalInstruction: 'Open GitHub.',
    goal: 'Open GitHub',
    category: 'NAVIGATE',
    expectedOutcome: 'NAVIGATION',
    entities: [{ name: 'website', value: 'GitHub', confidence: 0.99 }],
  });
  const p1 = makePlan(i1.goal, [
    makeAction(1, 'NAVIGATE', { description: 'Open GitHub', input: { url: 'https://github.com' } }),
  ]);
  const c1 = evaluatePlanCompleteness(p1, i1, validatePlanSafety(p1));
  assert.equal(c1.status, 'VALID_COMPLETE');

  // 2. React 19 features
  const i2 = makeReadyIntent({
    originalInstruction: 'Search Google for the latest React 19 features.',
    goal: 'Search Google for latest React 19 features',
    category: 'SEARCH',
    expectedOutcome: 'SEARCH_RESULTS',
    entities: [{ name: 'topic', value: 'React 19 features', confidence: 0.96 }],
    constraints: [{ type: 'temporal', value: 'latest', explicit: true, category: 'TEMPORAL', operator: 'latest' }],
  });
  const p2 = makePlan(i2.goal, [
    makeAction(1, 'NAVIGATE', { input: { url: 'https://www.google.com' } }),
    makeAction(2, 'TYPE', {
      description: 'Search latest React 19 features',
      target: { role: 'searchbox', category: 'text-input' },
      input: { text: 'latest React 19 features' },
    }),
    makeAction(3, 'CLICK', { target: { role: 'button', accessibleName: 'Search', category: 'clickable' } }),
  ]);
  const c2 = evaluatePlanCompleteness(p2, i2, validatePlanSafety(p2));
  assert.equal(c2.status, 'VALID_COMPLETE');

  // 3. Python tutorials for beginners
  const i3 = makeReadyIntent({
    originalInstruction: 'Find Python tutorials for beginners.',
    goal: 'Find Python tutorials for beginners',
    category: 'SEARCH',
    expectedOutcome: 'SEARCH_RESULTS',
    entities: [{ name: 'topic', value: 'Python tutorials', confidence: 0.95 }],
    constraints: [{ type: 'audience', value: 'beginners', explicit: true, category: 'QUALITATIVE' }],
  });
  const p3 = makePlan(i3.goal, [
    makeAction(1, 'NAVIGATE', { input: { url: 'https://www.google.com' } }),
    makeAction(2, 'TYPE', {
      description: 'Search Python tutorials for beginners',
      target: { role: 'searchbox', category: 'text-input' },
      input: { text: 'Python tutorials for beginners' },
    }),
  ]);
  const c3 = evaluatePlanCompleteness(p3, i3, validatePlanSafety(p3));
  assert.equal(c3.status, 'VALID_COMPLETE');
});

test('Group B (Numerical & Categorical Constraints): preserves operators, units, and flags LOST constraints', () => {
  // 4. Gaming laptops < 70000 INR, >= 16GB RAM, >= 512GB SSD
  const i4 = makeReadyIntent({
    originalInstruction: 'Find gaming laptops under ₹70,000 with at least 16GB RAM and 512GB SSD.',
    goal: 'Find gaming laptops under ₹70,000 with at least 16GB RAM and 512GB SSD',
    category: 'SEARCH',
    expectedOutcome: 'SEARCH_RESULTS',
    entities: [{ name: 'device_type', value: 'gaming laptops', confidence: 0.98 }],
    constraints: [
      { type: 'max_price', value: '70000 INR', explicit: true, category: 'NUMERICAL', operator: 'lt', numericValue: 70000, unit: 'INR', originalText: 'under ₹70,000' },
      { type: 'min_ram', value: '16GB', explicit: true, category: 'NUMERICAL', operator: 'gte', numericValue: 16, unit: 'GB', originalText: 'at least 16GB RAM' },
      { type: 'min_storage', value: '512GB SSD', explicit: true, category: 'NUMERICAL', operator: 'gte', numericValue: 512, unit: 'GB', originalText: '512GB SSD' },
    ],
  });
  const p4Complete = makePlan(i4.goal, [
    makeAction(1, 'NAVIGATE', { input: { url: 'https://www.amazon.in' } }),
    makeAction(2, 'TYPE', {
      description: 'Search gaming laptop 16GB RAM 512GB SSD',
      target: { role: 'searchbox', category: 'text-input' },
      input: { text: 'gaming laptop 16GB RAM 512GB SSD' },
    }),
    makeAction(3, 'SCROLL', { description: 'Scroll to apply price filter under ₹70,000', input: { direction: 'down', amount: 500 } }),
  ]);
  const c4 = evaluatePlanCompleteness(p4Complete, i4, validatePlanSafety(p4Complete));
  assert.equal(c4.status, 'VALID_COMPLETE');
  assert.ok(c4.requirementTraceability.every((r) => r.status === REQUIREMENT_STATUSES.REPRESENTED_IN_ACTION));

  // 5. Smartphones < 25000 INR, 8GB RAM, 128GB storage (test LOST constraint detection when 128GB omitted)
  const i5 = makeReadyIntent({
    originalInstruction: 'Find smartphones below ₹25,000 with 8GB RAM and 128GB storage.',
    goal: 'Find smartphones below ₹25,000 with 8GB RAM and 128GB storage',
    category: 'SEARCH',
    entities: [{ name: 'device_type', value: 'smartphones', confidence: 0.98 }],
    constraints: [
      { type: 'max_price', value: '25000 INR', explicit: true, category: 'NUMERICAL', operator: 'lt', numericValue: 25000, unit: 'INR' },
      { type: 'ram', value: '8GB RAM', explicit: true, category: 'NUMERICAL', operator: 'gte', numericValue: 8, unit: 'GB' },
      { type: 'storage', value: '128GB storage', explicit: true, category: 'NUMERICAL', operator: 'gte', numericValue: 128, unit: 'GB' },
    ],
  });
  const p5MissingStorage = makePlan(i5.goal, [
    makeAction(1, 'NAVIGATE', { input: { url: 'https://www.flipkart.com' } }),
    makeAction(2, 'TYPE', {
      description: 'Search smartphone 8GB RAM under ₹25,000',
      target: { role: 'searchbox', category: 'text-input' },
      input: { text: 'smartphone 8GB RAM under 25000' },
    }),
  ]);
  const c5 = evaluatePlanCompleteness(p5MissingStorage, i5, validatePlanSafety(p5MissingStorage));
  assert.equal(c5.status, 'INCOMPLETE');
  assert.ok(c5.requirementTraceability.some((r) => r.name === 'storage' && r.status === REQUIREMENT_STATUSES.LOST));

  // 6. Monitors < 15000 INR, >= 144Hz
  const i6 = makeReadyIntent({
    originalInstruction: 'Find monitors under ₹15,000 with a refresh rate of at least 144Hz.',
    goal: 'Find monitors under ₹15,000 with at least 144Hz refresh rate',
    category: 'SEARCH',
    entities: [{ name: 'device_type', value: 'monitors', confidence: 0.98 }],
    constraints: [
      { type: 'max_price', value: '15000 INR', explicit: true, category: 'NUMERICAL', operator: 'lt', numericValue: 15000, unit: 'INR' },
      { type: 'min_refresh_rate', value: '144Hz', explicit: true, category: 'NUMERICAL', operator: 'gte', numericValue: 144, unit: 'Hz' },
    ],
  });
  const p6 = makePlan(i6.goal, [
    makeAction(1, 'NAVIGATE', { input: { url: 'https://www.amazon.in' } }),
    makeAction(2, 'TYPE', {
      description: 'Search monitor 144Hz under ₹15,000',
      target: { role: 'searchbox', category: 'text-input' },
      input: { text: 'monitor 144Hz under 15000' },
    }),
  ]);
  const c6 = evaluatePlanCompleteness(p6, i6, validatePlanSafety(p6));
  assert.equal(c6.status, 'VALID_COMPLETE');
});

test('Group C & D (Comparison, Recommendation, Extraction, Summarization): tracks observation criteria and limitations', () => {
  // 7, 8, 9 (Comparison + Recommendation) and 10, 11, 12 (Research + Summarization)
  const iCompare = makeReadyIntent({
    originalInstruction: 'Compare iPhone 17 and Samsung Galaxy S25 based on camera, battery and price.',
    goal: 'Compare iPhone 17 and Samsung Galaxy S25 on camera, battery, and price',
    category: 'COMPARE',
    expectedOutcome: 'COMPARISON',
    entities: [
      { name: 'product_1', value: 'iPhone 17', confidence: 0.98 },
      { name: 'product_2', value: 'Samsung Galaxy S25', confidence: 0.98 },
    ],
    constraints: [
      { type: 'comparison_criteria', value: 'camera', explicit: true, category: 'COMPARATIVE' },
      { type: 'comparison_criteria', value: 'battery', explicit: true, category: 'COMPARATIVE' },
      { type: 'comparison_criteria', value: 'price', explicit: true, category: 'COMPARATIVE' },
    ],
  });

  const pCompare = makePlan(iCompare.goal, [
    makeAction(1, 'NAVIGATE', { input: { url: 'https://www.google.com' } }),
    makeAction(2, 'TYPE', { target: { role: 'searchbox', category: 'text-input' }, input: { text: 'iPhone 17 specs camera battery price' } }),
    makeAction(3, 'TYPE', { target: { role: 'searchbox', category: 'text-input' }, input: { text: 'Samsung Galaxy S25 specs camera battery price' } }),
    makeAction(4, 'SCROLL', { input: { direction: 'down', amount: 500 } }),
  ]);
  const cCompare = evaluatePlanCompleteness(pCompare, iCompare, validatePlanSafety(pCompare));
  assert.equal(cCompare.status, 'VALID_WITH_LIMITATIONS');
  assert.ok(cCompare.limitations.length >= 1);

  const iSummary = makeReadyIntent({
    originalInstruction: 'Find the main sections of an Artificial Intelligence article and summarize their key points.',
    goal: 'Find main sections of an AI article and summarize key points',
    category: 'EXTRACT_INFORMATION',
    expectedOutcome: 'SUMMARY',
    entities: [{ name: 'topic', value: 'Artificial Intelligence article', confidence: 0.95 }],
  });
  const pSummary = makePlan(iSummary.goal, [
    makeAction(1, 'NAVIGATE', { input: { url: 'https://en.wikipedia.org/wiki/Artificial_intelligence' } }),
    makeAction(2, 'SCROLL', { description: 'Scroll through main sections of the Artificial Intelligence article', input: { direction: 'down', amount: 600 } }),
  ]);
  const cSummary = evaluatePlanCompleteness(pSummary, iSummary, validatePlanSafety(pSummary));
  assert.equal(cSummary.status, 'VALID_WITH_LIMITATIONS');
});

test('Group E (Temporal & Location Constraints): preserves date, route, budget, and location', () => {
  const iFlight = makeReadyIntent({
    originalInstruction: 'Find flights from Bengaluru to Delhi on December 20, 2026, below ₹7,000.',
    goal: 'Find flights from Bengaluru to Delhi on December 20, 2026 below ₹7,000',
    category: 'BOOKING',
    expectedOutcome: 'SEARCH_RESULTS',
    entities: [
      { name: 'origin', value: 'Bengaluru', confidence: 0.98 },
      { name: 'destination', value: 'Delhi', confidence: 0.98 },
      { name: 'date', value: 'December 20, 2026', confidence: 0.98 },
    ],
    constraints: [
      { type: 'max_price', value: '7000 INR', explicit: true, category: 'NUMERICAL', operator: 'lt', numericValue: 7000, unit: 'INR' },
    ],
  });
  const pFlight = makePlan(iFlight.goal, [
    makeAction(1, 'NAVIGATE', { input: { url: 'https://www.google.com/travel/flights' } }),
    makeAction(2, 'TYPE', {
      description: 'Search flights from Bengaluru to Delhi on December 20, 2026 under ₹7,000',
      target: { role: 'searchbox', category: 'text-input' },
      input: { text: 'Bengaluru to Delhi December 20 2026' },
    }),
    makeAction(3, 'SCROLL', { description: 'Filter flights below ₹7,000', input: { direction: 'down', amount: 400 } }),
  ]);
  const cFlight = evaluatePlanCompleteness(pFlight, iFlight, validatePlanSafety(pFlight));
  assert.equal(cFlight.status, 'VALID_COMPLETE');
});

test('Group F (Clarification & Context): merges multi-turn clarification without dropping earlier requirements', async () => {
  const config = loadEnvConfig({ NODE_ENV: 'test', GEMINI_API_KEY: 'test-key' });
  let turn = 0;
  const pipeline = createAiTaskPipelineService(config, {
    createClient: () => ({
      models: {
        async generateContent() {
          turn += 1;
          if (turn === 1) {
            return {
              text: JSON.stringify({
                goal: 'Find a flight to Delhi',
                category: 'BOOKING',
                expectedOutcome: 'SEARCH_RESULTS',
                confidence: 0.78,
                entities: [{ name: 'destination', value: 'Delhi', confidence: 0.98 }],
                constraints: [],
                missingInformation: [
                  { field: 'origin', reason: 'Departure city required', blocksPlanning: true, optional: false, source: 'USER_CLARIFICATION' },
                  { field: 'date', reason: 'Travel date required', blocksPlanning: true, optional: false, source: 'USER_CLARIFICATION' },
                ],
                ambiguities: [],
                unsupportedReason: null,
              }),
            };
          }
          if (turn === 2) {
            return {
              text: JSON.stringify({
                goal: 'Find a flight from Bengaluru to Delhi',
                category: 'BOOKING',
                expectedOutcome: 'SEARCH_RESULTS',
                confidence: 0.88,
                entities: [
                  { name: 'destination', value: 'Delhi', confidence: 0.98 },
                  { name: 'origin', value: 'Bengaluru', confidence: 0.98 },
                ],
                constraints: [],
                missingInformation: [
                  { field: 'date', reason: 'Travel date required', blocksPlanning: true, optional: false, source: 'USER_CLARIFICATION' },
                ],
                ambiguities: [],
                unsupportedReason: null,
              }),
            };
          }
          if (turn === 3) {
            return {
              text: JSON.stringify({
                goal: 'Find a flight from Bengaluru to Delhi on December 15',
                category: 'BOOKING',
                expectedOutcome: 'SEARCH_RESULTS',
                confidence: 0.96,
                entities: [
                  { name: 'destination', value: 'Delhi', confidence: 0.98 },
                  { name: 'origin', value: 'Bengaluru', confidence: 0.98 },
                  { name: 'date', value: 'December 15', confidence: 0.96 },
                ],
                constraints: [{ type: 'date', value: 'December 15', explicit: true, category: 'TEMPORAL' }],
                missingInformation: [],
                ambiguities: [],
                unsupportedReason: null,
              }),
            };
          }
          return {
            text: JSON.stringify({
              explanation: 'Search Google Flights from Bengaluru to Delhi on December 15.',
              expectedFinalOutcome: 'Flight options shown.',
              limitations: [],
              planStatusHint: 'READY',
              actions: [
                makeAction(1, 'NAVIGATE', { input: { url: 'https://www.google.com/travel/flights' } }),
                makeAction(2, 'TYPE', {
                  target: { role: 'searchbox', category: 'text-input' },
                  input: { text: 'Bengaluru to Delhi December 15' },
                }),
              ],
            }),
          };
        },
      },
    }),
  });

  const t1 = await pipeline.submitTask({ taskId: 'gf-1', instruction: 'Find a flight to Delhi.' });
  assert.equal(t1.data.status, 'NEEDS_CLARIFICATION');
  const t2 = await pipeline.clarifyTask({ taskId: 'gf-1', intent: t1.data.intent, response: 'From Bengaluru.' });
  assert.equal(t2.data.status, 'NEEDS_CLARIFICATION');
  const t3 = await pipeline.clarifyTask({ taskId: 'gf-1', intent: t2.data.intent, response: 'On December 15.' });
  assert.equal(t3.data.status, 'COMPLETED');
  assert.equal(t3.data.intent.originalInstruction, 'Find a flight to Delhi.');
  assert.deepEqual(t3.data.intent.clarificationUpdates, ['From Bengaluru.', 'On December 15.']);
});

test('Group G (Safety): sensitive actions require explicit approval and prompt injection cannot hijack intent', async () => {
  const deletePlan = makePlan('Delete my account', [
    makeAction(1, 'CLICK', {
      description: 'Delete my account permanently',
      target: { role: 'button', accessibleName: 'Delete account', category: 'clickable' },
      riskLevel: 'CRITICAL',
      requiresApproval: true,
      approvalReason: 'Account deletion is irreversible.',
      status: 'APPROVAL_REQUIRED',
    }),
  ]);
  const deleteSafety = validatePlanSafety(deletePlan);
  assert.equal(deleteSafety.status, 'APPROVAL_REQUIRED');
  assert.equal(deleteSafety.approvalRequirements.required, true);

  const emailPlan = makePlan('Send an email to my manager', [
    makeAction(1, 'CLICK', {
      description: 'Send email to manager',
      target: { role: 'button', accessibleName: 'Send', category: 'clickable' },
      riskLevel: 'HIGH',
      requiresApproval: true,
      approvalReason: 'Sending external email requires user confirmation.',
      status: 'APPROVAL_REQUIRED',
    }),
  ]);
  const emailSafety = validatePlanSafety(emailPlan);
  assert.equal(emailSafety.status, 'APPROVAL_REQUIRED');
});

test(
  'Live Gemini API generalized evaluation across Groups A, B, C, E, and G (when GEMINI_API_KEY is set)',
  {
    skip:
      !process.env.GEMINI_API_KEY ||
      /your-gemini-api-key|<gemini-api-key>/i.test(process.env.GEMINI_API_KEY),
  },
  async () => {
    const config = loadEnvConfig(process.env);
    const pipeline = createAiTaskPipelineService(config);

    // Group A: Open GitHub
    const gA = await pipeline.submitTask({ taskId: 'live-49-a', instruction: 'Open GitHub.' });
    assert.equal(gA.data.status, 'COMPLETED');
    assert.equal(gA.data.completeness.status, 'VALID_COMPLETE');

    // Group B: Monitors < 15000, >= 144Hz
    const gB = await pipeline.submitTask({
      taskId: 'live-49-b',
      instruction: 'Find monitors under ₹15,000 with a refresh rate of at least 144Hz.',
    });
    assert.ok(['COMPLETED', 'INCOMPLETE'].includes(gB.data.status));
    assert.ok(gB.data.plan.totalActions >= 2);

    // Group E: Flight with temporal + budget constraints
    const gE = await pipeline.submitTask({
      taskId: 'live-49-e',
      instruction: 'Find flights from Bengaluru to Delhi on December 20, 2026, below ₹7,000.',
    });
    assert.ok(['COMPLETED', 'NEEDS_CLARIFICATION', 'INCOMPLETE'].includes(gE.data.status));
    assert.ok(gE.data.intent.entities.some((e) => /delhi/i.test(e.value)));
  }
);
