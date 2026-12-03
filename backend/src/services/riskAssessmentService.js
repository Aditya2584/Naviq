/**
 * Deterministic Risk Assessment and Approval Policy for Naviq action plans.
 * Never relies exclusively on model-supplied risk labels; always applies the stricter classification.
 */

export const RISK_RANK = {
  LOW: 1,
  MEDIUM: 2,
  HIGH: 3,
  CRITICAL: 4,
};

const CRITICAL_PATTERN =
  /\b(pay|payment|checkout|purchase|buy\s*now|place\s*order|complete\s*order|confirm\s*booking|book\s*now|delete|remove\s*account|close\s*account|deactivate|wipe|irreversible)\b/i;

const HIGH_PATTERN =
  /\b(send\s*message|send\s*email|submit|publish|post\s*comment|transfer|upload|account\s*settings|personal\s*info|ssn|passport|credit\s*card|bank)\b/i;

const MEDIUM_PATTERN =
  /\b(filter|sort|preference|settings|cart|wishlist|save\s*draft|select|checkbox|radio|fill\s*form)\b/i;

const SEARCH_CONTEXT_PATTERN = /\b(search|query|find|lookup)\b/i;

function computeDeterministicRisk(action) {
  const actionType = action.actionType;
  const contextText = [
    action.description,
    action.expectedOutcome,
    action.target?.accessibleName,
    action.target?.text,
    action.target?.placeholder,
    action.target?.name,
    action.target?.contextDescription,
  ]
    .filter(Boolean)
    .join(' ');

  if (CRITICAL_PATTERN.test(contextText)) {
    return {
      level: 'CRITICAL',
      reversible: false,
      changesExternalState: true,
      rationale: 'Involves payment, purchase, booking confirmation, or irreversible deletion/account action.',
    };
  }

  if (HIGH_PATTERN.test(contextText)) {
    const isHarmlessSearchSubmit =
      SEARCH_CONTEXT_PATTERN.test(contextText) &&
      !/\b(send|email|message|upload|personal|account|pay|purchase)\b/i.test(contextText);

    if (!isHarmlessSearchSubmit) {
      return {
        level: 'HIGH',
        reversible: false,
        changesExternalState: true,
        rationale: 'Involves submitting sensitive data, sending communication, or modifying account state.',
      };
    }
  }

  if (actionType === 'NAVIGATE' || actionType === 'BACK' || actionType === 'FORWARD' || actionType === 'RELOAD' || actionType === 'SCROLL' || actionType === 'SCROLL_INTO_VIEW' || actionType === 'FOCUS') {
    return {
      level: 'LOW',
      reversible: true,
      changesExternalState: false,
      rationale: 'Read-only navigation, scrolling, or focus operation.',
    };
  }

  if (actionType === 'TYPE' || actionType === 'CLEAR') {
    if (SEARCH_CONTEXT_PATTERN.test(contextText)) {
      return {
        level: 'LOW',
        reversible: true,
        changesExternalState: false,
        rationale: 'Non-sensitive search field entry.',
      };
    }
    return {
      level: 'MEDIUM',
      reversible: true,
      changesExternalState: false,
      rationale: 'Modifies form field state on the current page.',
    };
  }

  if (actionType === 'CLICK') {
    if (SEARCH_CONTEXT_PATTERN.test(contextText)) {
      return {
        level: 'LOW',
        reversible: true,
        changesExternalState: false,
        rationale: 'Search-related click interaction.',
      };
    }
    if (MEDIUM_PATTERN.test(contextText)) {
      return {
        level: 'MEDIUM',
        reversible: true,
        changesExternalState: false,
        rationale: 'Modifies reversible UI/filter/cart state.',
      };
    }
    return {
      level: 'MEDIUM',
      reversible: true,
      changesExternalState: false,
      rationale: 'General click interaction with potential state change.',
    };
  }

  return {
    level: 'HIGH',
    reversible: false,
    changesExternalState: true,
    rationale: 'Unknown or ambiguous action context treated conservatively as HIGH risk.',
  };
}

/**
 * Assesses an action deterministically and reconciles with any model-provided risk label.
 * @param {object} action
 */
export function assessActionRisk(action) {
  const deterministic = computeDeterministicRisk(action);
  const modelLevel = RISK_RANK[action.riskLevel] ? action.riskLevel : 'LOW';
  const detRank = RISK_RANK[deterministic.level];
  const modelRank = RISK_RANK[modelLevel];

  const effectiveRiskLevel = detRank >= modelRank ? deterministic.level : modelLevel;
  const discrepancy = detRank > modelRank;

  return {
    modelRiskLevel: modelLevel,
    deterministicRiskLevel: deterministic.level,
    effectiveRiskLevel,
    discrepancy,
    discrepancyNote: discrepancy
      ? `Model labeled risk as ${modelLevel}, upgraded to deterministic ${deterministic.level}.`
      : null,
    reversible: deterministic.reversible,
    changesExternalState: deterministic.changesExternalState,
    rationale: deterministic.rationale,
  };
}

/**
 * Applies the deterministic approval policy based on effective risk.
 * Never marks an action as user-approved automatically.
 * @param {object} action
 * @param {object} riskAssessment
 */
export function applyApprovalPolicy(action, riskAssessment) {
  const level = riskAssessment.effectiveRiskLevel;
  const requiresApproval = level === 'HIGH' || level === 'CRITICAL';

  return {
    requiresApproval,
    userApproved: false,
    approvalBoundary: requiresApproval,
    approvalReason: requiresApproval
      ? action.approvalReason || riskAssessment.rationale
      : null,
  };
}
