/**
 * Interactive Element Detection Engine for Naviq.
 * Identifies clickable, text-entry, selection, and ARIA control elements
 * without modifying the page or reading sensitive input values.
 */

import {
  getAccessibleLabel,
  getElementContext,
  isElementEnabled,
  isElementInViewport,
  isElementObscuredInViewport,
  isElementVisible,
  normalizeText,
} from './domUtils.js';
import { identifyElement } from './elementIdentifier.js';
import {
  getObservationEpoch,
  registerElementReference,
  resetElementRegistry,
} from './elementRegistry.js';

export const DEFAULT_DETECTION_LIMITS = {
  maxElements: 150,
  maxTextLength: 120,
  maxLabelLength: 120,
};

const TEXT_INPUT_TYPES = new Set([
  'text',
  'search',
  'email',
  'tel',
  'url',
  'number',
  'password',
]);

const BUTTON_INPUT_TYPES = new Set(['button', 'submit', 'reset']);

const OTHER_CONTROL_ROLES = new Set([
  'combobox',
  'listbox',
  'option',
  'menuitem',
  'switch',
]);

const CANDIDATE_SELECTOR = [
  'button',
  'a[href]',
  'input',
  'textarea',
  'select',
  '[role="button"]',
  '[role="link"]',
  '[role="tab"]',
  '[role="textbox"]',
  '[role="searchbox"]',
  '[role="checkbox"]',
  '[role="radio"]',
  '[role="combobox"]',
  '[role="listbox"]',
  '[role="option"]',
  '[role="menuitem"]',
  '[role="switch"]',
  '[contenteditable=""]',
  '[contenteditable="true"]',
  '[contenteditable="plaintext-only"]',
  '[onclick]',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

const ARIA_ATTRS = [
  'aria-label',
  'aria-expanded',
  'aria-checked',
  'aria-selected',
  'aria-haspopup',
  'aria-controls',
  'aria-required',
  'aria-disabled',
];

function classifyElement(el) {
  const tag = el.tagName.toLowerCase();
  const role = (el.getAttribute('role') || '').toLowerCase();

  if (tag === 'input') {
    const type = (el.getAttribute('type') || 'text').toLowerCase();
    if (type === 'hidden') return null;
    if (type === 'checkbox') return 'checkbox';
    if (type === 'radio') return 'radio';
    if (BUTTON_INPUT_TYPES.has(type)) return 'clickable';
    if (TEXT_INPUT_TYPES.has(type)) return 'text-input';
    return 'other-control';
  }

  if (tag === 'textarea') return 'text-input';
  if (tag === 'select') return 'select';
  if (tag === 'button') return 'clickable';
  if (tag === 'a' && el.hasAttribute('href')) return 'clickable';

  if (role === 'checkbox') return 'checkbox';
  if (role === 'radio') return 'radio';
  if (role === 'textbox' || role === 'searchbox') return 'text-input';
  if (role === 'button' || role === 'link' || role === 'tab') return 'clickable';
  if (OTHER_CONTROL_ROLES.has(role)) return 'other-control';

  const contentEditable = el.getAttribute('contenteditable');
  if (
    contentEditable === '' ||
    contentEditable === 'true' ||
    contentEditable === 'plaintext-only'
  ) {
    return 'text-input';
  }

  // Only treat tabindex / onclick elements as clickable when they are explicitly interactive,
  // avoiding false positives on ordinary containers with click-related CSS classes.
  if (el.hasAttribute('onclick')) {
    return 'clickable';
  }

  if (el.hasAttribute('tabindex')) {
    const tabIndexVal = parseInt(el.getAttribute('tabindex') || '-1', 10);
    if (!Number.isNaN(tabIndexVal) && tabIndexVal >= 0) {
      const hasInteractiveTag = tag === 'summary' || tag === 'details';
      if (hasInteractiveTag) return 'clickable';
    }
  }

  return null;
}

function extractAriaAttributes(el) {
  const aria = {};
  for (const attr of ARIA_ATTRS) {
    const val = el.getAttribute(attr);
    if (val !== null && val !== '') {
      aria[attr] = val;
    }
  }
  return aria;
}

function extractVisibleText(el, category, maxLength) {
  if (category === 'text-input' || category === 'select') {
    return '';
  }

  if (el.tagName === 'INPUT') {
    const inputType = (el.getAttribute('type') || '').toLowerCase();
    if (BUTTON_INPUT_TYPES.has(inputType)) {
      return normalizeText(el.getAttribute('value') || '', maxLength);
    }
    return '';
  }

  return normalizeText(el.innerText || '', maxLength);
}

function extractCheckedState(el, category) {
  if (category === 'checkbox' || category === 'radio') {
    if (el.tagName === 'INPUT') {
      return Boolean(el.checked);
    }
    const ariaChecked = el.getAttribute('aria-checked');
    if (ariaChecked === 'true') return true;
    if (ariaChecked === 'false') return false;
  }

  if (el.getAttribute('role') === 'switch') {
    return el.getAttribute('aria-checked') === 'true';
  }

  return null;
}

function extractSelectedState(el) {
  const ariaSelected = el.getAttribute('aria-selected');
  if (ariaSelected === 'true') return true;
  if (ariaSelected === 'false') return false;
  if (el.tagName === 'OPTION') return Boolean(el.selected);
  return null;
}

/**
 * Detects interactive elements on the current page without modifying the DOM
 * or reading sensitive user-entered field values.
 *
 * @param {Partial<typeof DEFAULT_DETECTION_LIMITS>} [customLimits]
 * @returns {{ interactiveElements: Array<object>, summary: object }}
 */
export function detectInteractiveElements(customLimits = {}) {
  const limits = {
    ...DEFAULT_DETECTION_LIMITS,
    ...(typeof customLimits === 'object' && customLimits !== null ? customLimits : {}),
  };

  const candidates = document.querySelectorAll(CANDIDATE_SELECTOR);
  const seen = new Set();
  const interactiveElements = [];
  resetElementRegistry();
  const summary = {
    total: 0,
    clickable: 0,
    textInputs: 0,
    selects: 0,
    checkboxes: 0,
    radioButtons: 0,
    otherControls: 0,
  };

  for (const el of candidates) {
    if (interactiveElements.length >= limits.maxElements) break;
    if (seen.has(el)) continue;
    seen.add(el);

    const category = classifyElement(el);
    if (!category) continue;

    const visible = isElementVisible(el);
    if (!visible) continue;

    const enabled = isElementEnabled(el);
    const inViewport = isElementInViewport(el);
    const obscured = inViewport ? isElementObscuredInViewport(el) : false;
    const context = getElementContext(el);
    const rawRect = typeof el.getBoundingClientRect === 'function'
      ? el.getBoundingClientRect()
      : { left: 0, top: 0, width: 0, height: 0 };
    const visibleText = extractVisibleText(el, category, limits.maxTextLength);
    const accessibleLabel = getAccessibleLabel(el, limits.maxLabelLength);
    const placeholder = normalizeText(
      el.getAttribute('placeholder') || '',
      limits.maxLabelLength
    );
    const label = accessibleLabel || visibleText || placeholder || '';
    const inputType =
      el.tagName === 'INPUT'
        ? (el.getAttribute('type') || 'text').toLowerCase()
        : null;

    let hrefHostname = '';
    let hrefDomain = '';
    let hrefPath = '';
    let normalizedHref = '';
    if (el.tagName === 'A' && el.hasAttribute('href')) {
      const rawHref = el.getAttribute('href') || '';
      const resolvedHref = typeof el.href === 'string' && el.href ? el.href : rawHref;
      if (/^https?:\/\//i.test(resolvedHref)) {
        try {
          const parsedHref = new URL(resolvedHref);
          hrefHostname = parsedHref.hostname.toLowerCase();
          const hostParts = hrefHostname.replace(/^www\./, '').split('.');
          hrefDomain =
            hostParts.length >= 2
              ? hostParts.slice(-2).join('.')
              : hrefHostname;
          hrefPath = normalizeText(parsedHref.pathname || '/', 120);

          // Conservative URL normalization: preserve path segments, query params, and non-empty hash
          const normHost = hrefHostname;
          const normPath =
            parsedHref.pathname.length > 1 && parsedHref.pathname.endsWith('/')
              ? parsedHref.pathname.slice(0, -1)
              : parsedHref.pathname || '/';
          const sortedParams = [...parsedHref.searchParams.entries()].sort((a, b) =>
            a[0] === b[0] ? a[1].localeCompare(b[1]) : a[0].localeCompare(b[0])
          );
          const normSearch =
            sortedParams.length > 0
              ? `?${new URLSearchParams(sortedParams).toString()}`
              : '';
          const normHash =
            parsedHref.hash && parsedHref.hash !== '#' ? parsedHref.hash : '';
          normalizedHref = `${parsedHref.protocol}//${normHost}${normPath}${normSearch}${normHash}`;
        } catch {
          // Ignore malformed href
        }
      }
    }

    const isSubmitButton =
      (el.tagName === 'INPUT' && inputType === 'submit') ||
      (el.tagName === 'BUTTON' &&
        ((el.getAttribute('type') || '').toLowerCase() === 'submit' ||
          (!el.hasAttribute('type') && context.inForm)));

    const titleAttr = normalizeText(el.getAttribute('title') || '', limits.maxLabelLength);
    let ariaDescription = '';
    const describedBy = el.getAttribute('aria-describedby');
    if (describedBy && typeof document.getElementById === 'function') {
      ariaDescription = normalizeText(
        describedBy
          .split(/\s+/)
          .map((id) => document.getElementById(id)?.innerText || '')
          .join(' '),
        limits.maxLabelLength
      );
    }

    const elementId = `element-${interactiveElements.length + 1}`;
    const elementRecord = {
      elementId,
      tagName: el.tagName,
      category,
      label,
      text: visibleText,
      placeholder,
      title: titleAttr,
      ariaDescription,
      inputType,
      isSubmitButton,
      hrefHostname,
      hrefDomain,
      hrefPath,
      normalizedHref,
      name: normalizeText(el.getAttribute('name') || '', limits.maxLabelLength),
      role: normalizeText(el.getAttribute('role') || '', limits.maxLabelLength),
      aria: extractAriaAttributes(el),
      selector: identifyElement(el),
      visible,
      enabled,
      disabled: !enabled,
      inViewport,
      obscured,
      interactable: visible && enabled && !obscured,
      boundingRect: {
        x: Math.round(rawRect.left),
        y: Math.round(rawRect.top),
        width: Math.round(rawRect.width),
        height: Math.round(rawRect.height),
      },
      required: Boolean(el.required || el.getAttribute('aria-required') === 'true'),
      checked: extractCheckedState(el, category),
      selected: extractSelectedState(el),
      inForm: context.inForm,
      formId: context.formId,
      formName: context.formName,
      inMain: Boolean(context.inMain),
      inHeader: Boolean(context.inHeader),
      inDialog: Boolean(context.inDialog),
      inNavOrFooter: Boolean(context.inNavOrFooter),
      inSearchRegion: Boolean(context.inSearchRegion),
      inMenu: Boolean(context.inMenu),
      region: context.region || 'page',
      isIconOnly: Boolean(context.isIconOnly),
      isSearchControl: Boolean(context.isSearchControl),
      expandable: context.expandable || null,
      headingText: context.headingText || '',
      siblingContext: context.siblingContext || '',
      containerContext: context.container,
      observationEpoch: getObservationEpoch(),
    };

    registerElementReference(elementId, el, elementRecord);
    interactiveElements.push(elementRecord);

    summary.total += 1;
    if (category === 'clickable') summary.clickable += 1;
    else if (category === 'text-input') summary.textInputs += 1;
    else if (category === 'select') summary.selects += 1;
    else if (category === 'checkbox') summary.checkboxes += 1;
    else if (category === 'radio') summary.radioButtons += 1;
    else summary.otherControls += 1;
  }

  return {
    interactiveElements,
    summary,
    observationEpoch: getObservationEpoch(),
  };
}
