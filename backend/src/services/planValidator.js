import crypto from 'node:crypto';
import { AiServiceError } from './geminiService.js';
import { actionPlanSchema } from '../utils/planSchemas.js';

const ELEMENT_TARGETING_ACTIONS = new Set([
  'CLICK',
  'TYPE',
  'CLEAR',
  'FOCUS',
  'SCROLL_INTO_VIEW',
]);

const EXECUTABLE_CODE_PATTERN =
  /(javascript:|<\s*script\b|\beval\s*\(|\bnew\s+Function\s*\()/i;

const BRITTLE_SELECTOR_PATTERN = /(^\s*\/\/|nth-child\(|nth-of-type\(|\s>\s)/i;

const CRITICAL_ACTION_PATTERN =
  /\b(pay|payment|checkout|purchase|buy\s*now|place\s*order|complete\s*order|confirm\s*booking|book\s*now|delete|remove\s*account|close\s*account|deactivate)\b/i;

const HIGH_RISK_ACTION_PATTERN =
  /\b(send\s*message|send\s*email|submit|publish|post\s*comment|transfer|confirm)\b/i;

const RESTRICTED_URL_PATTERN =
  /^(javascript|data|file|chrome|chrome-extension|devtools|edge|about|view-source):/i;

function assertNoExecutableCode(value, fieldName) {
  if (typeof value === 'string' && EXECUTABLE_CODE_PATTERN.test(value)) {
    throw new AiServiceError(
      502,
      'AI_UNSAFE_PLAN',
      `Planned action rejected: executable code detected in "${fieldName}".`
    );
  }
}

function validateSemanticTarget(target, actionType) {
  if (!target) {
    if (ELEMENT_TARGETING_ACTIONS.has(actionType)) {
      throw new AiServiceError(
        502,
        'AI_INVALID_PLAN',
        `Action "${actionType}" requires a semantic target description.`
      );
    }
    return;
  }

  const hasIdentifier = [
    target.accessibleName,
    target.text,
    target.placeholder,
    target.role,
    target.name,
    target.category,
  ].some((v) => typeof v === 'string' && v.trim().length > 0);

  if (!hasIdentifier) {
    throw new AiServiceError(
      502,
      'AI_INVALID_PLAN',
      `Action "${actionType}" target must include at least one semantic identifier.`
    );
  }

  for (const [key, val] of Object.entries(target)) {
    if (typeof val !== 'string') continue;
    assertNoExecutableCode(val, `target.${key}`);
    if (BRITTLE_SELECTOR_PATTERN.test(val)) {
      throw new AiServiceError(
        502,
        'AI_UNSAFE_PLAN',
        `Planned action rejected: CSS/XPath selector syntax not allowed in "target.${key}".`
      );
    }
  }
}

function validateNavigationUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || rawUrl.trim().length === 0) {
    throw new AiServiceError(
      502,
      'AI_INVALID_PLAN',
      'NAVIGATE action requires a destination URL.'
    );
  }

  const trimmed = rawUrl.trim();
  if (RESTRICTED_URL_PATTERN.test(trimmed)) {
    throw new AiServiceError(
      502,
      'AI_UNSAFE_PLAN',
      'NAVIGATE action rejected: restricted or non-HTTP(S) URL scheme.'
    );
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new AiServiceError(
      502,
      'AI_INVALID_PLAN',
      'NAVIGATE action contains a malformed URL.'
    );
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new AiServiceError(
      502,
      'AI_UNSAFE_PLAN',
      'NAVIGATE action only supports http:// and https:// URLs.'
    );
  }

  if (
    parsed.hostname === 'chromewebstore.google.com' ||
    (parsed.hostname === 'chrome.google.com' && parsed.pathname.startsWith('/webstore'))
  ) {
    throw new AiServiceError(
      502,
      'AI_UNSAFE_PLAN',
      'NAVIGATE action cannot target the Chrome Web Store.'
    );
  }
}

function evaluateSafetyClassification(action) {
  const textToScan = [
    action.description,
    action.expectedOutcome,
    action.target?.accessibleName,
    action.target?.text,
    action.target?.name,
  ]
    .filter(Boolean)
    .join(' ');

  if (CRITICAL_ACTION_PATTERN.test(textToScan)) {
    return {
      riskLevel: 'CRITICAL',
      requiresApproval: true,
      approvalReason:
        action.approvalReason ||
        'Critical or irreversible action (payment, purchase, booking confirmation, or deletion) requires explicit user approval.',
    };
  }

  if (HIGH_RISK_ACTION_PATTERN.test(textToScan)) {
    const isSearchSubmit =
      /\bsearch\b/i.test(textToScan) && !/\b(send|email|message|purchase|pay)\b/i.test(textToScan);
    if (!isSearchSubmit) {
      return {
        riskLevel: action.riskLevel === 'CRITICAL' ? 'CRITICAL' : 'HIGH',
        requiresApproval: true,
        approvalReason:
          action.approvalReason ||
          'Sensitive submission or communication action requires explicit user approval.',
      };
    }
  }

  if (action.requiresApproval || action.riskLevel === 'CRITICAL' || action.riskLevel === 'HIGH') {
    return {
      riskLevel: action.riskLevel,
      requiresApproval: Boolean(action.requiresApproval || action.riskLevel === 'CRITICAL'),
      approvalReason:
        action.approvalReason ||
        (action.requiresApproval ? 'Explicit user approval required before execution.' : null),
    };
  }

  return {
    riskLevel: action.riskLevel,
    requiresApproval: false,
    approvalReason: null,
  };
}

function sameTarget(a, b) {
  if (!a || !b) return a === b;
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Validates and normalizes a model-generated browser action plan.
 * @param {object} modelPlan
 * @param {object} intent
 * @returns {object}
 */
export function validateAndNormalizePlan(modelPlan, intent) {
  const actions = modelPlan.actions || [];
  const seenIds = new Set();
  const normalizedActions = [];
  let stoppedAtApprovalBoundary = false;

  for (let i = 0; i < actions.length; i += 1) {
    const action = actions[i];
    const expectedStep = i + 1;

    if (action.stepNumber !== expectedStep) {
      throw new AiServiceError(
        502,
        'AI_INVALID_PLAN',
        `Invalid action ordering: expected step ${expectedStep}, got ${action.stepNumber}.`
      );
    }

    if (seenIds.has(action.actionId)) {
      throw new AiServiceError(
        502,
        'AI_INVALID_PLAN',
        `Duplicate actionId "${action.actionId}" in plan.`
      );
    }
    seenIds.add(action.actionId);

    assertNoExecutableCode(action.description, 'description');
    assertNoExecutableCode(action.expectedOutcome, 'expectedOutcome');
    assertNoExecutableCode(action.input?.text, 'input.text');
    assertNoExecutableCode(action.input?.url, 'input.url');

    validateSemanticTarget(action.target, action.actionType);

    if (action.actionType === 'TYPE') {
      if (action.target?.inputType?.toLowerCase() === 'password') {
        throw new AiServiceError(
          502,
          'AI_UNSAFE_PLAN',
          'Planning automated typing into password fields is blocked.'
        );
      }
      if (typeof action.input?.text !== 'string' || action.input.text.length === 0) {
        throw new AiServiceError(
          502,
          'AI_INVALID_PLAN',
          'TYPE action requires non-empty "input.text".'
        );
      }
    }

    if (action.actionType === 'NAVIGATE') {
      validateNavigationUrl(action.input?.url);
    }

    if (action.actionType === 'SCROLL' && !action.input?.direction) {
      throw new AiServiceError(
        502,
        'AI_INVALID_PLAN',
        'SCROLL action requires "input.direction".'
      );
    }

    // Check consecutive duplicate or contradictory actions
    if (i > 0) {
      const prev = normalizedActions[i - 1];
      if (
        prev.actionType === action.actionType &&
        sameTarget(prev.target, action.target) &&
        JSON.stringify(prev.input) === JSON.stringify(action.input)
      ) {
        throw new AiServiceError(
          502,
          'AI_INVALID_PLAN',
          `Duplicate consecutive action detected at step ${expectedStep}.`
        );
      }

      if (
        prev.actionType === 'TYPE' &&
        action.actionType === 'CLEAR' &&
        sameTarget(prev.target, action.target)
      ) {
        throw new AiServiceError(
          502,
          'AI_INVALID_PLAN',
          `Contradictory TYPE followed immediately by CLEAR at step ${expectedStep}.`
        );
      }
    }

    const safety = evaluateSafetyClassification(action);
    const normalizedAction = {
      ...action,
      riskLevel: safety.riskLevel,
      requiresApproval: safety.requiresApproval,
      approvalReason: safety.approvalReason,
      status: safety.requiresApproval ? 'APPROVAL_REQUIRED' : 'READY',
    };

    normalizedActions.push(normalizedAction);

    // Stop the plan at the first critical/approval boundary
    if (safety.requiresApproval) {
      stoppedAtApprovalBoundary = true;
      break;
    }
  }

  const planStatus = stoppedAtApprovalBoundary
    ? 'AWAITING_APPROVAL'
    : modelPlan.planStatusHint === 'NEEDS_CONTEXT'
      ? 'NEEDS_CONTEXT'
      : 'READY';

  const plan = {
    planId: `plan-${crypto.randomUUID()}`,
    goal: intent.goal,
    status: planStatus,
    createdAt: new Date().toISOString(),
    explanation: modelPlan.explanation,
    expectedFinalOutcome: modelPlan.expectedFinalOutcome || intent.goal,
    limitations: Array.isArray(modelPlan.limitations) ? modelPlan.limitations : [],
    totalActions: normalizedActions.length,
    stoppedAtApprovalBoundary,
    actions: normalizedActions,
  };

  return actionPlanSchema.parse(plan);
}
