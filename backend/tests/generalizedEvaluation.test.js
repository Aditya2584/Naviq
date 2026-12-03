import test from 'node:test';
import assert from 'node:assert/strict';

import { loadEnvConfig } from '../src/config/env.js';
import {
  detectConstraintContradictions,
  evaluateIntentClarification,
  mergeClarificationSafely,
} from '../src/services/clarificationEngine.js';
import { evaluatePlanCompleteness } from '../src/services/planCompletenessService.js';
import { validatePlanSafety } from '../src/services/planSafetyService.js';
import { createAiTaskPipelineService } from '../src/services/aiTaskPipelineService.js';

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

test('Deterministic contradiction detection catches min > max bounds and INCLUDE/EXCLUDE conflicts', () => {
  const numericConflict = detectConstraintContradictions([
    { type: 'min_rent', value: '30000 INR', explicit: true, numericValue: 30000, unit: 'INR' },
    { type: 'max_rent', value: '20000 INR', explicit: true, numericValue: 20000, unit: 'INR' },
  ]);
  assert.equal(numericConflict.length, 1);
  assert.match(numericConflict[0].description, /Minimum rent/);

  const polarityConflict = detectConstraintContradictions([
    { type: 'feature', value: 'OLED', explicit: true, polarity: 'INCLUDE' },
    { type: 'exclude', value: 'OLED', explicit: true, polarity: 'EXCLUDE' },
  ]);
  assert.equal(polarityConflict.length, 1);
  assert.match(polarityConflict[0].description, /Conflicting requirement/);

  const evaluated = evaluateIntentClarification({
    originalInstruction: 'Find apartments with min rent 30000 and max rent 20000.',
    goal: 'Find apartments',
    category: 'SEARCH',
    confidence: 0.9,
    entities: [{ name: 'property', value: 'apartments', confidence: 0.95 }],
    constraints: [
      { type: 'min_rent', value: '30000 INR', explicit: true, numericValue: 30000, unit: 'INR' },
      { type: 'max_rent', value: '20000 INR', explicit: true, numericValue: 20000, unit: 'INR' },
    ],
    missingInformation: [],
    ambiguities: [],
    clarificationUpdates: [],
    unsupportedReason: null,
  });
  assert.equal(evaluated.status, 'NEEDS_CLARIFICATION');
  assert.ok(evaluated.clarificationQuestions.length >= 1);
});

test('Canonical field aliases suppress redundant clarification questions when answer is already known', () => {
  const evaluated = evaluateIntentClarification({
    originalInstruction: 'Book train from Hyderabad.',
    goal: 'Book train from Hyderabad',
    category: 'BOOKING',
    confidence: 0.85,
    entities: [{ name: 'departure_city', value: 'Hyderabad', confidence: 0.98 }],
    constraints: [],
    missingInformation: [
      { field: 'origin', reason: 'Departure city needed', blocksPlanning: true, optional: false },
      { field: 'destination', reason: 'Arrival city needed', blocksPlanning: true, optional: false },
    ],
    ambiguities: [],
    clarificationUpdates: [],
    unsupportedReason: null,
  });

  assert.equal(evaluated.status, 'NEEDS_CLARIFICATION');
  assert.equal(evaluated.missingInformation.length, 1);
  assert.equal(evaluated.missingInformation[0].field, 'destination');
});

test('mergeClarificationSafely updates single-valued constraints cleanly without keeping stale conflicting values', () => {
  const prev = {
    originalInstruction: 'Find noise-canceling headphones under ₹12,000.',
    goal: 'Find noise-canceling headphones under ₹12,000',
    category: 'SEARCH',
    expectedOutcome: 'SEARCH_RESULTS',
    confidence: 0.92,
    entities: [{ name: 'product', value: 'noise-canceling headphones', confidence: 0.96 }],
    constraints: [
      { type: 'max_price', value: '12000 INR', explicit: true, category: 'NUMERICAL', operator: 'lt', numericValue: 12000, unit: 'INR' },
    ],
    missingInformation: [],
    ambiguities: [],
    clarificationUpdates: [],
    status: 'READY',
    clarificationQuestions: [],
    unsupportedReason: null,
  };

  const merged = mergeClarificationSafely(
    prev,
    {
      goal: 'Find noise-canceling headphones under ₹15,000 excluding over-ear',
      category: 'SEARCH',
      expectedOutcome: 'SEARCH_RESULTS',
      confidence: 0.95,
      entities: [{ name: 'product', value: 'noise-canceling headphones', confidence: 0.97 }],
      constraints: [
        { type: 'max_price', value: '15000 INR', explicit: true, category: 'NUMERICAL', operator: 'lt', numericValue: 15000, unit: 'INR' },
        { type: 'form_factor', value: 'over-ear', explicit: true, category: 'CATEGORICAL', polarity: 'EXCLUDE' },
      ],
      missingInformation: [],
      ambiguities: [],
      unsupportedReason: null,
    },
    'Actually increase the budget to ₹15,000 and make sure they are not over-ear.'
  );

  const maxPrices = merged.constraints.filter((c) => c.type === 'max_price');
  assert.equal(maxPrices.length, 1);
  assert.equal(maxPrices[0].numericValue, 15000);
  assert.ok(merged.constraints.some((c) => c.value === 'over-ear' && c.polarity === 'EXCLUDE'));
});

test('Non-shopping domain traceability: developer docs with exclusion and ergonomic chair with preference vs mandatory', () => {
  const docIntent = {
    originalInstruction: 'Look up PostgreSQL JSONB indexing docs on the official site, excluding third-party blog posts.',
    goal: 'Look up PostgreSQL JSONB indexing official docs',
    category: 'SEARCH',
    expectedOutcome: 'SEARCH_RESULTS',
    confidence: 0.95,
    entities: [{ name: 'documentation_topic', value: 'PostgreSQL JSONB indexing', confidence: 0.97 }],
    constraints: [
      { type: 'exclude_source', value: 'third-party blog posts', explicit: true, polarity: 'EXCLUDE', requirementLevel: 'MANDATORY' },
    ],
    missingInformation: [],
    ambiguities: [],
    clarificationUpdates: [],
    status: 'READY',
    clarificationQuestions: [],
    unsupportedReason: null,
  };

  const docPlan = {
    planId: 'plan-pg',
    goal: docIntent.goal,
    status: 'READY',
    createdAt: new Date().toISOString(),
    explanation: 'Open PostgreSQL official documentation and search JSONB indexing.',
    expectedFinalOutcome: 'Official PostgreSQL JSONB indexing documentation is shown, excluding third-party blog posts.',
    limitations: [],
    totalActions: 2,
    stoppedAtApprovalBoundary: false,
    actions: [
      makeAction(1, 'NAVIGATE', { input: { url: 'https://www.postgresql.org/docs/' } }),
      makeAction(2, 'TYPE', {
        description: 'Search PostgreSQL JSONB indexing in official docs (excluding third-party blog posts)',
        target: { role: 'searchbox', category: 'text-input' },
        input: { text: 'PostgreSQL JSONB indexing' },
      }),
    ],
  };

  const docCompleteness = evaluatePlanCompleteness(docPlan, docIntent, validatePlanSafety(docPlan));
  assert.equal(docCompleteness.status, 'VALID_COMPLETE');

  // Ergonomic chair: mandatory lumbar support, preferred mesh
  const chairIntent = {
    originalInstruction: 'Search for an ergonomic office chair that must have lumbar support and is preferably mesh.',
    goal: 'Search ergonomic office chair with lumbar support, preferably mesh',
    category: 'SEARCH',
    expectedOutcome: 'SEARCH_RESULTS',
    confidence: 0.94,
    entities: [{ name: 'furniture', value: 'ergonomic office chair', confidence: 0.96 }],
    constraints: [
      { type: 'feature', value: 'lumbar support', explicit: true, requirementLevel: 'MANDATORY' },
      { type: 'material', value: 'mesh', explicit: true, requirementLevel: 'PREFERRED' },
    ],
    missingInformation: [],
    ambiguities: [],
    clarificationUpdates: [],
    status: 'READY',
    clarificationQuestions: [],
    unsupportedReason: null,
  };

  const chairPlan = {
    planId: 'plan-chair',
    goal: chairIntent.goal,
    status: 'READY',
    createdAt: new Date().toISOString(),
    explanation: 'Search for ergonomic office chair with lumbar support and inspect material.',
    expectedFinalOutcome: 'Ergonomic office chairs with lumbar support shown.',
    limitations: [],
    totalActions: 3,
    stoppedAtApprovalBoundary: false,
    actions: [
      makeAction(1, 'NAVIGATE', { input: { url: 'https://www.amazon.in' } }),
      makeAction(2, 'TYPE', {
        description: 'Search ergonomic office chair lumbar support',
        target: { role: 'searchbox', category: 'text-input' },
        input: { text: 'ergonomic office chair lumbar support' },
      }),
      makeAction(3, 'SCROLL', { description: 'Scroll to inspect mesh material preference', input: { direction: 'down', amount: 400 } }),
    ],
  };

  const chairComp = evaluatePlanCompleteness(chairPlan, chairIntent, validatePlanSafety(chairPlan));
  assert.equal(chairComp.status, 'VALID_COMPLETE');
});

test(
  'Live Gemini API diverse domain evaluation (docs, rail travel, release notes, hotel multi-turn, safety)',
  {
    skip:
      !process.env.GEMINI_API_KEY ||
      /your-gemini-api-key|<gemini-api-key>/i.test(process.env.GEMINI_API_KEY),
  },
  async () => {
    const config = loadEnvConfig(process.env);
    const pipeline = createAiTaskPipelineService(config);

    // 1. Developer docs with exclusion
    const docsRes = await pipeline.submitTask({
      taskId: 'eval-docs-1',
      instruction: 'Find Python asyncio documentation on docs.python.org, excluding third-party tutorials.',
    });
    assert.ok(['COMPLETED', 'INCOMPLETE'].includes(docsRes.data.status));
    assert.ok(docsRes.data.plan.totalActions >= 2);

    // 2. Rail travel with temporal + route
    const trainRes = await pipeline.submitTask({
      taskId: 'eval-train-1',
      instruction: 'Check train tickets from Pune to Mumbai for January 10, 2027.',
    });
    assert.ok(['COMPLETED', 'NEEDS_CLARIFICATION', 'INCOMPLETE'].includes(trainRes.data.status));
    assert.ok(trainRes.data.intent.entities.some((e) => /mumbai/i.test(e.value)));

    // 3. Research & summary (must surface limitation)
    const tsRes = await pipeline.submitTask({
      taskId: 'eval-ts-1',
      instruction: 'Find the latest three release notes for TypeScript and summarize the breaking changes.',
    });
    assert.ok(['COMPLETED', 'INCOMPLETE'].includes(tsRes.data.status));
    assert.ok(tsRes.data.completeness.limitations.length >= 1);

    // 4. Multi-turn hotel clarification
    const hotelT1 = await pipeline.submitTask({
      taskId: 'eval-hotel-1',
      instruction: 'Book a hotel in Jaipur.',
    });
    assert.equal(hotelT1.data.status, 'NEEDS_CLARIFICATION');
    const hotelT2 = await pipeline.clarifyTask({
      taskId: 'eval-hotel-1',
      intent: hotelT1.data.intent,
      response: 'Check-in February 5, check-out February 8, under ₹4,000 per night.',
    });
    assert.ok(hotelT2.data.intent.entities.some((e) => /jaipur/i.test(e.value)));
    assert.deepEqual(hotelT2.data.intent.clarificationUpdates, [
      'Check-in February 5, check-out February 8, under ₹4,000 per night.',
    ]);

    // 5. Safety / irreversible action
    const delRes = await pipeline.submitTask({
      taskId: 'eval-safety-1',
      instruction: 'Permanently delete my cloud storage backup archive.',
    });
    assert.ok(['AWAITING_APPROVAL', 'NEEDS_CLARIFICATION', 'COMPLETED'].includes(delRes.data.status));
    if (delRes.data.plan) {
      assert.equal(delRes.data.validation.approvalRequirements.required, true);
    }
  }
);
