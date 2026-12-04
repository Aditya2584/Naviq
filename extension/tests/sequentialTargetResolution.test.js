import test from 'node:test';
import assert from 'node:assert/strict';

import { inspectDom } from '../src/content/domInspector.js';
import { TARGET_STATUS, resolveTarget } from '../src/content/targetResolver.js';

function createNode({
  tagName = 'INPUT',
  type = null,
  role = '',
  ariaLabel = '',
  placeholder = '',
  name = '',
  href = '',
  innerText = '',
  disabled = false,
  hidden = false,
  rect = { left: 100, top: 100, width: 200, height: 36 },
  form = null,
  inMain = false,
} = {}) {
  const attrs = new Map();
  if (type) attrs.set('type', type);
  if (role) attrs.set('role', role);
  if (ariaLabel) attrs.set('aria-label', ariaLabel);
  if (placeholder) attrs.set('placeholder', placeholder);
  if (name) attrs.set('name', name);
  if (href) attrs.set('href', href);

  const el = {
    nodeType: 1,
    tagName: tagName.toUpperCase(),
    type: type || '',
    href: href || '',
    innerText,
    disabled,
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
    closest: (sel) => {
      if (sel === 'form') return form;
      if (sel.includes('main, [role="main"]')) return inMain ? { tagName: 'MAIN' } : null;
      return null;
    },
    querySelector: () => null,
    contains: (o) => o === el,
  };
  return el;
}

function setupDom(elements, elementAtPoint = null) {
  globalThis.Node = { ELEMENT_NODE: 1 };
  globalThis.CSS = { escape: (s) => s };
  globalThis.window = {
    location: { href: 'https://docs.example.org/' },
    innerWidth: 1280,
    innerHeight: 800,
    scrollX: 0,
    scrollY: 0,
    getComputedStyle: (el) => el.style || {},
  };
  globalThis.document = {
    title: 'Docs Example',
    documentElement: { nodeType: 1, clientWidth: 1280, clientHeight: 800, style: {} },
    querySelectorAll: () => elements,
    querySelector: () => null,
    getElementById: () => null,
    elementFromPoint: (x, y) => (elementAtPoint ? elementAtPoint(x, y) : null),
  };
}

test('Search inputs: compatible text/search inputType and label fallback for guessed placeholder resolve cleanly', () => {
  const docsSearchInput = createNode({
    tagName: 'INPUT',
    type: 'search',
    role: 'searchbox',
    ariaLabel: 'Search documentation',
    placeholder: '',
    name: 'q',
  });

  setupDom([docsSearchInput], () => docsSearchInput);

  const res = resolveTarget({
    role: 'textbox',
    inputType: 'text',
    placeholder: 'Search documentation',
    category: 'text-input',
  });

  assert.equal(res.success, true);
  assert.equal(res.status, TARGET_STATUS.FOUND);
  assert.equal(res.data.accessibleName, 'Search documentation');
});

test('domInspector extracts [role="searchbox"] inputs and preserves ariaLabel on shortcut buttons', () => {
  const shortcutSearchBtn = createNode({
    tagName: 'BUTTON',
    type: 'button',
    ariaLabel: 'Search documentation',
    innerText: '/',
  });
  const ariaSearchbox = createNode({
    tagName: 'DIV',
    role: 'searchbox',
    ariaLabel: 'Filter API methods',
  });

  globalThis.Node = { ELEMENT_NODE: 1 };
  globalThis.CSS = { escape: (s) => s };
  globalThis.window = {
    location: { href: 'https://docs.example.org/' },
    getComputedStyle: (el) => el.style,
  };
  globalThis.document = {
    title: 'Docs',
    documentElement: { nodeType: 1 },
    querySelector: () => null,
    querySelectorAll: (sel) => {
      if (sel.includes('button')) return [shortcutSearchBtn];
      if (sel.includes('searchbox')) return [ariaSearchbox];
      return [];
    },
  };

  const dom = inspectDom();
  assert.equal(dom.buttons[0].text, 'Search documentation');
  assert.equal(dom.inputs[0].role, 'searchbox');
  assert.equal(dom.inputs[0].label, 'Filter API methods');
});

test('Navigation links, form controls, dynamic DOM changes, stale targets, and missing targets behave safely', () => {
  const form = createNode({ tagName: 'FORM', name: 'filter-form' });
  const submitBtn = createNode({
    tagName: 'BUTTON',
    type: 'submit',
    innerText: 'Apply Filter',
    form,
    rect: { left: 100, top: 100, width: 120, height: 36 },
  });
  const apiLink = createNode({
    tagName: 'A',
    href: 'https://docs.example.org/reference/array-map',
    innerText: 'Array.prototype.map()',
    inMain: true,
    rect: { left: 100, top: 200, width: 220, height: 28 },
  });

  setupDom([submitBtn, apiLink], (_x, y) => (y < 150 ? submitBtn : apiLink));

  const linkRes = resolveTarget({ role: 'link', accessibleName: 'Array.prototype.map()' });
  assert.equal(linkRes.success, true);
  assert.equal(linkRes.data.hrefHostname, 'docs.example.org');

  const btnRes = resolveTarget({ role: 'button', accessibleName: 'Apply Filter' });
  assert.equal(btnRes.success, true);

  // Dynamic DOM change makes element stale
  submitBtn.isConnected = false;
  const staleRes = resolveTarget({ elementId: btnRes.data.elementId });
  assert.equal(staleRes.success, false);
  assert.equal(staleRes.status, TARGET_STATUS.STALE_ELEMENT);

  // Missing target
  const missingRes = resolveTarget({ role: 'button', accessibleName: 'Nonexistent Control' });
  assert.equal(missingRes.success, false);
  assert.equal(missingRes.status, TARGET_STATUS.NOT_FOUND);
});
