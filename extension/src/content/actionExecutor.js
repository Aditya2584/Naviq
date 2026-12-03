/**
 * Controlled Browser Action Execution Engine for Naviq.
 * Executes validated click, type, clear, and focus commands with pre/post verification.
 */

import {
  ACTION_STATUS,
  ACTION_TYPES,
  SCROLL_DEFAULT_AMOUNT,
  checkActionSafety,
  checkElementEditability,
  isDuplicateActionId,
  recordExecutedActionId,
  validateActionSchema,
} from './actionValidator.js';
import {
  capturePreActionState,
  verifyClickExecution,
  verifyElementInViewport,
  verifyFocusExecution,
  verifyScrollExecution,
  verifyTextEntry,
} from './actionVerifier.js';
import { isElementEnabled, isElementVisible } from './domUtils.js';
import { resolveElementReference } from './elementRegistry.js';
import { TARGET_STATUS, resolveTarget } from './targetResolver.js';

function buildResult({
  success,
  actionId,
  status,
  actionType = null,
  details = null,
  data = null,
  error = null,
}) {
  return {
    success,
    actionId,
    status,
    actionType,
    details: details ?? data,
    data: data ?? details,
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

function resolveScrollContainer(target) {
  if (!target) {
    return { container: null, isPage: true };
  }

  if (target.elementId) {
    const refResult = resolveElementReference(target.elementId);
    if (refResult.status === 'FOUND' && refResult.element) {
      return { container: refResult.element, isPage: false };
    }
    return {
      errorStatus:
        refResult.status === 'STALE_ELEMENT'
          ? ACTION_STATUS.STALE_ELEMENT
          : ACTION_STATUS.TARGET_NOT_FOUND,
      error: refResult.reason || 'Scroll container not found.',
    };
  }

  const resolution = resolveTarget(target);
  if (resolution.success && resolution.data) {
    const refResult = resolveElementReference(resolution.data.elementId);
    if (refResult.status === 'FOUND' && refResult.element) {
      return { container: refResult.element, isPage: false };
    }
  }

  if (typeof target.selector === 'string' && target.selector.trim()) {
    try {
      const el = document.querySelector(target.selector.trim());
      if (el && isElementVisible(el)) {
        return { container: el, isPage: false };
      }
    } catch {
      // Invalid selector
    }
  }

  return {
    errorStatus: mapTargetStatusToActionStatus(resolution.status),
    error: resolution.error || 'Scroll container not found.',
  };
}

function executeScrollAction(actionId, target, parameters) {
  const direction = parameters.direction.toLowerCase().trim();
  const amount =
    parameters.amount === undefined ? SCROLL_DEFAULT_AMOUNT : parameters.amount;

  const resolved = resolveScrollContainer(target);
  if (resolved.error) {
    return buildResult({
      success: false,
      actionId,
      status: resolved.errorStatus,
      actionType: ACTION_TYPES.SCROLL,
      error: resolved.error,
    });
  }

  if (resolved.isPage) {
    const scrollRoot =
      document.scrollingElement || document.documentElement || document.body;
    const viewportHeight =
      window.innerHeight || document.documentElement.clientHeight || 0;
    const maxScrollY = Math.max(0, scrollRoot.scrollHeight - viewportHeight);

    if (maxScrollY <= 0) {
      return buildResult({
        success: false,
        actionId,
        status: ACTION_STATUS.SCROLL_NOT_POSSIBLE,
        actionType: ACTION_TYPES.SCROLL,
        error: 'Page content does not overflow vertically; scrolling is not possible.',
      });
    }

    const previousPosition = {
      x: Math.round(window.scrollX),
      y: Math.round(window.scrollY),
    };

    if ((direction === 'up' || direction === 'top') && previousPosition.y <= 0) {
      return buildResult({
        success: false,
        actionId,
        status: ACTION_STATUS.SCROLL_NOT_POSSIBLE,
        actionType: ACTION_TYPES.SCROLL,
        error: 'Page is already at the top.',
      });
    }

    if (
      (direction === 'down' || direction === 'bottom') &&
      previousPosition.y >= maxScrollY
    ) {
      return buildResult({
        success: false,
        actionId,
        status: ACTION_STATUS.SCROLL_NOT_POSSIBLE,
        actionType: ACTION_TYPES.SCROLL,
        error: 'Page is already at the bottom.',
      });
    }

    let targetY = previousPosition.y;
    if (direction === 'down') targetY = Math.min(maxScrollY, previousPosition.y + amount);
    else if (direction === 'up') targetY = Math.max(0, previousPosition.y - amount);
    else if (direction === 'top') targetY = 0;
    else if (direction === 'bottom') targetY = maxScrollY;

    window.scrollTo({ top: targetY, left: previousPosition.x, behavior: 'instant' });

    const currentPosition = {
      x: Math.round(window.scrollX),
      y: Math.round(window.scrollY),
    };
    const verification = verifyScrollExecution(previousPosition, currentPosition);

    if (!verification.verified) {
      return buildResult({
        success: false,
        actionId,
        status: ACTION_STATUS.SCROLL_NOT_POSSIBLE,
        actionType: ACTION_TYPES.SCROLL,
        details: { previousPosition, currentPosition, verified: false },
        error: verification.observation,
      });
    }

    return buildResult({
      success: true,
      actionId,
      status: ACTION_STATUS.SUCCESS,
      actionType: ACTION_TYPES.SCROLL,
      details: {
        scope: 'page',
        direction,
        previousPosition,
        currentPosition,
        verified: true,
        observation: verification.observation,
      },
    });
  }

  // Nested scrollable container
  const container = resolved.container;
  if (!container.isConnected || !isElementVisible(container)) {
    return buildResult({
      success: false,
      actionId,
      status: ACTION_STATUS.STALE_ELEMENT,
      actionType: ACTION_TYPES.SCROLL,
      error: 'Target scroll container is not visible in the DOM.',
    });
  }

  const style = window.getComputedStyle(container);
  const overflowY = style.overflowY;
  const maxContainerY = Math.max(0, container.scrollHeight - container.clientHeight);
  const allowsScroll =
    overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay';

  if (!allowsScroll || maxContainerY <= 0) {
    return buildResult({
      success: false,
      actionId,
      status: ACTION_STATUS.SCROLL_NOT_POSSIBLE,
      actionType: ACTION_TYPES.SCROLL,
      error: 'Target container is not scrollable.',
    });
  }

  const previousPosition = {
    x: Math.round(container.scrollLeft),
    y: Math.round(container.scrollTop),
  };

  if ((direction === 'up' || direction === 'top') && previousPosition.y <= 0) {
    return buildResult({
      success: false,
      actionId,
      status: ACTION_STATUS.SCROLL_NOT_POSSIBLE,
      actionType: ACTION_TYPES.SCROLL,
      error: 'Container is already scrolled to the top.',
    });
  }

  if (
    (direction === 'down' || direction === 'bottom') &&
    previousPosition.y >= maxContainerY
  ) {
    return buildResult({
      success: false,
      actionId,
      status: ACTION_STATUS.SCROLL_NOT_POSSIBLE,
      actionType: ACTION_STATUS.SCROLL,
      error: 'Container is already scrolled to the bottom.',
    });
  }

  let targetY = previousPosition.y;
  if (direction === 'down') targetY = Math.min(maxContainerY, previousPosition.y + amount);
  else if (direction === 'up') targetY = Math.max(0, previousPosition.y - amount);
  else if (direction === 'top') targetY = 0;
  else if (direction === 'bottom') targetY = maxContainerY;

  container.scrollTop = targetY;

  const currentPosition = {
    x: Math.round(container.scrollLeft),
    y: Math.round(container.scrollTop),
  };
  const verification = verifyScrollExecution(previousPosition, currentPosition);

  if (!verification.verified) {
    return buildResult({
      success: false,
      actionId,
      status: ACTION_STATUS.SCROLL_NOT_POSSIBLE,
      actionType: ACTION_TYPES.SCROLL,
      details: { previousPosition, currentPosition, verified: false },
      error: verification.observation,
    });
  }

  return buildResult({
    success: true,
    actionId,
    status: ACTION_STATUS.SUCCESS,
    actionType: ACTION_TYPES.SCROLL,
    details: {
      scope: 'container',
      direction,
      previousPosition,
      currentPosition,
      verified: true,
      observation: verification.observation,
    },
  });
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
      actionType: type,
      error: `Duplicate actionId "${actionId}" ignored to prevent repeated execution.`,
    });
  }

  if (type === ACTION_TYPES.SCROLL) {
    recordExecutedActionId(actionId);
    return executeScrollAction(actionId, target, parameters);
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
      actionType: type,
      error: 'Target element is obscured by another element on the page.',
    });
  }

  // 6. Execute and verify
  recordExecutedActionId(actionId);

  try {
    let verification;

    if (type === ACTION_TYPES.SCROLL_INTO_VIEW) {
      const previousPosition = {
        x: Math.round(window.scrollX),
        y: Math.round(window.scrollY),
      };
      domElement.scrollIntoView({
        block: parameters.block || 'center',
        inline: 'nearest',
        behavior: 'instant',
      });
      const currentPosition = {
        x: Math.round(window.scrollX),
        y: Math.round(window.scrollY),
      };
      verification = verifyElementInViewport(domElement);
      return buildResult({
        success: verification.verified,
        actionId,
        status: verification.verified ? ACTION_STATUS.SUCCESS : ACTION_STATUS.FAILED,
        actionType: type,
        details: {
          targetElementId,
          previousPosition,
          currentPosition,
          verified: verification.verified,
          observation: verification.observation,
        },
        error: verification.verified ? null : verification.observation,
      });
    } else if (type === ACTION_TYPES.FOCUS) {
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
