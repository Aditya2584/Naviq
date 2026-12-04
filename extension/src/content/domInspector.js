/**
 * Read-only DOM inspection module for Naviq.
 * Extracts structured metadata and visible elements without modifying the page
 * or reading sensitive form values, cookies, or storage.
 */

import {
  getAccessibleLabel,
  getElementContext,
  isElementEnabled,
  isElementVisible,
  normalizeText,
} from './domUtils.js';
import { getObservationEpoch } from './elementRegistry.js';

export const DEFAULT_INSPECTION_LIMITS = {
  maxHeadings: 30,
  maxLinks: 50,
  maxButtons: 50,
  maxInputs: 50,
  maxForms: 20,
  maxDialogs: 10,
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
    const tag = (el.tagName || '').toUpperCase();
    const roleAttr = (el.getAttribute?.('role') || '').toLowerCase();
    const typeAttr = (el.getAttribute?.('type') || '').toLowerCase();
    const isButtonLike =
      tag === 'BUTTON' ||
      roleAttr === 'button' ||
      (tag === 'INPUT' && (typeAttr === 'submit' || typeAttr === 'button' || typeAttr === 'reset'));
    if (!isButtonLike) continue;
    if (!isElementVisible(el)) continue;

    const ariaLabel = normalizeText(el.getAttribute('aria-label') || '', limits.maxLabelLength);
    const title = normalizeText(el.getAttribute('title') || '', limits.maxLabelLength);
    const rawText =
      el.tagName === 'INPUT'
        ? el.getAttribute('value') || ariaLabel || ''
        : ariaLabel && (!el.innerText || el.innerText.trim().length <= 2)
          ? ariaLabel
          : el.innerText || ariaLabel || title || '';

    const text = normalizeText(rawText, limits.maxLabelLength);
    if (!text && !ariaLabel) continue;

    const ctx = getElementContext(el);
    buttons.push({
      text: text || ariaLabel,
      ...(ariaLabel && ariaLabel !== text ? { ariaLabel } : {}),
      ...(title && title !== text ? { title } : {}),
      role: normalizeText(el.getAttribute('role') || '', 40) || undefined,
      type: el.getAttribute('type') || (el.tagName === 'BUTTON' ? 'button' : 'role-button'),
      disabled: !isElementEnabled(el),
      region: ctx.region,
      inHeader: ctx.inHeader,
      inDialog: ctx.inDialog,
      inSearchRegion: ctx.inSearchRegion,
      isIconOnly: ctx.isIconOnly,
      isSearchControl: ctx.isSearchControl,
      ...(ctx.expandable.ariaExpanded !== null ? { ariaExpanded: ctx.expandable.ariaExpanded } : {}),
      ...(ctx.expandable.ariaControls ? { ariaControls: ctx.expandable.ariaControls } : {}),
      ...(ctx.expandable.ariaHaspopup ? { ariaHaspopup: ctx.expandable.ariaHaspopup } : {}),
    });
  }

  return buttons;
}

function extractInputs(limits) {
  const inputs = [];
  const elements = document.querySelectorAll(
    'input, textarea, select, [role="searchbox"], [role="textbox"], [role="combobox"]'
  );

  for (const el of elements) {
    if (inputs.length >= limits.maxInputs) break;
    const tag = (el.tagName || '').toUpperCase();
    const roleAttr = (el.getAttribute?.('role') || '').toLowerCase();
    const isInputLike =
      tag === 'INPUT' ||
      tag === 'TEXTAREA' ||
      tag === 'SELECT' ||
      roleAttr === 'searchbox' ||
      roleAttr === 'textbox' ||
      roleAttr === 'combobox';
    if (!isInputLike) continue;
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

    const ctx = getElementContext(el);
    const title = normalizeText(el.getAttribute('title') || '', limits.maxLabelLength);
    inputs.push({
      tag: el.tagName.toLowerCase(),
      type: inputType,
      role: normalizeText(el.getAttribute('role') || '', 40) || undefined,
      label: getAccessibleLabel(el, limits.maxLabelLength),
      placeholder: normalizeText(el.getAttribute('placeholder') || '', limits.maxLabelLength),
      ...(title ? { title } : {}),
      name: normalizeText(el.getAttribute('name') || '', limits.maxLabelLength),
      disabled: !isElementEnabled(el),
      required: Boolean(el.required || el.getAttribute('aria-required') === 'true'),
      region: ctx.region,
      inHeader: ctx.inHeader,
      inDialog: ctx.inDialog,
      inSearchRegion: ctx.inSearchRegion,
      inForm: ctx.inForm,
      ...(ctx.formId ? { formId: ctx.formId } : {}),
      ...(ctx.formName ? { formName: ctx.formName } : {}),
      isSearchControl: ctx.isSearchControl,
    });
  }

  return inputs;
}

function extractForms(limits) {
  const forms = [];
  const elements = document.querySelectorAll('form');

  for (const form of elements) {
    if (forms.length >= limits.maxForms) break;
    if ((form.tagName || '').toUpperCase() !== 'FORM') continue;
    if (!isElementVisible(form)) continue;

    const labels = [];
    for (const labelEl of form.querySelectorAll('label')) {
      if (labels.length >= 15) break;
      const text = normalizeText(labelEl.innerText, limits.maxLabelLength);
      if (text) labels.push(text);
    }

    const formRole = normalizeText(form.getAttribute('role') || '', 40).toLowerCase();
    const formAction = normalizeText(form.getAttribute('action') || '', 120);
    const isSearchForm =
      formRole === 'search' ||
      /search/i.test(formAction) ||
      /search/i.test(form.id || '') ||
      /search/i.test(form.getAttribute('name') || '');

    forms.push({
      id: normalizeText(form.id || '', limits.maxLabelLength),
      name: normalizeText(form.getAttribute('name') || '', limits.maxLabelLength),
      method: (form.getAttribute('method') || 'get').toLowerCase(),
      ...(formRole ? { role: formRole } : {}),
      isSearchForm,
      labels,
    });
  }

  return forms;
}

function extractDialogs(limits) {
  const dialogs = [];
  const elements = document.querySelectorAll('dialog[open], [role="dialog"], [role="alertdialog"]');

  for (const dialog of elements) {
    if (dialogs.length >= limits.maxDialogs) break;
    const dTag = (dialog.tagName || '').toUpperCase();
    const dRole = (dialog.getAttribute?.('role') || '').toLowerCase();
    if (dTag !== 'DIALOG' && dRole !== 'dialog' && dRole !== 'alertdialog') continue;
    if (!isElementVisible(dialog)) continue;

    const label = getAccessibleLabel(dialog, limits.maxLabelLength);
    const hasSearchInput =
      typeof dialog.querySelector === 'function' &&
      Boolean(
        dialog.querySelector(
          'input[type="search"], [role="searchbox"], input[placeholder*="search" i], input[aria-label*="search" i]'
        )
      );
    dialogs.push({
      label,
      role: normalizeText(dialog.getAttribute('role') || 'dialog', 40),
      hasSearchInput,
    });
  }

  return dialogs;
}

function buildSearchInterfacesSummary({ inputs, buttons, forms, dialogs }) {
  const visibleSearchInputs = inputs
    .filter((i) => !i.disabled && (i.type === 'search' || i.role === 'searchbox' || i.isSearchControl))
    .slice(0, 10)
    .map((i) => ({
      label: i.label,
      placeholder: i.placeholder,
      name: i.name,
      inputType: i.type,
      role: i.role || null,
      region: i.region,
      inDialog: Boolean(i.inDialog),
    }));

  const searchTriggers = buttons
    .filter(
      (b) =>
        !b.disabled &&
        (b.isSearchControl ||
          /\bsearch\b/i.test(b.ariaLabel || '') ||
          /\bsearch\b/i.test(b.title || '') ||
          (/\bsearch\b/i.test(b.text || '') && (b.inHeader || b.inSearchRegion || b.ariaExpanded !== undefined || Boolean(b.ariaControls) || Boolean(b.ariaHaspopup))))
    )
    .slice(0, 10)
    .map((b) => ({
      text: b.text,
      ariaLabel: b.ariaLabel || null,
      title: b.title || null,
      region: b.region,
      isIconOnly: Boolean(b.isIconOnly),
      ariaExpanded: b.ariaExpanded ?? null,
      ariaControls: b.ariaControls || null,
      ariaHaspopup: b.ariaHaspopup || null,
    }));

  return {
    hasVisibleSearchInput: visibleSearchInputs.length > 0,
    visibleSearchInputs,
    searchTriggers,
    searchFormsCount: forms.filter((f) => f.isSearchForm).length,
    openSearchDialogs: dialogs.filter((d) => d.hasSearchInput).length,
  };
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

  const buttons = extractButtons(limits);
  const inputs = extractInputs(limits);
  const forms = extractForms(limits);
  const dialogs = extractDialogs(limits);

  return {
    page: extractPageMetadata(limits),
    headings: extractHeadings(limits),
    text: extractTextSections(limits),
    links: extractLinks(limits),
    buttons,
    inputs,
    forms,
    dialogs,
    searchInterfaces: buildSearchInterfacesSummary({ inputs, buttons, forms, dialogs }),
    observedAt: new Date().toISOString(),
    observationEpoch: getObservationEpoch(),
  };
}
