import test from 'node:test';
import assert from 'node:assert/strict';

import { pageContextSchema } from '../src/utils/planSchemas.js';
import { createAgentOrchestratorService } from '../src/services/agentOrchestratorService.js';
import { computePlanIntegrityHash } from '../src/utils/planIntegrity.js';

test('pageContextSchema accepts enriched searchInterfaces, dialogs, observedAt, and observationEpoch', () => {
  const parsed = pageContextSchema.safeParse({
    page: {
      title: 'Example Docs',
      url: 'https://docs.example.test/',
      hostname: 'docs.example.test',
    },
    buttons: [{ text: 'Search', ariaLabel: 'Search', isIconOnly: true, region: 'header' }],
    inputs: [],
    dialogs: [],
    searchInterfaces: {
      hasVisibleSearchInput: false,
      visibleSearchInputs: [],
      searchTriggers: [{ text: 'Search', ariaLabel: 'Search', isIconOnly: true, region: 'header' }],
      searchFormsCount: 0,
      openSearchDialogs: 0,
    },
    observedAt: '2026-12-04T05:00:00.000Z',
    observationEpoch: 2,
  });

  assert.equal(parsed.success, true);
});

test('12. Multi-step task performs fresh observation after navigation and preserves original requirements during grounded replanning', async () => {
  let observeCalls = 0;
  let capturedCorrId = null;
  let failedOnce = false;
  const observedContexts = [];

  const initialPlan = {
    planId: 'plan-542-1',
    goal: 'Open docs, search for Array.map, and extract syntax example',
    status: 'READY',
    createdAt: '2026-12-04T05:00:00.000Z',
    explanation: 'Navigate to docs then type search query.',
    expectedFinalOutcome: 'Array.map docs opened; syntax extraction noted as limitation.',
    limitations: ['Automated content extraction is not supported; user can view the opened page.'],
    totalActions: 2,
    stoppedAtApprovalBoundary: false,
    actions: [
      {
        actionId: 'act-1',
        stepNumber: 1,
        actionType: 'NAVIGATE',
        description: 'Open docs site',
        target: null,
        input: { url: 'https://docs.example.test/' },
        preconditions: ['Browser open'],
        expectedOutcome: 'Docs homepage loads',
        verificationRequirement: 'URL is docs.example.test',
        riskLevel: 'LOW',
        requiresApproval: false,
        approvalReason: null,
        status: 'PENDING',
      },
      {
        actionId: 'act-2',
        stepNumber: 2,
        actionType: 'TYPE',
        description: 'Type Array.map into search input',
        target: { category: 'text-input', placeholder: 'Search' },
        input: { text: 'Array.map' },
        preconditions: ['Search input visible'],
        expectedOutcome: 'Query typed',
        verificationRequirement: 'Input contains Array.map',
        riskLevel: 'LOW',
        requiresApproval: false,
        approvalReason: null,
        status: 'PENDING',
      },
    ],
  };

  const replanned = {
    ...initialPlan,
    planId: 'plan-542-2',
    explanation: 'Click observed icon-only search trigger, then type Array.map.',
    totalActions: 2,
    actions: [
      {
        actionId: 'act-2a',
        stepNumber: 1,
        actionType: 'CLICK',
        description: 'Click Search trigger button in header',
        target: { role: 'button', accessibleName: 'Search', category: 'clickable' },
        input: null,
        preconditions: ['Search trigger visible'],
        expectedOutcome: 'Search dialog opens',
        verificationRequirement: 'Search input revealed',
        riskLevel: 'LOW',
        requiresApproval: false,
        approvalReason: null,
        status: 'PENDING',
      },
      {
        actionId: 'act-2b',
        stepNumber: 2,
        actionType: 'TYPE',
        description: 'Type Array.map into revealed search input',
        target: { category: 'text-input', role: 'searchbox', accessibleName: 'Search' },
        input: { text: 'Array.map' },
        preconditions: ['Search dialog open'],
        expectedOutcome: 'Query typed',
        verificationRequirement: 'Input contains Array.map',
        riskLevel: 'LOW',
        requiresApproval: false,
        approvalReason: null,
        status: 'PENDING',
      },
    ],
  };

  const hash1 = computePlanIntegrityHash(initialPlan).hash;
  const hash2 = computePlanIntegrityHash(replanned).hash;
  let planCall = 0;

  let orchestrator;
  orchestrator = createAgentOrchestratorService(
    { env: 'test' },
    {
      hasSessionClients: () => true,
      enablePostActionObservation: true,
      observePageContext: async () => {
        observeCalls += 1;
        return {
          page: { url: 'https://docs.example.test/', title: 'Docs' },
          buttons: [{ text: 'Search', ariaLabel: 'Search', isIconOnly: true, region: 'header' }],
          inputs: [],
          searchInterfaces: {
            hasVisibleSearchInput: false,
            visibleSearchInputs: [],
            searchTriggers: [{ text: 'Search', ariaLabel: 'Search', isIconOnly: true, region: 'header' }],
            searchFormsCount: 0,
            openSearchDialogs: 0,
          },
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
              error: shouldFail ? { code: 'TARGET_NOT_FOUND', message: 'No visible search input' } : null,
              timestamp: new Date().toISOString(),
            });
          });
        }
      },
      intentService: {
        understandIntent: async (instruction) => ({
          data: {
            originalInstruction: instruction,
            goal: 'Open docs, search for Array.map, and extract syntax example',
            category: 'RESEARCH',
            expectedOutcome: 'SYNTAX_AND_EXAMPLE',
            status: 'READY',
            confidence: 0.95,
            entities: [
              { name: 'topic', value: 'Array.map', confidence: 0.95 },
              { name: 'requested_info', value: 'syntax and simple example', confidence: 0.95 },
            ],
            constraints: [],
            missingInformation: [],
            ambiguities: [],
            clarificationQuestions: [],
            clarificationUpdates: [],
            unsupportedReason: null,
          },
          meta: { model: 'mock' },
        }),
      },
      actionPlannerService: {
        generateActionPlan: async (_intent, pageCtx) => {
          planCall += 1;
          observedContexts.push(pageCtx);
          const plan = planCall === 1 ? initialPlan : replanned;
          const hash = planCall === 1 ? hash1 : hash2;
          return {
            data: plan,
            validation: {
              valid: true,
              planId: plan.planId,
              status: 'READY',
              warnings: [],
              errors: [],
              integrity: { algorithm: 'sha256', hash },
              approvalRequirements: { required: false, actionIds: [], reason: null },
            },
            completeness: {
              status: 'VALID_WITH_LIMITATIONS',
              complete: true,
              missingRequirements: [],
              missingConstraints: [],
              missingSteps: [],
              limitations: plan.limitations,
            },
            meta: { model: 'mock' },
          };
        },
      },
    }
  );

  const submitted = await orchestrator.submitTask({
    taskId: 'task-542-nav-obs',
    sessionId: 'sess-542',
    instruction: 'Open docs, search for Array.map, and extract its syntax and a simple example.',
    pageContext: null,
  });

  assert.equal(submitted.data.currentState, 'READY_FOR_EXECUTION');

  const loopRes = await orchestrator.runSequentialExecution({
    taskId: 'task-542-nav-obs',
    sessionId: 'sess-542',
  });

  // Proactive post-navigation observation + recovery observation both ran
  assert.ok(observeCalls >= 2, `Expected >= 2 observations, got ${observeCalls}`);
  assert.equal(observedContexts[1]?.searchInterfaces?.searchTriggers?.length, 1);
  assert.equal(loopRes.data.currentState, 'COMPLETED');
  // Original instruction and limitations are preserved
  assert.match(loopRes.data.originalInstruction, /extract its syntax/i);
  assert.ok(loopRes.data.completeness.limitations.length > 0);
});
