import test from 'node:test';
import assert from 'node:assert/strict';

import {
  PLAN_COMPLETENESS_STATUSES,
  REQUIREMENT_STATUSES,
  evaluatePlanCompleteness,
} from '../src/services/planCompletenessService.js';
import {
  SUPPORTED_CAPABILITIES,
  UNSUPPORTED_CAPABILITIES,
  detectRequestedCapabilities,
} from '../src/services/capabilityRegistry.js';

function makeAction(overrides = {}) {
  return {
    actionId: 'act-1',
    stepNumber: 1,
    actionType: 'NAVIGATE',
    description: 'Open site',
    target: null,
    input: { url: 'https://developer.mozilla.org/' },
    preconditions: ['Tab open'],
    expectedOutcome: 'Page loads',
    verificationRequirement: 'URL matches',
    riskLevel: 'LOW',
    requiresApproval: false,
    approvalReason: null,
    status: 'PENDING',
    ...overrides,
  };
}

test('1. Navigation-only task evaluates as VALID_COMPLETE with no unsupported capabilities', () => {
  const intent = {
    originalInstruction: 'Open GitHub.',
    goal: 'Open GitHub',
    category: 'NAVIGATION',
    expectedOutcome: 'PAGE_OPENED',
    entities: [{ name: 'website', value: 'GitHub' }],
    constraints: [],
  };
  const plan = {
    planId: 'p-1',
    goal: 'Open GitHub',
    expectedFinalOutcome: 'GitHub is open',
    limitations: [],
    actions: [makeAction({ input: { url: 'https://github.com/' } })],
  };

  const res = evaluatePlanCompleteness(plan, intent, { valid: true, errors: [] });
  assert.equal(res.status, PLAN_COMPLETENESS_STATUSES.VALID_COMPLETE);
  assert.equal(res.capabilities.unsupported.length, 0);
});

test('2. Search-and-navigation task preserves search topic and marks VALID_COMPLETE', () => {
  const intent = {
    originalInstruction: 'Search MDN for Array map and open the documentation page.',
    goal: 'Find Array map docs on MDN',
    category: 'SEARCH',
    expectedOutcome: 'PAGE_OPENED',
    entities: [
      { name: 'website', value: 'MDN' },
      { name: 'topic', value: 'Array map' },
    ],
    constraints: [],
  };
  const plan = {
    planId: 'p-2',
    goal: 'Search MDN for Array map',
    expectedFinalOutcome: 'Array map documentation page is open',
    limitations: [],
    actions: [
      makeAction({ stepNumber: 1 }),
      makeAction({
        actionId: 'act-2',
        stepNumber: 2,
        actionType: 'TYPE',
        description: 'Type Array map into search',
        target: { role: 'searchbox', accessibleName: 'Search' },
        input: { text: 'Array map' },
      }),
      makeAction({
        actionId: 'act-3',
        stepNumber: 3,
        actionType: 'CLICK',
        description: 'Open Array.prototype.map() documentation',
        target: { role: 'link', accessibleName: 'Array.prototype.map()' },
        input: null,
      }),
    ],
  };

  const res = evaluatePlanCompleteness(plan, intent, { valid: true, errors: [] });
  assert.equal(res.status, PLAN_COMPLETENESS_STATUSES.VALID_COMPLETE);
});

test('3, 4 & 5. Task combining supported browser steps and unsupported extraction/output requirements evaluates as VALID_WITH_LIMITATIONS', () => {
  const intent = {
    originalInstruction:
      'Open MDN Web Docs, search for JavaScript Array map method, open the official documentation page, and extract its syntax and a simple example.',
    goal: 'Open MDN docs for JavaScript Array map method and display syntax and example',
    category: 'RESEARCH',
    expectedOutcome: 'EXTRACTED_INFORMATION',
    entities: [
      { name: 'website', value: 'MDN Web Docs' },
      { name: 'topic', value: 'JavaScript Array map method' },
      { name: 'information_target', value: 'syntax and a simple example' },
    ],
    constraints: [],
  };
  const plan = {
    planId: 'p-3',
    goal: intent.goal,
    expectedFinalOutcome: 'Official Array.prototype.map() page displayed for review',
    limitations: [],
    actions: [
      makeAction({ stepNumber: 1, description: 'Open MDN Web Docs' }),
      makeAction({
        actionId: 'act-2',
        stepNumber: 2,
        actionType: 'TYPE',
        description: 'Search for JavaScript Array map method',
        target: { role: 'searchbox', accessibleName: 'Search' },
        input: { text: 'JavaScript Array map method' },
      }),
      makeAction({
        actionId: 'act-3',
        stepNumber: 3,
        actionType: 'CLICK',
        description: 'Open official Array.prototype.map() documentation page',
        target: { role: 'link', accessibleName: 'Array.prototype.map()' },
        input: null,
      }),
      makeAction({
        actionId: 'act-4',
        stepNumber: 4,
        actionType: 'SCROLL',
        description: 'Scroll down the documentation page for review',
        target: null,
        input: { direction: 'down', amount: 500 },
      }),
    ],
  };

  const res = evaluatePlanCompleteness(plan, intent, { valid: true, errors: [] });
  assert.equal(res.status, PLAN_COMPLETENESS_STATUSES.VALID_WITH_LIMITATIONS);
  assert.equal(res.complete, true);
  assert.ok(res.capabilities.unsupported.includes(UNSUPPORTED_CAPABILITIES.STRUCTURED_INFO_EXTRACTION));
  const infoTrace = res.requirementTraceability.find((r) => r.name === 'information_target');
  assert.equal(infoTrace.status, REQUIREMENT_STATUSES.UNSUPPORTED);
  assert.ok(res.limitations.length >= 1);
});

test('Omitting supported browser topic STILL marks plan INCOMPLETE even when extraction is requested', () => {
  const intent = {
    originalInstruction: 'Open MDN, search for Array map, and extract its syntax.',
    goal: 'Search MDN for Array map',
    category: 'RESEARCH',
    expectedOutcome: 'EXTRACTED_INFORMATION',
    entities: [
      { name: 'website', value: 'MDN' },
      { name: 'topic', value: 'Array map' },
      { name: 'information_target', value: 'syntax' },
    ],
    constraints: [],
  };
  const plan = {
    planId: 'p-4',
    goal: 'Open MDN',
    expectedFinalOutcome: 'MDN open',
    limitations: [],
    actions: [makeAction({ stepNumber: 1 })], // Omitted search for Array map!
  };

  const res = evaluatePlanCompleteness(plan, intent, { valid: true, errors: [] });
  assert.equal(res.status, PLAN_COMPLETENESS_STATUSES.INCOMPLETE);
});

test('detectRequestedCapabilities distinguishes supported and unsupported capabilities', () => {
  const caps = detectRequestedCapabilities(
    'Open site, search for laptops, scroll results, compare and summarize prices'
  );
  assert.ok(caps.supported.includes(SUPPORTED_CAPABILITIES.NAVIGATION));
  assert.ok(caps.supported.includes(SUPPORTED_CAPABILITIES.TYPING));
  assert.ok(caps.supported.includes(SUPPORTED_CAPABILITIES.SCROLLING));
  assert.ok(caps.unsupported.includes(UNSUPPORTED_CAPABILITIES.DATA_COMPARISON));
  assert.ok(caps.unsupported.includes(UNSUPPORTED_CAPABILITIES.SUMMARIZATION));
});
