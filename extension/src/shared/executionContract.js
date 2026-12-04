/**
 * Versioned Browser Execution Message Contract (Phase 5.2).
 * Shared between the extension background service worker and tests.
 */

export const EXECUTION_CONTRACT_VERSION = '1.0.0';

export const EXECUTION_RESULT_STATUSES = {
  SUCCESS: 'SUCCESS',
  FAILED: 'FAILED',
  BLOCKED: 'BLOCKED',
  REJECTED: 'REJECTED',
  TIMEOUT: 'TIMEOUT',
  UNKNOWN: 'UNKNOWN',
};

export const BACKEND_TO_PHASE2_ACTION_TYPE = Object.freeze({
  NAVIGATE: 'navigate',
  CLICK: 'click',
  TYPE: 'type',
  CLEAR: 'clear',
  FOCUS: 'focus',
  SCROLL: 'scroll',
  SCROLL_INTO_VIEW: 'scrollIntoView',
  BACK: 'back',
  FORWARD: 'forward',
  RELOAD: 'reload',
});

const ELEMENT_TARGETING_TYPES = new Set([
  'CLICK',
  'TYPE',
  'CLEAR',
  'FOCUS',
  'SCROLL_INTO_VIEW',
]);

const RISK_LEVELS = new Set(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']);
const SCROLL_DIRECTIONS = new Set(['up', 'down', 'top', 'bottom']);
const FORBIDDEN_KEYS = new Set(['code', 'script', 'eval', 'fn', 'handler', 'function']);
const EXECUTABLE_CODE_PATTERN =
  /(javascript:|<\s*script\b|\beval\s*\(|\bnew\s+Function\s*\()/i;
const RESTRICTED_URL_PATTERN =
  /^(javascript|data|file|chrome|chrome-extension|devtools|edge|about|view-source):/i;

function isNonEmptyString(val, max = 2000) {
  return typeof val === 'string' && val.trim().length > 0 && val.trim().length <= max;
}

function containsForbiddenContent(obj) {
  if (!obj || typeof obj !== 'object') return null;
  for (const [key, val] of Object.entries(obj)) {
    if (FORBIDDEN_KEYS.has(key.toLowerCase())) {
      return `Forbidden key "${key}" is not allowed.`;
    }
    if (typeof val === 'string' && EXECUTABLE_CODE_PATTERN.test(val)) {
      return `Executable script content detected in "${key}".`;
    }
    if (val && typeof val === 'object' && !Array.isArray(val)) {
      const nested = containsForbiddenContent(val);
      if (nested) return nested;
    }
  }
  return null;
}

/**
 * Strictly validates an incoming `execution:action-requested` payload.
 * @param {unknown} payload
 * @param {{ nowMs?: number }} [options={}]
 * @returns {{ valid: boolean, reasonCode?: string, message?: string, request?: object }}
 */
export function validateExecutionRequestContract(payload, options = {}) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return {
      valid: false,
      reasonCode: 'INVALID_CONTRACT',
      message: 'Execution request must be a plain object.',
    };
  }

  if (payload.contractVersion !== EXECUTION_CONTRACT_VERSION) {
    return {
      valid: false,
      reasonCode: 'UNSUPPORTED_CONTRACT_VERSION',
      message: `Unsupported execution contract version "${String(payload.contractVersion)}".`,
    };
  }

  if (
    !isNonEmptyString(payload.correlationId, 80) ||
    !isNonEmptyString(payload.taskId, 80) ||
    !isNonEmptyString(payload.sessionId, 64) ||
    !isNonEmptyString(payload.planId, 80) ||
    !isNonEmptyString(payload.actionId, 64)
  ) {
    return {
      valid: false,
      reasonCode: 'INVALID_CONTRACT',
      message: 'Missing required correlation, task, session, plan, or action identifier.',
    };
  }

  if (typeof payload.planHash !== 'string' || !/^[a-f0-9]{64}$/i.test(payload.planHash)) {
    return {
      valid: false,
      reasonCode: 'INVALID_PLAN_HASH',
      message: 'Execution request must include a valid SHA-256 planHash.',
    };
  }

  if (
    typeof payload.actionType !== 'string' ||
    !Object.prototype.hasOwnProperty.call(
      BACKEND_TO_PHASE2_ACTION_TYPE,
      payload.actionType
    )
  ) {
    return {
      valid: false,
      reasonCode: 'UNSUPPORTED_ACTION_TYPE',
      message: `Unsupported action type "${String(payload.actionType)}".`,
    };
  }

  if (
    !Number.isInteger(payload.stepNumber) ||
    payload.stepNumber < 1 ||
    payload.stepNumber > 50
  ) {
    return {
      valid: false,
      reasonCode: 'INVALID_CONTRACT',
      message: 'stepNumber must be an integer between 1 and 50.',
    };
  }

  if (!RISK_LEVELS.has(payload.riskLevel) || typeof payload.requiresApproval !== 'boolean') {
    return {
      valid: false,
      reasonCode: 'INVALID_CONTRACT',
      message: 'Execution request must include valid riskLevel and requiresApproval fields.',
    };
  }

  if (
    !isNonEmptyString(payload.expectedOutcome, 240) ||
    !isNonEmptyString(payload.verificationCriteria, 240)
  ) {
    return {
      valid: false,
      reasonCode: 'INVALID_CONTRACT',
      message: 'Execution request must include expectedOutcome and verificationCriteria.',
    };
  }

  const nowMs = options.nowMs ?? Date.now();
  const expiresMs = Date.parse(payload.expiresAt);
  if (!Number.isFinite(expiresMs) || expiresMs <= nowMs) {
    return {
      valid: false,
      reasonCode: 'EXPIRED_ACTION_REQUEST',
      message: 'Execution request has expired or has an invalid expiresAt timestamp.',
    };
  }

  const paramForbidden = containsForbiddenContent(payload.parameters);
  if (paramForbidden) {
    return { valid: false, reasonCode: 'ACTION_BLOCKED', message: paramForbidden };
  }
  const targetForbidden = containsForbiddenContent(payload.target);
  if (targetForbidden) {
    return { valid: false, reasonCode: 'ACTION_BLOCKED', message: targetForbidden };
  }

  if (ELEMENT_TARGETING_TYPES.has(payload.actionType)) {
    const t = payload.target;
    if (!t || typeof t !== 'object' || Array.isArray(t)) {
      return {
        valid: false,
        reasonCode: 'INVALID_TARGET',
        message: `Action "${payload.actionType}" requires a target description object.`,
      };
    }
    const hasIdentifier = [
      t.accessibleName,
      t.text,
      t.placeholder,
      t.role,
      t.name,
      t.category,
    ].some((v) => typeof v === 'string' && v.trim().length > 0);
    if (!hasIdentifier) {
      return {
        valid: false,
        reasonCode: 'INVALID_TARGET',
        message: `Action "${payload.actionType}" target must include a semantic identifier.`,
      };
    }
  }

  if (payload.actionType === 'NAVIGATE') {
    const rawUrl = payload.parameters?.url;
    if (!isNonEmptyString(rawUrl, 2000) || RESTRICTED_URL_PATTERN.test(rawUrl.trim())) {
      return {
        valid: false,
        reasonCode: 'INVALID_URL',
        message: 'NAVIGATE requires a valid http:// or https:// URL.',
      };
    }
    try {
      const parsed = new URL(rawUrl.trim());
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        return {
          valid: false,
          reasonCode: 'INVALID_URL',
          message: 'NAVIGATE only supports http:// and https:// URLs.',
        };
      }
      if (
        parsed.hostname === 'chromewebstore.google.com' ||
        (parsed.hostname === 'chrome.google.com' && parsed.pathname.startsWith('/webstore'))
      ) {
        return {
          valid: false,
          reasonCode: 'ACTION_BLOCKED',
          message: 'NAVIGATE cannot target the Chrome Web Store.',
        };
      }
    } catch {
      return {
        valid: false,
        reasonCode: 'INVALID_URL',
        message: 'NAVIGATE URL is malformed.',
      };
    }
  }

  if (payload.actionType === 'TYPE') {
    if (payload.target?.inputType?.toLowerCase() === 'password') {
      return {
        valid: false,
        reasonCode: 'ACTION_BLOCKED',
        message: 'Automated typing into password fields is blocked.',
      };
    }
    if (typeof payload.parameters?.text !== 'string' || payload.parameters.text.length === 0) {
      return {
        valid: false,
        reasonCode: 'MISSING_PARAMETERS',
        message: 'TYPE action requires non-empty parameters.text.',
      };
    }
  }

  if (payload.actionType === 'SCROLL') {
    const dir = String(payload.parameters?.direction || '').toLowerCase().trim();
    if (!SCROLL_DIRECTIONS.has(dir)) {
      return {
        valid: false,
        reasonCode: 'MISSING_PARAMETERS',
        message: 'SCROLL action requires a valid direction.',
      };
    }
  }

  return { valid: true, request: payload };
}

export function mapExecutionRequestToPhase2Action(request) {
  return {
    actionId: request.actionId,
    requestId: request.correlationId,
    type: BACKEND_TO_PHASE2_ACTION_TYPE[request.actionType],
    target: request.target ?? null,
    parameters: request.parameters ?? {},
    resolutionContext: {
      intendedAction: request.actionType,
      expectedOutcome: request.expectedOutcome || null,
      actionDescription: request.taskContext?.actionDescription || null,
      originalInstruction: request.taskContext?.originalInstruction || null,
      goal: request.taskContext?.goal || null,
      constraints: Array.isArray(request.taskContext?.constraints)
        ? request.taskContext.constraints
        : [],
    },
  };
}

export function mapPhase2ResultToExecutionStatus(phase2Result) {
  if (!phase2Result || typeof phase2Result !== 'object') {
    return EXECUTION_RESULT_STATUSES.UNKNOWN;
  }

  if (phase2Result.success === true) {
    return phase2Result.verified === true
      ? EXECUTION_RESULT_STATUSES.SUCCESS
      : EXECUTION_RESULT_STATUSES.UNKNOWN;
  }

  const statusText = String(phase2Result.status || '').toUpperCase();
  const codeText = String(phase2Result.error?.code || '').toUpperCase();

  if (statusText === 'ACTION_BLOCKED' || codeText === 'ACTION_BLOCKED' || statusText === 'RESTRICTED_URL') {
    return EXECUTION_RESULT_STATUSES.BLOCKED;
  }

  if (statusText === 'TIMEOUT' || codeText === 'TIMEOUT') {
    return EXECUTION_RESULT_STATUSES.TIMEOUT;
  }

  if (statusText === 'REJECTED' || codeText === 'REJECTED') {
    return EXECUTION_RESULT_STATUSES.REJECTED;
  }

  if (!statusText && !codeText && !phase2Result.error) {
    return EXECUTION_RESULT_STATUSES.UNKNOWN;
  }

  return EXECUTION_RESULT_STATUSES.FAILED;
}
