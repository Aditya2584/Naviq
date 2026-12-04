import test from 'node:test';
import assert from 'node:assert/strict';

import { TARGET_STATUS, resolveTarget } from '../src/content/targetResolver.js';

function makeMockEl({
  tagName = 'BUTTON',
  type = null,
  role = '',
  id = '',
  name = '',
  href = '',
  ariaLabel = '',
  placeholder = '',
  title = '',
  value = '',
  innerText = '',
  disabled = false,
  hidden = false,
  rect = { left: 100, top: 100, width: 140, height: 36 },
  style = {},
  parentElement = null,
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
  if (placeholder) attrs.set('placeholder', placeholder);
  if (title) attrs.set('title', title);
  if (value) attrs.set('value', value);

  const el = {
    nodeType: 1,
    tagName: tagName.toUpperCase(),
    id,
    type: type || '',
    href: href || '',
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
      if (selector.includes('main, [role="main"]')) {
        return inMain ? { tagName: 'MAIN' } : null;
      }
      if (selector.includes('nav, footer, aside')) {
        return inNavOrFooter ? { tagName: 'NAV' } : null;
      }
      if (selector.includes('dialog')) {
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
  };
  return el;
}

function setupDom({ elements = [], elementAtPoint = null } = {}) {
  globalThis.Node = { ELEMENT_NODE: 1 };
  globalThis.CSS = { escape: (s) => s };
  globalThis.window = {
    location: { href: 'https://example.org/search' },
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

test('Regression: Node.js search-result links do not tie at 88%; official root domain in main resolves cleanly', () => {
  const officialNode = makeMockEl({
    tagName: 'A',
    href: 'https://nodejs.org/',
    innerText: 'Node.js — Run JavaScript Everywhere',
    inMain: true,
    rect: { left: 100, top: 180, width: 320, height: 28 },
  });
  const downloadNode = makeMockEl({
    tagName: 'A',
    href: 'https://nodejs.org/en/download',
    innerText: 'Download | Node.js',
    inMain: true,
    rect: { left: 100, top: 240, width: 220, height: 24 },
  });
  const wikiNode = makeMockEl({
    tagName: 'A',
    href: 'https://en.wikipedia.org/wiki/Node.js',
    innerText: 'Node.js - Wikipedia',
    inMain: true,
    rect: { left: 100, top: 320, width: 220, height: 24 },
  });
  const w3Node = makeMockEl({
    tagName: 'A',
    href: 'https://www.w3schools.com/nodejs/',
    innerText: 'Node.js Tutorial - Learn Node.js - W3Schools',
    inMain: true,
    rect: { left: 100, top: 400, width: 340, height: 24 },
  });

  setupDom({
    elements: [wikiNode, w3Node, downloadNode, officialNode],
    elementAtPoint: (_x, y) => {
      if (y < 210) return officialNode;
      if (y < 280) return downloadNode;
      if (y < 360) return wikiNode;
      return w3Node;
    },
  });

  const res = resolveTarget(
    {
      role: 'link',
      accessibleName: 'Node.js',
      contextDescription: 'Open the official Node.js website',
    },
    {
      resolutionContext: {
        intendedAction: 'CLICK',
        expectedOutcome: 'Navigate to the official Node.js website',
        originalInstruction: 'Search for Node.js and open the official Node.js website',
      },
    }
  );

  assert.equal(res.success, true);
  assert.equal(res.status, TARGET_STATUS.FOUND);
  assert.equal(res.data.hrefHostname, 'nodejs.org');
  assert.ok(res.diagnostics.ranking[0].confidence > res.diagnostics.ranking[1].confidence);
});

test('Similar text with different semantic roles resolves the requested role only', () => {
  const settingsLink = makeMockEl({
    tagName: 'A',
    href: 'https://example.org/settings',
    innerText: 'Settings',
    rect: { left: 100, top: 100, width: 90, height: 24 },
  });
  const settingsButton = makeMockEl({
    tagName: 'BUTTON',
    innerText: 'Settings',
    rect: { left: 250, top: 100, width: 90, height: 32 },
  });

  setupDom({
    elements: [settingsLink, settingsButton],
    elementAtPoint: (x) => (x < 200 ? settingsLink : settingsButton),
  });

  const res = resolveTarget({ role: 'link', accessibleName: 'Settings' });
  assert.equal(res.success, true);
  assert.equal(res.data.tagName, 'A');
  assert.equal(res.diagnostics.filteredOutReasons.contradiction, 1);
});

test('Different links inside separate containers resolve using containerRole', () => {
  const navContainer = makeMockEl({ tagName: 'NAV', role: 'navigation' });
  const mainContainer = makeMockEl({ tagName: 'MAIN', role: 'main' });

  const navDocs = makeMockEl({
    tagName: 'A',
    href: 'https://example.org/docs',
    innerText: 'Documentation',
    inNavOrFooter: true,
    container: navContainer,
    rect: { left: 50, top: 20, width: 120, height: 24 },
  });
  const mainDocs = makeMockEl({
    tagName: 'A',
    href: 'https://example.org/docs/getting-started',
    innerText: 'Documentation',
    inMain: true,
    container: mainContainer,
    rect: { left: 200, top: 300, width: 120, height: 24 },
  });

  setupDom({
    elements: [navDocs, mainDocs],
    elementAtPoint: (_x, y) => (y < 100 ? navDocs : mainDocs),
  });

  const res = resolveTarget({
    role: 'link',
    accessibleName: 'Documentation',
    containerRole: 'main',
  });

  assert.equal(res.success, true);
  assert.equal(res.data.inMain, true);
});

test('Inputs with labels and placeholders resolve uniquely without password/value leakage in diagnostics', () => {
  const emailInput = makeMockEl({
    tagName: 'INPUT',
    type: 'email',
    name: 'user_email',
    placeholder: 'Enter your work email',
    value: 'secret@example.com',
    rect: { left: 100, top: 150, width: 250, height: 36 },
  });
  const searchInput = makeMockEl({
    tagName: 'INPUT',
    type: 'search',
    name: 'q',
    placeholder: 'Search documentation',
    rect: { left: 100, top: 40, width: 250, height: 36 },
  });

  setupDom({
    elements: [searchInput, emailInput],
    elementAtPoint: (_x, y) => (y < 100 ? searchInput : emailInput),
  });

  const res = resolveTarget({
    role: 'textbox',
    placeholder: 'Enter your work email',
    inputType: 'email',
  });

  assert.equal(res.success, true);
  assert.equal(res.data.inputType, 'email');
  assert.equal(JSON.stringify(res.diagnostics).includes('secret@example.com'), false);
});

test('Natural-language target description matches DOM label via token overlap', () => {
  const signInBtn = makeMockEl({
    tagName: 'BUTTON',
    innerText: 'Sign in to Account',
    rect: { left: 100, top: 200, width: 160, height: 36 },
  });

  setupDom({ elements: [signInBtn], elementAtPoint: () => signInBtn });

  const res = resolveTarget({
    role: 'button',
    accessibleName: 'account sign in button',
  });

  assert.equal(res.success, true);
  assert.equal(res.data.accessibleName, 'Sign in to Account');
});

test('Navigation link with explicit domainHint constraint resolves matching destination', () => {
  const docsMirror = makeMockEl({
    tagName: 'A',
    href: 'https://mirror.example.net/react',
    innerText: 'React Reference',
    inMain: true,
    rect: { left: 100, top: 150, width: 160, height: 24 },
  });
  const officialReact = makeMockEl({
    tagName: 'A',
    href: 'https://react.dev/',
    innerText: 'React Reference',
    inMain: true,
    rect: { left: 100, top: 220, width: 160, height: 24 },
  });

  setupDom({
    elements: [docsMirror, officialReact],
    elementAtPoint: (_x, y) => (y < 180 ? docsMirror : officialReact),
  });

  const res = resolveTarget({
    role: 'link',
    accessibleName: 'React Reference',
    domainHint: 'react.dev',
  });

  assert.equal(res.success, true);
  assert.equal(res.data.hrefHostname, 'react.dev');
});

test('Missing targets and poor-quality targets report NOT_FOUND with distinct diagnostic reasons', () => {
  const unrelated = makeMockEl({
    tagName: 'BUTTON',
    innerText: 'Cancel',
    rect: { left: 100, top: 100, width: 90, height: 36 },
  });
  setupDom({ elements: [unrelated], elementAtPoint: () => unrelated });

  const missing = resolveTarget({ role: 'button', accessibleName: 'Checkout Now' });
  assert.equal(missing.success, false);
  assert.equal(missing.status, TARGET_STATUS.NOT_FOUND);
  assert.equal(missing.diagnostics.ambiguityDecision.reason, 'NO_MATCHING_CANDIDATES');
});
