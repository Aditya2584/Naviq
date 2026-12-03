import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ERROR_CODES,
  createStructuredError,
} from '../src/content/actionErrors.js';
import {
  ACTION_TYPES,
  isDuplicateActionId,
  recordExecutedActionId,
  validateActionSchema,
} from '../src/content/actionValidator.js';

test('createStructuredError sets code, message, actionId, and retryable flag', () => {
  const staleErr = createStructuredError(
    ERROR_CODES.STALE_ELEMENT,
    'Element detached.',
    'action-101'
  );
  assert.equal(staleErr.code, 'STALE_ELEMENT');
  assert.equal(staleErr.message, 'Element detached.');
  assert.equal(staleErr.actionId, 'action-101');
  assert.equal(staleErr.retryable, true);

  const blockedErr = createStructuredError(
    ERROR_CODES.ACTION_BLOCKED,
    'Blocked.',
    'action-102'
  );
  assert.equal(blockedErr.retryable, false);
});

test('validateActionSchema rejects forbidden executable keys', () => {
  const res = validateActionSchema({
    actionId: 'action-bad-1',
    type: ACTION_TYPES.CLICK,
    target: { elementId: 'element-1' },
    eval: 'alert(1)',
  });
  assert.equal(res.valid, false);
  assert.equal(res.errorCode, ERROR_CODES.ACTION_BLOCKED);
});

test('validateActionSchema rejects invalid parameters for type and scroll', () => {
  const badType = validateActionSchema({
    actionId: 'action-bad-2',
    type: ACTION_TYPES.TYPE,
    target: { elementId: 'element-1' },
    parameters: { text: 12345 },
  });
  assert.equal(badType.valid, false);
  assert.equal(badType.errorCode, ERROR_CODES.INVALID_PARAMETERS);

  const badScroll = validateActionSchema({
    actionId: 'action-bad-3',
    type: ACTION_TYPES.SCROLL,
    target: null,
    parameters: { direction: 'down', amount: 50000 },
  });
  assert.equal(badScroll.valid, false);
  assert.equal(badScroll.errorCode, ERROR_CODES.INVALID_PARAMETERS);
});

test('validateActionSchema accepts valid click, type, and scroll actions', () => {
  const validClick = validateActionSchema({
    actionId: 'action-ok-1',
    type: ACTION_TYPES.CLICK,
    target: { elementId: 'element-5' },
  });
  assert.equal(validClick.valid, true);

  const validScroll = validateActionSchema({
    actionId: 'action-ok-2',
    type: ACTION_TYPES.SCROLL,
    target: null,
    parameters: { direction: 'down', amount: 500 },
  });
  assert.equal(validScroll.valid, true);
});

test('duplicate actionId tracking prevents repeated execution', () => {
  const id = `action-dup-${Date.now()}`;
  assert.equal(isDuplicateActionId(id), false);
  recordExecutedActionId(id);
  assert.equal(isDuplicateActionId(id), true);
});
