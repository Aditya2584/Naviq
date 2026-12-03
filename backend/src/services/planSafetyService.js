import {
  PLAN_ACTION_TYPES,
  actionPlanSchema,
} from '../utils/planSchemas.js';
import { computePlanIntegrityHash } from '../utils/planIntegrity.js';
import {
  applyApprovalPolicy,
  assessActionRisk,
} from './riskAssessmentService.js';

export const PLAN_SAFETY_STATUSES = {
  APPROVED_FOR_REVIEW: 'APPROVED_FOR_REVIEW',
  APPROVAL_REQUIRED: 'APPROVAL_REQUIRED',
  NEEDS_CLARIFICATION: 'NEEDS_CLARIFICATION',
  BLOCKED: 'BLOCKED',
  INVALID: 'INVALID',
};

const SUPPORTED_ACTION_SET = new Set(PLAN_ACTION_TYPES);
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
const RESTRICTED_URL_PATTERN =
  /^(javascript|data|file|chrome|chrome-extension|devtools|edge|about|view-source):/i;

function checkSafetyStrings(action, errors) {
  const fields = [
    ['description', action.description],
    ['expectedOutcome', action.expectedOutcome],
    ['input.text', action.input?.text],
    ['input.url', action.input?.url],
  ];

  for (const [name, val] of fields) {
    if (typeof val === 'string' && EXECUTABLE_CODE_PATTERN.test(val)) {
      errors.push({
        code: 'UNSAFE_EXECUTABLE_CODE',
        actionId: action.actionId || null,
        message: `Executable code pattern detected in "${name}".`,
        severity: 'BLOCKED',
      });
    }
  }

  if (action.target && typeof action.target === 'object') {
    for (const [key, val] of Object.entries(action.target)) {
      if (typeof val !== 'string') continue;
      if (EXECUTABLE_CODE_PATTERN.test(val)) {
        errors.push({
          code: 'UNSAFE_EXECUTABLE_CODE',
          actionId: action.actionId || null,
          message: `Executable code pattern detected in "target.${key}".`,
          severity: 'BLOCKED',
        });
      }
      if (BRITTLE_SELECTOR_PATTERN.test(val)) {
        errors.push({
          code: 'UNSUPPORTED_LOCATOR',
          actionId: action.actionId || null,
          message: `CSS/XPath selector syntax is not allowed in "target.${key}".`,
          severity: 'BLOCKED',
        });
      }
    }
  }
}

function checkNavigationUrl(action, errors) {
  const rawUrl = action.input?.url;
  if (typeof rawUrl !== 'string' || rawUrl.trim().length === 0) {
    errors.push({
      code: 'MISSING_INPUT',
      actionId: action.actionId || null,
      message: 'NAVIGATE action requires "input.url".',
      severity: 'INVALID',
    });
    return;
  }

  const trimmed = rawUrl.trim();
  if (RESTRICTED_URL_PATTERN.test(trimmed)) {
    errors.push({
      code: 'RESTRICTED_URL',
      actionId: action.actionId || null,
      message: 'NAVIGATE action targets a restricted or non-HTTP(S) URL scheme.',
      severity: 'BLOCKED',
    });
    return;
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    errors.push({
      code: 'INVALID_URL',
      actionId: action.actionId || null,
      message: 'NAVIGATE action contains a malformed URL.',
      severity: 'INVALID',
    });
    return;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    errors.push({
      code: 'RESTRICTED_URL',
      actionId: action.actionId || null,
      message: 'NAVIGATE action only supports http:// and https:// URLs.',
      severity: 'BLOCKED',
    });
    return;
  }

  if (
    parsed.hostname === 'chromewebstore.google.com' ||
    (parsed.hostname === 'chrome.google.com' && parsed.pathname.startsWith('/webstore'))
  ) {
    errors.push({
      code: 'RESTRICTED_URL',
      actionId: action.actionId || null,
      message: 'NAVIGATE action cannot target the Chrome Web Store.',
      severity: 'BLOCKED',
    });
  }
}

/**
 * Independently validates an action plan for structure, Phase 2 compatibility,
 * ordering, deterministic risk, approval policy, and SHA-256 integrity.
 *
 * @param {unknown} rawPlan
 * @param {{ pageContext?: object | null }} [options={}]
 * @returns {object}
 */
export function validatePlanSafety(rawPlan, options = {}) {
  const validatedAt = new Date().toISOString();
  const errors = [];
  const warnings = [];
  const unsupportedActions = [];
  const actionAssessments = [];
  const actionsRequiringApproval = [];
  const pageContext = options.pageContext || null;

  if (typeof rawPlan !== 'object' || rawPlan === null || Array.isArray(rawPlan)) {
    return {
      status: PLAN_SAFETY_STATUSES.INVALID,
      valid: false,
      errors: [{ code: 'INVALID_SCHEMA', actionId: null, message: 'Plan must be an object.', severity: 'INVALID' }],
      warnings: [],
      unsupportedActions: [],
      actionAssessments: [],
      approvalRequirements: {
        required: false,
        boundaryActionId: null,
        boundaryStepNumber: null,
        actionsRequiringApproval: [],
      },
      integrity: null,
      validatedAt,
    };
  }

  // Pre-check unsupported action types before strict schema rejection so we can report them explicitly
  if (Array.isArray(rawPlan.actions)) {
    for (const act of rawPlan.actions) {
      if (act && typeof act.actionType === 'string' && !SUPPORTED_ACTION_SET.has(act.actionType)) {
        unsupportedActions.push({
          actionId: act.actionId || null,
          actionType: act.actionType,
          reason: `Action type "${act.actionType}" is not supported by the Phase 2 executor.`,
        });
      }
    }
  }

  const parsed = actionPlanSchema.safeParse(rawPlan);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      errors.push({
        code: 'INVALID_SCHEMA',
        actionId: null,
        message: `${issue.path.join('.') || 'plan'}: ${issue.message}`,
        severity: 'INVALID',
      });
    }

    // Still inspect individual actions for unsafe code/URLs even if schema failed
    if (Array.isArray(rawPlan.actions)) {
      for (const act of rawPlan.actions) {
        if (act && typeof act === 'object') {
          checkSafetyStrings(act, errors);
          if (act.actionType === 'NAVIGATE') {
            checkNavigationUrl(act, errors);
          }
        }
      }
    }

    const hasBlocked = errors.some((e) => e.severity === 'BLOCKED');
    return {
      status: hasBlocked ? PLAN_SAFETY_STATUSES.BLOCKED : PLAN_SAFETY_STATUSES.INVALID,
      valid: false,
      errors,
      warnings,
      unsupportedActions,
      actionAssessments,
      approvalRequirements: {
        required: false,
        boundaryActionId: null,
        boundaryStepNumber: null,
        actionsRequiringApproval: [],
      },
      integrity: null,
      validatedAt,
    };
  }

  const plan = parsed.data;
  const seenIds = new Set();
  let sawNavigate = false;
  let navigatedHostname = null;
  let boundaryAction = null;

  for (let i = 0; i < plan.actions.length; i += 1) {
    const action = plan.actions[i];
    const expectedStep = i + 1;

    if (action.stepNumber !== expectedStep) {
      errors.push({
        code: 'INVALID_ORDERING',
        actionId: action.actionId,
        message: `Expected stepNumber ${expectedStep}, got ${action.stepNumber}.`,
        severity: 'INVALID',
      });
    }

    if (seenIds.has(action.actionId)) {
      errors.push({
        code: 'DUPLICATE_ACTION_ID',
        actionId: action.actionId,
        message: `Duplicate actionId "${action.actionId}".`,
        severity: 'INVALID',
      });
    }
    seenIds.add(action.actionId);

    checkSafetyStrings(action, errors);

    if (ELEMENT_TARGETING_ACTIONS.has(action.actionType)) {
      if (!action.target) {
        errors.push({
          code: 'MISSING_TARGET',
          actionId: action.actionId,
          message: `Action "${action.actionType}" requires a semantic target.`,
          severity: 'INVALID',
        });
      } else {
        const hasIdentifier = [
          action.target.accessibleName,
          action.target.text,
          action.target.placeholder,
          action.target.role,
          action.target.name,
          action.target.category,
        ].some((v) => typeof v === 'string' && v.trim().length > 0);
        if (!hasIdentifier) {
          errors.push({
            code: 'MISSING_TARGET',
            actionId: action.actionId,
            message: `Action "${action.actionType}" target lacks a semantic identifier.`,
            severity: 'INVALID',
          });
        }
      }

      if (!sawNavigate && !pageContext) {
        warnings.push({
          code: 'MISSING_PAGE_CONTEXT',
          actionId: action.actionId,
          message:
            'Element-targeting action planned without pageContext or prior NAVIGATE; depends on active tab.',
        });
      }

      if (
        sawNavigate &&
        pageContext?.page?.hostname &&
        navigatedHostname &&
        navigatedHostname !== pageContext.page.hostname
      ) {
        warnings.push({
          code: 'CONTEXT_CHANGED_BY_NAVIGATION',
          actionId: action.actionId,
          message: `Action targets "${navigatedHostname}" after navigation away from "${pageContext.page.hostname}".`,
        });
      }
    }

    if (action.actionType === 'TYPE') {
      if (action.target?.inputType?.toLowerCase() === 'password') {
        errors.push({
          code: 'PASSWORD_INPUT_BLOCKED',
          actionId: action.actionId,
          message: 'Automated typing into password fields is blocked.',
          severity: 'BLOCKED',
        });
      }
      if (typeof action.input?.text !== 'string' || action.input.text.length === 0) {
        errors.push({
          code: 'MISSING_INPUT',
          actionId: action.actionId,
          message: 'TYPE action requires non-empty "input.text".',
          severity: 'INVALID',
        });
      }
    }

    if (action.actionType === 'NAVIGATE') {
      checkNavigationUrl(action, errors);
      sawNavigate = true;
      try {
        navigatedHostname = new URL(action.input.url).hostname;
      } catch {
        navigatedHostname = null;
      }
    }

    if (action.actionType === 'SCROLL' && !action.input?.direction) {
      errors.push({
        code: 'MISSING_INPUT',
        actionId: action.actionId,
        message: 'SCROLL action requires "input.direction".',
        severity: 'INVALID',
      });
    }

    if (i > 0) {
      const prev = plan.actions[i - 1];
      if (
        prev.actionType === action.actionType &&
        JSON.stringify(prev.target) === JSON.stringify(action.target) &&
        JSON.stringify(prev.input) === JSON.stringify(action.input)
      ) {
        errors.push({
          code: 'DUPLICATE_ACTION',
          actionId: action.actionId,
          message: `Consecutive duplicate action at step ${action.stepNumber}.`,
          severity: 'INVALID',
        });
      }

      if (
        prev.actionType === 'TYPE' &&
        action.actionType === 'CLEAR' &&
        JSON.stringify(prev.target) === JSON.stringify(action.target)
      ) {
        errors.push({
          code: 'CONTRADICTORY_ACTION',
          actionId: action.actionId,
          message: `Contradictory TYPE followed immediately by CLEAR at step ${action.stepNumber}.`,
          severity: 'INVALID',
        });
      }
    }

    // Deterministic risk & approval assessment
    const risk = assessActionRisk(action);
    const approval = applyApprovalPolicy(action, risk);

    if (risk.discrepancy) {
      warnings.push({
        code: 'RISK_UPGRADED',
        actionId: action.actionId,
        message: risk.discrepancyNote,
      });
    }

    if (approval.requiresApproval) {
      actionsRequiringApproval.push(action.actionId);
      if (!boundaryAction) {
        boundaryAction = action;
      }
    }

    actionAssessments.push({
      actionId: action.actionId,
      stepNumber: action.stepNumber,
      actionType: action.actionType,
      modelRiskLevel: risk.modelRiskLevel,
      deterministicRiskLevel: risk.deterministicRiskLevel,
      effectiveRiskLevel: risk.effectiveRiskLevel,
      riskDiscrepancy: risk.discrepancy,
      reversible: risk.reversible,
      changesExternalState: risk.changesExternalState,
      requiresApproval: approval.requiresApproval,
      userApproved: false,
      approvalReason: approval.approvalReason,
    });
  }

  const hasBlocked = errors.some((e) => e.severity === 'BLOCKED');
  const hasInvalid = errors.some((e) => e.severity === 'INVALID') || unsupportedActions.length > 0;

  let status = PLAN_SAFETY_STATUSES.APPROVED_FOR_REVIEW;
  if (hasBlocked) {
    status = PLAN_SAFETY_STATUSES.BLOCKED;
  } else if (hasInvalid) {
    status = PLAN_SAFETY_STATUSES.INVALID;
  } else if (plan.status === 'NEEDS_CONTEXT') {
    status = PLAN_SAFETY_STATUSES.NEEDS_CLARIFICATION;
  } else if (actionsRequiringApproval.length > 0) {
    status = PLAN_SAFETY_STATUSES.APPROVAL_REQUIRED;
  }

  const valid = !hasBlocked && !hasInvalid;

  // Build normalized plan snapshot with deterministic risk/approval applied for integrity hashing
  const normalizedPlanForHash = valid
    ? {
        ...plan,
        actions: plan.actions.map((act, idx) => ({
          ...act,
          riskLevel: actionAssessments[idx].effectiveRiskLevel,
          requiresApproval: actionAssessments[idx].requiresApproval,
        })),
      }
    : null;

  return {
    status,
    valid,
    errors,
    warnings,
    unsupportedActions,
    actionAssessments,
    approvalRequirements: {
      required: actionsRequiringApproval.length > 0,
      boundaryActionId: boundaryAction?.actionId || null,
      boundaryStepNumber: boundaryAction?.stepNumber || null,
      actionsRequiringApproval,
    },
    integrity: normalizedPlanForHash
      ? computePlanIntegrityHash(normalizedPlanForHash)
      : null,
    validatedAt,
  };
}
