import test from 'node:test';
import assert from 'node:assert/strict';

import { TARGET_STATUS, resolveTarget } from '../src/content/targetResolver.js';

function createMockNode({
  tagName = 'BUTTON',
  type = null,
  role = '',
  id = '',
  name = '',
  href = '',
  ariaLabel = '',
  placeholder = '',
  innerText = '',
  rect = { left: 100, top: 100, width: 140, height: 32 },
  form = null,
  inMain = false,
  inNavOrFooter = false,
  inMenu = false,
  container = null,
  itemCard = null,
} = {}) {
  const attrs = new Map();
  if (type) attrs.set('type', type);
  if (role) attrs.set('role', role);
  if (name) attrs.set('name', name);
  if (href) attrs.set('href', href);
  if (ariaLabel) attrs.set('aria-label', ariaLabel);
  if (placeholder) attrs.set('placeholder', placeholder);

  const el = {
    nodeType: 1,
    tagName: tagName.toUpperCase(),
    id,
    type: type || '',
    href: href || '',
    innerText,
    disabled: false,
    hidden: false,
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
    getClientRects: () => [rect],
    closest: (selector) => {
      if (selector === 'form') return form;
      if (selector.includes('main, [role="main"]')) return inMain ? { tagName: 'MAIN' } : null;
      if (selector.includes('nav, footer, aside')) return inNavOrFooter ? { tagName: 'NAV' } : null;
      if (selector.includes('[role="menu"]')) return inMenu ? container || { tagName: 'UL' } : null;
      if (selector.includes('li, tr, article')) return itemCard;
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
    location: { href: 'https://example.org/' },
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

test('Hard domainHint constraint eliminates links with identical text on other domains', () => {
  const mirrorLink = createMockNode({
    tagName: 'A',
    href: 'https://mirror.example.net/platform',
    innerText: 'Cloud Platform',
    inMain: true,
    rect: { left: 100, top: 100, width: 160, height: 28 },
  });
  const targetLink = createMockNode({
    tagName: 'A',
    href: 'https://www.mongodb.com/products/platform',
    innerText: 'Cloud Platform',
    inMain: true,
    rect: { left: 100, top: 160, width: 160, height: 28 },
  });

  setupDom([mirrorLink, targetLink], (_x, y) => (y < 130 ? mirrorLink : targetLink));

  const res = resolveTarget({
    role: 'link',
    accessibleName: 'Cloud Platform',
    domainHint: 'mongodb.com',
  });

  assert.equal(res.success, true);
  assert.equal(res.data.hrefDomain, 'mongodb.com');
  assert.equal(res.diagnostics.intentProfile, 'NAVIGATION_LINK');
  assert.equal(res.diagnostics.filteredOutReasons.hardConstraintDetails.domain_constraint_mismatch, 1);
});

test('Repeated menu items in separate containers resolve using container context', () => {
  const workspaceMenu = createMockNode({
    tagName: 'UL',
    role: 'menu',
    ariaLabel: 'Workspace Menu',
  });
  const accountMenu = createMockNode({
    tagName: 'UL',
    role: 'menu',
    ariaLabel: 'Account Menu',
  });

  const wsSettings = createMockNode({
    tagName: 'BUTTON',
    role: 'menuitem',
    innerText: 'Settings',
    inMenu: true,
    container: workspaceMenu,
    rect: { left: 50, top: 100, width: 140, height: 32 },
  });
  const acctSettings = createMockNode({
    tagName: 'BUTTON',
    role: 'menuitem',
    innerText: 'Settings',
    inMenu: true,
    container: accountMenu,
    rect: { left: 300, top: 100, width: 140, height: 32 },
  });

  setupDom([wsSettings, acctSettings], (x) => (x < 200 ? wsSettings : acctSettings));

  const res = resolveTarget({
    role: 'menuitem',
    accessibleName: 'Settings',
    contextDescription: 'Account Menu',
  });

  assert.equal(res.success, true);
  assert.equal(res.diagnostics.intentProfile, 'MENU_OR_OPTION');
  assert.equal(res.data.containerContext.label, 'Account Menu');
});

test('Repeated card buttons with identical labels resolve via siblingContext', () => {
  const basicCard = {
    querySelector: () => ({ innerText: 'Basic Plan' }),
  };
  const proCard = {
    querySelector: () => ({ innerText: 'Pro Plan' }),
  };

  const basicSelect = createMockNode({
    tagName: 'BUTTON',
    innerText: 'Select',
    itemCard: basicCard,
    rect: { left: 100, top: 200, width: 120, height: 36 },
  });
  const proSelect = createMockNode({
    tagName: 'BUTTON',
    innerText: 'Select',
    itemCard: proCard,
    rect: { left: 300, top: 200, width: 120, height: 36 },
  });

  setupDom([basicSelect, proSelect], (x) => (x < 200 ? basicSelect : proSelect));

  const res = resolveTarget({
    role: 'button',
    accessibleName: 'Select',
    contextDescription: 'Pro Plan',
  });

  assert.equal(res.success, true);
  assert.equal(res.data.siblingContext, 'Pro Plan');
});

test('Inputs with similar placeholders but different labels resolve via label', () => {
  const productsInput = createMockNode({
    tagName: 'INPUT',
    type: 'text',
    ariaLabel: 'Search Products',
    placeholder: 'Search...',
    rect: { left: 100, top: 100, width: 220, height: 36 },
  });
  const ordersInput = createMockNode({
    tagName: 'INPUT',
    type: 'text',
    ariaLabel: 'Search Orders',
    placeholder: 'Search...',
    rect: { left: 100, top: 180, width: 220, height: 36 },
  });

  setupDom([productsInput, ordersInput], (_x, y) => (y < 140 ? productsInput : ordersInput));

  const res = resolveTarget(
    {
      role: 'textbox',
      accessibleName: 'Search Orders',
      placeholder: 'Search...',
    },
    { resolutionContext: { intendedAction: 'TYPE' } }
  );

  assert.equal(res.success, true);
  assert.equal(res.diagnostics.intentProfile, 'TEXT_INPUT');
  assert.equal(res.data.accessibleName, 'Search Orders');
});

test('Ambiguous candidates produce concise distinguishing clarification message', () => {
  const linkA = createMockNode({
    tagName: 'A',
    href: 'https://alpha.example.org/docs',
    innerText: 'Developer Guide',
    inMain: true,
    rect: { left: 100, top: 100, width: 160, height: 28 },
  });
  const linkB = createMockNode({
    tagName: 'A',
    href: 'https://beta.example.org/docs',
    innerText: 'Developer Guide',
    inMain: true,
    rect: { left: 100, top: 160, width: 160, height: 28 },
  });

  setupDom([linkA, linkB], (_x, y) => (y < 130 ? linkA : linkB));

  const res = resolveTarget({ role: 'link', accessibleName: 'Developer Guide' });
  assert.equal(res.success, false);
  assert.equal(res.status, TARGET_STATUS.AMBIGUOUS);
  assert.match(res.error, /alpha\.example\.org\/docs/);
  assert.match(res.error, /beta\.example\.org\/docs/);
});
