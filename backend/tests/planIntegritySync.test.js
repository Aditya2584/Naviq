import test from 'node:test';
import assert from 'node:assert/strict';

import {
  computePlanIntegrityHash,
  verifyPlanIntegrity,
} from '../src/utils/planIntegrity.js';
import { createAgentOrchestratorService } from '../src/services/agentOrchestratorService.js';

function makePlan(overrides = {}) {
  return {
    planId: 'plan-mongo-001',
    goal: 'Open GitHub and navigate to MongoDB repository',
    status: 'READY',
    createdAt: '2026-12-03T00:00:00.000Z',
    explanation: 'Navigate to GitHub and open mongodb/mongo',
    totalActions: 1,
    stoppedAtApprovalBoundary: false,
    actions: [
      {
        actionId: 'act-1',
        stepNumber: 1,
        actionType: 'NAVIGATE',
        description: 'Open GitHub',
        target: null,
        input: { url: 'https://github.com' },
        preconditions: ['Tab open'],
        expectedOutcome: 'GitHub loads',
        verificationRequirement: 'URL is github.com',
        riskLevel: 'LOW',
        requiresApproval: false,
        approvalReason: null,
        status: 'PENDING',
      },
    ],
    ...overrides,
  };
}

test('Canonical hash is invariant to property ordering and null vs undefined optional fields', () => {
  const planA = makePlan({
    actions: [
      {
        actionId: 'act-1',
        stepNumber: 1,
        actionType: 'CLICK',
        target: { role: 'link', accessibleName: 'mongodb/mongo' },
        input: undefined,
        riskLevel: 'LOW',
        requiresApproval: false,
      },
    ],
  });

  // Simulated MongoDB/Mongoose round-trip with reordered keys and explicit nulls for optional fields
  const planB = makePlan({
    actions: [
      {
        requiresApproval: false,
        riskLevel: 'LOW',
        input: null,
        target: {
          accessibleName: 'mongodb/mongo',
          placeholder: null,
          text: undefined,
          role: 'link',
        },
        actionType: 'CLICK',
        stepNumber: 1,
        actionId: 'act-1',
      },
    ],
  });

  const hashA = computePlanIntegrityHash(planA).hash;
  const hashB = computePlanIntegrityHash(planB).hash;
  assert.equal(hashA, hashB);
  assert.equal(verifyPlanIntegrity(planB, hashA), true);
});

test('Modifying action parameters or planId invalidates the canonical hash', () => {
  const plan = makePlan();
  const { hash } = computePlanIntegrityHash(plan);

  const modifiedParam = makePlan({
    actions: [{ ...plan.actions[0], input: { url: 'https://evil.example.com' } }],
  });
  assert.equal(verifyPlanIntegrity(modifiedParam, hash), false);

  const modifiedPlanId = makePlan({ planId: 'plan-other-999' });
  assert.equal(verifyPlanIntegrity(modifiedPlanId, hash), false);
});

test('Orchestrator task:plan-ready event includes validation.integrity.hash and planHash matching persisted plan', async () => {
  const emitted = [];
  const plan = makePlan();
  const { hash } = computePlanIntegrityHash(plan);

  const orchestrator = createAgentOrchestratorService(
    { env: 'test' },
    {
      emitTaskEvent: (_sessionId, eventName, payload) => {
        emitted.push({ eventName, payload });
      },
      intentService: {
        understandIntent: async ({ instruction }) => ({
          data: {
            originalInstruction: instruction,
            goal: 'Open GitHub',
            category: 'NAVIGATION',
            status: 'READY',
            confidence: 0.98,
            entities: [],
            constraints: [],
            missingInformation: [],
            ambiguities: [],
            clarificationQuestions: [],
            clarificationUpdates: [],
          },
        }),
      },
      actionPlannerService: {
        generateActionPlan: async () => ({
          data: plan,
          validation: {
            status: 'APPROVED_FOR_REVIEW',
            valid: true,
            errors: [],
            warnings: [],
            unsupportedActions: [],
            actionAssessments: [],
            approvalRequirements: { required: false, actionsRequiringApproval: [] },
            integrity: { algorithm: 'sha256', hash },
          },
          completeness: {
            complete: true,
            status: 'VALID_COMPLETE',
            summary: 'Complete',
            limitations: [],
          },
        }),
      },
    }
  );

  const res = await orchestrator.submitTask({
    taskId: 'task-sync-1',
    sessionId: 'sess-sync-1',
    instruction: 'Open GitHub and navigate to MongoDB repository.',
  });

  assert.equal(res.data.currentState, 'READY_FOR_EXECUTION');
  const planReadyEvent = emitted.find((e) => e.eventName === 'task:plan-ready');
  assert.ok(planReadyEvent);
  assert.equal(planReadyEvent.payload.plan.planId, plan.planId);
  assert.equal(planReadyEvent.payload.planHash, hash);
  assert.equal(planReadyEvent.payload.validation?.integrity?.hash, hash);
});
