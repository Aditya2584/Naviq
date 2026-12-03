import test from 'node:test';
import assert from 'node:assert/strict';

import { TARGET_STATUS, resolveTarget } from '../src/content/targetResolver.js';
import { executeAction } from '../src/content/actionExecutor.js';

function createMockElement({
  tagName = 'BUTTON',
  type = null,
  role = '',
  id = '',
  name = '',
  ariaLabel = '',
  value = '',
  innerText = '',
  disabled = false,
  hidden = false,
  ariaHidden = null,
  rect = { left: 100, top: 100, width: 120, height: 36 },
  style = {},
  parentElement = null,
  form = null,
  container = null,
  onClick = null,
} = {}) {
  const attrs = new Map();
  if (type) attrs.set('type', type);
  if (role) attrs.set('role', role);
  if (name) attrs.set('name', name);
  if (ariaLabel) attrs.set('aria-label', ariaLabel);
  if (value) attrs.set('value', value);
  if (ariaHidden) attrs.set('aria-hidden', ariaHidden);

  const el = {
    nodeType: 1,
    tagName: tagName.toUpperCase(),
    id,
    type: type || '',
    value,
    innerText,
    disabled,
    hidden,
    isConnected: true,
    parentElement,
    style: {
      display: 'block',
      visibility: 'visible',
      opacity: '1',
      overflow: 'visible',
      pointerEvents: 'auto',
      clip: 'auto',
      clipPath: 'none',
      ...style,
    },
    getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
    hasAttribute: (k) => attrs.has(k),
    setAttribute: (k, v) => attrs.set(k, String(v)),
    getBoundingClientRect: () => ({
      left: rect.left,
      top: rect.top,
      right: rect.left + rect.width,
      bottom: rect.top + rect.height,
      width: rect.width,
      height: rect.height,
    }),
    getClientRects: () => (rect.width > 0 && rect.height > 0 ? [rect] : []),
    closest: (selector) => {
      if (selector === 'form') return form;
      if (selector.includes('dialog') || selector.includes('nav') || selector.includes('section')) {
        return container || form;
      }
      if (selector.includes('[inert]') || selector.includes('[hidden]')) {
        let cur = el;
        while (cur) {
          if (cur.hidden || cur.getAttribute?.('aria-hidden') === 'true') return cur;
          cur = cur.parentElement;
        }
        return null;
      }
      return null;
    },
    querySelector: () => null,
    contains: (other) => other === el,
    scrollIntoView: () => {},
    focus: () => {
      globalThis.document.activeElement = el;
    },
    addEventListener: (evt, fn) => {
      if (evt === 'click') el._clickListeners.push(fn);
    },
    removeEventListener: (evt, fn) => {
      if (evt === 'click') {
        el._clickListeners = el._clickListeners.filter((f) => f !== fn);
      }
    },
    _clickListeners: [],
    click: () => {
      for (const fn of [...el._clickListeners]) fn();
      if (onClick) onClick(el);
    },
  };

  return el;
}

function setupMockDom({ elements = [], elementAtPoint = null } = {}) {
  globalThis.Node = { ELEMENT_NODE: 1 };
  globalThis.CSS = { escape: (s) => s };
  globalThis.window = {
    location: { href: 'https://example.com/' },
    innerWidth: 1280,
    innerHeight: 800,
    scrollX: 0,
    scrollY: 0,
    HTMLInputElement: { prototype: {} },
    HTMLTextAreaElement: { prototype: {} },
    getComputedStyle: (el) => el.style || {},
  };
  globalThis.document = {
    documentElement: { nodeType: 1, clientWidth: 1280, clientHeight: 800, style: {} },
    activeElement: null,
    querySelectorAll: () => elements,
    querySelector: () => null,
    getElementById: () => null,
    elementFromPoint: (x, y) => (elementAtPoint ? elementAtPoint(x, y) : null),
  };
}

test('Scenario 1 & 6: Hidden or ancestor-opacity-0 responsive duplicate is excluded; visible button resolves', () => {
  const hiddenMobileWrapper = createMockElement({
    tagName: 'DIV',
    style: { opacity: '0' },
    rect: { left: 0, top: 0, width: 320, height: 60 },
  });
  const mobileBtn = createMockElement({
    tagName: 'INPUT',
    type: 'submit',
    ariaLabel: 'Google Search',
    value: 'Google Search',
    parentElement: hiddenMobileWrapper,
    rect: { left: 10, top: 10, width: 100, height: 36 },
  });
  const desktopBtn = createMockElement({
    tagName: 'INPUT',
    type: 'submit',
    ariaLabel: 'Google Search',
    value: 'Google Search',
    rect: { left: 500, top: 300, width: 140, height: 36 },
  });

  setupMockDom({
    elements: [mobileBtn, desktopBtn],
    elementAtPoint: () => desktopBtn,
  });

  const res = resolveTarget({ role: 'button', accessibleName: 'Google Search' });
  assert.equal(res.success, true);
  assert.equal(res.status, TARGET_STATUS.FOUND);
  assert.equal(res.data.confidence, 100);
  assert.equal(res.data.boundingRect.x, 500);
});

test('Google-style obscured static button vs unobstructed dropdown button resolves unobstructed button', () => {
  const dropdownOverlay = createMockElement({ tagName: 'DIV' });
  const dropdownBtn = createMockElement({
    tagName: 'INPUT',
    type: 'submit',
    ariaLabel: 'Google Search',
    value: 'Google Search',
    rect: { left: 500, top: 260, width: 130, height: 36 },
  });
  const staticBtnBehindDropdown = createMockElement({
    tagName: 'INPUT',
    type: 'submit',
    ariaLabel: 'Google Search',
    value: 'Google Search',
    rect: { left: 500, top: 350, width: 130, height: 36 },
  });

  setupMockDom({
    elements: [dropdownBtn, staticBtnBehindDropdown],
    elementAtPoint: (x, y) => {
      if (y < 300) return dropdownBtn;
      return dropdownOverlay; // Static button is obscured by the autocomplete dropdown
    },
  });

  const res = resolveTarget({ role: 'button', accessibleName: 'Google Search' });
  assert.equal(res.success, true);
  assert.equal(res.status, TARGET_STATUS.FOUND);
  assert.equal(res.data.obscured, false);
  assert.equal(res.data.boundingRect.y, 260);
});

test('Scenario 2: Two buttons with identical labels in different forms resolve via grounded contextDescription', () => {
  const loginForm = createMockElement({ tagName: 'FORM', id: 'login-form', name: 'login' });
  const registerForm = createMockElement({ tagName: 'FORM', id: 'register-form', name: 'register' });

  const loginSubmit = createMockElement({
    tagName: 'BUTTON',
    innerText: 'Continue',
    form: loginForm,
    rect: { left: 100, top: 200, width: 120, height: 40 },
  });
  const registerSubmit = createMockElement({
    tagName: 'BUTTON',
    innerText: 'Continue',
    form: registerForm,
    rect: { left: 400, top: 200, width: 120, height: 40 },
  });

  setupMockDom({
    elements: [loginSubmit, registerSubmit],
    elementAtPoint: (x) => (x < 300 ? loginSubmit : registerSubmit),
  });

  const res = resolveTarget({
    role: 'button',
    accessibleName: 'Continue',
    contextDescription: 'Submit the login form',
  });

  assert.equal(res.success, true);
  assert.equal(res.status, TARGET_STATUS.FOUND);
  assert.equal(res.data.formId, 'login-form');
});

test('Scenario 3: Two genuinely visible, unobstructed buttons with identical labels and no distinguishing context request clarification', () => {
  const btn1 = createMockElement({
    tagName: 'BUTTON',
    innerText: 'Submit',
    rect: { left: 100, top: 200, width: 100, height: 36 },
  });
  const btn2 = createMockElement({
    tagName: 'BUTTON',
    innerText: 'Submit',
    rect: { left: 300, top: 200, width: 100, height: 36 },
  });

  setupMockDom({
    elements: [btn1, btn2],
    elementAtPoint: (x) => (x < 250 ? btn1 : btn2),
  });

  const res = resolveTarget({ role: 'button', accessibleName: 'Submit' });
  assert.equal(res.success, false);
  assert.equal(res.status, TARGET_STATUS.AMBIGUOUS);
  assert.equal(res.candidates.length, 2);
});

test('Scenario 4: Exact accessible-name match beats partial matches', () => {
  const partialBtn = createMockElement({
    tagName: 'BUTTON',
    innerText: 'Search Images and Videos',
    rect: { left: 100, top: 100, width: 180, height: 36 },
  });
  const exactBtn = createMockElement({
    tagName: 'BUTTON',
    innerText: 'Search',
    rect: { left: 300, top: 100, width: 100, height: 36 },
  });

  setupMockDom({
    elements: [partialBtn, exactBtn],
    elementAtPoint: (x) => (x < 290 ? partialBtn : exactBtn),
  });

  const res = resolveTarget({ role: 'button', accessibleName: 'Search' });
  assert.equal(res.success, true);
  assert.equal(res.data.accessibleName, 'Search');
});

test('Scenario 5: Stale elementId recovers safely when unambiguous, or fails with STALE_ELEMENT when gone', () => {
  const btn = createMockElement({
    tagName: 'BUTTON',
    innerText: 'Open React',
    rect: { left: 100, top: 100, width: 120, height: 36 },
  });

  setupMockDom({ elements: [btn], elementAtPoint: () => btn });
  const initial = resolveTarget({ role: 'button', accessibleName: 'Open React' });
  assert.equal(initial.success, true);

  // Detach element so elementId becomes stale
  btn.isConnected = false;
  const staleRes = resolveTarget({ elementId: initial.data.elementId });
  assert.equal(staleRes.success, false);
  assert.equal(staleRes.status, TARGET_STATUS.STALE_ELEMENT);
});

test('Scenario 7: Click execution succeeds on resolved unobstructed element', async () => {
  let clicked = false;
  const btn = createMockElement({
    tagName: 'INPUT',
    type: 'submit',
    ariaLabel: 'Google Search',
    value: 'Google Search',
    rect: { left: 200, top: 200, width: 120, height: 36 },
    onClick: () => {
      clicked = true;
    },
  });

  setupMockDom({ elements: [btn], elementAtPoint: () => btn });

  const execRes = await executeAction({
    actionId: 'act-click-1',
    type: 'click',
    target: { role: 'button', accessibleName: 'Google Search' },
    parameters: {},
  });

  assert.equal(execRes.success, true);
  assert.equal(execRes.verified, true);
  assert.equal(clicked, true);
});
