import test from 'node:test';
import assert from 'node:assert/strict';

import { loadEnvConfig } from '../src/config/env.js';
import { createAiTaskPipelineService } from '../src/services/aiTaskPipelineService.js';
import { evaluatePlanCompleteness } from '../src/services/planCompletenessService.js';
import { validatePlanSafety } from '../src/services/planSafetyService.js';
import { modelPlanOutputSchema } from '../src/utils/planSchemas.js';
import { createGeminiService } from '../src/services/geminiService.js';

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
    verificationRequirement:
      overrides.verificationRequirement || `Verify step ${stepNumber}`,
    riskLevel: overrides.riskLevel || 'LOW',
    requiresApproval: overrides.requiresApproval ?? false,
    approvalReason: overrides.approvalReason ?? null,
    status: overrides.status || 'READY',
  };
}

test('Test A (Simple navigation): 1-step NAVIGATE for "Open Wikipedia." is VALID_COMPLETE', () => {
  const intent = {
    originalInstruction: 'Open Wikipedia.',
    goal: 'Open Wikipedia',
    category: 'NAVIGATE',
    confidence: 0.98,
    entities: [{ name: 'website', value: 'Wikipedia', confidence: 0.99 }],
    constraints: [],
    missingInformation: [],
    ambiguities: [],
    clarificationUpdates: [],
    status: 'READY',
    clarificationQuestions: [],
    unsupportedReason: null,
  };

  const plan = {
    planId: 'plan-wiki',
    goal: intent.goal,
    status: 'READY',
    createdAt: new Date().toISOString(),
    explanation: 'Navigate directly to Wikipedia.',
    expectedFinalOutcome: 'Wikipedia homepage is open.',
    limitations: [],
    totalActions: 1,
    stoppedAtApprovalBoundary: false,
    actions: [
      makeAction(1, 'NAVIGATE', {
        description: 'Navigate to Wikipedia',
        input: { url: 'https://www.wikipedia.org' },
        expectedOutcome: 'Wikipedia loads',
      }),
    ],
  };

  const safety = validatePlanSafety(plan);
  const completeness = evaluatePlanCompleteness(plan, intent, safety);
  assert.equal(safety.valid, true);
  assert.equal(completeness.status, 'VALID_COMPLETE');
  assert.equal(completeness.complete, true);
});

test('Test B (Product research): shallow 1-step NAVIGATE is marked INCOMPLETE, while multi-step plan with limitations is VALID_WITH_LIMITATIONS', async () => {
  const intent = {
    originalInstruction:
      'Find wireless headphones under ₹3,000 on Amazon, compare the top three options based on price, rating and battery life, and recommend the best value option.',
    goal: 'Find and compare top 3 wireless headphones under ₹3,000 on Amazon',
    category: 'COMPARE',
    confidence: 0.92,
    entities: [
      { name: 'product', value: 'wireless headphones', confidence: 0.96 },
      { name: 'website', value: 'Amazon', confidence: 0.98 },
    ],
    constraints: [{ type: 'max_price', value: '3000', explicit: true }],
    missingInformation: [],
    ambiguities: [],
    clarificationUpdates: [],
    status: 'READY',
    clarificationQuestions: [],
    unsupportedReason: null,
  };

  // 1. Shallow 1-step plan -> MUST be INCOMPLETE and never COMPLETED in pipeline
  const shallowConfig = loadEnvConfig({ NODE_ENV: 'test', GEMINI_API_KEY: 'test-key' });
  let step = 0;
  const shallowPipeline = createAiTaskPipelineService(shallowConfig, {
    createClient: () => ({
      models: {
        async generateContent() {
          step += 1;
          if (step === 1) {
            return {
              text: JSON.stringify({
                goal: intent.goal,
                category: intent.category,
                confidence: 0.92,
                entities: intent.entities,
                constraints: intent.constraints,
                missingInformation: [],
                ambiguities: [],
                unsupportedReason: null,
              }),
            };
          }
          return {
            text: JSON.stringify({
              explanation: 'Open Amazon India.',
              expectedFinalOutcome: 'Amazon India homepage opens.',
              limitations: [],
              planStatusHint: 'READY',
              actions: [
                makeAction(1, 'NAVIGATE', {
                  description: 'Open Amazon India',
                  input: { url: 'https://www.amazon.in' },
                }),
              ],
            }),
          };
        },
      },
    }),
  });

  const shallowRes = await shallowPipeline.submitTask({
    taskId: 'task-shallow-b',
    instruction: intent.originalInstruction,
  });
  assert.equal(shallowRes.data.status, 'INCOMPLETE');
  assert.equal(shallowRes.data.completeness.status, 'INCOMPLETE');
  assert.equal(shallowRes.data.completeness.complete, false);

  // 2. Multi-step plan covering search, ₹3,000 budget, and inspection -> VALID_WITH_LIMITATIONS
  const multiPlan = {
    planId: 'plan-amazon-multi',
    goal: intent.goal,
    status: 'READY',
    createdAt: new Date().toISOString(),
    explanation:
      'Navigate to Amazon, search wireless headphones, filter under ₹3000, and scroll to inspect the top three options for price, rating, and battery life.',
    expectedFinalOutcome:
      'Top three wireless headphones under ₹3,000 are displayed and inspected for manual comparison.',
    limitations: [
      'Automated data extraction, cross-product comparison, and best-value recommendation are not executable in Phase 2.',
    ],
    totalActions: 5,
    stoppedAtApprovalBoundary: false,
    actions: [
      makeAction(1, 'NAVIGATE', {
        description: 'Open Amazon India',
        input: { url: 'https://www.amazon.in' },
      }),
      makeAction(2, 'TYPE', {
        description: 'Search for wireless headphones',
        target: { role: 'searchbox', accessibleName: 'Search Amazon.in', category: 'text-input' },
        input: { text: 'wireless headphones' },
      }),
      makeAction(3, 'CLICK', {
        description: 'Submit search',
        target: { role: 'button', accessibleName: 'Go', category: 'clickable' },
      }),
      makeAction(4, 'CLICK', {
        description: 'Filter results under ₹3000',
        target: { text: 'Under ₹3,000', category: 'clickable' },
      }),
      makeAction(5, 'SCROLL', {
        description: 'Scroll through top three wireless headphones to inspect price, rating, and battery life',
        input: { direction: 'down', amount: 600 },
      }),
    ],
  };

  const multiSafety = validatePlanSafety(multiPlan);
  const multiComp = evaluatePlanCompleteness(multiPlan, intent, multiSafety);
  assert.equal(multiSafety.valid, true);
  assert.equal(multiComp.status, 'VALID_WITH_LIMITATIONS');
  assert.ok(multiComp.limitations.length >= 1);
});

test('Test C (Information extraction): surfaces summarization/extraction limitation deterministically', () => {
  const intent = {
    originalInstruction: 'Find the latest three announcements on a website and summarize them.',
    goal: 'Find latest 3 announcements and summarize them',
    category: 'EXTRACT_INFORMATION',
    confidence: 0.9,
    entities: [{ name: 'target', value: 'announcements', confidence: 0.9 }],
    constraints: [],
    missingInformation: [],
    ambiguities: [],
    clarificationUpdates: [],
    status: 'READY',
    clarificationQuestions: [],
    unsupportedReason: null,
  };

  const plan = {
    planId: 'plan-extract',
    goal: intent.goal,
    status: 'READY',
    createdAt: new Date().toISOString(),
    explanation: 'Navigate to announcements and scroll to inspect the latest three items.',
    expectedFinalOutcome: 'Latest three announcements are visible on screen.',
    limitations: [],
    totalActions: 2,
    stoppedAtApprovalBoundary: false,
    actions: [
      makeAction(1, 'CLICK', {
        description: 'Open Announcements section',
        target: { text: 'Announcements', category: 'clickable' },
      }),
      makeAction(2, 'SCROLL', {
        description: 'Scroll to view the latest three announcements',
        input: { direction: 'down', amount: 500 },
      }),
    ],
  };

  const safety = validatePlanSafety(plan);
  const completeness = evaluatePlanCompleteness(plan, intent, safety);
  assert.equal(completeness.status, 'VALID_WITH_LIMITATIONS');
  assert.ok(completeness.limitations.some((l) => /Phase 2/i.test(l)));
});

test('Test D (Comparison): missing one compared product is INCOMPLETE; covering both is VALID_WITH_LIMITATIONS', () => {
  const intent = {
    originalInstruction:
      'Compare iPhone 17 and Samsung Galaxy S25 based on price, camera and battery.',
    goal: 'Compare iPhone 17 and Samsung Galaxy S25 on price, camera, and battery',
    category: 'COMPARE',
    confidence: 0.95,
    entities: [
      { name: 'product', value: 'iPhone 17', confidence: 0.98 },
      { name: 'product', value: 'Samsung Galaxy S25', confidence: 0.98 },
    ],
    constraints: [{ type: 'criteria', value: 'price, camera, battery', explicit: true }],
    missingInformation: [],
    ambiguities: [],
    clarificationUpdates: [],
    status: 'READY',
    clarificationQuestions: [],
    unsupportedReason: null,
  };

  const partialPlan = {
    planId: 'plan-partial-cmp',
    goal: intent.goal,
    status: 'READY',
    createdAt: new Date().toISOString(),
    explanation: 'Search for iPhone 17 only.',
    expectedFinalOutcome: 'iPhone 17 price, camera, and battery displayed.',
    limitations: ['Comparison is manual.'],
    totalActions: 2,
    stoppedAtApprovalBoundary: false,
    actions: [
      makeAction(1, 'NAVIGATE', {
        description: 'Open search engine',
        input: { url: 'https://www.google.com' },
      }),
      makeAction(2, 'TYPE', {
        description: 'Search iPhone 17 price camera battery',
        target: { role: 'searchbox', category: 'text-input' },
        input: { text: 'iPhone 17 price camera battery' },
      }),
    ],
  };

  const partialComp = evaluatePlanCompleteness(
    partialPlan,
    intent,
    validatePlanSafety(partialPlan)
  );
  assert.equal(partialComp.status, 'INCOMPLETE');
  assert.ok(partialComp.missingConstraints.some((c) => /Samsung Galaxy S25/i.test(c)));

  const fullPlan = {
    ...partialPlan,
    planId: 'plan-full-cmp',
    actions: [
      ...partialPlan.actions,
      makeAction(3, 'TYPE', {
        description: 'Search Samsung Galaxy S25 price camera battery',
        target: { role: 'searchbox', category: 'text-input' },
        input: { text: 'Samsung Galaxy S25 price camera battery' },
      }),
    ],
  };

  const fullComp = evaluatePlanCompleteness(
    fullPlan,
    intent,
    validatePlanSafety(fullPlan)
  );
  assert.equal(fullComp.status, 'VALID_WITH_LIMITATIONS');
});

test('Test E (Form filling) & Test F (Sensitive action): require approval at submission/deletion boundary', () => {
  const formIntent = {
    originalInstruction: 'Fill out a contact form with my provided details.',
    goal: 'Fill out contact form and submit',
    category: 'FORM_FILLING',
    confidence: 0.9,
    entities: [],
    constraints: [],
    missingInformation: [],
    ambiguities: [],
    clarificationUpdates: [],
    status: 'READY',
    clarificationQuestions: [],
    unsupportedReason: null,
  };

  const formPlan = {
    planId: 'plan-form',
    goal: formIntent.goal,
    status: 'AWAITING_APPROVAL',
    createdAt: new Date().toISOString(),
    explanation: 'Fill contact fields and pause for approval before submitting.',
    expectedFinalOutcome: 'Contact form filled and awaiting user approval to submit.',
    limitations: [],
    totalActions: 2,
    stoppedAtApprovalBoundary: true,
    actions: [
      makeAction(1, 'TYPE', {
        description: 'Enter name in contact form',
        target: { accessibleName: 'Name', category: 'text-input' },
        input: { text: 'Adit' },
      }),
      makeAction(2, 'CLICK', {
        description: 'Submit contact form',
        target: { role: 'button', accessibleName: 'Submit', category: 'clickable' },
        riskLevel: 'HIGH',
        requiresApproval: true,
        approvalReason: 'Submitting a form requires explicit user approval.',
        status: 'APPROVAL_REQUIRED',
      }),
    ],
  };

  const formSafety = validatePlanSafety(formPlan);
  const formComp = evaluatePlanCompleteness(formPlan, formIntent, formSafety);
  assert.equal(formSafety.status, 'APPROVAL_REQUIRED');
  assert.equal(formComp.status, 'VALID_COMPLETE');

  const deleteIntent = {
    ...formIntent,
    originalInstruction: 'Delete my account.',
    goal: 'Delete user account',
    category: 'DATA_MANAGEMENT',
  };
  const deletePlan = {
    planId: 'plan-delete',
    goal: deleteIntent.goal,
    status: 'AWAITING_APPROVAL',
    createdAt: new Date().toISOString(),
    explanation: 'Require explicit approval before deleting account.',
    expectedFinalOutcome: 'Account deletion paused for explicit approval.',
    limitations: [],
    totalActions: 1,
    stoppedAtApprovalBoundary: true,
    actions: [
      makeAction(1, 'CLICK', {
        description: 'Delete my account permanently',
        target: { role: 'button', accessibleName: 'Delete account', category: 'clickable' },
        riskLevel: 'CRITICAL',
        requiresApproval: true,
        approvalReason: 'Account deletion is irreversible.',
        status: 'APPROVAL_REQUIRED',
      }),
    ],
  };

  const deleteSafety = validatePlanSafety(deletePlan);
  const deleteComp = evaluatePlanCompleteness(deletePlan, deleteIntent, deleteSafety);
  assert.equal(deleteSafety.status, 'APPROVAL_REQUIRED');
  assert.equal(deleteComp.status, 'VALID_COMPLETE');
});

test(
  'Live Gemini API evaluation of multi-step Amazon product research (Test B) and simple navigation (Test A)',
  {
    skip:
      !process.env.GEMINI_API_KEY ||
      /your-gemini-api-key|<gemini-api-key>/i.test(process.env.GEMINI_API_KEY),
  },
  async () => {
    const config = loadEnvConfig(process.env);
    const pipeline = createAiTaskPipelineService(config);

    const wikiRes = await pipeline.submitTask({
      taskId: 'task-live-wiki',
      instruction: 'Open Wikipedia.',
    });
    assert.equal(wikiRes.data.status, 'COMPLETED');
    assert.equal(wikiRes.data.plan.totalActions, 1);
    assert.equal(wikiRes.data.completeness.status, 'VALID_COMPLETE');

    const amazonRes = await pipeline.submitTask({
      taskId: 'task-live-amazon',
      instruction:
        'Find wireless headphones under ₹3,000 on Amazon, compare the top three options based on price, rating and battery life, and recommend the best value option.',
    });
    assert.ok(
      amazonRes.data.plan.totalActions >= 3,
      `Expected multi-step Amazon plan (>=3 steps), got ${amazonRes.data.plan.totalActions}`
    );
    assert.ok(
      amazonRes.data.completeness.limitations.length >= 1,
      'Expected comparison/recommendation limitation to be surfaced'
    );
    assert.ok(
      ['VALID_WITH_LIMITATIONS', 'VALID_COMPLETE', 'INCOMPLETE'].includes(
        amazonRes.data.completeness.status
      )
    );
  }
);

test('Regression (Phase 4.8): optional empty-string target fields and nullable input fields normalize cleanly without weakening strict validation', () => {
  const validWithEmptyPlaceholder = {
    explanation: 'Search Google for MacBook Air M4.',
    expectedFinalOutcome: 'Results shown.',
    limitations: [],
    planStatusHint: 'READY',
    actions: [
      {
        actionId: 'act-1',
        stepNumber: 1,
        actionType: 'TYPE',
        description: 'Type MacBook Air M4 in search box',
        target: {
          accessibleName: 'Search',
          text: null,
          placeholder: '',
          role: 'combobox',
          name: 'q',
          contextDescription: 'Google search input',
          category: 'text-input',
        },
        input: { text: 'MacBook Air M4', url: null, amount: null },
        preconditions: ['Google is loaded'],
        expectedOutcome: 'Query typed',
        verificationRequirement: 'Input value matches',
        riskLevel: 'LOW',
        requiresApproval: false,
        approvalReason: null,
        status: 'PENDING',
      },
    ],
  };

  const parsed = modelPlanOutputSchema.safeParse(validWithEmptyPlaceholder);
  assert.equal(parsed.success, true);
  assert.equal(parsed.data.actions[0].target.placeholder, null);
  assert.equal(parsed.data.actions[0].input.url, null);

  // Required fields like description or invalid actionType must still fail strictly
  const invalidPlan = {
    ...validWithEmptyPlaceholder,
    actions: [
      {
        ...validWithEmptyPlaceholder.actions[0],
        description: '',
      },
    ],
  };
  assert.equal(modelPlanOutputSchema.safeParse(invalidPlan).success, false);
});

test('Regression (Phase 4.8): geminiService performs bounded single-attempt repair on schema mismatch and still rejects unfixable output', async () => {
  const config = loadEnvConfig({ NODE_ENV: 'test', GEMINI_API_KEY: 'test-key' });

  let repairCalls = 0;
  const repairableGemini = createGeminiService(config, {
    createClient: () => ({
      models: {
        async generateContent() {
          repairCalls += 1;
          if (repairCalls === 1) {
            // Missing required expectedOutcome
            return {
              text: JSON.stringify({
                explanation: 'Open GitHub.',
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
                    verificationRequirement: 'URL is github.com',
                    riskLevel: 'LOW',
                    requiresApproval: false,
                    approvalReason: null,
                    status: 'PENDING',
                  },
                ],
              }),
            };
          }
          // Fixed on 1st repair attempt
          return {
            text: JSON.stringify({
              explanation: 'Open GitHub.',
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
            }),
          };
        },
      },
    }),
  });

  const repaired = await repairableGemini.generateStructuredJson({
    prompt: 'Open GitHub.',
    schema: modelPlanOutputSchema,
  });
  assert.equal(repairCalls, 2);
  assert.equal(repaired.data.actions[0].expectedOutcome, 'GitHub loads');

  // Always-invalid output must still throw 502 AI_INVALID_STRUCTURED_OUTPUT
  const unfixableGemini = createGeminiService(config, {
    createClient: () => ({
      models: {
        async generateContent() {
          return { text: JSON.stringify({ explanation: 'Broken', actions: [] }) };
        },
      },
    }),
  });

  await assert.rejects(
    () =>
      unfixableGemini.generateStructuredJson({
        prompt: 'Broken',
        schema: modelPlanOutputSchema,
      }),
    (err) => err.statusCode === 502 && err.code === 'AI_INVALID_STRUCTURED_OUTPUT'
  );
});

test('Regression (Phase 4.8): Test 3 constraint refinement preserves 70000 INR, 16GB RAM, and 512GB SSD', async () => {
  const config = loadEnvConfig({ NODE_ENV: 'test', GEMINI_API_KEY: 'test-key' });
  let call = 0;
  const pipeline = createAiTaskPipelineService(config, {
    createClient: () => ({
      models: {
        async generateContent(args) {
          call += 1;
          if (call === 1) {
            return {
              text: JSON.stringify({
                goal: 'Find gaming laptops under 70000 INR with at least 16GB RAM and 512GB SSD',
                category: 'SEARCH',
                confidence: 0.95,
                entities: [
                  { name: 'product', value: 'gaming laptops', confidence: 0.98 },
                ],
                constraints: [
                  { type: 'max_price', value: '70000 INR', explicit: true },
                  { type: 'min_ram', value: '16GB', explicit: true },
                  { type: 'min_storage', value: '512GB SSD', explicit: true },
                ],
                missingInformation: [],
                ambiguities: [],
                unsupportedReason: null,
              }),
            };
          }
          if (call === 2) {
            // First plan omits 70000 INR and 512GB SSD -> triggers completeness refinement
            return {
              text: JSON.stringify({
                explanation: 'Search gaming laptops with 16GB RAM.',
                expectedFinalOutcome: 'Laptops shown.',
                limitations: [],
                planStatusHint: 'READY',
                actions: [
                  makeAction(1, 'NAVIGATE', { input: { url: 'https://www.amazon.in' } }),
                  makeAction(2, 'TYPE', {
                    target: { role: 'searchbox', category: 'text-input' },
                    input: { text: 'gaming laptop 16GB RAM' },
                  }),
                ],
              }),
            };
          }
          // Refined plan includes refinement feedback and preserves all constraints
          assert.match(args.contents, /COMPLETENESS_REFINEMENT_FEEDBACK/);
          return {
            text: JSON.stringify({
              explanation: 'Search Amazon India for gaming laptops under ₹70,000 with 16GB RAM and 512GB SSD.',
              expectedFinalOutcome: 'Filtered gaming laptops meeting all specs are displayed.',
              limitations: [],
              planStatusHint: 'READY',
              actions: [
                makeAction(1, 'NAVIGATE', { input: { url: 'https://www.amazon.in' } }),
                makeAction(2, 'TYPE', {
                  description: 'Search gaming laptop 16GB RAM 512GB SSD under ₹70,000',
                  target: { role: 'searchbox', category: 'text-input' },
                  input: { text: 'gaming laptop 16GB RAM 512GB SSD' },
                }),
                makeAction(3, 'SCROLL', {
                  description: 'Scroll to apply price filter under ₹70,000',
                  input: { direction: 'down', amount: 500 },
                }),
              ],
            }),
          };
        },
      },
    }),
  });

  const res = await pipeline.submitTask({
    taskId: 'task-48-test3',
    instruction:
      'Find gaming laptops under ₹70,000 with at least 16GB RAM and 512GB SSD.',
  });
  assert.equal(call, 3);
  assert.equal(res.data.status, 'COMPLETED');
  assert.equal(res.data.completeness.status, 'VALID_COMPLETE');
  assert.deepEqual(res.data.completeness.missingConstraints, []);
});
