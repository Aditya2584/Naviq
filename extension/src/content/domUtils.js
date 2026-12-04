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

  if (
    style.clip === 'rect(0px, 0px, 0px, 0px)' ||
    style.clipPath === 'inset(50%)'
  ) {
    return false;
  }

  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) {
    return false;
  }

  // Common sr-only / visually-hidden 1x1 clipped pattern
  if (rect.width <= 1 && rect.height <= 1 && style.overflow === 'hidden') {
    return false;
  }

  // Check ancestors for opacity: 0 or collapsed overflow: hidden containers
  let parent = el.parentElement;
  while (
    parent &&
    parent.nodeType === Node.ELEMENT_NODE &&
    parent !== document.documentElement
  ) {
    const parentStyle = window.getComputedStyle(parent);
    if (
      parentStyle.display === 'none' ||
      parentStyle.visibility === 'hidden' ||
      parseFloat(parentStyle.opacity) === 0
    ) {
      return false;
    }
    const clipsOverflow =
      parentStyle.overflow === 'hidden' ||
      parentStyle.overflowX === 'hidden' ||
      parentStyle.overflowY === 'hidden';
    if (clipsOverflow) {
      const parentRect = parent.getBoundingClientRect();
      if (parentRect.width <= 0 || parentRect.height <= 0) {
        return false;
      }
    }
    parent = parent.parentElement;
  }

  return el.getClientRects().length > 0;
}

export function isElementInViewport(el) {
  if (!el || typeof el.getBoundingClientRect !== 'function') return false;
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return false;
  const vw = window.innerWidth || document.documentElement?.clientWidth || 0;
  const vh = window.innerHeight || document.documentElement?.clientHeight || 0;
  if (vw <= 0 || vh <= 0) return true;
  return rect.bottom > 0 && rect.right > 0 && rect.top < vh && rect.left < vw;
}

export function isElementObscuredInViewport(el) {
  if (!isElementInViewport(el) || typeof document.elementFromPoint !== 'function') {
    return false;
  }
  const rect = el.getBoundingClientRect();
  const vw = window.innerWidth || document.documentElement?.clientWidth || 0;
  const vh = window.innerHeight || document.documentElement?.clientHeight || 0;
  const centerX = Math.min(Math.max(rect.left + rect.width / 2, 0), Math.max(0, vw - 1));
  const centerY = Math.min(Math.max(rect.top + rect.height / 2, 0), Math.max(0, vh - 1));
  const topEl = document.elementFromPoint(centerX, centerY);
  if (!topEl) return false;
  if (topEl === el || el.contains(topEl) || topEl.contains(el)) {
    return false;
  }
  if (el.id) {
    try {
      if (topEl.closest(`label[for="${CSS.escape(el.id)}"]`)) {
        return false;
      }
    } catch {
      // Ignore invalid selector
    }
  }
  return true;
}

export function getElementContext(el) {
  if (!el || el.nodeType !== Node.ELEMENT_NODE) {
    return {
      inForm: false,
      formId: '',
      formName: '',
      inMain: false,
      inHeader: false,
      inDialog: false,
      inNavOrFooter: false,
      inSearchRegion: false,
      inMenu: false,
      region: 'page',
      isIconOnly: false,
      isSearchControl: false,
      expandable: {
        isExpandable: false,
        ariaExpanded: null,
        ariaControls: '',
        ariaHaspopup: '',
      },
      headingText: '',
      siblingContext: '',
      container: null,
    };
  }
  const safeClosest = (selector) => {
    if (typeof el.closest !== 'function') return null;
    try {
      return el.closest(selector);
    } catch {
      return null;
    }
  };
  const safeAttr = (attr) =>
    typeof el.getAttribute === 'function' ? el.getAttribute(attr) : null;

  const form = safeClosest('form');
  const formId = normalizeText(form?.id || '', 80);
  const formName = normalizeText(form?.getAttribute?.('name') || '', 80);
  const formRole = normalizeText(form?.getAttribute?.('role') || '', 40).toLowerCase();
  const formAction = normalizeText(form?.getAttribute?.('action') || '', 120).toLowerCase();
  const inMain = Boolean(safeClosest('main, [role="main"], article'));
  const inHeader = Boolean(safeClosest('header, [role="banner"]'));
  const inDialog = Boolean(safeClosest('dialog[open], [role="dialog"], [role="alertdialog"]'));
  const inNavOrFooter = Boolean(safeClosest('nav, footer, aside'));
  const inSearchRegion = Boolean(
    safeClosest(
      '[role="search"], form[role="search"], form[action*="search" i], #search, .search-results, [data-testid*="search" i], [id*="search" i], [class*="search" i]'
    )
  );
  const inMenu = Boolean(
    safeClosest('[role="menu"], [role="menubar"], [role="listbox"], menu')
  );

  let region = 'page';
  if (inDialog) region = 'dialog';
  else if (inSearchRegion) region = 'search';
  else if (inHeader) region = 'header';
  else if (inNavOrFooter) region = safeClosest('footer') ? 'footer' : safeClosest('aside') ? 'aside' : 'nav';
  else if (inMain) region = 'main';
  else if (form) region = 'form';

  const ariaExpanded = safeAttr('aria-expanded');
  const ariaControls = normalizeText(safeAttr('aria-controls') || '', 80);
  const ariaHaspopup = normalizeText(safeAttr('aria-haspopup') || '', 40);
  const isExpandable =
    ariaExpanded === 'true' ||
    ariaExpanded === 'false' ||
    Boolean(ariaControls) ||
    Boolean(ariaHaspopup);

  const rawText = normalizeText(el.innerText || '', 40);
  const hasIconChild =
    typeof el.querySelector === 'function' && Boolean(el.querySelector('svg, img, i, [class*="icon" i]'));
  const isIconOnly =
    (el.tagName === 'BUTTON' || safeAttr('role') === 'button' || el.tagName === 'A') &&
    rawText.length <= 2 &&
    (hasIconChild || Boolean(safeAttr('aria-label') || safeAttr('title')));

  const searchSignalText = [
    safeAttr('type'),
    safeAttr('role'),
    safeAttr('aria-label'),
    safeAttr('title'),
    safeAttr('placeholder'),
    safeAttr('name'),
    el.id,
    ariaControls,
    rawText,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  const isSearchControl =
    (safeAttr('type') || '').toLowerCase() === 'search' ||
    (safeAttr('role') || '').toLowerCase() === 'searchbox' ||
    formRole === 'search' ||
    /search/.test(formAction) ||
    /\b(search|find|query)\b/i.test(searchSignalText) ||
    (inSearchRegion && ((safeAttr('name') || '').toLowerCase() === 'q' || el.tagName === 'INPUT'));

  let headingText = '';
  if (typeof el.querySelector === 'function') {
    const childHeading = el.querySelector('h1, h2, h3, h4');
    headingText = normalizeText(childHeading?.innerText || '', 120);
  }
  if (!headingText) {
    const headingAncestor = safeClosest('h1, h2, h3, h4');
    headingText = normalizeText(headingAncestor?.innerText || '', 120);
  }

  // Extract safe sibling/card context (headings/labels only, never input values)
  let siblingContext = '';
  const itemContainer = safeClosest('li, tr, article, [role="listitem"], [role="row"]');
  if (itemContainer && itemContainer !== el && typeof itemContainer.querySelector === 'function') {
    const cardHeading = itemContainer.querySelector('h1, h2, h3, h4, strong, cite, legend');
    siblingContext = normalizeText(cardHeading?.innerText || '', 80);
  }

  const containerEl = safeClosest(
    'dialog, [role="dialog"], [role="alertdialog"], [role="listbox"], [role="menu"], [role="search"], nav, header, footer, aside, main, section, form'
  );
  let container = null;
  if (containerEl) {
    const cTag = containerEl.tagName.toLowerCase();
    const cRole = normalizeText(containerEl.getAttribute?.('role') || '', 40);
    let cLabel = normalizeText(
      containerEl.getAttribute?.('aria-label') || containerEl.getAttribute?.('name') || '',
      80
    );
    if (!cLabel && typeof containerEl.querySelector === 'function') {
      const heading = containerEl.querySelector('h1, h2, h3, legend');
      cLabel = normalizeText(heading?.innerText || '', 80);
    }
    container = {
      tag: cTag,
      role: cRole,
      label: cLabel,
    };
  }

  return {
    inForm: Boolean(form),
    formId,
    formName,
    inMain,
    inHeader,
    inDialog,
    inNavOrFooter,
    inSearchRegion,
    inMenu,
    region,
    isIconOnly,
    isSearchControl,
    expandable: {
      isExpandable,
      ariaExpanded: ariaExpanded === 'true' || ariaExpanded === 'false' ? ariaExpanded : null,
      ariaControls,
      ariaHaspopup,
    },
    headingText,
    siblingContext,
    container,
  };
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
