/**
 * Element Identification and Target Resolution Engine for Naviq.
 * Resolves structured target descriptions against live interactive elements
 * using prioritized scoring, contradiction checks, and ambiguity detection.
 */

import { isElementEnabled } from './domUtils.js';
import { identifyElement } from './elementIdentifier.js';
import { detectInteractiveElements } from './interactiveDetector.js';
import { resolveElementReference } from './elementRegistry.js';

export const TARGET_STATUS = {
  FOUND: 'FOUND',
  NOT_FOUND: 'NOT_FOUND',
  AMBIGUOUS: 'AMBIGUOUS',
  STALE_ELEMENT: 'STALE_ELEMENT',
  INVALID_TARGET: 'INVALID_TARGET',
};

export const DEFAULT_RESOLVER_OPTIONS = {
  minConfidence: 55,
  ambiguityMargin: 10,
  maxAlternatives: 5,
};

const ALLOWED_TARGET_FIELDS = new Set([
  'role',
  'tagName',
  'accessibleName',
  'text',
  'placeholder',
  'inputType',
  'name',
  'category',
  'elementId',
  'selector',
  'contextDescription',
  'formId',
  'formName',
  'containerRole',
]);

const ATTRIBUTE_WEIGHTS = {
  accessibleName: 35,
  selector: 30,
  role: 25,
  text: 25,
  placeholder: 25,
  name: 20,
  contextDescription: 20,
  formId: 20,
  formName: 20,
  containerRole: 15,
  inputType: 15,
  tagName: 10,
  category: 10,
};

const IMPLICIT_ROLE_MAP = {
  button: ['button'],
  a: ['link'],
  select: ['combobox', 'listbox'],
  textarea: ['textbox'],
};

function getImplicitRoles(candidate) {
  const tag = (candidate.tagName || '').toLowerCase();
  if (tag === 'input') {
    const t = (candidate.inputType || 'text').toLowerCase();
    if (t === 'checkbox') return ['checkbox'];
    if (t === 'radio') return ['radio'];
    if (t === 'button' || t === 'submit' || t === 'reset') return ['button'];
    if (t === 'search') return ['searchbox', 'textbox'];
    return ['textbox'];
  }
  return IMPLICIT_ROLE_MAP[tag] || [];
}

function validateTargetDescription(rawTarget) {
  if (typeof rawTarget !== 'object' || rawTarget === null || Array.isArray(rawTarget)) {
    return { valid: false, error: 'Target description must be a plain object.' };
  }

  const normalized = {};
  let hasCriterion = false;

  for (const [key, value] of Object.entries(rawTarget)) {
    if (!ALLOWED_TARGET_FIELDS.has(key)) {
      return { valid: false, error: `Unsupported target field: "${key}".` };
    }

    if (value === null || value === undefined) continue;

    if (typeof value !== 'string') {
      return { valid: false, error: `Target field "${key}" must be a string.` };
    }

    const trimmed = value.trim();
    if (trimmed.length === 0) continue;

    if (trimmed.length > 200 || /javascript:/i.test(trimmed)) {
      return { valid: false, error: `Target field "${key}" contains invalid content.` };
    }

    normalized[key] = trimmed;
    hasCriterion = true;
  }

  if (!hasCriterion) {
    return {
      valid: false,
      error: 'Target description must include at least one non-empty matching field.',
    };
  }

  return { valid: true, target: normalized };
}

function hasContradiction(target, candidate) {
  if (target.category && candidate.category !== target.category.toLowerCase()) {
    return true;
  }

  if (
    target.tagName &&
    candidate.tagName.toLowerCase() !== target.tagName.toLowerCase()
  ) {
    return true;
  }

  if (target.inputType) {
    const candType = (candidate.inputType || '').toLowerCase();
    if (candType !== target.inputType.toLowerCase()) {
      return true;
    }
  }

  if (target.role) {
    const desiredRole = target.role.toLowerCase();
    const explicitRole = (candidate.role || '').toLowerCase();
    const implicitRoles = getImplicitRoles(candidate);
    if (explicitRole) {
      if (explicitRole !== desiredRole) return true;
    } else if (!implicitRoles.includes(desiredRole)) {
      return true;
    }
  }

  if (target.formId) {
    if ((candidate.formId || '').toLowerCase() !== target.formId.toLowerCase()) {
      return true;
    }
  }

  if (target.formName) {
    if ((candidate.formName || '').toLowerCase() !== target.formName.toLowerCase()) {
      return true;
    }
  }

  return false;
}

const CONTEXT_STOPWORDS = new Set([
  'the', 'a', 'an', 'in', 'on', 'of', 'for', 'to', 'and', 'or',
  'button', 'input', 'field', 'link', 'form', 'submit', 'click', 'section', 'container', 'page',
]);

function scoreContextDescription(description, candidate) {
  if (!description) return 0;
  const tokens = description
    .toLowerCase()
    .split(/[^a-z0-9_-]+/)
    .filter((t) => t.length >= 2 && !CONTEXT_STOPWORDS.has(t));
  if (tokens.length === 0) return 0;

  const haystack = [
    candidate.formId,
    candidate.formName,
    candidate.inForm ? 'form' : '',
    candidate.containerContext?.tag,
    candidate.containerContext?.role,
    candidate.containerContext?.label,
    candidate.aria?.['aria-label'],
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();

  if (!haystack) return 0;
  let matched = 0;
  for (const token of tokens) {
    if (haystack.includes(token)) matched += 1;
  }
  return matched / tokens.length;
}

function scoreStringMatch(desired, actual) {
  if (!desired || !actual) return 0;
  const d = desired.toLowerCase();
  const a = actual.toLowerCase();
  if (d === a) return 1;
  if (a.includes(d) || d.includes(a)) return 0.65;
  return 0;
}

function scoreCandidate(target, candidate) {
  if (!candidate.visible || !candidate.enabled) {
    return null;
  }

  if (hasContradiction(target, candidate)) {
    return null;
  }

  let maxWeight = 0;
  let earnedWeight = 0;
  const reasons = [];

  if (target.accessibleName) {
    maxWeight += ATTRIBUTE_WEIGHTS.accessibleName;
    const ratio = scoreStringMatch(target.accessibleName, candidate.label);
    if (ratio > 0) {
      earnedWeight += ATTRIBUTE_WEIGHTS.accessibleName * ratio;
      reasons.push(
        ratio === 1
          ? 'Exact accessible name match'
          : 'Partial accessible name match'
      );
    }
  }

  if (target.role) {
    maxWeight += ATTRIBUTE_WEIGHTS.role;
    const desiredRole = target.role.toLowerCase();
    const explicitRole = (candidate.role || '').toLowerCase();
    const implicitRoles = getImplicitRoles(candidate);
    if (explicitRole === desiredRole || (!explicitRole && implicitRoles.includes(desiredRole))) {
      earnedWeight += ATTRIBUTE_WEIGHTS.role;
      reasons.push('Exact role match');
    }
  }

  if (target.text) {
    maxWeight += ATTRIBUTE_WEIGHTS.text;
    const ratio = scoreStringMatch(target.text, candidate.text || candidate.label);
    if (ratio > 0) {
      earnedWeight += ATTRIBUTE_WEIGHTS.text * ratio;
      reasons.push(
        ratio === 1 ? 'Exact visible text match' : 'Partial visible text match'
      );
    }
  }

  if (target.placeholder) {
    maxWeight += ATTRIBUTE_WEIGHTS.placeholder;
    const ratio = scoreStringMatch(target.placeholder, candidate.placeholder);
    if (ratio > 0) {
      earnedWeight += ATTRIBUTE_WEIGHTS.placeholder * ratio;
      reasons.push(
        ratio === 1 ? 'Exact placeholder match' : 'Partial placeholder match'
      );
    }
  }

  if (target.name) {
    maxWeight += ATTRIBUTE_WEIGHTS.name;
    if (candidate.name.toLowerCase() === target.name.toLowerCase()) {
      earnedWeight += ATTRIBUTE_WEIGHTS.name;
      reasons.push('Exact name attribute match');
    }
  }

  if (target.inputType) {
    maxWeight += ATTRIBUTE_WEIGHTS.inputType;
    if ((candidate.inputType || '').toLowerCase() === target.inputType.toLowerCase()) {
      earnedWeight += ATTRIBUTE_WEIGHTS.inputType;
      reasons.push('Exact input type match');
    }
  }

  if (target.tagName) {
    maxWeight += ATTRIBUTE_WEIGHTS.tagName;
    if (candidate.tagName.toLowerCase() === target.tagName.toLowerCase()) {
      earnedWeight += ATTRIBUTE_WEIGHTS.tagName;
      reasons.push('Tag name match');
    }
  }

  if (target.category) {
    maxWeight += ATTRIBUTE_WEIGHTS.category;
    if (candidate.category === target.category.toLowerCase()) {
      earnedWeight += ATTRIBUTE_WEIGHTS.category;
      reasons.push('Category match');
    }
  }

  if (target.selector) {
    maxWeight += ATTRIBUTE_WEIGHTS.selector;
    if (candidate.selector?.value === target.selector) {
      earnedWeight += ATTRIBUTE_WEIGHTS.selector;
      reasons.push('Exact selector match');
    }
  }

  if (target.formId) {
    maxWeight += ATTRIBUTE_WEIGHTS.formId;
    if ((candidate.formId || '').toLowerCase() === target.formId.toLowerCase()) {
      earnedWeight += ATTRIBUTE_WEIGHTS.formId;
      reasons.push('Form ID match');
    }
  }

  if (target.formName) {
    maxWeight += ATTRIBUTE_WEIGHTS.formName;
    if ((candidate.formName || '').toLowerCase() === target.formName.toLowerCase()) {
      earnedWeight += ATTRIBUTE_WEIGHTS.formName;
      reasons.push('Form name match');
    }
  }

  if (target.containerRole) {
    maxWeight += ATTRIBUTE_WEIGHTS.containerRole;
    const desiredContainer = target.containerRole.toLowerCase();
    const candContainerRole = (candidate.containerContext?.role || '').toLowerCase();
    const candContainerTag = (candidate.containerContext?.tag || '').toLowerCase();
    if (candContainerRole === desiredContainer || candContainerTag === desiredContainer) {
      earnedWeight += ATTRIBUTE_WEIGHTS.containerRole;
      reasons.push('Container role match');
    }
  }

  if (target.contextDescription) {
    const ctxRatio = scoreContextDescription(target.contextDescription, candidate);
    maxWeight += ATTRIBUTE_WEIGHTS.contextDescription;
    if (ctxRatio > 0) {
      earnedWeight += ATTRIBUTE_WEIGHTS.contextDescription * ctxRatio;
      reasons.push('Grounded context match');
    }
  }

  if (maxWeight === 0 || reasons.length === 0) {
    return null;
  }

  let confidence = Math.round((earnedWeight / maxWeight) * 100);

  if (candidate.obscured === true) {
    confidence = Math.max(0, confidence - 25);
    reasons.push('Penalty: element is obscured by another element');
  }

  if (candidate.inViewport === false) {
    confidence = Math.max(0, confidence - 12);
    reasons.push('Penalty: element is outside viewport');
  }

  return {
    candidate,
    confidence,
    matchingReasons: reasons,
  };
}

function formatResolvedElement(candidate, confidence, matchingReasons) {
  return {
    elementId: candidate.elementId,
    category: candidate.category,
    tagName: candidate.tagName,
    accessibleName: candidate.label,
    text: candidate.text,
    placeholder: candidate.placeholder,
    inputType: candidate.inputType,
    role: candidate.role,
    inViewport: candidate.inViewport ?? true,
    obscured: candidate.obscured ?? false,
    interactable: candidate.interactable ?? (candidate.visible && candidate.enabled),
    inForm: candidate.inForm ?? false,
    formId: candidate.formId || '',
    formName: candidate.formName || '',
    containerContext: candidate.containerContext || null,
    boundingRect: candidate.boundingRect || null,
    confidence,
    matchingReasons,
    selector: candidate.selector,
  };
}

/**
 * Resolves a structured target description against the current page's interactive elements.
 * @param {object} rawTarget
 * @param {Partial<typeof DEFAULT_RESOLVER_OPTIONS>} [customOptions]
 * @returns {object}
 */
export function resolveTarget(rawTarget, customOptions = {}) {
  const options = {
    ...DEFAULT_RESOLVER_OPTIONS,
    ...(typeof customOptions === 'object' && customOptions !== null ? customOptions : {}),
  };

  const validation = validateTargetDescription(rawTarget);
  if (!validation.valid) {
    return {
      success: false,
      status: TARGET_STATUS.INVALID_TARGET,
      data: null,
      candidates: [],
      error: validation.error,
    };
  }

  const target = validation.target;

  // Direct reference resolution when elementId is provided
  if (target.elementId) {
    const refResult = resolveElementReference(target.elementId);
    if (refResult.status !== 'FOUND') {
      return {
        success: false,
        status:
          refResult.status === 'STALE_ELEMENT'
            ? TARGET_STATUS.STALE_ELEMENT
            : TARGET_STATUS.NOT_FOUND,
        data: null,
        candidates: [],
        error: refResult.reason,
      };
    }

    const enabled = isElementEnabled(refResult.element);
    if (!enabled) {
      return {
        success: false,
        status: TARGET_STATUS.STALE_ELEMENT,
        data: null,
        candidates: [],
        error: `Element "${target.elementId}" is now disabled.`,
      };
    }

    return {
      success: true,
      status: TARGET_STATUS.FOUND,
      data: {
        elementId: target.elementId,
        category: refResult.snapshot.category,
        tagName: refResult.snapshot.tagName,
        accessibleName: refResult.snapshot.label,
        text: '',
        placeholder: refResult.element.getAttribute('placeholder') || '',
        inputType:
          refResult.element.tagName === 'INPUT'
            ? (refResult.element.getAttribute('type') || 'text').toLowerCase()
            : null,
        role: refResult.snapshot.role,
        confidence: 100,
        matchingReasons: ['Active element reference verified in DOM'],
        selector: identifyElement(refResult.element),
      },
      candidates: [],
      error: null,
    };
  }

  const { interactiveElements } = detectInteractiveElements();
  const scored = [];

  for (const candidate of interactiveElements) {
    if (target.elementId && candidate.elementId !== target.elementId) {
      continue;
    }

    const result = scoreCandidate(target, candidate);
    if (result && result.confidence >= options.minConfidence) {
      scored.push(result);
    }
  }

  if (scored.length === 0) {
    return {
      success: false,
      status: TARGET_STATUS.NOT_FOUND,
      data: null,
      candidates: [],
      error: 'No matching visible, enabled element was found on this page.',
    };
  }

  scored.sort((a, b) => b.confidence - a.confidence);
  const top = scored[0];
  const second = scored[1];

  if (second && top.confidence - second.confidence <= options.ambiguityMargin) {
    const ambiguousCandidates = scored
      .filter((item) => top.confidence - item.confidence <= options.ambiguityMargin)
      .slice(0, options.maxAlternatives)
      .map((item) =>
        formatResolvedElement(item.candidate, item.confidence, item.matchingReasons)
      );

    return {
      success: false,
      status: TARGET_STATUS.AMBIGUOUS,
      data: null,
      candidates: ambiguousCandidates,
      error: `Multiple matching elements (${ambiguousCandidates.length}) were found with similar confidence (${top.confidence}%). Provide more specific attributes.`,
    };
  }

  const alternatives = scored
    .slice(1, 1 + options.maxAlternatives)
    .map((item) =>
      formatResolvedElement(item.candidate, item.confidence, item.matchingReasons)
    );

  return {
    success: true,
    status: TARGET_STATUS.FOUND,
    data: formatResolvedElement(top.candidate, top.confidence, top.matchingReasons),
    candidates: alternatives,
    error: null,
  };
}
