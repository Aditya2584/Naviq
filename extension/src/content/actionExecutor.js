/**
 * Controlled Browser Action Execution Engine for Naviq.
 * Executes validated click, type, clear, and focus commands with pre/post verification.
 */

import {
  ACTION_STATUS,
  ACTION_TYPES,
  checkActionSafety,
  checkElementEditability,
  isDuplicateActionId,
  recordExecutedActionId,
  validateActionSchema,
} from './actionValidator.js';
import {
  capturePreActionState,
  verifyClickExecution,
  verifyFocusExecution,
  verifyTextEntry,
} from './actionVerifier.js';
import { isElementEnabled, isElementVisible } from './domUtils.js';
import { resolveElementReference } from './elementRegistry.js';
import { TARGET_STATUS, resolveTarget } from './targetResolver.js';

function buildResult({ success, actionId, status, data = null, error = null }) {
  return {
    success,
    actionId,
    status,
    data,
    error,
  };
}

function mapTargetStatusToActionStatus(targetStatus) {
  if (targetStatus === TARGET_STATUS.STALE_ELEMENT) {
    return ACTION_STATUS.STALE_ELEMENT;
  }
  if (targetStatus === TARGET_STATUS.AMBIGUOUS) {
    return ACTION_STATUS.AMBIGUOUS_TARGET;
  }
  if (targetStatus === TARGET_STATUS.INVALID_TARGET) {
    return ACTION_STATUS.INVALID_ACTION;
  }
  return ACTION_STATUS.TARGET_NOT_FOUND;
}

function isElementObscured(el) {
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return true;

  const centerX = rect.left + rect.width / 2;
  const centerY = rect.top + rect.height / 2;
  const topEl = document.elementFromPoint(centerX, centerY);

  if (!topEl) return false;
  if (topEl === el || el.contains(topEl) || topEl.contains(el)) {
    return false;
  }

  if (el.id) {
    const associatedLabel = topEl.closest(`label[for="${CSS.escape(el.id)}"]`);
    if (associatedLabel) return false;
  }

  return true;
}

function setNativeTextValue(el, text) {
  if (el.isContentEditable) {
    el.textContent = text;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return;
  }

  const prototype =
    el.tagName === 'TEXTAREA'
      ? window.HTMLTextAreaElement.prototype
      : window.HTMLInputElement.prototype;
  const valueSetter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;

  if (valueSetter) {
    valueSetter.call(el, text);
  } else {
    el.value = text;
  }

  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

function performClick(el) {
  const preState = capturePreActionState(el);
  let dispatched = false;

  const onClick = () => {
    dispatched = true;
  };

  el.addEventListener('click', onClick, { capture: true, once: true });
  try {
    if (typeof el.focus === 'function') {
      el.focus({ preventScroll: true });
    }
    el.click();
  } finally {
    el.removeEventListener('click', onClick, { capture: true });
  }

  return verifyClickExecution(el, dispatched, preState);
}

/**
 * Validates, resolves, executes, and verifies a structured browser action.
 * @param {object} rawAction
 * @returns {object}
 */
export function executeAction(rawAction) {
  const validation = validateActionSchema(rawAction);
  if (!validation.valid) {
    return buildResult({
      success: false,
      actionId: validation.actionId || 'action-invalid',
      status: ACTION_STATUS.INVALID_ACTION,
      error: validation.error,
    });
  }

  const { actionId, type, target, parameters } = validation.action;

  if (isDuplicateActionId(actionId)) {
    return buildResult({
      success: false,
      actionId,
      status: ACTION_STATUS.INVALID_ACTION,
      error: `Duplicate actionId "${actionId}" ignored to prevent repeated execution.`,
    });
  }

  // 1. Resolve target description
  const resolution = resolveTarget(target);
  if (!resolution.success || !resolution.data) {
    return buildResult({
      success: false,
      actionId,
      status: mapTargetStatusToActionStatus(resolution.status),
      error: resolution.error || 'Unable to resolve target element.',
    });
  }

  const targetElementId = resolution.data.elementId;

  // 2. Obtain live DOM node and re-verify visibility & enabled state
  const refResult = resolveElementReference(targetElementId);
  if (refResult.status !== 'FOUND' || !refResult.element) {
    return buildResult({
      success: false,
      actionId,
      status: ACTION_STATUS.STALE_ELEMENT,
      error: refResult.reason || 'Target element became stale before execution.',
    });
  }

  const domElement = refResult.element;
  if (!domElement.isConnected || !isElementVisible(domElement)) {
    return buildResult({
      success: false,
      actionId,
      status: ACTION_STATUS.STALE_ELEMENT,
      error: 'Target element is no longer visible in the DOM.',
    });
  }

  if (!isElementEnabled(domElement)) {
    return buildResult({
      success: false,
      actionId,
      status: ACTION_STATUS.FAILED,
      error: 'Target element is disabled.',
    });
  }

  // 3. Safety & editability checks
  const safety = checkActionSafety(type, domElement, resolution.data);
  if (!safety.allowed) {
    return buildResult({
      success: false,
      actionId,
      status: safety.status,
      error: safety.reason,
    });
  }

  if (type === ACTION_TYPES.TYPE || type === ACTION_TYPES.CLEAR) {
    const editCheck = checkElementEditability(domElement);
    if (!editCheck.editable) {
      return buildResult({
        success: false,
        actionId,
        status: editCheck.blocked ? ACTION_STATUS.BLOCKED : ACTION_STATUS.FAILED,
        error: editCheck.reason,
      });
    }

    if (
      type === ACTION_TYPES.TYPE &&
      domElement.tagName === 'INPUT' &&
      (domElement.getAttribute('type') || '').toLowerCase() === 'number'
    ) {
      if (parameters.text.trim() === '' || Number.isNaN(Number(parameters.text))) {
        return buildResult({
          success: false,
          actionId,
          status: ACTION_STATUS.INVALID_ACTION,
          error: 'Number input requires a valid numeric value.',
        });
      }
    }
  }

  // 4. Scroll element into view
  try {
    domElement.scrollIntoView({
      block: 'center',
      inline: 'center',
      behavior: 'instant',
    });
  } catch {
    domElement.scrollIntoView(true);
  }

  // 5. Obscured check for click
  if (type === ACTION_TYPES.CLICK && isElementObscured(domElement)) {
    return buildResult({
      success: false,
      actionId,
      status: ACTION_STATUS.FAILED,
      error: 'Target element is obscured by another element on the page.',
    });
  }

  // 6. Execute and verify
  recordExecutedActionId(actionId);

  try {
    let verification;

    if (type === ACTION_TYPES.FOCUS) {
      domElement.focus({ preventScroll: true });
      verification = verifyFocusExecution(domElement);
    } else if (type === ACTION_TYPES.CLICK) {
      verification = performClick(domElement);
    } else if (type === ACTION_TYPES.TYPE) {
      domElement.focus({ preventScroll: true });
      setNativeTextValue(domElement, parameters.text);
      verification = verifyTextEntry(domElement, parameters.text);
    } else if (type === ACTION_TYPES.CLEAR) {
      domElement.focus({ preventScroll: true });
      setNativeTextValue(domElement, '');
      verification = verifyTextEntry(domElement, '');
    } else {
      return buildResult({
        success: false,
        actionId,
        status: ACTION_STATUS.INVALID_ACTION,
        error: `Unsupported action type: "${type}".`,
      });
    }

    if (!verification.verified) {
      return buildResult({
        success: false,
        actionId,
        status: ACTION_STATUS.FAILED,
        data: {
          actionType: type,
          targetElementId,
          verified: false,
          observation: verification.observation,
        },
        error: verification.observation || 'Action verification failed.',
      });
    }

    return buildResult({
      success: true,
      actionId,
      status: ACTION_STATUS.SUCCESS,
      data: {
        actionType: type,
        targetElementId,
        verified: true,
        observation: verification.observation,
      },
      error: null,
    });
  } catch (error) {
    return buildResult({
      success: false,
      actionId,
      status: ACTION_STATUS.FAILED,
      error: error?.message || 'Action execution failed.',
    });
  }
}
