/**
 * Read-only DOM inspection module for Naviq.
 * Extracts structured metadata and visible elements without modifying the page
 * or reading sensitive form values, cookies, or storage.
 */

import {
  getAccessibleLabel,
  isElementVisible,
  normalizeText,
} from './domUtils.js';

export const DEFAULT_INSPECTION_LIMITS = {
  maxHeadings: 30,
  maxLinks: 50,
  maxButtons: 50,
  maxInputs: 50,
  maxForms: 20,
  maxTextSections: 20,
  maxTextLength: 240,
  maxLabelLength: 120,
};

function extractPageMetadata(limits) {
  const descriptionMeta = document.querySelector('meta[name="description"]');
  return {
    title: normalizeText(document.title || '', limits.maxLabelLength),
    url: window.location.href,
    hostname: window.location.hostname,
    description: normalizeText(
      descriptionMeta?.getAttribute('content') || '',
      limits.maxTextLength
    ),
  };
}

function extractHeadings(limits) {
  const headings = [];
  const elements = document.querySelectorAll('h1, h2, h3');

  for (const el of elements) {
    if (headings.length >= limits.maxHeadings) break;
    if (!isElementVisible(el)) continue;

    const text = normalizeText(el.innerText, limits.maxLabelLength);
    if (!text) continue;

    headings.push({
      level: el.tagName.toLowerCase(),
      text,
    });
  }

  return headings;
}

function extractTextSections(limits) {
  const sections = [];
  const seen = new Set();
  const candidates = document.querySelectorAll(
    'main p, article p, section p, main li, article li, p, blockquote'
  );

  for (const el of candidates) {
    if (sections.length >= limits.maxTextSections) break;
    if (!isElementVisible(el)) continue;

    const text = normalizeText(el.innerText, limits.maxTextLength);
    if (text.length < 20 || seen.has(text)) continue;

    seen.add(text);
    sections.push(text);
  }

  return sections;
}

function extractLinks(limits) {
  const links = [];
  const elements = document.querySelectorAll('a[href]');

  for (const el of elements) {
    if (links.length >= limits.maxLinks) break;
    if (!isElementVisible(el)) continue;

    const href = el.href;
    if (!href || (!href.startsWith('http://') && !href.startsWith('https://'))) {
      continue;
    }

    const text = normalizeText(
      el.innerText || el.getAttribute('aria-label') || el.getAttribute('title') || '',
      limits.maxLabelLength
    );
    if (!text) continue;

    links.push({ text, href });
  }

  return links;
}

function extractButtons(limits) {
  const buttons = [];
  const elements = document.querySelectorAll(
    'button, [role="button"], input[type="submit"], input[type="button"], input[type="reset"]'
  );

  for (const el of elements) {
    if (buttons.length >= limits.maxButtons) break;
    if (!isElementVisible(el)) continue;

    const rawText =
      el.tagName === 'INPUT'
        ? el.getAttribute('value') || el.getAttribute('aria-label') || ''
        : el.innerText || el.getAttribute('aria-label') || el.getAttribute('title') || '';

    const text = normalizeText(rawText, limits.maxLabelLength);
    if (!text) continue;

    buttons.push({
      text,
      type: el.getAttribute('type') || (el.tagName === 'BUTTON' ? 'button' : 'role-button'),
      disabled: Boolean(el.disabled || el.getAttribute('aria-disabled') === 'true'),
    });
  }

  return buttons;
}

function extractInputs(limits) {
  const inputs = [];
  const elements = document.querySelectorAll('input, textarea, select');

  for (const el of elements) {
    if (inputs.length >= limits.maxInputs) break;
    if (!isElementVisible(el)) continue;

    const inputType = (el.getAttribute('type') || el.tagName.toLowerCase()).toLowerCase();
    if (
      el.tagName === 'INPUT' &&
      (inputType === 'hidden' ||
        inputType === 'submit' ||
        inputType === 'button' ||
        inputType === 'reset')
    ) {
      continue;
    }

    inputs.push({
      tag: el.tagName.toLowerCase(),
      type: inputType,
      label: getAccessibleLabel(el, limits.maxLabelLength),
      placeholder: normalizeText(el.getAttribute('placeholder') || '', limits.maxLabelLength),
      name: normalizeText(el.getAttribute('name') || '', limits.maxLabelLength),
      disabled: Boolean(el.disabled || el.getAttribute('aria-disabled') === 'true'),
      required: Boolean(el.required || el.getAttribute('aria-required') === 'true'),
    });
  }

  return inputs;
}

function extractForms(limits) {
  const forms = [];
  const elements = document.querySelectorAll('form');

  for (const form of elements) {
    if (forms.length >= limits.maxForms) break;
    if (!isElementVisible(form)) continue;

    const labels = [];
    for (const labelEl of form.querySelectorAll('label')) {
      if (labels.length >= 15) break;
      const text = normalizeText(labelEl.innerText, limits.maxLabelLength);
      if (text) labels.push(text);
    }

    forms.push({
      id: normalizeText(form.id || '', limits.maxLabelLength),
      name: normalizeText(form.getAttribute('name') || '', limits.maxLabelLength),
      method: (form.getAttribute('method') || 'get').toLowerCase(),
      labels,
    });
  }

  return forms;
}

/**
 * Performs a read-only inspection of the current document DOM.
 * @param {Partial<typeof DEFAULT_INSPECTION_LIMITS>} [customLimits]
 * @returns {object}
 */
export function inspectDom(customLimits = {}) {
  const limits = {
    ...DEFAULT_INSPECTION_LIMITS,
    ...(typeof customLimits === 'object' && customLimits !== null ? customLimits : {}),
  };

  return {
    page: extractPageMetadata(limits),
    headings: extractHeadings(limits),
    text: extractTextSections(limits),
    links: extractLinks(limits),
    buttons: extractButtons(limits),
    inputs: extractInputs(limits),
    forms: extractForms(limits),
  };
}
