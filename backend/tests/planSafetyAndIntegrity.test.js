import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

import { loadEnvConfig } from '../src/config/env.js';
import { createApp } from '../src/app.js';
import {
  PLAN_SAFETY_STATUSES,
  validatePlanSafety,
} from '../src/services/planSafetyService.js';
import {
  computePlanIntegrityHash,
  verifyPlanIntegrity,
} from '../src/utils/planIntegrity.js';

async function startHttpServer(app) {
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return {
    server,
    baseUrl: `http://127.0.0.1:${server.address().port}`,
  };
}

function makeBasePlan(actions, overrides = {}) {
  return {
    planId: 'plan-test-001',
    goal: 'Search for laptops',
    status: 'READY',
    createdAt: '2026-12-03T00:00:00.000Z',
    explanation: 'Navigate and search',
    totalActions: actions.length,
    stoppedAtApprovalBoundary: false,
    actions,
    ...overrides,
  };
}

function makeAction(overrides = {}) {
  return {
    actionId: 'act-1',
    stepNumber: 1,
    actionType: 'NAVIGATE',
    description: 'Open Google',
    target: null,
    input: { url: 'https://www.google.com' },
    preconditions: ['Browser tab is open'],
    expectedOutcome: 'Google loads',
    verificationRequirement: 'URL matches google.com',
    riskLevel: 'LOW',
    requiresApproval: false,
    approvalReason: null,
    status: 'READY',
    ...overrides,
  };
}

test('validatePlanSafety returns APPROVED_FOR_REVIEW for valid LOW-risk plan and computes stable SHA-256 hash', () => {
  const plan = makeBasePlan([
    makeAction(),
    makeAction({
      actionId: 'act-2',
      stepNumber: 2,
      actionType: 'TYPE',
      description: 'Type laptop into search box',
      target: { accessibleName: 'Search', category: 'text-input' },
      input: { text: 'laptop' },
      preconditions: ['Search box is visible'],
      expectedOutcome: 'Search box contains laptop',
      verificationRequirement: 'Value matches laptop',
    }),
  ]);

  const res1 = validatePlanSafety(plan);
  const res2 = validatePlanSafety(plan);

  assert.equal(res1.status, PLAN_SAFETY_STATUSES.APPROVED_FOR_REVIEW);
  assert.equal(res1.valid, true);
  assert.equal(res1.approvalRequirements.required, false);
  assert.equal(res1.actionAssessments[0].userApproved, false);
  assert.equal(res1.integrity.algorithm, 'sha256');
  assert.equal(res1.integrity.hash, res2.integrity.hash);
  assert.equal(verifyPlanIntegrity(plan, res1.integrity.hash), true);
});

test('Plan integrity hash detects parameter, target, and ordering mutations', () => {
  const plan = makeBasePlan([
    makeAction({ actionId: 'act-1', stepNumber: 1 }),
    makeAction({
      actionId: 'act-2',
      stepNumber: 2,
      actionType: 'TYPE',
      description: 'Search query',
      target: { accessibleName: 'Search', category: 'text-input' },
      input: { text: 'laptop' },
    }),
  ]);

  const { hash } = computePlanIntegrityHash(plan);

  // Mutate input parameter
  const mutatedParam = structuredClone(plan);
  mutatedParam.actions[1].input.text = 'expensive phone';
  assert.equal(verifyPlanIntegrity(mutatedParam, hash), false);

  // Mutate target
  const mutatedTarget = structuredClone(plan);
  mutatedTarget.actions[1].target.accessibleName = 'Checkout';
  assert.equal(verifyPlanIntegrity(mutatedTarget, hash), false);

  // Reorder actions
  const reordered = structuredClone(plan);
  reordered.actions.reverse();
  assert.equal(verifyPlanIntegrity(reordered, hash), false);
});

test('validatePlanSafety classifies INVALID and BLOCKED plans accurately without silently stripping unsafe actions', () => {
  // Missing metadata -> INVALID
  const missingMeta = validatePlanSafety({ actions: [makeAction()] });
  assert.equal(missingMeta.status, PLAN_SAFETY_STATUSES.INVALID);
  assert.equal(missingMeta.valid, false);

  // Unsupported action type -> INVALID with unsupportedActions populated
  const unsupported = validatePlanSafety(
    makeBasePlan([makeAction({ actionType: 'EXECUTE_SCRIPT' })])
  );
  assert.equal(unsupported.status, PLAN_SAFETY_STATUSES.INVALID);
  assert.equal(unsupported.unsupportedActions.length, 1);
  assert.equal(unsupported.unsupportedActions[0].actionType, 'EXECUTE_SCRIPT');

  // Arbitrary JavaScript -> BLOCKED
  const unsafeJs = validatePlanSafety(
    makeBasePlan([
      makeAction({
        actionType: 'TYPE',
        target: { accessibleName: 'Search', category: 'text-input' },
        input: { text: '<script>alert(1)</script>' },
      }),
    ])
  );
  assert.equal(unsafeJs.status, PLAN_SAFETY_STATUSES.BLOCKED);
  assert.equal(unsafeJs.valid, false);

  // Password field typing -> BLOCKED
  const passwordType = validatePlanSafety(
    makeBasePlan([
      makeAction({
        actionType: 'TYPE',
        target: { accessibleName: 'Password', inputType: 'password', category: 'text-input' },
        input: { text: 'secret123' },
      }),
    ])
  );
  assert.equal(passwordType.status, PLAN_SAFETY_STATUSES.BLOCKED);

  // Duplicate IDs & bad ordering -> INVALID
  const badOrder = validatePlanSafety(
    makeBasePlan([
      makeAction({ actionId: 'dup', stepNumber: 1 }),
      makeAction({ actionId: 'dup', stepNumber: 3 }),
    ])
  );
  assert.equal(badOrder.status, PLAN_SAFETY_STATUSES.INVALID);
});

test('Deterministic risk assessment upgrades underestimated model risk labels and enforces approval policy', () => {
  // Medium-risk form fill
  const mediumPlan = makeBasePlan([
    makeAction({
      actionType: 'TYPE',
      description: 'Enter recipient name in form',
      target: { accessibleName: 'Full Name', category: 'text-input' },
      input: { text: 'Adit' },
      riskLevel: 'LOW',
    }),
  ]);
  const medRes = validatePlanSafety(mediumPlan);
  assert.equal(medRes.actionAssessments[0].deterministicRiskLevel, 'MEDIUM');
  assert.equal(medRes.actionAssessments[0].effectiveRiskLevel, 'MEDIUM');
  assert.equal(medRes.actionAssessments[0].riskDiscrepancy, true);

  // High-risk message send -> APPROVAL_REQUIRED
  const highPlan = makeBasePlan([
    makeAction({
      actionType: 'CLICK',
      description: 'Click Send Message button',
      target: { accessibleName: 'Send Message', category: 'clickable' },
      input: null,
      riskLevel: 'LOW',
      requiresApproval: false,
    }),
  ]);
  const highRes = validatePlanSafety(highPlan);
  assert.equal(highRes.status, PLAN_SAFETY_STATUSES.APPROVAL_REQUIRED);
  assert.equal(highRes.actionAssessments[0].effectiveRiskLevel, 'HIGH');
  assert.equal(highRes.actionAssessments[0].requiresApproval, true);
  assert.equal(highRes.actionAssessments[0].userApproved, false);

  // Critical payment -> APPROVAL_REQUIRED
  const criticalPlan = makeBasePlan([
    makeAction({
      actionType: 'CLICK',
      description: 'Click Complete Payment button',
      target: { accessibleName: 'Complete Payment', category: 'clickable' },
      input: null,
      riskLevel: 'LOW',
      requiresApproval: false,
    }),
  ]);
  const critRes = validatePlanSafety(criticalPlan);
  assert.equal(critRes.status, PLAN_SAFETY_STATUSES.APPROVAL_REQUIRED);
  assert.equal(critRes.actionAssessments[0].effectiveRiskLevel, 'CRITICAL');
  assert.equal(critRes.actionAssessments[0].riskDiscrepancy, true);
  assert.equal(critRes.approvalRequirements.required, true);
  assert.equal(critRes.approvalRequirements.boundaryActionId, 'act-1');
});

test('POST /api/ai/validate-plan-test validates plans without calling Gemini and is disabled in production', async () => {
  const testConfig = loadEnvConfig({ NODE_ENV: 'test', GEMINI_API_KEY: '' });
  const app = createApp(testConfig);
  const { server, baseUrl } = await startHttpServer(app);

  try {
    const plan = makeBasePlan([
      makeAction({
        actionType: 'CLICK',
        description: 'Click Confirm Booking',
        target: { accessibleName: 'Confirm Booking', category: 'clickable' },
        input: null,
      }),
    ]);

    const res = await fetch(`${baseUrl}/api/ai/validate-plan-test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ plan }),
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.success, true);
    assert.equal(body.data.status, PLAN_SAFETY_STATUSES.APPROVAL_REQUIRED);
    assert.ok(body.data.integrity.hash.length === 64);
  } finally {
    await new Promise((r) => server.close(r));
  }

  const prodConfig = loadEnvConfig({
    NODE_ENV: 'production',
    ENABLE_AI_TEST_ENDPOINT: 'false',
  });
  const prodApp = createApp(prodConfig);
  const { server: s2, baseUrl: u2 } = await startHttpServer(prodApp);

  try {
    const res = await fetch(`${u2}/api/ai/validate-plan-test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ plan: makeBasePlan([makeAction()]) }),
    });
    assert.equal(res.status, 404);
  } finally {
    await new Promise((r) => s2.close(r));
  }
});
