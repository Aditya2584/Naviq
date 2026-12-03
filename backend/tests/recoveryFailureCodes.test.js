import test from 'node:test';
import assert from 'node:assert/strict';

import {
  FAILURE_CATEGORIES,
  classifyExecutionFailure,
} from '../src/services/failureClassifier.js';
import {
  RECOVERY_STRATEGIES,
  decideRecoveryStrategy,
} from '../src/services/recoveryPolicyService.js';

test('Phase 5.4 classifies RESTRICTED_BROWSER_PAGE and HOST_PERMISSION_MISSING as non-retryable UNSUPPORTED_ACTION', () => {
  for (const code of ['RESTRICTED_BROWSER_PAGE', 'HOST_PERMISSION_MISSING']) {
    const classification = classifyExecutionFailure({
      action: { actionId: 'act-1', actionType: 'CLICK' },
      status: 'FAILED',
      error: { code, message: `Error: ${code}` },
      verified: false,
    });
    assert.equal(classification.category, FAILURE_CATEGORIES.UNSUPPORTED_ACTION);
    assert.equal(classification.retryable, false);

    const decision = decideRecoveryStrategy({ classification, action: { actionId: 'act-1' } });
    assert.equal(decision.strategy, RECOVERY_STRATEGIES.TERMINATE_FAILED);
  }
});

test('Phase 5.4 classifies TAB_UNAVAILABLE as terminal TAB_CLOSED', () => {
  const classification = classifyExecutionFailure({
    action: { actionId: 'act-2', actionType: 'CLICK' },
    status: 'FAILED',
    error: { code: 'TAB_UNAVAILABLE', message: 'Active tab URL is unavailable.' },
    verified: false,
  });
  assert.equal(classification.category, FAILURE_CATEGORIES.TAB_CLOSED);
  assert.equal(classification.retryable, false);
});

test('Phase 5.4 classifies CONTENT_SCRIPT_NOT_INJECTED and NAVIGATION_NOT_COMPLETE as retryable with fresh observation', () => {
  for (const code of [
    'CONTENT_SCRIPT_NOT_INJECTED',
    'CONTENT_SCRIPT_COMMUNICATION_FAILED',
    'NAVIGATION_NOT_COMPLETE',
  ]) {
    const classification = classifyExecutionFailure({
      action: { actionId: 'act-3', actionType: 'TYPE' },
      status: 'FAILED',
      error: { code, message: `Recoverable error: ${code}` },
      verified: false,
    });
    assert.equal(classification.category, FAILURE_CATEGORIES.CONTENT_SCRIPT_UNAVAILABLE);
    assert.equal(classification.retryable, true);
    assert.equal(classification.uncertainOutcome, false);

    const decision = decideRecoveryStrategy({
      classification,
      action: { actionId: 'act-3', actionType: 'TYPE' },
      recoveryStats: { retriesByAction: {}, replanCount: 0 },
    });
    assert.equal(decision.strategy, RECOVERY_STRATEGIES.RETRY_ACTION);
    assert.equal(decision.refreshObservation, true);
  }
});
