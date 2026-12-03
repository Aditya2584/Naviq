/**
 * Shared read-only DOM utility helpers for Naviq content scripts.
 */

export const NON_CONTENT_TAGS = new Set([
  'SCRIPT',
  'STYLE',
  'NOSCRIPT',
  'TEMPLATE',
  'SVG',
  'META',
  'LINK',
]);

export function normalizeText(value, maxLength) {
  if (typeof value !== 'string') return '';
  const collapsed = value.replace(/\s+/g, ' ').trim();
  if (!collapsed) return '';
  if (maxLength && collapsed.length > maxLength) {
    return `${collapsed.slice(0, maxLength - 1)}…`;
  }
  return collapsed;
}

/**
 * Checks whether an element is connected, non-hidden, not inside a hidden/inert ancestor,
 * and has a non-empty bounding rectangle.
 * @param {Element} el
 * @returns {boolean}
 */
export function isElementVisible(el) {
  if (!el || el.nodeType !== Node.ELEMENT_NODE || !el.isConnected) return false;
  if (NON_CONTENT_TAGS.has(el.tagName)) return false;
  if (el.hidden || el.getAttribute('aria-hidden') === 'true') return false;
  if (el.tagName === 'INPUT' && el.type?.toLowerCase() === 'hidden') return false;

  if (el.closest('[inert], [hidden], [aria-hidden="true"]')) {
    return false;
  }

  const style = window.getComputedStyle(el);
  if (
    style.display === 'none' ||
    style.visibility === 'hidden' ||
    parseFloat(style.opacity) === 0
  ) {
    return false;
  }

  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) {
    return false;
  }

  return el.getClientRects().length > 0;
}

/**
 * Checks whether an element is enabled and not blocked by disabled/inert state.
 * @param {Element} el
 * @returns {boolean}
 */
export function isElementEnabled(el) {
  if (!el || el.nodeType !== Node.ELEMENT_NODE) return false;
  if (el.disabled === true) return false;
  if (el.getAttribute('aria-disabled') === 'true') return false;
  if (el.closest('[inert]')) return false;

  const disabledFieldset = el.closest('fieldset[disabled]');
  if (disabledFieldset) {
    const firstLegend = disabledFieldset.querySelector('legend');
    if (!firstLegend || !firstLegend.contains(el)) {
      return false;
    }
  }

  const style = window.getComputedStyle(el);
  if (style.pointerEvents === 'none') return false;

  return true;
}

/**
 * Resolves the accessible name / label for an element without reading sensitive input values.
 * @param {Element} el
 * @param {number} maxLength
 * @returns {string}
 */
export function getAccessibleLabel(el, maxLength = 120) {
  if (!el) return '';

  const ariaLabel = el.getAttribute('aria-label');
  if (ariaLabel) return normalizeText(ariaLabel, maxLength);

  const labelledBy = el.getAttribute('aria-labelledby');
  if (labelledBy) {
    const labelText = labelledBy
      .split(/\s+/)
      .map((id) => document.getElementById(id)?.innerText || '')
      .join(' ');
    const normalized = normalizeText(labelText, maxLength);
    if (normalized) return normalized;
  }

  if (el.id) {
    try {
      const explicitLabel = document.querySelector(
        `label[for="${CSS.escape(el.id)}"]`
      );
      if (explicitLabel) {
        const normalized = normalizeText(explicitLabel.innerText, maxLength);
        if (normalized) return normalized;
      }
    } catch {
      // Ignore invalid selector edge cases
    }
  }

  const wrappingLabel = el.closest('label');
  if (wrappingLabel) {
    const normalized = normalizeText(wrappingLabel.innerText, maxLength);
    if (normalized) return normalized;
  }

  const title = el.getAttribute('title');
  if (title) return normalizeText(title, maxLength);

  return '';
}
