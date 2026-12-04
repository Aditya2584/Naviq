/**
 * Temporary element reference registry for Naviq content scripts.
 * Uses WeakRef and TTL expiration so detached or navigated DOM nodes are never retained indefinitely.
 */

import { isElementVisible } from './domUtils.js';

const REFERENCE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const registry = new Map();
let observationEpoch = 1;

export function getObservationEpoch() {
  return observationEpoch;
}

function pruneExpiredReferences(now = Date.now()) {
  for (const [id, entry] of registry.entries()) {
    if (now - entry.createdAt > REFERENCE_TTL_MS || !entry.ref.deref()?.isConnected) {
      registry.delete(id);
    }
  }
}

/**
 * Clears all stored element references (e.g., before a fresh full-page scan).
 */
export function resetElementRegistry() {
  registry.clear();
  observationEpoch += 1;
}

/**
 * Registers a live DOM element under a temporary elementId with an identity snapshot.
 * @param {string} elementId
 * @param {Element} domElement
 * @param {object} metadata
 */
export function registerElementReference(elementId, domElement, metadata) {
  if (!elementId || !domElement || domElement.nodeType !== Node.ELEMENT_NODE) return;

  pruneExpiredReferences();

  registry.set(elementId, {
    ref: new WeakRef(domElement),
    url: window.location.href,
    createdAt: Date.now(),
    observationEpoch,
    snapshot: {
      tagName: domElement.tagName,
      category: metadata.category,
      label: metadata.label || '',
      name: metadata.name || '',
      role: metadata.role || '',
    },
  });
}

/**
 * Resolves a temporary elementId against the live DOM and verifies it is not stale.
 * @param {string} elementId
 * @returns {{ status: 'FOUND' | 'NOT_FOUND' | 'STALE_ELEMENT', element: Element | null, snapshot: object | null, reason: string | null }}
 */
export function resolveElementReference(elementId, expectedEpoch = null) {
  const entry = registry.get(elementId);
  if (!entry) {
    return {
      status: 'NOT_FOUND',
      element: null,
      snapshot: null,
      reason: `No active reference found for "${elementId}".`,
    };
  }

  if (expectedEpoch !== null && expectedEpoch !== undefined && entry.observationEpoch !== expectedEpoch) {
    registry.delete(elementId);
    return {
      status: 'STALE_ELEMENT',
      element: null,
      snapshot: null,
      reason: `Reference "${elementId}" belongs to an older page observation.`,
    };
  }

  if (Date.now() - entry.createdAt > REFERENCE_TTL_MS) {
    registry.delete(elementId);
    return {
      status: 'STALE_ELEMENT',
      element: null,
      snapshot: null,
      reason: `Reference "${elementId}" has expired.`,
    };
  }

  if (entry.url !== window.location.href) {
    registry.delete(elementId);
    return {
      status: 'STALE_ELEMENT',
      element: null,
      snapshot: null,
      reason: 'Page URL changed since the element was detected.',
    };
  }

  const domElement = entry.ref.deref();
  if (!domElement || !domElement.isConnected) {
    registry.delete(elementId);
    return {
      status: 'STALE_ELEMENT',
      element: null,
      snapshot: null,
      reason: `Element "${elementId}" is no longer present in the DOM.`,
    };
  }

  if (!isElementVisible(domElement)) {
    return {
      status: 'STALE_ELEMENT',
      element: null,
      snapshot: null,
      reason: `Element "${elementId}" is no longer visible.`,
    };
  }

  const currentRole = domElement.getAttribute('role') || '';
  const currentName = domElement.getAttribute('name') || '';
  if (
    domElement.tagName !== entry.snapshot.tagName ||
    currentRole !== entry.snapshot.role ||
    currentName !== entry.snapshot.name
  ) {
    registry.delete(elementId);
    return {
      status: 'STALE_ELEMENT',
      element: null,
      snapshot: null,
      reason: `Element "${elementId}" no longer matches its original identity.`,
    };
  }

  return {
    status: 'FOUND',
    element: domElement,
    snapshot: entry.snapshot,
    observationEpoch: entry.observationEpoch,
    reason: null,
  };
}
