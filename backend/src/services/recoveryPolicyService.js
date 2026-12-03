import { FAILURE_CATEGORIES } from './failureClassifier.js';

/**
 * Bounded Deterministic Recovery Policy for Naviq (Phase 5.4).
 * Enforces strict retry (max 1 per action) and replan (max 1 per task) limits,
 * never retries irreversible/uncertain actions, and never bypasses safety gates.
 */

export const MAX_RETRIES_PER_ACTION = 1;
export const MAX_REPLANS_PER_TASK = 1;

export const RECOVERY_STRATEGIES = {
  RETRY_ACTION: 'RETRY_ACTION',
  REPLAN_TASK: 'REPLAN_TASK',
  REQUEST_CLARIFICATION: 'REQUEST_CLARIFICATION',
  REQUIRE_APPROVAL: 'REQUIRE_APPROVAL',
  TERMINATE_FAILED: 'TERMINATE_FAILED',
};

/**
 * Determines the next bounded recovery decision for a classified failure.
 *
 * @param {{ classification: object, action?: object | null, recoveryStats?: object }} params
 * @returns {{ strategy: string, refreshObservation: boolean, reason: string, userMessage: string }}
 */
export function decideRecoveryStrategy({
  classification,
  action = null,
  recoveryStats = {},
}) {
  const retriesByAction = recoveryStats.retriesByAction || {};
  const actionRetries = action?.actionId ? retriesByAction[action.actionId] || 0 : 0;
  const replanCount = recoveryStats.replanCount || 0;
  const category = classification.category;

  // 1. Irreversible / sensitive actions are NEVER automatically retried or replanned
  if (classification.isSensitiveOrIrreversible) {
    if (classification.uncertainOutcome) {
      return {
        strategy: RECOVERY_STRATEGIES.REQUIRE_APPROVAL,
        refreshObservation: true,
        reason: `Sensitive/irreversible action "${classification.actionId}" ended with an uncertain outcome.`,
        userMessage: 'Recovery is unsafe; user intervention required.',
      };
    }
    return {
      strategy: RECOVERY_STRATEGIES.TERMINATE_FAILED,
      refreshObservation: false,
      reason: `Sensitive/irreversible action "${classification.actionId}" cannot be retried automatically.`,
      userMessage: 'Sensitive action failed; automatic retry is disabled.',
    };
  }

  // 2. Hard terminal failures
  if (
    category === FAILURE_CATEGORIES.TAB_CLOSED ||
    category === FAILURE_CATEGORIES.UNSUPPORTED_ACTION ||
    category === FAILURE_CATEGORIES.BACKEND_ERROR ||
    category === FAILURE_CATEGORIES.NETWORK_ERROR ||
    category === FAILURE_CATEGORIES.UNKNOWN_ERROR
  ) {
    return {
      strategy: RECOVERY_STRATEGIES.TERMINATE_FAILED,
      refreshObservation: false,
      reason: `Failure category "${category}" is non-recoverable.`,
      userMessage: classification.message,
    };
  }

  // 3. Ambiguous target -> ask user for clarification instead of guessing
  if (category === FAILURE_CATEGORIES.ELEMENT_AMBIGUOUS) {
    return {
      strategy: RECOVERY_STRATEGIES.REQUEST_CLARIFICATION,
      refreshObservation: true,
      reason: 'Multiple matching elements found; clarification required to select target.',
      userMessage: 'Multiple matching elements found; please clarify which element to target.',
    };
  }

  // 4. Uncertain outcome on mutating/non-navigation action -> never blind-retry
  if (classification.uncertainOutcome) {
    return {
      strategy: RECOVERY_STRATEGIES.TERMINATE_FAILED,
      refreshObservation: false,
      reason: `Outcome of "${classification.actionId}" is uncertain (${category}); refusing automatic retry.`,
      userMessage: 'Action outcome is uncertain; stopping safely without retrying.',
    };
  }

  // 5. Temporary / resolvable failures -> max 1 retry after fresh page observation
  if (
    category === FAILURE_CATEGORIES.ELEMENT_STALE ||
    category === FAILURE_CATEGORIES.NAVIGATION_TIMEOUT ||
    category === FAILURE_CATEGORIES.CONTENT_SCRIPT_UNAVAILABLE ||
    category === FAILURE_CATEGORIES.ELEMENT_NOT_INTERACTABLE
  ) {
    if (actionRetries < MAX_RETRIES_PER_ACTION) {
      return {
        strategy: RECOVERY_STRATEGIES.RETRY_ACTION,
        refreshObservation: true,
        reason: `Attempting bounded single retry for ${category}.`,
        userMessage: 'Action failed; inspecting the page again before retrying.',
      };
    }

    if (category !== FAILURE_CATEGORIES.NAVIGATION_TIMEOUT && replanCount < MAX_REPLANS_PER_TASK) {
      return {
        strategy: RECOVERY_STRATEGIES.REPLAN_TASK,
        refreshObservation: true,
        reason: `Retry limit reached for ${category}; attempting bounded replan.`,
        userMessage: 'Retry did not succeed; refreshing context and replanning.',
      };
    }

    return {
      strategy: RECOVERY_STRATEGIES.TERMINATE_FAILED,
      refreshObservation: false,
      reason: `Bounded retry limit (${MAX_RETRIES_PER_ACTION}) exhausted for ${category}.`,
      userMessage: 'Retry limit reached; task stopped safely.',
    };
  }

  // 6. Missing element or page load failure -> 1 bounded replan with fresh observation
  if (
    category === FAILURE_CATEGORIES.ELEMENT_NOT_FOUND ||
    category === FAILURE_CATEGORIES.PAGE_LOAD_FAILED ||
    category === FAILURE_CATEGORIES.ACTION_EXECUTION_FAILED
  ) {
    if (replanCount < MAX_REPLANS_PER_TASK) {
      return {
        strategy: RECOVERY_STRATEGIES.REPLAN_TASK,
        refreshObservation: true,
        reason: `Attempting bounded single replan after ${category}.`,
        userMessage: 'Target or page state changed; inspecting page and replanning.',
      };
    }

    return {
      strategy: RECOVERY_STRATEGIES.TERMINATE_FAILED,
      refreshObservation: false,
      reason: `Bounded replan limit (${MAX_REPLANS_PER_TASK}) exhausted for ${category}.`,
      userMessage: 'Replan limit reached; task stopped safely.',
    };
  }

  return {
    strategy: RECOVERY_STRATEGIES.TERMINATE_FAILED,
    refreshObservation: false,
    reason: `No safe recovery strategy for ${category}.`,
    userMessage: classification.message,
  };
}
