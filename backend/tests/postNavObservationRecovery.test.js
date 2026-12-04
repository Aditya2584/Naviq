import test from 'node:test';
import assert from 'node:assert/strict';

import { createAgentOrchestratorService } from '../src/services/agentOrchestratorService.js';
import { computePlanIntegrityHash } from '../src/utils/planIntegrity.js';

test('Post-navigation TARGET_NOT_FOUND triggers fresh observation and grounded replanning', async () => {
  let observeCalls = 0;
  let planCalls = 0;
  let capturedCorrId = null;

  const initialPlan = {
    planId: 'plan-nav-obs-1',
    goal: 'Open docs and click search',
    status: 'READY',
    createdAt: '2026-12-03T00:00:00.000Z',
    explanation: 'Navigate then click search',
    totalActions: 2,
    stoppedAtApprovalBoundary: false,
    actions: [
      {
        actionId: 'act-1',
        stepNumber: 1,
        actionType: 'NAVIGATE',
        description: 'Open docs',
        target: null,
        input: { url: 'https://docs.example.org' },
        preconditions: ['Tab open'],
        expectedOutcome: 'Docs load',
        verificationRequirement: 'URL matches docs.example.org',
        riskLevel: 'LOW',
        requiresApproval: false,
        approvalReason: null,
        status: 'PENDING',
      },
      {
        actionId: 'act-2',
        stepNumber: 2,
        actionType: 'CLICK',
        description: 'Click search',
        target: { role: 'button', accessibleName: 'Search' },
        input: null,
        preconditions: ['Docs loaded'],
        expectedOutcome: 'Search opens',
        verificationRequirement: 'Search active',
        riskLevel: 'LOW',
        requiresApproval: false,
        approvalReason: null,
        status: 'PENDING',
      },
    ],
  };

  const replanned = {
    ...initialPlan,
    planId: 'plan-nav-obs-2',
    totalActions: 1,
    actions: [
      {
        actionId: 'act-2b',
        stepNumber: 1,
        actionType: 'CLICK',
        description: 'Click observed search button',
        target: { role: 'button', accessibleName: 'Search documentation' },
        input: null,
        preconditions: ['Docs loaded'],
        expectedOutcome: 'Search opens',
        verificationRequirement: 'Search active',
        riskLevel: 'LOW',
        requiresApproval: false,
        approvalReason: null,
        status: 'PENDING',
      },
    ],
  };

  const hash1 = computePlanIntegrityHash(initialPlan).hash;
  const hash2 = computePlanIntegrityHash(replanned).hash;
  let failedOnce = false;

  let orchestrator;
  orchestrator = createAgentOrchestratorService(
    { env: 'test' },
    {
      hasSessionClients: () => true,
      observePageContext: async () => {
        observeCalls += 1;
        return {
          page: { url: 'https://docs.example.org/' },
          buttons: [{ text: 'Search documentation', type: 'button', disabled: false }],
        };
      },
      emitTaskEvent: (_sessId, evt, payload) => {
        if (evt === 'execution:action-requested') {
          capturedCorrId = payload.correlationId;
          queueMicrotask(() => {
            const shouldFail = payload.actionId === 'act-2' && !failedOnce;
            if (shouldFail) failedOnce = true;
            void orchestrator.handleExecutionResult({
              contractVersion: '1.0.0',
              correlationId: capturedCorrId,
              taskId: payload.taskId,
              sessionId: payload.sessionId,
              planId: payload.planId,
              planHash: payload.planHash,
              actionId: payload.actionId,
              status: shouldFail ? 'FAILED' : 'SUCCESS',
              verified: !shouldFail,
              durationMs: 10,
              details: shouldFail ? null : { ok: true },
              error: shouldFail ? { code: 'TARGET_NOT_FOUND', message: 'Not found' } : null,
              timestamp: new Date().toISOString(),
            });
          });
        }
      },
      intentService: {
        understandIntent: async ({ instruction }) => ({
          data: {
            originalInstruction: instruction,
            goal: 'Open docs and click search',
            category: 'NAVIGATION',
            status: 'READY',
            confidence: 0.95,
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
        generateActionPlan: async (_intent, pageCtx) => {
          planCalls += 1;
          const isReplan = planCalls > 1;
          if (isReplan) {
            assert.equal(pageCtx.page.url, 'https://docs.example.org/');
          }
          const chosen = isReplan ? replanned : initialPlan;
          const chosenHash = isReplan ? hash2 : hash1;
          return {
            data: chosen,
            validation: {
              status: 'APPROVED_FOR_REVIEW',
              valid: true,
              errors: [],
              warnings: [],
              unsupportedActions: [],
              actionAssessments: chosen.actions.map(() => ({
                effectiveRiskLevel: 'LOW',
                requiresApproval: false,
              })),
              approvalRequirements: { required: false, actionsRequiringApproval: [] },
              integrity: { algorithm: 'sha256', hash: chosenHash },
            },
            completeness: { complete: true, status: 'VALID_COMPLETE', limitations: [] },
          };
        },
      },
    }
  );

  await orchestrator.submitTask({
    taskId: 'task-nav-obs',
    sessionId: 'sess-nav-obs',
    instruction: 'Open docs and click search',
  });

  const result = await orchestrator.runSequentialExecution({
    taskId: 'task-nav-obs',
    sessionId: 'sess-nav-obs',
  });

  assert.equal(result.data.currentState, 'COMPLETED');
  assert.equal(observeCalls, 1);
  assert.equal(planCalls, 2);
});

test('REPLAN_TASK refuses blind replanning when freshPageContext is unavailable', async () => {
  let planCalls = 0;
  let capturedCorrId = null;

  const plan = {
    planId: 'plan-no-obs',
    goal: 'Click search',
    status: 'READY',
    createdAt: '2026-12-03T00:00:00.000Z',
    explanation: 'Click search',
    totalActions: 1,
    stoppedAtApprovalBoundary: false,
    actions: [
      {
        actionId: 'act-1',
        stepNumber: 1,
        actionType: 'CLICK',
        description: 'Click search',
        target: { role: 'button', accessibleName: 'Search' },
        input: null,
        preconditions: ['Page loaded'],
        expectedOutcome: 'Search opens',
        verificationRequirement: 'Search active',
        riskLevel: 'LOW',
        requiresApproval: false,
        approvalReason: null,
        status: 'PENDING',
      },
    ],
  };
  const { hash } = computePlanIntegrityHash(plan);

  let orchestrator;
  orchestrator = createAgentOrchestratorService(
    { env: 'test' },
    {
      hasSessionClients: () => true,
      observePageContext: async () => null, // Fresh observation unavailable
      emitTaskEvent: (_sessId, evt, payload) => {
        if (evt === 'execution:action-requested') {
          capturedCorrId = payload.correlationId;
          queueMicrotask(() => {
            void orchestrator.handleExecutionResult({
              contractVersion: '1.0.0',
              correlationId: capturedCorrId,
              taskId: payload.taskId,
              sessionId: payload.sessionId,
              planId: payload.planId,
              planHash: payload.planHash,
              actionId: payload.actionId,
              status: 'FAILED',
              verified: false,
              durationMs: 10,
              details: null,
              error: { code: 'TARGET_NOT_FOUND', message: 'Element not found' },
              timestamp: new Date().toISOString(),
            });
          });
        }
      },
      intentService: {
        understandIntent: async ({ instruction }) => ({
          data: {
            originalInstruction: instruction,
            goal: 'Click search',
            category: 'INTERACTION',
            status: 'READY',
            confidence: 0.95,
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
        generateActionPlan: async () => {
          planCalls += 1;
          return {
            data: plan,
            validation: {
              status: 'APPROVED_FOR_REVIEW',
              valid: true,
              errors: [],
              warnings: [],
              unsupportedActions: [],
              actionAssessments: [{ effectiveRiskLevel: 'LOW', requiresApproval: false }],
              approvalRequirements: { required: false, actionsRequiringApproval: [] },
              integrity: { algorithm: 'sha256', hash },
            },
            completeness: { complete: true, status: 'VALID_COMPLETE', limitations: [] },
          };
        },
      },
    }
  );

  await orchestrator.submitTask({
    taskId: 'task-no-obs',
    sessionId: 'sess-no-obs',
    instruction: 'Click search',
  });

  const res = await orchestrator.dispatchNextAction({
    taskId: 'task-no-obs',
    sessionId: 'sess-no-obs',
    allowRecovery: true,
  });

  assert.equal(res.data.currentState, 'FAILED');
  assert.equal(res.data.error.code, 'OBSERVATION_UNAVAILABLE');
  assert.equal(planCalls, 1); // Did NOT waste replan budget blindly
});
