import test from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';

import { AiServiceError, createGeminiService } from '../src/services/geminiService.js';
import { createAgentOrchestratorService } from '../src/services/agentOrchestratorService.js';
import { computePlanIntegrityHash } from '../src/utils/planIntegrity.js';

const okSchema = z.object({ ok: z.boolean() }).strict();

test('1 & 2: Successful first attempt and slow response within timeout', async () => {
  const service = createGeminiService(
    {
      geminiApiKey: 'test-key',
      geminiModel: 'gemini-test',
      aiRequestTimeoutMs: 250,
      aiMaxRetries: 1,
      aiRetryBaseDelayMs: 50,
    },
    {
      createClient: () => ({
        models: {
          generateContent: async () => {
            await new Promise((r) => setTimeout(r, 35));
            return { text: JSON.stringify({ ok: true }) };
          },
        },
      }),
    }
  );

  const res = await service.generateStructuredJson({ prompt: 'Hello', schema: okSchema });
  assert.equal(res.data.ok, true);
});

test('3 & 6: Response exceeding timeout exhausts bounded retries and throws AI_TIMEOUT', async () => {
  let calls = 0;
  const service = createGeminiService(
    {
      geminiApiKey: 'test-key',
      geminiModel: 'gemini-test',
      aiRequestTimeoutMs: 35,
      aiMaxRetries: 1,
      aiRetryBaseDelayMs: 50,
    },
    {
      createClient: () => ({
        models: {
          generateContent: () => {
            calls += 1;
            return new Promise(() => {});
          },
        },
      }),
    }
  );

  await assert.rejects(
    () => service.generateText({ prompt: 'Hang' }),
    (err) => err instanceof AiServiceError && err.code === 'AI_TIMEOUT'
  );
  assert.equal(calls, 2);
});

test('4 (Regression): Aborted first attempt timeout does NOT cause second attempt to inherit aborted AbortSignal', async () => {
  const signals = [];
  let attempt = 0;

  const service = createGeminiService(
    {
      geminiApiKey: 'test-key',
      geminiModel: 'gemini-test',
      aiRequestTimeoutMs: 50,
      aiMaxRetries: 1,
      aiRetryBaseDelayMs: 50,
    },
    {
      createClient: () => ({
        models: {
          generateContent: async ({ config }) => {
            attempt += 1;
            signals.push(config.abortSignal);
            if (attempt === 1) {
              // Hang until attempt 1's own AbortController times out
              return new Promise((_resolve, reject) => {
                config.abortSignal.addEventListener('abort', () => {
                  const e = new Error('aborted');
                  e.name = 'AbortError';
                  reject(e);
                });
              });
            }
            // Attempt 2 must receive a fresh, NON-aborted signal
            assert.equal(config.abortSignal.aborted, false);
            return { text: 'attempt-2-ok' };
          },
        },
      }),
    }
  );

  const res = await service.generateText({ prompt: 'Retry after timeout' });
  assert.equal(res.text, 'attempt-2-ok');
  assert.equal(signals.length, 2);
  assert.notEqual(signals[0], signals[1]);
  assert.equal(signals[0].aborted, true);
  assert.equal(signals[1].aborted, false);
});

test('5 & 7 & 8: Transient network error and 429 Retry-After retry once; 401 invalid key is never retried', async () => {
  let netCalls = 0;
  const netService = createGeminiService(
    {
      geminiApiKey: 'test-key',
      geminiModel: 'gemini-test',
      aiRequestTimeoutMs: 500,
      aiMaxRetries: 1,
      aiRetryBaseDelayMs: 50,
    },
    {
      createClient: () => ({
        models: {
          generateContent: async () => {
            netCalls += 1;
            if (netCalls === 1) {
              const e = new Error('socket hang up');
              e.code = 'ECONNRESET';
              throw e;
            }
            return { text: 'ok-after-net' };
          },
        },
      }),
    }
  );
  const netRes = await netService.generateText({ prompt: 'Net' });
  assert.equal(netRes.text, 'ok-after-net');
  assert.equal(netCalls, 2);

  // 429 with Retry-After
  let rlCalls = 0;
  const rlService = createGeminiService(
    {
      geminiApiKey: 'test-key',
      geminiModel: 'gemini-test',
      aiRequestTimeoutMs: 500,
      aiMaxRetries: 1,
      aiRetryBaseDelayMs: 50,
    },
    {
      createClient: () => ({
        models: {
          generateContent: async () => {
            rlCalls += 1;
            if (rlCalls === 1) {
              const e = new Error('Quota exceeded');
              e.status = 429;
              e.headers = { 'retry-after': '0' };
              throw e;
            }
            return { text: 'ok-after-rl' };
          },
        },
      }),
    }
  );
  const rlRes = await rlService.generateText({ prompt: 'RL' });
  assert.equal(rlRes.text, 'ok-after-rl');
  assert.equal(rlCalls, 2);

  // 401 invalid API key is NOT retried
  let authCalls = 0;
  const authService = createGeminiService(
    {
      geminiApiKey: 'bad-key',
      geminiModel: 'gemini-test',
      aiRequestTimeoutMs: 500,
      aiMaxRetries: 2,
      aiRetryBaseDelayMs: 50,
    },
    {
      createClient: () => ({
        models: {
          generateContent: async () => {
            authCalls += 1;
            const e = new Error('API key not valid');
            e.status = 401;
            throw e;
          },
        },
      }),
    }
  );
  await assert.rejects(
    () => authService.generateText({ prompt: 'Auth' }),
    (err) => err instanceof AiServiceError && err.code === 'AI_AUTH_ERROR'
  );
  assert.equal(authCalls, 1);
});

test('9 & 10: Invalid structured JSON and Zod schema validation failure throw AI_INVALID_STRUCTURED_OUTPUT', async () => {
  const malformedService = createGeminiService(
    { geminiApiKey: 'k', geminiModel: 'm', aiRequestTimeoutMs: 500, aiMaxRetries: 1, aiRetryBaseDelayMs: 50 },
    { createClient: () => ({ models: { generateContent: async () => ({ text: '{bad json' }) } }) }
  );
  await assert.rejects(
    () => malformedService.generateStructuredJson({ prompt: 'x', schema: okSchema }),
    (err) => err instanceof AiServiceError && err.code === 'AI_INVALID_STRUCTURED_OUTPUT'
  );

  const schemaFailService = createGeminiService(
    { geminiApiKey: 'k', geminiModel: 'm', aiRequestTimeoutMs: 500, aiMaxRetries: 1, aiRetryBaseDelayMs: 50 },
    { createClient: () => ({ models: { generateContent: async () => ({ text: '{"wrong":1}' }) } }) }
  );
  await assert.rejects(
    () => schemaFailService.generateStructuredJson({ prompt: 'x', schema: okSchema }),
    (err) => err instanceof AiServiceError && err.code === 'AI_INVALID_STRUCTURED_OUTPUT'
  );
});

test('11, 12, 13 & 14: Cancellation during active request and during retry backoff cleans up listeners and starts no new attempt', async () => {
  // Cancel during active request
  const ac1 = new AbortController();
  let calls1 = 0;
  const activeCancelService = createGeminiService(
    { geminiApiKey: 'k', geminiModel: 'm', aiRequestTimeoutMs: 1000, aiMaxRetries: 2, aiRetryBaseDelayMs: 50 },
    {
      createClient: () => ({
        models: {
          generateContent: ({ config }) => {
            calls1 += 1;
            return new Promise((_resolve, reject) => {
              config.abortSignal.addEventListener('abort', () => {
                const e = new Error('aborted');
                e.name = 'AbortError';
                reject(e);
              });
              setTimeout(() => ac1.abort(), 15);
            });
          },
        },
      }),
    }
  );
  await assert.rejects(
    () => activeCancelService.generateText({ prompt: 'Active', signal: ac1.signal }),
    (err) => err instanceof AiServiceError && err.code === 'AI_CANCELLED'
  );
  assert.equal(calls1, 1);

  // Cancel during retry backoff
  const ac2 = new AbortController();
  let calls2 = 0;
  const backoffCancelService = createGeminiService(
    { geminiApiKey: 'k', geminiModel: 'm', aiRequestTimeoutMs: 1000, aiMaxRetries: 2, aiRetryBaseDelayMs: 400 },
    {
      createClient: () => ({
        models: {
          generateContent: async () => {
            calls2 += 1;
            setTimeout(() => ac2.abort(), 20);
            const e = new Error('unavailable');
            e.status = 503;
            throw e;
          },
        },
      }),
    }
  );
  await assert.rejects(
    () => backoffCancelService.generateText({ prompt: 'Backoff', signal: ac2.signal }),
    (err) => err instanceof AiServiceError && err.code === 'AI_CANCELLED'
  );
  assert.equal(calls2, 1); // No attempt 2 started after cancellation
});

test('15: Concurrent independent requests do not share AbortControllers', async () => {
  const service = createGeminiService(
    { geminiApiKey: 'k', geminiModel: 'm', aiRequestTimeoutMs: 500, aiMaxRetries: 0, aiRetryBaseDelayMs: 50 },
    {
      createClient: () => ({
        models: {
          generateContent: ({ contents, config }) => {
            if (contents === 'hang') {
              return new Promise((_resolve, reject) => {
                config.abortSignal.addEventListener('abort', () => {
                  const e = new Error('aborted');
                  e.name = 'AbortError';
                  reject(e);
                });
              });
            }
            return Promise.resolve({ text: 'fast-ok' });
          },
        },
      }),
    }
  );

  const [hangRes, fastRes] = await Promise.allSettled([
    service.generateText({ prompt: 'hang', timeoutMs: 30 }),
    service.generateText({ prompt: 'fast', timeoutMs: 500 }),
  ]);

  assert.equal(hangRes.status, 'rejected');
  assert.equal(hangRes.reason.code, 'AI_TIMEOUT');
  assert.equal(fastRes.status, 'fulfilled');
  assert.equal(fastRes.value.text, 'fast-ok');
});

test('16: Orchestrator cancelTask aborts active AI request and preserves CANCELLED state; AI failure preserves existing validated plan', async () => {
  let capturedSignal = null;
  const orchestrator = createAgentOrchestratorService(
    { env: 'test' },
    {
      intentService: {
        understandIntent: async (_instruction, { signal }) => {
          capturedSignal = signal;
          await new Promise((resolve, reject) => {
            signal.addEventListener('abort', () =>
              reject(new AiServiceError(499, 'AI_CANCELLED', 'Cancelled'))
            );
          });
        },
      },
    }
  );

  const submitPromise = orchestrator.submitTask({
    taskId: 'task-cancel-ai',
    sessionId: 'sess-cancel-ai',
    instruction: 'Open GitHub',
  });

  await new Promise((r) => setTimeout(r, 25));
  await orchestrator.cancelTask({ taskId: 'task-cancel-ai', sessionId: 'sess-cancel-ai' });

  await assert.rejects(() => submitPromise, (err) => err.code === 'AI_CANCELLED');
  assert.equal(capturedSignal.aborted, true);
  const taskAfter = await orchestrator.getTask('task-cancel-ai', 'sess-cancel-ai');
  assert.equal(taskAfter.currentState, 'CANCELLED');

  // Replan AI failure preserves existing validated plan
  const plan = {
    planId: 'plan-keep-1',
    goal: 'Open GitHub',
    status: 'READY',
    createdAt: '2026-12-03T00:00:00.000Z',
    explanation: 'Click',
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
        preconditions: ['Loaded'],
        expectedOutcome: 'Clicked',
        verificationRequirement: 'Focused',
        riskLevel: 'LOW',
        requiresApproval: false,
        approvalReason: null,
        status: 'PENDING',
      },
    ],
  };
  const { hash } = computePlanIntegrityHash(plan);
  let planCall = 0;
  let corrId = null;

  const orch2 = createAgentOrchestratorService(
    { env: 'test' },
    {
      hasSessionClients: () => true,
      observePageContext: async () => ({ page: { url: 'https://github.com/' } }),
      emitTaskEvent: (_s, evt, p) => {
        if (evt === 'execution:action-requested') corrId = p.correlationId;
      },
      intentService: {
        understandIntent: async ({ instruction }) => ({
          data: {
            originalInstruction: instruction,
            goal: 'Open GitHub',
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
          planCall += 1;
          if (planCall === 1) {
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
          }
          throw new AiServiceError(504, 'AI_TIMEOUT', 'Gemini API request timed out.');
        },
      },
    }
  );

  await orch2.submitTask({ taskId: 't-keep', sessionId: 's-keep', instruction: 'Click' });
  const dispatchP = orch2.dispatchNextAction({ taskId: 't-keep', sessionId: 's-keep', allowRecovery: true });
  await new Promise((r) => setTimeout(r, 20));
  const afterReplanFail = await orch2.handleExecutionResult({
    contractVersion: '1.0.0',
    correlationId: corrId,
    taskId: 't-keep',
    sessionId: 's-keep',
    planId: plan.planId,
    planHash: hash,
    actionId: 'act-1',
    status: 'FAILED',
    verified: false,
    durationMs: 5,
    details: null,
    error: { code: 'TARGET_NOT_FOUND', message: 'Not found' },
    timestamp: new Date().toISOString(),
  });
  await dispatchP;
  assert.equal(afterReplanFail.data.currentState, 'FAILED');
  assert.equal(afterReplanFail.data.validatedActionPlan.planId, plan.planId);
  assert.equal(afterReplanFail.data.riskAssessment.integrity.hash, hash);
});
