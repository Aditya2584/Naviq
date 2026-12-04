import test from 'node:test';
import assert from 'node:assert/strict';

import { inspectDom } from '../src/content/domInspector.js';
import { detectInteractiveElements } from '../src/content/interactiveDetector.js';
import { TARGET_STATUS, resolveTarget } from '../src/content/targetResolver.js';
import { executeAction } from '../src/content/actionExecutor.js';

function createSyntheticElement({
  tagName = 'DIV',
  id = '',
  type = '',
  role = '',
  ariaLabel = '',
  ariaExpanded = null,
  ariaControls = '',
  ariaHaspopup = '',
  placeholder = '',
  title = '',
  name = '',
  href = '',
  innerText = '',
  disabled = false,
  hidden = false,
  display = 'block',
  visibility = 'visible',
  opacity = '1',
  rect = { left: 20, top: 20, width: 180, height: 36 },
  ancestors = {},
  children = [],
  hasSvgChild = false,
  onClick = null,
  value = '',
} = {}) {
  const attrs = new Map();
  if (id) attrs.set('id', id);
  if (type) attrs.set('type', type);
  if (role) attrs.set('role', role);
  if (ariaLabel) attrs.set('aria-label', ariaLabel);
  if (ariaExpanded !== null) attrs.set('aria-expanded', ariaExpanded);
  if (ariaControls) attrs.set('aria-controls', ariaControls);
  if (ariaHaspopup) attrs.set('aria-haspopup', ariaHaspopup);
  if (placeholder) attrs.set('placeholder', placeholder);
  if (title) attrs.set('title', title);
  if (name) attrs.set('name', name);
  if (href) attrs.set('href', href);

  const listeners = new Map();

  const el = {
    nodeType: 1,
    tagName: tagName.toUpperCase(),
    id,
    type,
    href,
    innerText,
    value,
    disabled,
    hidden,
    isConnected: true,
    parentElement: null,
    classList: [],
    style: {
      display,
      visibility,
      opacity,
      overflow: 'visible',
      pointerEvents: 'auto',
      clip: 'auto',
      clipPath: 'none',
    },
    getAttribute: (k) => (attrs.has(k) ? attrs.get(k) : null),
    setAttribute: (k, v) => attrs.set(k, String(v)),
    hasAttribute: (k) => attrs.has(k),
    getBoundingClientRect: () => ({
      left: rect.left,
      top: rect.top,
      right: rect.left + rect.width,
      bottom: rect.top + rect.height,
      width: rect.width,
      height: rect.height,
    }),
    getClientRects: () => (el.style.display === 'none' || rect.width <= 0 || rect.height <= 0 ? [] : [rect]),
    closest: (sel) => {
      if (sel === 'form' && ancestors.form) return ancestors.form;
      if (sel.includes('header') && ancestors.inHeader) return { tagName: 'HEADER', getAttribute: () => null };
      if (sel.includes('dialog') && ancestors.inDialog) return { tagName: 'DIALOG', getAttribute: () => 'dialog' };
      if (sel.includes('main') && ancestors.inMain) return { tagName: 'MAIN', getAttribute: () => null };
      if (sel.includes('nav') && ancestors.inNav) return { tagName: 'NAV', getAttribute: () => null };
      if (sel.includes('footer') && ancestors.inFooter) return { tagName: 'FOOTER', getAttribute: () => null };
      if (sel.includes('[role="search"]') && ancestors.inSearchRegion) {
        return { tagName: 'SEARCH', getAttribute: () => 'search' };
      }
      if (sel.includes('[inert]') && ancestors.inert) return { tagName: 'DIV' };
      return null;
    },
    querySelector: (sel) => {
      if (sel.includes('svg') && hasSvgChild) return { tagName: 'SVG' };
      if (sel.includes('search') && children.some((c) => c.type === 'search' || c.getAttribute('role') === 'searchbox')) {
        return children.find((c) => c.type === 'search' || c.getAttribute('role') === 'searchbox');
      }
      return null;
    },
    querySelectorAll: () => [],
    contains: (other) => other === el || children.includes(other),
    scrollIntoView: () => {},
    focus: () => {
      if (globalThis.document) globalThis.document.activeElement = el;
    },
    addEventListener: (evt, fn) => {
      if (!listeners.has(evt)) listeners.set(evt, []);
      listeners.get(evt).push(fn);
    },
    removeEventListener: (evt, fn) => {
      const list = listeners.get(evt) || [];
      listeners.set(evt, list.filter((f) => f !== fn));
    },
    dispatchEvent: () => true,
    click: () => {
      for (const fn of listeners.get('click') || []) fn();
      if (typeof onClick === 'function') onClick(el);
    },
  };
  return el;
}

function setupSyntheticDom(initialElements, { url = 'https://example.test/', labelsMap = new Map() } = {}) {
  const state = {
    elements: [...initialElements],
  };

  globalThis.Node = { ELEMENT_NODE: 1 };
  globalThis.CSS = { escape: (s) => s };
  globalThis.Event = class Event {
    constructor(type, opts = {}) {
      this.type = type;
      this.bubbles = Boolean(opts.bubbles);
    }
  };
  globalThis.window = {
    location: { href: url, hostname: new URL(url).hostname },
    innerWidth: 1280,
    innerHeight: 800,
    scrollX: 0,
    scrollY: 0,
    HTMLInputElement: { prototype: {} },
    HTMLTextAreaElement: { prototype: {} },
    getComputedStyle: (el) => el.style || { display: 'block', visibility: 'visible', opacity: '1' },
  };
  globalThis.document = {
    title: 'Synthetic Test Page',
    activeElement: null,
    documentElement: { nodeType: 1, clientWidth: 1280, clientHeight: 800, style: {} },
    querySelectorAll: (sel) => {
      if (sel === 'meta[name="description"]') return [];
      if (typeof sel === 'string' && sel.startsWith('#')) {
        const targetId = sel.slice(1);
        return state.elements.filter((e) => e.id === targetId);
      }
      return state.elements;
    },
    querySelector: (sel) => {
      if (sel.startsWith('label[for="') && labelsMap.size > 0) {
        const match = sel.match(/label\[for="([^"]+)"\]/);
        if (match && labelsMap.has(match[1])) {
          return { innerText: labelsMap.get(match[1]) };
        }
      }
      return null;
    },
    getElementById: (id) => state.elements.find((e) => e.id === id) || null,
    elementFromPoint: (x, y) =>
      state.elements.find((e) => {
        if (e.style?.display === 'none' || e.hidden) return false;
        const r = e.getBoundingClientRect();
        return x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
      }) ||
      state.elements.find((e) => e.style?.display !== 'none' && !e.hidden) ||
      null,
  };

  return state;
}

test('1. Conventional visible search input resolves cleanly and grounds target', () => {
  const input = createSyntheticElement({
    tagName: 'INPUT',
    id: 'site-search',
    type: 'search',
    placeholder: 'Search articles',
    name: 'q',
    ancestors: { inHeader: true, inSearchRegion: true },
  });
  setupSyntheticDom([input]);

  const obs = inspectDom();
  assert.equal(obs.searchInterfaces.hasVisibleSearchInput, true);
  assert.equal(obs.searchInterfaces.visibleSearchInputs.length, 1);

  const res = resolveTarget(
    { role: 'searchbox', placeholder: 'Search', category: 'text-input' },
    { resolutionContext: { intendedAction: 'TYPE', actionDescription: 'Type query into search box' } }
  );
  assert.equal(res.success, true);
  assert.equal(res.status, TARGET_STATUS.FOUND);
  assert.equal(res.groundedTarget.elementId, res.data.elementId);
  assert.equal(res.groundedTarget.intentKind, 'SEARCH_INPUT');
});

test('2. Search input identified through accessible label (without placeholder) resolves via semantic search grounding', () => {
  const input = createSyntheticElement({
    tagName: 'INPUT',
    id: 'doc-finder',
    type: 'search',
    role: 'searchbox',
    placeholder: '',
    name: 'query',
    ancestors: { inSearchRegion: true },
  });
  const labelsMap = new Map([['doc-finder', 'Find documentation']]);
  setupSyntheticDom([input], { labelsMap });

  const res = resolveTarget(
    { category: 'text-input', placeholder: 'Search' },
    { resolutionContext: { intendedAction: 'TYPE', actionDescription: 'Enter search term' } }
  );

  assert.equal(res.success, true);
  assert.equal(res.status, TARGET_STATUS.FOUND);
  assert.equal(res.data.accessibleName, 'Find documentation');
  assert.equal(res.groundedTarget.intentKind, 'SEARCH_INPUT');
});

test('3. Icon-only search trigger is discovered when no input is visible, and clicking reveals search dialog', () => {
  let state;
  const dialogInput = createSyntheticElement({
    tagName: 'INPUT',
    id: 'modal-search-input',
    type: 'search',
    ariaLabel: 'Search site',
    display: 'none',
    hidden: true,
    ancestors: { inDialog: true, inSearchRegion: true },
  });
  const searchDialog = createSyntheticElement({
    tagName: 'DIALOG',
    id: 'search-modal',
    role: 'dialog',
    ariaLabel: 'Search',
    display: 'none',
    hidden: true,
    children: [dialogInput],
  });
  const iconTrigger = createSyntheticElement({
    tagName: 'BUTTON',
    id: 'open-search-btn',
    type: 'button',
    ariaLabel: 'Search',
    ariaHaspopup: 'dialog',
    ariaExpanded: 'false',
    hasSvgChild: true,
    innerText: '',
    ancestors: { inHeader: true },
    onClick: () => {
      iconTrigger.setAttribute('aria-expanded', 'true');
      searchDialog.hidden = false;
      searchDialog.style.display = 'block';
      dialogInput.hidden = false;
      dialogInput.style.display = 'block';
    },
  });

  state = setupSyntheticDom([iconTrigger, searchDialog, dialogInput]);

  // Step A: Observe before clicking trigger
  const beforeObs = inspectDom();
  assert.equal(beforeObs.searchInterfaces.hasVisibleSearchInput, false);
  assert.equal(beforeObs.searchInterfaces.searchTriggers.length, 1);
  assert.equal(beforeObs.searchInterfaces.searchTriggers[0].isIconOnly, true);

  // Step B: Grounding a TYPE search input discovers the trigger instead of guessing
  const searchRes = resolveTarget(
    { category: 'text-input', placeholder: 'Search input' },
    { resolutionContext: { intendedAction: 'TYPE', actionDescription: 'Search for topic' } }
  );
  assert.equal(searchRes.success, false);
  assert.equal(searchRes.status, TARGET_STATUS.NOT_FOUND);
  assert.equal(searchRes.diagnostics.discovery.available, true);
  assert.equal(searchRes.diagnostics.discovery.strategy, 'CLICK_SEARCH_TRIGGER');

  // Step C: Execute the grounded discovery click action
  globalThis.document.elementFromPoint = () => iconTrigger;
  const clickResult = executeAction({
    actionId: 'act-discover-1',
    type: 'click',
    target: searchRes.diagnostics.discovery.suggestedAction.target,
  });
  assert.equal(clickResult.success, true);

  // Step D: Re-observe and ground the newly revealed search input in the dialog
  const afterObs = inspectDom();
  assert.equal(afterObs.searchInterfaces.hasVisibleSearchInput, true);
  assert.equal(afterObs.searchInterfaces.openSearchDialogs, 1);

  globalThis.document.elementFromPoint = () => dialogInput;
  const revealedRes = resolveTarget(
    { category: 'text-input', placeholder: 'Search' },
    { resolutionContext: { intendedAction: 'TYPE', actionDescription: 'Type search query' } }
  );
  assert.equal(revealedRes.success, true);
  assert.equal(revealedRes.data.accessibleName, 'Search site');
  assert.equal(revealedRes.groundedTarget.region, 'dialog');
});

test('4. Expandable header search interface transitions from collapsed trigger to visible input', () => {
  const headerInput = createSyntheticElement({
    tagName: 'INPUT',
    id: 'header-expand-input',
    type: 'text',
    ariaLabel: 'Search header',
    display: 'none',
    hidden: true,
    ancestors: { inHeader: true, inSearchRegion: true },
  });
  const toggleBtn = createSyntheticElement({
    tagName: 'BUTTON',
    id: 'header-search-toggle',
    type: 'button',
    ariaLabel: 'Toggle search',
    ariaExpanded: 'false',
    ariaControls: 'header-expand-input',
    ancestors: { inHeader: true },
    onClick: () => {
      toggleBtn.setAttribute('aria-expanded', 'true');
      headerInput.hidden = false;
      headerInput.style.display = 'block';
    },
  });

  setupSyntheticDom([toggleBtn, headerInput]);
  globalThis.document.elementFromPoint = () => toggleBtn;

  const firstAttempt = resolveTarget(
    { category: 'text-input', accessibleName: 'Search' },
    { resolutionContext: { intendedAction: 'TYPE', actionDescription: 'Search docs' } }
  );
  assert.equal(firstAttempt.diagnostics.discovery.available, true);
  assert.equal(firstAttempt.diagnostics.discovery.trigger.accessibleName, 'Toggle search');

  const clickRes = executeAction({
    actionId: 'act-expand-1',
    type: 'click',
    target: firstAttempt.diagnostics.discovery.suggestedAction.target,
  });
  assert.equal(clickRes.success, true);

  globalThis.document.elementFromPoint = () => headerInput;
  const secondAttempt = resolveTarget(
    { category: 'text-input', accessibleName: 'Search' },
    { resolutionContext: { intendedAction: 'TYPE', actionDescription: 'Search docs' } }
  );
  assert.equal(secondAttempt.success, true);
  assert.equal(secondAttempt.data.accessibleName, 'Search header');
});

test('5. Multiple search inputs with different purposes are distinguished by context or flagged ambiguous when generic', () => {
  const repoSearch = createSyntheticElement({
    tagName: 'INPUT',
    id: 'repo-search',
    type: 'search',
    ariaLabel: 'Search repositories',
    name: 'q',
    ancestors: { inHeader: true, inSearchRegion: true },
  });
  const issueSearch = createSyntheticElement({
    tagName: 'INPUT',
    id: 'issue-search',
    type: 'search',
    ariaLabel: 'Search issues',
    name: 'issue_q',
    rect: { left: 20, top: 140, width: 200, height: 36 },
    ancestors: { inMain: true, inSearchRegion: true },
  });
  setupSyntheticDom([repoSearch, issueSearch]);

  // Specific context resolves unambiguously
  const specific = resolveTarget(
    { category: 'text-input', accessibleName: 'Search issues', contextDescription: 'main' },
    { resolutionContext: { intendedAction: 'TYPE' } }
  );
  assert.equal(specific.success, true);
  assert.equal(specific.data.accessibleName, 'Search issues');

  // Generic target when two distinct search inputs are equally plausible is flagged AMBIGUOUS (never guessed arbitrarily)
  const generic = resolveTarget(
    { category: 'text-input', accessibleName: 'Search' },
    { resolutionContext: { intendedAction: 'TYPE' } }
  );
  assert.equal(generic.success, false);
  assert.equal(generic.status, TARGET_STATUS.AMBIGUOUS);
  assert.equal(generic.candidates.length, 2);
});

test('6. Hidden or responsive search controls are excluded from interaction while visible control is selected', () => {
  const hiddenMobileInput = createSyntheticElement({
    tagName: 'INPUT',
    id: 'mobile-search',
    type: 'search',
    ariaLabel: 'Search',
    display: 'none',
    hidden: true,
    ancestors: { inSearchRegion: true },
  });
  const desktopInput = createSyntheticElement({
    tagName: 'INPUT',
    id: 'desktop-search',
    type: 'search',
    ariaLabel: 'Search',
    ancestors: { inHeader: true, inSearchRegion: true },
  });
  setupSyntheticDom([hiddenMobileInput, desktopInput]);

  const res = resolveTarget(
    { category: 'text-input', accessibleName: 'Search' },
    { resolutionContext: { intendedAction: 'TYPE' } }
  );
  assert.equal(res.success, true);
  assert.equal(res.data.selector.value, 'desktop-search');
});

test('7. Dynamically rendered search interface appears after DOM update and resolves cleanly', () => {
  const placeholderBtn = createSyntheticElement({
    tagName: 'BUTTON',
    id: 'load-app',
    innerText: 'Home',
  });
  const state = setupSyntheticDom([placeholderBtn]);

  const before = resolveTarget(
    { category: 'text-input', placeholder: 'Search' },
    { resolutionContext: { intendedAction: 'TYPE' } }
  );
  assert.equal(before.success, false);
  assert.equal(before.diagnostics.discovery.reason, 'NO_SEARCH_INTERFACE');

  // Simulate SPA rendering a search input asynchronously
  const dynamicInput = createSyntheticElement({
    tagName: 'INPUT',
    id: 'spa-search',
    type: 'search',
    placeholder: 'Search catalog',
    ancestors: { inSearchRegion: true },
  });
  state.elements.push(dynamicInput);

  const after = resolveTarget(
    { category: 'text-input', placeholder: 'Search' },
    { resolutionContext: { intendedAction: 'TYPE' } }
  );
  assert.equal(after.success, true);
  assert.equal(after.data.placeholder, 'Search catalog');
});

test('8. Multiple equally plausible non-search target candidates trigger AMBIGUOUS instead of arbitrary selection', () => {
  const btn1 = createSyntheticElement({
    tagName: 'BUTTON',
    id: 'save-primary',
    innerText: 'Continue',
    ancestors: { inMain: true },
  });
  const btn2 = createSyntheticElement({
    tagName: 'BUTTON',
    id: 'save-secondary',
    innerText: 'Continue',
    rect: { left: 220, top: 20, width: 120, height: 36 },
    ancestors: { inMain: true },
  });
  setupSyntheticDom([btn1, btn2]);

  const res = resolveTarget({ role: 'button', text: 'Continue', category: 'clickable' });
  assert.equal(res.success, false);
  assert.equal(res.status, TARGET_STATUS.AMBIGUOUS);
  assert.equal(res.candidates.length, 2);
});

test('9. Stale target after navigation or DOM replacement is rejected safely', () => {
  const input = createSyntheticElement({
    tagName: 'INPUT',
    id: 'ephemeral-input',
    type: 'search',
    placeholder: 'Search',
  });
  setupSyntheticDom([input], { url: 'https://example.test/page-1' });

  const resolved = resolveTarget({ category: 'text-input', placeholder: 'Search' });
  assert.equal(resolved.success, true);
  const { elementId, observationEpoch } = resolved.groundedTarget;

  // Case A: URL navigation invalidates reference
  globalThis.window.location.href = 'https://example.test/page-2';
  const staleAfterNav = resolveTarget({ elementId });
  assert.equal(staleAfterNav.success, false);
  assert.equal(staleAfterNav.status, TARGET_STATUS.STALE_ELEMENT);

  // Case B: New observation epoch invalidates old epoch reference
  globalThis.window.location.href = 'https://example.test/page-1';
  detectInteractiveElements(); // advances epoch
  const staleAfterEpoch = resolveTarget(
    { elementId },
    { expectedObservationEpoch: observationEpoch }
  );
  assert.equal(staleAfterEpoch.success, false);
});

test('10. No search interface available reports NO_SEARCH_INTERFACE honestly', () => {
  const navLink = createSyntheticElement({
    tagName: 'A',
    id: 'about-link',
    href: 'https://example.test/about',
    innerText: 'About Us',
  });
  setupSyntheticDom([navLink]);

  const obs = inspectDom();
  assert.equal(obs.searchInterfaces.hasVisibleSearchInput, false);
  assert.equal(obs.searchInterfaces.searchTriggers.length, 0);

  const res = resolveTarget(
    { category: 'text-input', placeholder: 'Search' },
    { resolutionContext: { intendedAction: 'TYPE', actionDescription: 'Search site' } }
  );
  assert.equal(res.success, false);
  assert.equal(res.status, TARGET_STATUS.NOT_FOUND);
  assert.equal(res.diagnostics.discovery.available, false);
  assert.equal(res.diagnostics.discovery.reason, 'NO_SEARCH_INTERFACE');
});

test('11. Non-search task target resolution is not regressed', () => {
  const emailInput = createSyntheticElement({
    tagName: 'INPUT',
    id: 'email-field',
    type: 'email',
    placeholder: 'Enter your email',
    name: 'email',
  });
  const submitBtn = createSyntheticElement({
    tagName: 'BUTTON',
    id: 'submit-btn',
    type: 'submit',
    innerText: 'Sign in',
  });
  setupSyntheticDom([emailInput, submitBtn]);

  const emailRes = resolveTarget({
    category: 'text-input',
    inputType: 'email',
    placeholder: 'Enter your email',
  });
  assert.equal(emailRes.success, true);
  assert.equal(emailRes.data.selector.value, 'email-field');
  assert.equal(emailRes.groundedTarget.intentKind, 'GENERAL');

  const btnRes = resolveTarget({ role: 'button', text: 'Sign in', category: 'clickable' });
  assert.equal(btnRes.success, true);
  assert.equal(btnRes.data.selector.value, 'submit-btn');
});
