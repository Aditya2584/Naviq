/**
 * Action verification module for Naviq.
 * Verifies post-action DOM/page state without logging or exposing sensitive field values.
 */

export function capturePreActionState(el) {
  return {
    url: window.location.href,
    activeElement: document.activeElement,
    ariaExpanded: el.getAttribute('aria-expanded'),
    ariaChecked: el.getAttribute('aria-checked'),
    ariaSelected: el.getAttribute('aria-selected'),
    checked: typeof el.checked === 'boolean' ? el.checked : null,
  };
}

export function verifyClickExecution(el, dispatched, preState) {
  if (!dispatched) {
    return {
      verified: false,
      observation: 'Click event was not dispatched.',
    };
  }

  if (window.location.href !== preState.url) {
    return {
      verified: true,
      observation: 'Navigation triggered after click.',
    };
  }

  if (!el.isConnected) {
    return {
      verified: true,
      observation: 'Target element detached from DOM after click.',
    };
  }

  if (
    el.getAttribute('aria-expanded') !== preState.ariaExpanded ||
    el.getAttribute('aria-checked') !== preState.ariaChecked ||
    el.getAttribute('aria-selected') !== preState.ariaSelected ||
    (typeof el.checked === 'boolean' && el.checked !== preState.checked)
  ) {
    return {
      verified: true,
      observation: 'Element state changed after click.',
    };
  }

  if (document.activeElement === el && preState.activeElement !== el) {
    return {
      verified: true,
      observation: 'Element focused and click dispatched.',
    };
  }

  return {
    verified: true,
    observation: 'Click event dispatched.',
  };
}

export function verifyTextEntry(el, expectedText) {
  const actualValue = el.isContentEditable
    ? el.textContent || ''
    : typeof el.value === 'string'
      ? el.value
      : '';

  const matches = actualValue === expectedText;
  return {
    verified: matches,
    observation: matches
      ? 'Target field value verified.'
      : 'Target field value did not match expected text.',
  };
}

export function verifyFocusExecution(el) {
  const active = document.activeElement;
  const focused = active === el || (Boolean(active) && el.contains(active));
  return {
    verified: focused,
    observation: focused
      ? 'Element received focus.'
      : 'Element did not receive focus.',
  };
}

export function verifyScrollExecution(previousPosition, currentPosition) {
  const deltaY = Math.abs(currentPosition.y - previousPosition.y);
  const deltaX = Math.abs(currentPosition.x - previousPosition.x);
  const moved = deltaY > 0 || deltaX > 0;

  return {
    verified: moved,
    observation: moved
      ? `Scrolled from (${previousPosition.x}, ${previousPosition.y}) to (${currentPosition.x}, ${currentPosition.y}).`
      : 'Scroll position did not change.',
  };
}

export function verifyElementInViewport(el) {
  const rect = el.getBoundingClientRect();
  const vw = window.innerWidth || document.documentElement.clientWidth;
  const vh = window.innerHeight || document.documentElement.clientHeight;
  const inViewport =
    rect.width > 0 &&
    rect.height > 0 &&
    rect.bottom > 0 &&
    rect.right > 0 &&
    rect.top < vh &&
    rect.left < vw;

  return {
    verified: inViewport,
    observation: inViewport
      ? 'Target element scrolled into viewport.'
      : 'Target element is outside the visible viewport after scrolling.',
  };
}
