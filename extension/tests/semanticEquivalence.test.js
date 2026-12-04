import test from 'node:test';
import assert from 'node:assert/strict';

import { TARGET_STATUS, resolveTarget } from '../src/content/targetResolver.js';

function createEl({
  tagName = 'A',
  type = null,
  role = '',
  name = '',
  href = '',
  innerText = '',
  ariaLabel = '',
  hidden = false,
  rect = { left: 100, top: 100, width: 160, height: 28 },
  style = {},
  form = null,
  inMain = false,
  inNavOrFooter = false,
  container = null,
} = {}) {
  const attrs = new Map();
  if (type) attrs.set('type', type);
  if (role) attrs.set('role', role);
  if (name) attrs.set('name', name);
  if (href) attrs.set('href', href);
  if (ariaLabel) attrs.set('aria-label', ariaLabel);

  const el = {
    nodeType: 1,
    tagName: tagName.toUpperCase(),
    type: type || '',
    href: href || '',
    innerText,
    disabled: false,
    hidden,
    isConnected: true,
    parentElement: null,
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
      if (selector.includes('main, [role="main"]')) return inMain ? { tagName: 'MAIN' } : null;
      if (selector.includes('nav, footer, aside')) return inNavOrFooter ? { tagName: 'NAV' } : null;
      if (selector.includes('dialog')) return container || form;
      return null;
    },
    querySelector: () => null,
    contains: (other) => other === el,
  };
  return el;
}

function setupDom(elements, elementAtPoint = null) {
  globalThis.Node = { ELEMENT_NODE: 1 };
  globalThis.CSS = { escape: (s) => s };
  globalThis.window = {
    location: { href: 'https://www.google.com/search?q=test' },
    innerWidth: 1280,
    innerHeight: 800,
    scrollX: 0,
    scrollY: 0,
    getComputedStyle: (el) => el.style || {},
  };
  globalThis.document = {
    documentElement: { nodeType: 1, clientWidth: 1280, clientHeight: 800, style: {} },
    querySelectorAll: () => elements,
    querySelector: () => null,
    getElementById: () => null,
    elementFromPoint: (x, y) => (elementAtPoint ? elementAtPoint(x, y) : null),
  };
}

test('1 & 9 (MongoDB regression): Two links with identical normalized destination in different containers resolve to primary content representative', () => {
  const aiModeLink = createEl({
    tagName: 'A',
    href: 'https://www.mongodb.com/',
    innerText: 'MongoDB',
    inMain: false,
    rect: { left: 100, top: 80, width: 120, height: 24 },
  });
  const mainSearchLink = createEl({
    tagName: 'A',
    href: 'https://www.mongodb.com',
    innerText: 'MongoDB | The Developer Data Platform',
    inMain: true,
    rect: { left: 100, top: 240, width: 300, height: 28 },
  });

  setupDom([aiModeLink, mainSearchLink], (_x, y) => (y < 150 ? aiModeLink : mainSearchLink));

  const res = resolveTarget({
    role: 'link',
    accessibleName: 'MongoDB',
  });

  assert.equal(res.success, true);
  assert.equal(res.status, TARGET_STATUS.FOUND);
  assert.equal(res.data.normalizedHref, 'https://www.mongodb.com/');
  assert.equal(res.data.inMain, true);
  assert.equal(res.diagnostics.ambiguityDecision.reason, 'EQUIVALENT_OUTCOME_GROUPED');
  assert.equal(res.diagnostics.equivalenceGrouping.collapsedDuplicateCount, 1);
});

test('2: Two links with same hostname but different paths or query params are NOT treated as equivalent', () => {
  const rootLink = createEl({
    tagName: 'A',
    href: 'https://example.org/docs?tab=guide',
    innerText: 'Guide',
    inMain: true,
    rect: { left: 100, top: 100, width: 140, height: 28 },
  });
  const apiLink = createEl({
    tagName: 'A',
    href: 'https://example.org/docs?tab=api',
    innerText: 'Guide',
    inMain: true,
    rect: { left: 100, top: 160, width: 140, height: 28 },
  });

  setupDom([rootLink, apiLink], (_x, y) => (y < 130 ? rootLink : apiLink));

  const res = resolveTarget({ role: 'link', accessibleName: 'Guide' });
  assert.equal(res.success, false);
  assert.equal(res.status, TARGET_STATUS.AMBIGUOUS);
  assert.equal(res.diagnostics.equivalenceGrouping.groupsFormed, 2);
});

test('3: Two links with identical visible text but different destinations remain AMBIGUOUS', () => {
  const link1 = createEl({
    tagName: 'A',
    href: 'https://alpha.example.com/',
    innerText: 'Learn More',
    inMain: true,
    rect: { left: 100, top: 100, width: 120, height: 28 },
  });
  const link2 = createEl({
    tagName: 'A',
    href: 'https://beta.example.com/',
    innerText: 'Learn More',
    inMain: true,
    rect: { left: 100, top: 160, width: 120, height: 28 },
  });

  setupDom([link1, link2], (_x, y) => (y < 130 ? link1 : link2));

  const res = resolveTarget({ role: 'link', accessibleName: 'Learn More' });
  assert.equal(res.success, false);
  assert.equal(res.status, TARGET_STATUS.AMBIGUOUS);
});

test('4: Hidden duplicate link is excluded and visible link resolves', () => {
  const hiddenLink = createEl({
    tagName: 'A',
    href: 'https://react.dev/',
    innerText: 'React',
    style: { display: 'none' },
    rect: { left: 100, top: 100, width: 120, height: 28 },
  });
  const visibleLink = createEl({
    tagName: 'A',
    href: 'https://react.dev/',
    innerText: 'React',
    inMain: true,
    rect: { left: 100, top: 180, width: 120, height: 28 },
  });

  setupDom([hiddenLink, visibleLink], () => visibleLink);

  const res = resolveTarget({ role: 'link', accessibleName: 'React' });
  assert.equal(res.success, true);
  assert.equal(res.data.normalizedHref, 'https://react.dev/');
});

test('5: Two identical buttons in different forms are NOT grouped as equivalent', () => {
  const formA = createEl({ tagName: 'FORM', id: 'form-a' });
  const formB = createEl({ tagName: 'FORM', id: 'form-b' });

  const btnA = createEl({
    tagName: 'BUTTON',
    type: 'submit',
    innerText: 'Save',
    form: formA,
    rect: { left: 100, top: 100, width: 100, height: 36 },
  });
  const btnB = createEl({
    tagName: 'BUTTON',
    type: 'submit',
    innerText: 'Save',
    form: formB,
    rect: { left: 300, top: 100, width: 100, height: 36 },
  });

  setupDom([btnA, btnB], (x) => (x < 200 ? btnA : btnB));

  const res = resolveTarget({ role: 'button', accessibleName: 'Save' });
  assert.equal(res.success, false);
  assert.equal(res.status, TARGET_STATUS.AMBIGUOUS);
});

test('6: Two genuinely equivalent submit controls in the SAME named form resolve cleanly', () => {
  const checkoutForm = createEl({ tagName: 'FORM', id: 'checkout-form' });
  checkoutForm.getAttribute = (k) => (k === 'id' ? 'checkout-form' : null);
  checkoutForm.id = 'checkout-form';

  const topSubmit = createEl({
    tagName: 'BUTTON',
    type: 'submit',
    name: 'confirm',
    innerText: 'Confirm Order',
    form: checkoutForm,
    inMain: true,
    rect: { left: 100, top: 120, width: 150, height: 40 },
  });
  const bottomSubmit = createEl({
    tagName: 'BUTTON',
    type: 'submit',
    name: 'confirm',
    innerText: 'Confirm Order',
    form: checkoutForm,
    inMain: false,
    rect: { left: 100, top: 600, width: 150, height: 40 },
  });

  setupDom([bottomSubmit, topSubmit], (_x, y) => (y < 300 ? topSubmit : bottomSubmit));

  const res = resolveTarget({
    role: 'button',
    accessibleName: 'Confirm Order',
    formId: 'checkout-form',
  });

  assert.equal(res.success, true);
  assert.equal(res.data.inMain, true);
  assert.equal(res.diagnostics.ambiguityDecision.reason, 'EQUIVALENT_OUTCOME_GROUPED');
});

test('7 & 8: Genuinely ambiguous controls clarify, and stale elementId returns STALE_ELEMENT', () => {
  const b1 = createEl({
    tagName: 'BUTTON',
    innerText: 'Apply',
    rect: { left: 100, top: 100, width: 100, height: 36 },
  });
  const b2 = createEl({
    tagName: 'BUTTON',
    innerText: 'Apply',
    rect: { left: 300, top: 100, width: 100, height: 36 },
  });
  setupDom([b1, b2], (x) => (x < 200 ? b1 : b2));

  const amb = resolveTarget({ role: 'button', accessibleName: 'Apply' });
  assert.equal(amb.success, false);
  assert.equal(amb.status, TARGET_STATUS.AMBIGUOUS);

  // Single valid element becomes stale after DOM change
  setupDom([b1], () => b1);
  const found = resolveTarget({ role: 'button', accessibleName: 'Apply' });
  assert.equal(found.success, true);
  b1.isConnected = false;
  const stale = resolveTarget({ elementId: found.data.elementId });
  assert.equal(stale.success, false);
  assert.equal(stale.status, TARGET_STATUS.STALE_ELEMENT);
});
