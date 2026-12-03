/**
 * Action schema validation, duplicate-execution guard, and safety policy checks.
 */

export const ACTION_TYPES = {
  CLICK: 'click',
  TYPE: 'type',
  CLEAR: 'clear',
  FOCUS: 'focus',
};

export const ACTION_STATUS = {
  SUCCESS: 'SUCCESS',
  FAILED: 'FAILED',
  BLOCKED: 'BLOCKED',
  APPROVAL_REQUIRED: 'APPROVAL_REQUIRED',
  STALE_ELEMENT: 'STALE_ELEMENT',
  TARGET_NOT_FOUND: 'TARGET_NOT_FOUND',
  AMBIGUOUS_TARGET: 'AMBIGUOUS_TARGET',
  INVALID_ACTION: 'INVALID_ACTION',
};

const SUPPORTED_ACTION_TYPES = new Set(Object.values(ACTION_TYPES));
const EDITABLE_INPUT_TYPES = new Set([
  'text',
  'search',
  'email',
  'tel',
  'url',
  'number',
]);

const FORBIDDEN_KEYS = new Set(['code', 'script', 'eval', 'fn', 'handler', 'function']);

const SENSITIVE_ACTION_PATTERNS = [
  /\b(pay|payment|checkout|purchase|buy\s*now|place\s*order|complete\s*order|donate)\b/i,
  /\b(confirm\s*booking|book\s*now|reserve\s*now|complete\s*booking)\b/i,
  /\b(delete|remove\s*account|close\s*account|deactivate|terminate\s*account)\b/i,
  /\b(send\s*message|send\s*email|publish|post\s*comment)\b/i,
];

const DUPLICATE_TTL_MS = 10000;
const recentActionIds = new Map();

function pruneRecentActions(now = Date.now()) {
  for (const [id, timestamp] of recentActionIds.entries()) {
    if (now - timestamp > DUPLICATE_TTL_MS) {
      recentActionIds.delete(id);
    }
  }
}

export function isDuplicateActionId(actionId) {
  pruneRecentActions();
  return recentActionIds.has(actionId);
}

export function recordExecutedActionId(actionId) {
  pruneRecentActions();
  recentActionIds.set(actionId, Date.now());
}

/**
 * Validates an incoming action command against the supported schema.
 * @param {unknown} rawAction
 * @returns {{ valid: boolean, action?: object, error?: string }}
 */
export function validateActionSchema(rawAction) {
  if (typeof rawAction !== 'object' || rawAction === null || Array.isArray(rawAction)) {
    return { valid: false, error: 'Action must be a plain object.' };
  }

  for (const key of Object.keys(rawAction)) {
    if (FORBIDDEN_KEYS.has(key.toLowerCase())) {
      return { valid: false, error: `Forbidden action property: "${key}".` };
    }
  }

  const actionId =
    typeof rawAction.actionId === 'string' && rawAction.actionId.trim().length > 0
      ? rawAction.actionId.trim()
      : `action-${Date.now()}`;

  if (typeof rawAction.type !== 'string' || !SUPPORTED_ACTION_TYPES.has(rawAction.type)) {
    return {
      valid: false,
      actionId,
      error: `Unsupported action type: "${String(rawAction.type)}".`,
    };
  }

  if (
    typeof rawAction.target !== 'object' ||
    rawAction.target === null ||
    Array.isArray(rawAction.target)
  ) {
    return {
      valid: false,
      actionId,
      error: 'Action target must be a valid target description object.',
    };
  }

  const parameters =
    rawAction.parameters === undefined || rawAction.parameters === null
      ? {}
      : rawAction.parameters;

  if (typeof parameters !== 'object' || Array.isArray(parameters)) {
    return {
      valid: false,
      actionId,
      error: 'Action parameters must be a plain object.',
    };
  }

  if (rawAction.type === ACTION_TYPES.TYPE) {
    if (typeof parameters.text !== 'string') {
      return {
        valid: false,
        actionId,
        error: 'Typing action requires a string "parameters.text".',
      };
    }
    if (parameters.text.length > 2000) {
      return {
        valid: false,
        actionId,
        error: 'Typing text exceeds the maximum allowed length (2000 characters).',
      };
    }
  }

  return {
    valid: true,
    action: {
      actionId,
      type: rawAction.type,
      target: rawAction.target,
      parameters,
    },
  };
}

/**
 * Checks whether an element is editable for type/clear actions.
 * Blocks password fields in this milestone.
 * @param {Element} el
 * @returns {{ editable: boolean, blocked?: boolean, reason?: string }}
 */
export function checkElementEditability(el) {
  if (!el || el.nodeType !== Node.ELEMENT_NODE) {
    return { editable: false, reason: 'Target element is invalid.' };
  }

  const tag = el.tagName.toLowerCase();

  if (tag === 'input') {
    const type = (el.getAttribute('type') || 'text').toLowerCase();
    if (type === 'password') {
      return {
        editable: false,
        blocked: true,
        reason: 'Typing into or clearing password fields is blocked for security.',
      };
    }
    if (!EDITABLE_INPUT_TYPES.has(type)) {
      return {
        editable: false,
        reason: `Input type "${type}" does not support text entry.`,
      };
    }
    if (el.readOnly) {
      return { editable: false, reason: 'Target input is read-only.' };
    }
    return { editable: true };
  }

  if (tag === 'textarea') {
    if (el.readOnly) {
      return { editable: false, reason: 'Target textarea is read-only.' };
    }
    return { editable: true };
  }

  if (el.isContentEditable) {
    return { editable: true };
  }

  return { editable: false, reason: 'Target element is not an editable text field.' };
}

/**
 * Evaluates safety restrictions for click actions (payment, delete, send, final form submit).
 * @param {string} actionType
 * @param {Element} el
 * @param {object} metadata
 * @returns {{ allowed: boolean, status?: string, reason?: string }}
 */
export function checkActionSafety(actionType, el, metadata = {}) {
  if (actionType !== ACTION_TYPES.CLICK) {
    return { allowed: true };
  }

  if (el.tagName === 'A') {
    const href = (el.getAttribute('href') || '').trim();
    if (/^javascript:/i.test(href)) {
      return {
        allowed: false,
        status: ACTION_STATUS.BLOCKED,
        reason: 'Clicking javascript: links is blocked for security.',
      };
    }
  }

  const descriptorText = [
    metadata.accessibleName,
    metadata.text,
    el.getAttribute('aria-label'),
    el.getAttribute('title'),
    el.getAttribute('name'),
    el.getAttribute('id'),
    el.tagName === 'INPUT' ? el.getAttribute('value') : '',
  ]
    .filter(Boolean)
    .join(' ');

  for (const pattern of SENSITIVE_ACTION_PATTERNS) {
    if (pattern.test(descriptorText)) {
      return {
        allowed: false,
        status: ACTION_STATUS.APPROVAL_REQUIRED,
        reason:
          'This action appears to perform a sensitive or irreversible operation and requires human approval.',
      };
    }
  }

  const inputType = (el.getAttribute('type') || '').toLowerCase();
  const isSubmitControl =
    (el.tagName === 'BUTTON' && (inputType === 'submit' || (!el.hasAttribute('type') && Boolean(el.closest('form'))))) ||
    (el.tagName === 'INPUT' && inputType === 'submit');

  if (isSubmitControl) {
    // Allow harmless search form submissions, but require approval for general form submissions
    const form = el.closest('form');
    const isSearchForm =
      form?.getAttribute('role') === 'search' ||
      /\bsearch\b/i.test(descriptorText) ||
      Boolean(form?.querySelector('input[type="search"], input[name="q"]'));

    if (!isSearchForm) {
      return {
        allowed: false,
        status: ACTION_STATUS.APPROVAL_REQUIRED,
        reason: 'Final form submission requires human approval.',
      };
    }
  }

  return { allowed: true };
}
