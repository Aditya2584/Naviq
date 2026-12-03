import test from 'node:test';
import assert from 'node:assert/strict';

import { checkInspectableUrl } from '../src/background/tabManager.js';
import {
  ACTION_TYPES,
  checkActionSafety,
  checkElementEditability,
  validateActionSchema,
} from '../src/content/actionValidator.js';
import { ERROR_CODES } from '../src/content/actionErrors.js';

function makeMockElement({
  tagName = 'BUTTON',
  attrs = {},
  closestForm = null,
  readOnly = false,
  isContentEditable = false,
} = {}) {
  return {
    nodeType: 1,
    tagName,
    readOnly,
    isContentEditable,
    getAttribute(name) {
      return Object.prototype.hasOwnProperty.call(attrs, name) ? attrs[name] : null;
    },
    hasAttribute(name) {
      return Object.prototype.hasOwnProperty.call(attrs, name);
    },
    closest(selector) {
      if (selector === 'form') return closestForm;
      return null;
    },
  };
}

test('checkInspectableUrl allows standard http/https URLs and blocks restricted URLs', () => {
  assert.equal(checkInspectableUrl('https://www.wikipedia.org/').allowed, true);
  assert.equal(checkInspectableUrl('http://localhost:3000/').allowed, true);

  assert.equal(checkInspectableUrl('chrome://extensions').allowed, false);
  assert.equal(checkInspectableUrl('chrome-extension://abc/index.html').allowed, false);
  assert.equal(checkInspectableUrl('javascript:alert(1)').allowed, false);
  assert.equal(checkInspectableUrl('file:///C:/test.html').allowed, false);
  assert.equal(
    checkInspectableUrl('https://chromewebstore.google.com/detail/xyz').allowed,
    false
  );
  assert.equal(checkInspectableUrl('').allowed, false);
});

test('checkElementEditability blocks password inputs and readOnly fields', () => {
  const pwdInput = makeMockElement({
    tagName: 'INPUT',
    attrs: { type: 'password' },
  });
  const pwdCheck = checkElementEditability(pwdInput);
  assert.equal(pwdCheck.editable, false);
  assert.equal(pwdCheck.blocked, true);

  const textInput = makeMockElement({
    tagName: 'INPUT',
    attrs: { type: 'text' },
  });
  assert.equal(checkElementEditability(textInput).editable, true);

  const roInput = makeMockElement({
    tagName: 'INPUT',
    attrs: { type: 'text' },
    readOnly: true,
  });
  assert.equal(checkElementEditability(roInput).editable, false);
});

test('checkActionSafety enforces APPROVAL_REQUIRED for sensitive actions and blocks javascript: links', () => {
  const jsLink = makeMockElement({
    tagName: 'A',
    attrs: { href: 'javascript:void(0)' },
  });
  const jsRes = checkActionSafety(ACTION_TYPES.CLICK, jsLink, { text: 'Click' });
  assert.equal(jsRes.allowed, false);
  assert.equal(jsRes.status, ERROR_CODES.ACTION_BLOCKED);

  const checkoutBtn = makeMockElement({ tagName: 'BUTTON' });
  const checkoutRes = checkActionSafety(ACTION_TYPES.CLICK, checkoutBtn, {
    accessibleName: 'Complete Payment',
  });
  assert.equal(checkoutRes.allowed, false);
  assert.equal(checkoutRes.status, ERROR_CODES.APPROVAL_REQUIRED);

  const deleteBtn = makeMockElement({ tagName: 'BUTTON' });
  const deleteRes = checkActionSafety(ACTION_TYPES.CLICK, deleteBtn, {
    text: 'Delete Account',
  });
  assert.equal(deleteRes.allowed, false);
  assert.equal(deleteRes.status, ERROR_CODES.APPROVAL_REQUIRED);

  const normalBtn = makeMockElement({ tagName: 'BUTTON', attrs: { type: 'button' } });
  assert.equal(
    checkActionSafety(ACTION_TYPES.CLICK, normalBtn, { text: 'Next Page' }).allowed,
    true
  );
});

test('validateActionSchema validates scrollIntoView block parameter', () => {
  const valid = validateActionSchema({
    actionId: 'action-siv-1',
    type: ACTION_TYPES.SCROLL_INTO_VIEW,
    target: { elementId: 'element-2' },
    parameters: { block: 'center' },
  });
  assert.equal(valid.valid, true);

  const invalid = validateActionSchema({
    actionId: 'action-siv-2',
    type: ACTION_TYPES.SCROLL_INTO_VIEW,
    target: { elementId: 'element-2' },
    parameters: { block: 'invalid-block' },
  });
  assert.equal(invalid.valid, false);
  assert.equal(invalid.errorCode, ERROR_CODES.INVALID_PARAMETERS);
});
