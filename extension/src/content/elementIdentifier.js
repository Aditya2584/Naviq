/**
 * Reusable element identification utility for Naviq.
 * Generates verified selectors using a deterministic priority strategy.
 */

import { getAccessibleLabel } from './domUtils.js';

const TEST_ID_ATTRIBUTES = ['data-testid', 'data-test', 'data-cy', 'data-qa'];
const GENERATED_CLASS_PATTERN =
  /^(css-|sc-|jsx-|emotion-|_|[a-z]{1,3}-[a-f0-9]{4,}|.*[0-9]{5,})/i;

function isUniqueSelector(selector) {
  if (!selector) return false;
  try {
    return document.querySelectorAll(selector).length === 1;
  } catch {
    return false;
  }
}

function escapeAttrValue(value) {
  return String(value).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function buildCssPathSegment(el) {
  const tag = el.tagName.toLowerCase();

  if (el.id && isUniqueSelector(`#${CSS.escape(el.id)}`)) {
    return `#${CSS.escape(el.id)}`;
  }

  const stableClasses = Array.from(el.classList || [])
    .filter((cls) => cls.length >= 2 && cls.length <= 32 && !GENERATED_CLASS_PATTERN.test(cls))
    .slice(0, 2)
    .map((cls) => `.${CSS.escape(cls)}`)
    .join('');

  if (stableClasses) {
    return `${tag}${stableClasses}`;
  }

  const parent = el.parentElement;
  if (!parent) return tag;

  const sameTagSiblings = Array.from(parent.children).filter(
    (child) => child.tagName === el.tagName
  );
  if (sameTagSiblings.length > 1) {
    const index = sameTagSiblings.indexOf(el) + 1;
    return `${tag}:nth-of-type(${index})`;
  }

  return tag;
}

function buildCssFallback(el) {
  const segments = [];
  let current = el;
  let depth = 0;

  while (current && current.nodeType === Node.ELEMENT_NODE && depth < 6) {
    const segment = buildCssPathSegment(current);
    segments.unshift(segment);

    const candidate = segments.join(' > ');
    if (isUniqueSelector(candidate)) {
      return { strategy: 'css', value: candidate, unique: true };
    }

    if (segment.startsWith('#') || current.tagName === 'BODY') {
      break;
    }

    current = current.parentElement;
    depth += 1;
  }

  return null;
}

function buildDomPositionFallback(el) {
  const segments = [];
  let current = el;

  while (current && current.nodeType === Node.ELEMENT_NODE) {
    const tag = current.tagName.toLowerCase();
    if (tag === 'html') break;

    const parent = current.parentElement;
    if (parent) {
      const sameTagSiblings = Array.from(parent.children).filter(
        (child) => child.tagName === current.tagName
      );
      if (sameTagSiblings.length > 1) {
        const index = sameTagSiblings.indexOf(current) + 1;
        segments.unshift(`${tag}:nth-of-type(${index})`);
      } else {
        segments.unshift(tag);
      }
    } else {
      segments.unshift(tag);
    }

    if (tag === 'body') break;
    current = parent;
  }

  const path = segments.join(' > ');
  return {
    strategy: 'dom-position',
    value: path,
    unique: isUniqueSelector(path),
  };
}

/**
 * Generates a verified element identifier following the priority order:
 * 1. Unique ID
 * 2. Unique name
 * 3. Unique test attribute (data-testid, data-test, data-cy, data-qa)
 * 4. Accessible label
 * 5. ARIA attributes
 * 6. CSS selector fallback
 * 7. DOM position fallback
 *
 * @param {Element} el
 * @returns {{ strategy: string, value: string, unique: boolean }}
 */
export function identifyElement(el) {
  const tag = el.tagName.toLowerCase();

  // 1. Unique ID attribute
  if (el.id) {
    const idSelector = `#${CSS.escape(el.id)}`;
    if (isUniqueSelector(idSelector)) {
      return { strategy: 'id', value: el.id, unique: true };
    }
  }

  // 2. Unique name attribute
  const nameAttr = el.getAttribute('name');
  if (nameAttr) {
    const nameSelector = `${tag}[name="${escapeAttrValue(nameAttr)}"]`;
    if (isUniqueSelector(nameSelector)) {
      return { strategy: 'name', value: nameSelector, unique: true };
    }
  }

  // 3. Unique data-testid or equivalent test attribute
  for (const attr of TEST_ID_ATTRIBUTES) {
    const attrVal = el.getAttribute(attr);
    if (attrVal) {
      const testSelector = `[${attr}="${escapeAttrValue(attrVal)}"]`;
      if (isUniqueSelector(testSelector)) {
        return { strategy: attr, value: testSelector, unique: true };
      }
    }
  }

  // 4. Accessible label / aria-label uniqueness
  const ariaLabel = el.getAttribute('aria-label');
  if (ariaLabel) {
    const labelSelector = `${tag}[aria-label="${escapeAttrValue(ariaLabel)}"]`;
    if (isUniqueSelector(labelSelector)) {
      return { strategy: 'label', value: labelSelector, unique: true };
    }
  }

  const accessibleLabel = getAccessibleLabel(el, 120);
  if (accessibleLabel && el.id) {
    const explicitForSelector = `label[for="${CSS.escape(el.id)}"]`;
    if (isUniqueSelector(explicitForSelector)) {
      return { strategy: 'label', value: accessibleLabel, unique: false };
    }
  }

  // 5. Relevant ARIA attributes
  const role = el.getAttribute('role');
  if (role) {
    const ariaControls = el.getAttribute('aria-controls');
    if (ariaControls) {
      const ariaSelector = `${tag}[role="${escapeAttrValue(role)}"][aria-controls="${escapeAttrValue(ariaControls)}"]`;
      if (isUniqueSelector(ariaSelector)) {
        return { strategy: 'aria', value: ariaSelector, unique: true };
      }
    }
  }

  // 6. CSS selector fallback
  const cssFallback = buildCssFallback(el);
  if (cssFallback) {
    return cssFallback;
  }

  // 7. DOM position last resort
  return buildDomPositionFallback(el);
}
