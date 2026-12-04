/**
 * Element Identification and Target Resolution Engine for Naviq.
 * Generalized discriminative attribute-based element resolution:
 * - Separates hard constraints from soft evidence
 * - Adapts attribute weights to the inferred intent profile
 * - Eliminates correlated evidence inflation
 * - Produces sanitized, actionable diagnostics and clarification summaries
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
  'urlHint',
  'domainHint',
]);

const INTENT_PROFILES = {
  NAVIGATION_LINK: {
    name: 'NAVIGATION_LINK',
    weights: {
      primaryText: 40,
      destination: 30,
      context: 20,
      structural: 10,
      placeholder: 15,
      name: 15,
      selector: 35,
    },
  },
  FORM_SUBMISSION: {
    name: 'FORM_SUBMISSION',
    weights: {
      primaryText: 45,
      destination: 10,
      context: 25,
      structural: 15,
      placeholder: 15,
      name: 20,
      selector: 35,
    },
  },
  TEXT_INPUT: {
    name: 'TEXT_INPUT',
    weights: {
      primaryText: 35,
      destination: 0,
      context: 20,
      structural: 15,
      placeholder: 30,
      name: 20,
      selector: 35,
    },
  },
  MENU_OR_OPTION: {
    name: 'MENU_OR_OPTION',
    weights: {
      primaryText: 45,
      destination: 10,
      context: 30,
      structural: 15,
      placeholder: 10,
      name: 15,
      selector: 35,
    },
  },
  GENERAL_INTERACTION: {
    name: 'GENERAL_INTERACTION',
    weights: {
      primaryText: 45,
      destination: 20,
      context: 20,
      structural: 15,
      placeholder: 25,
      name: 20,
      selector: 35,
    },
  },
};

const IMPLICIT_ROLE_MAP = {
  button: ['button'],
  a: ['link'],
  select: ['combobox', 'listbox'],
  textarea: ['textbox'],
};

const CONTEXT_STOPWORDS = new Set([
  'the', 'a', 'an', 'in', 'on', 'of', 'for', 'to', 'and', 'or', 'is', 'at', 'by', 'with',
  'button', 'input', 'field', 'link', 'form', 'submit', 'click', 'type', 'open', 'go',
  'section', 'container', 'page', 'website', 'site', 'official', 'main', 'search', 'result',
]);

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

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function tokenizeMeaningful(text, includeGenericActionWords = false) {
  if (!text || typeof text !== 'string') return [];
  return text
    .toLowerCase()
    .split(/[^a-z0-9_.-]+/)
    .map((t) => t.replace(/^[.-]+|[.-]+$/g, ''))
    .filter((t) => {
      if (t.length < 2) return false;
      if (!includeGenericActionWords && CONTEXT_STOPWORDS.has(t)) return false;
      return true;
    });
}

const GENERIC_SEARCH_PHRASE_RE =
  /^(search(\s+(box|input|bar|field|button|icon|trigger|area|interface|or\s+input\s+area))?|find(\s+(box|input|button))?)$/i;
const SEARCH_INTENT_RE = /\b(search|find|query)\b/i;
const NON_SEARCH_FILTER_RE = /\b(filter|newsletter|subscribe|email|password|coupon|promo)\b/i;

function interpretTargetIntent(target, resolutionContext) {
  const intendedAction = String(resolutionContext?.intendedAction || '').toUpperCase();
  const role = (target.role || '').toLowerCase();
  const category = (target.category || '').toLowerCase();
  const inputType = (target.inputType || '').toLowerCase();

  const textBundle = [
    target.accessibleName,
    target.text,
    target.placeholder,
    target.name,
    target.contextDescription,
    resolutionContext?.actionDescription,
    resolutionContext?.expectedOutcome,
  ]
    .filter(Boolean)
    .join(' ');

  const isTextAction =
    intendedAction === 'TYPE' ||
    intendedAction === 'CLEAR' ||
    intendedAction === 'FOCUS' ||
    category === 'text-input' ||
    role === 'searchbox' ||
    role === 'textbox' ||
    inputType === 'search';

  const isClickableAction =
    intendedAction === 'CLICK' ||
    category === 'clickable' ||
    role === 'button';

  const hasSearchKeyword =
    SEARCH_INTENT_RE.test(textBundle) ||
    role === 'searchbox' ||
    inputType === 'search';

  const isSearchInputIntent = Boolean(isTextAction && hasSearchKeyword);
  const isSearchTriggerIntent = Boolean(
    !isSearchInputIntent &&
      isClickableAction &&
      hasSearchKeyword &&
      !target.domainHint &&
      !target.urlHint &&
      role !== 'link'
  );

  const primaryPhrase = (target.accessibleName || target.text || target.placeholder || '').trim();
  const isGenericSearchPhrase = Boolean(
    primaryPhrase && GENERIC_SEARCH_PHRASE_RE.test(primaryPhrase)
  );

  let intentKind = 'GENERAL';
  if (isSearchInputIntent) intentKind = 'SEARCH_INPUT';
  else if (isSearchTriggerIntent) intentKind = 'SEARCH_TRIGGER';

  return {
    intentKind,
    isSearchInputIntent,
    isSearchTriggerIntent,
    isGenericSearchPhrase,
  };
}

function inferIntentProfile(target, resolutionContext) {
  const intendedAction = String(resolutionContext?.intendedAction || '').toUpperCase();
  const role = (target.role || '').toLowerCase();
  const tag = (target.tagName || '').toLowerCase();
  const containerRole = (target.containerRole || '').toLowerCase();

  if (
    intendedAction === 'TYPE' ||
    intendedAction === 'CLEAR' ||
    target.category === 'text-input' ||
    role === 'textbox' ||
    role === 'searchbox'
  ) {
    return INTENT_PROFILES.TEXT_INPUT;
  }

  if (
    role === 'menuitem' ||
    role === 'option' ||
    role === 'tab' ||
    containerRole === 'menu' ||
    containerRole === 'listbox'
  ) {
    return INTENT_PROFILES.MENU_OR_OPTION;
  }

  if (
    role === 'link' ||
    tag === 'a' ||
    target.domainHint ||
    target.urlHint
  ) {
    return INTENT_PROFILES.NAVIGATION_LINK;
  }

  const desc = [
    target.contextDescription,
    resolutionContext?.actionDescription,
    resolutionContext?.expectedOutcome,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();

  if (
    target.formId ||
    target.formName ||
    target.inputType === 'submit' ||
    (role === 'button' && /\b(submit|search|login|sign in|save|send|continue)\b/i.test(desc))
  ) {
    return INTENT_PROFILES.FORM_SUBMISSION;
  }

  if (/\b(open|navigate|visit|result|website|article|docs)\b/i.test(desc) && role !== 'button') {
    return INTENT_PROFILES.NAVIGATION_LINK;
  }

  return INTENT_PROFILES.GENERAL_INTERACTION;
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

    if (trimmed.length > 240 || /javascript:/i.test(trimmed)) {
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

function parseHintHostAndPath(hint) {
  const raw = String(hint || '').toLowerCase().trim();
  if (!raw) return { host: '', path: '' };
  try {
    if (raw.startsWith('http://') || raw.startsWith('https://')) {
      const parsed = new URL(raw);
      return {
        host: parsed.hostname.toLowerCase().replace(/^www\./, ''),
        path: (parsed.pathname || '/').toLowerCase(),
      };
    }
  } catch {
    // Fallback to raw string
  }
  const slashIdx = raw.indexOf('/');
  if (slashIdx !== -1) {
    return {
      host: raw.slice(0, slashIdx).replace(/^www\./, ''),
      path: raw.slice(slashIdx),
    };
  }
  return { host: raw.replace(/^www\./, ''), path: '' };
}

function checkHardConstraints(target, candidate) {
  if (target.category && candidate.category !== target.category.toLowerCase()) {
    return 'category_mismatch';
  }

  if (
    target.tagName &&
    candidate.tagName.toLowerCase() !== target.tagName.toLowerCase()
  ) {
    return 'tag_mismatch';
  }

  if (target.inputType) {
    const desiredType = target.inputType.toLowerCase();
    const candType = (candidate.inputType || '').toLowerCase();
    const compatibleTextTypes = new Set(['text', 'search']);
    const bothTextSearch =
      compatibleTextTypes.has(desiredType) && compatibleTextTypes.has(candType);
    if (candType !== desiredType && !bothTextSearch) {
      return 'input_type_mismatch';
    }
  }

  if (target.role) {
    const desiredRole = target.role.toLowerCase();
    const explicitRole = (candidate.role || '').toLowerCase();
    const implicitRoles = getImplicitRoles(candidate);
    const compatibleRoles = new Set([desiredRole]);
    if (desiredRole === 'textbox') compatibleRoles.add('searchbox');
    if (desiredRole === 'searchbox') compatibleRoles.add('textbox');

    if (explicitRole) {
      if (!compatibleRoles.has(explicitRole)) return 'role_mismatch';
    } else if (!implicitRoles.some((r) => compatibleRoles.has(r))) {
      return 'role_mismatch';
    }
  }

  if (target.name) {
    if ((candidate.name || '').toLowerCase() !== target.name.toLowerCase()) {
      return 'name_mismatch';
    }
  }

  if (target.formId) {
    if ((candidate.formId || '').toLowerCase() !== target.formId.toLowerCase()) {
      return 'form_id_mismatch';
    }
  }

  if (target.formName) {
    if ((candidate.formName || '').toLowerCase() !== target.formName.toLowerCase()) {
      return 'form_name_mismatch';
    }
  }

  if (target.containerRole) {
    const desired = target.containerRole.toLowerCase();
    const cRole = (candidate.containerContext?.role || '').toLowerCase();
    const cTag = (candidate.containerContext?.tag || '').toLowerCase();
    const regionMatch =
      cRole === desired ||
      cTag === desired ||
      (desired === 'main' && candidate.inMain) ||
      (desired === 'menu' && candidate.inMenu) ||
      ((desired === 'nav' || desired === 'navigation' || desired === 'footer') &&
        candidate.inNavOrFooter);
    if (!regionMatch) {
      return 'container_role_mismatch';
    }
  }

  if (target.domainHint || target.urlHint) {
    if (!candidate.hrefHostname) {
      return 'destination_missing';
    }
    const candHost = candidate.hrefHostname.toLowerCase().replace(/^www\./, '');
    const candPath = (candidate.hrefPath || '/').toLowerCase();
    const { host: hintHost, path: hintPath } = parseHintHostAndPath(
      target.domainHint || target.urlHint
    );
    const hostOk =
      hintHost &&
      (candHost === hintHost || candHost.endsWith(`.${hintHost}`));
    if (!hostOk) {
      return 'domain_constraint_mismatch';
    }
    if (hintPath && hintPath !== '/' && !candPath.startsWith(hintPath)) {
      return 'url_path_constraint_mismatch';
    }
  }

  return null;
}

function scoreTextSimilarity(desired, actual) {
  if (!desired || !actual) return { ratio: 0, matchType: null };
  const d = desired.toLowerCase().trim();
  const a = actual.toLowerCase().trim();
  if (!d || !a) return { ratio: 0, matchType: null };

  if (d === a) {
    return { ratio: 1, matchType: 'exact' };
  }

  const dWords = d.split(/\s+/).length;
  const aWords = a.split(/\s+/).length;
  const extraWords = Math.max(0, aWords - dWords);
  const bloatPenalty = Math.min(0.14, extraWords * 0.02);

  if (
    a.startsWith(`${d} `) ||
    a.startsWith(`${d}—`) ||
    a.startsWith(`${d} -`) ||
    a.startsWith(`${d}:`) ||
    a.startsWith(`${d}|`)
  ) {
    return { ratio: Math.max(0.62, 0.84 - bloatPenalty), matchType: 'prefix' };
  }

  try {
    const boundaryRe = new RegExp(`(^|\\W)${escapeRegex(d)}(\\W|$)`, 'i');
    if (boundaryRe.test(a)) {
      return { ratio: Math.max(0.52, 0.7 - bloatPenalty), matchType: 'word-boundary' };
    }
  } catch {
    // Ignore regex edge cases
  }

  if (a.includes(d) || d.includes(a)) {
    return { ratio: Math.max(0.5, 0.65 - bloatPenalty), matchType: 'substring' };
  }

  const dTokens = tokenizeMeaningful(d, false);
  const aTokens = new Set(tokenizeMeaningful(a, true));
  if (dTokens.length > 0 && aTokens.size > 0) {
    let hits = 0;
    for (const t of dTokens) {
      for (const at of aTokens) {
        if (at === t || (t.length >= 4 && (at.includes(t) || t.includes(at)))) {
          hits += 1;
          break;
        }
      }
    }
    const coverage = hits / dTokens.length;
    if (coverage >= 0.5) {
      return {
        ratio: Math.max(0.35, Math.min(0.75, 0.35 + 0.4 * coverage - bloatPenalty * 0.5)),
        matchType: 'token-overlap',
      };
    }
  }

  return { ratio: 0, matchType: null };
}

function scoreContextDescription(description, candidate) {
  if (!description) return 0;
  const tokens = tokenizeMeaningful(description, false);
  if (tokens.length === 0) return 0;

  const haystack = [
    candidate.formId,
    candidate.formName,
    candidate.containerContext?.tag,
    candidate.containerContext?.role,
    candidate.containerContext?.label,
    candidate.headingText,
    candidate.siblingContext,
    candidate.ariaDescription,
    candidate.title,
    candidate.aria?.['aria-label'],
    candidate.hrefHostname,
    candidate.hrefPath,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();

  if (!haystack) return 0;
  const cleanHaystack = haystack.replace(/[^a-z0-9]/g, '');
  let matched = 0;
  for (const token of tokens) {
    const cleanToken = token.replace(/[^a-z0-9]/g, '');
    if (
      haystack.includes(token) ||
      (cleanToken.length >= 3 && cleanHaystack.includes(cleanToken))
    ) {
      matched += 1;
    }
  }
  return matched / tokens.length;
}

function isLinkCandidate(candidate) {
  return (
    candidate.tagName?.toLowerCase() === 'a' ||
    (candidate.role || '').toLowerCase() === 'link'
  );
}

function scoreDestinationEvidence(target, candidate, resolutionContext, destWeight) {
  if (!isLinkCandidate(candidate) || !candidate.hrefHostname || destWeight <= 0) {
    return { maxWeight: 0, earnedWeight: 0, bonus: 0, reasons: [] };
  }

  const reasons = [];
  let maxWeight = 0;
  let earnedWeight = 0;
  let bonus = 0;

  const host = candidate.hrefHostname.toLowerCase();
  const path = (candidate.hrefPath || '/').toLowerCase();

  if (target.domainHint || target.urlHint) {
    maxWeight += destWeight;
    earnedWeight += destWeight; // Already verified by hard constraint
    reasons.push('Satisfies explicit destination domain constraint');
  } else {
    const contextText = [
      target.accessibleName,
      target.text,
      target.contextDescription,
      resolutionContext?.expectedOutcome,
      resolutionContext?.actionDescription,
      resolutionContext?.originalInstruction,
    ]
      .filter(Boolean)
      .join(' ');

    const entityTokens = tokenizeMeaningful(contextText, false).filter(
      (t) => t.length >= 3
    );
    if (entityTokens.length > 0) {
      maxWeight += destWeight;
      const cleanHost = host.replace(/^www\./, '').replace(/[^a-z0-9]/g, '');
      const hostMatches = entityTokens.filter((t) => {
        const cleanToken = t.replace(/[^a-z0-9]/g, '');
        return cleanToken.length >= 3 && cleanHost.includes(cleanToken);
      });
      if (hostMatches.length > 0) {
        const isRoot = path === '/' || path.length <= 4;
        earnedWeight += isRoot ? destWeight : destWeight * 0.5;
        reasons.push(
          isRoot
            ? 'Link hostname matches target entity (root landing page)'
            : 'Link hostname matches target entity'
        );
      }
    }
  }

  if (candidate.inMain && !candidate.inNavOrFooter) {
    bonus += 4;
    reasons.push('Located in main content region');
  } else if (candidate.inNavOrFooter) {
    bonus -= 4;
    reasons.push('Located in navigation/footer region');
  }

  return { maxWeight, earnedWeight, bonus, reasons };
}

function scoreCandidate(
  target,
  candidate,
  resolutionContext = null,
  profile = INTENT_PROFILES.GENERAL_INTERACTION,
  targetIntent = null
) {
  if (!candidate.visible || !candidate.enabled) {
    return { rejectedReason: 'hiddenOrDisabled' };
  }

  const hardFailure = checkHardConstraints(target, candidate);
  if (hardFailure) {
    return { rejectedReason: 'hardConstraint', detail: hardFailure };
  }

  const w = profile.weights;
  let maxWeight = 0;
  let earnedWeight = 0;
  const reasons = [];
  const factors = {
    intentProfile: profile.name,
    intentKind: targetIntent?.intentKind || 'GENERAL',
    textScore: 0,
    structuralScore: 0,
    contextScore: 0,
    destinationScore: 0,
    searchSignalScore: 0,
    penalties: 0,
  };

  // 1. Primary text/label group (evaluated once to avoid correlated double-counting)
  const desiredLabel = target.accessibleName || target.text || null;
  const desiredText = target.text || target.accessibleName || null;
  if (desiredLabel || desiredText) {
    maxWeight += w.primaryText;
    const labelCandidates = [
      candidate.label,
      candidate.text,
      candidate.aria?.['aria-label'],
      candidate.headingText,
      candidate.title,
      candidate.ariaDescription,
    ].filter(Boolean);

    let best = { ratio: 0, matchType: null };
    for (const candStr of labelCandidates) {
      for (const queryStr of [desiredLabel, desiredText].filter(Boolean)) {
        const res = scoreTextSimilarity(queryStr, candStr);
        if (res.ratio > best.ratio) {
          best = res;
        }
      }
    }

    if (best.ratio > 0) {
      earnedWeight += w.primaryText * best.ratio;
      factors.textScore = Math.round(best.ratio * 100);
      reasons.push(`Text match (${best.matchType})`);
    }
  }

  // 2. Placeholder, Name & Selector attributes
  if (target.placeholder) {
    maxWeight += w.placeholder;
    const res = scoreTextSimilarity(target.placeholder, candidate.placeholder);
    if (res.ratio > 0) {
      earnedWeight += w.placeholder * res.ratio;
      reasons.push(`Placeholder match (${res.matchType})`);
    } else if (!candidate.placeholder && candidate.label) {
      const labelFallback = scoreTextSimilarity(target.placeholder, candidate.label);
      if (labelFallback.ratio > 0) {
        earnedWeight += w.placeholder * labelFallback.ratio * 0.85;
        reasons.push(`Label matches target placeholder (${labelFallback.matchType})`);
      }
    } else if (candidate.placeholder) {
      factors.penalties -= 15;
      reasons.push('Penalty: conflicting placeholder');
    }
  }

  if (target.name) {
    maxWeight += w.name;
    earnedWeight += w.name; // Verified by hard constraint
    reasons.push('Exact name attribute match');
  }

  if (target.selector) {
    maxWeight += w.selector;
    if (candidate.selector?.value === target.selector) {
      earnedWeight += w.selector;
      reasons.push('Exact selector match');
    }
  }

  // 3. Single combined structural compatibility group
  const hasStructuralCriterion = Boolean(
    target.role || target.tagName || target.category || target.inputType
  );
  if (hasStructuralCriterion) {
    maxWeight += w.structural;
    earnedWeight += w.structural;
    factors.structuralScore = 100;
    reasons.push('Satisfies role and element constraints');
  }

  // 4. Grounded context (form, container, sibling/card)
  if (target.formId || target.formName || target.containerRole) {
    maxWeight += w.context;
    earnedWeight += w.context; // Verified by hard constraints
    factors.contextScore = 100;
    reasons.push('Satisfies form/container constraint');
  } else if (target.contextDescription) {
    const ctxRatio = scoreContextDescription(target.contextDescription, candidate);
    maxWeight += w.context;
    if (ctxRatio > 0) {
      earnedWeight += w.context * ctxRatio;
      factors.contextScore = Math.round(ctxRatio * 100);
      reasons.push('Grounded context match');
    }
  }

  // 5. Destination evidence (for links)
  const dest = scoreDestinationEvidence(target, candidate, resolutionContext, w.destination);
  maxWeight += dest.maxWeight;
  earnedWeight += dest.earnedWeight;
  if (dest.maxWeight > 0) {
    factors.destinationScore = Math.round((dest.earnedWeight / dest.maxWeight) * 100);
  }
  reasons.push(...dest.reasons);

  // 6. Semantic search-interface grounding (handles accessible-label-only search inputs & icon-only triggers)
  let searchBonus = 0;
  if (targetIntent?.isSearchInputIntent) {
    const isExplicitSearchType =
      candidate.inputType === 'search' || (candidate.role || '').toLowerCase() === 'searchbox';
    const hasSearchSignal = Boolean(
      isExplicitSearchType || candidate.isSearchControl || candidate.inSearchRegion
    );
    const candDescriptor = [candidate.label, candidate.placeholder, candidate.name]
      .filter(Boolean)
      .join(' ');
    const looksLikeNonSearchFilter =
      !isExplicitSearchType &&
      !candidate.inSearchRegion &&
      NON_SEARCH_FILTER_RE.test(candDescriptor) &&
      !SEARCH_INTENT_RE.test(candDescriptor);

    if (looksLikeNonSearchFilter) {
      factors.penalties -= 25;
      reasons.push('Penalty: non-search filter/email input');
    } else if (hasSearchSignal) {
      const signalWeight = 25;
      maxWeight += signalWeight;
      const ratio = isExplicitSearchType ? 1 : candidate.inSearchRegion ? 0.9 : 0.75;
      earnedWeight += signalWeight * ratio;
      factors.searchSignalScore = Math.round(ratio * 100);
      reasons.push(
        isExplicitSearchType
          ? 'Semantic searchbox/type="search" match'
          : 'Semantic search-region control match'
      );
      if (candidate.inDialog) {
        searchBonus += 8;
        reasons.push('Active dialog search input priority');
      } else if (candidate.inHeader && targetIntent.isGenericSearchPhrase) {
        searchBonus += 4;
        reasons.push('Header site-search priority');
      }
    }
  } else if (targetIntent?.isSearchTriggerIntent) {
    const triggerText = [
      candidate.label,
      candidate.aria?.['aria-label'],
      candidate.title,
      candidate.aria?.['aria-controls'],
    ]
      .filter(Boolean)
      .join(' ');
    const hasTriggerSignal =
      Boolean(candidate.isSearchControl) || SEARCH_INTENT_RE.test(triggerText);
    if (hasTriggerSignal) {
      if (factors.textScore === 0) {
        const signalWeight = 20;
        maxWeight += signalWeight;
        const ratio = candidate.isIconOnly || candidate.expandable?.isExpandable ? 0.95 : 0.8;
        earnedWeight += signalWeight * ratio;
        factors.searchSignalScore = Math.round(ratio * 100);
      } else {
        factors.searchSignalScore = 100;
      }
      reasons.push(
        candidate.isIconOnly
          ? 'Icon-only search trigger match'
          : 'Search trigger control match'
      );
    }
  }

  if (
    maxWeight === 0 ||
    (factors.textScore === 0 &&
      factors.searchSignalScore === 0 &&
      !target.selector &&
      !target.placeholder &&
      !target.name &&
      dest.earnedWeight === 0)
  ) {
    return { rejectedReason: 'noSemanticMatch' };
  }

  let confidence =
    Math.round((earnedWeight / maxWeight) * 100) + dest.bonus + searchBonus + factors.penalties;

  if (profile.name === 'FORM_SUBMISSION' && candidate.isSubmitButton && candidate.inForm) {
    confidence += 4;
    reasons.push('Form submit button alignment');
  }

  if (candidate.obscured === true) {
    confidence -= 25;
    factors.penalties -= 25;
    reasons.push('Penalty: element is obscured by another element');
  }

  if (candidate.inViewport === false) {
    confidence -= 12;
    factors.penalties -= 12;
    reasons.push('Penalty: element is outside viewport');
  }

  confidence = Math.max(0, Math.min(100, confidence));

  return {
    candidate,
    confidence,
    factors,
    matchingReasons: reasons,
  };
}

function getEquivalenceKey(candidate, profile) {
  // Navigation links with a valid conservative normalizedHref are equivalent iff normalizedHref matches
  if (isLinkCandidate(candidate) && candidate.normalizedHref) {
    return `nav:${candidate.normalizedHref}`;
  }

  // Submit controls in the SAME named/identified form with identical control identity
  if (
    profile?.name === 'FORM_SUBMISSION' &&
    candidate.isSubmitButton &&
    (candidate.formId || candidate.formName)
  ) {
    const formKey = (candidate.formId || candidate.formName).toLowerCase();
    const controlName = (candidate.name || '').toLowerCase();
    const labelKey = (candidate.label || candidate.text || '').toLowerCase();
    return `submit:${formKey}:${controlName}:${labelKey}`;
  }

  // Otherwise each DOM element is treated as a distinct target (never conflate non-equivalent controls)
  return `unique:${candidate.elementId}`;
}

function compareRepresentativePriority(a, b) {
  // 1. Prefer interactable (visible, enabled, unobstructed)
  const aInteract = a.candidate.interactable !== false ? 1 : 0;
  const bInteract = b.candidate.interactable !== false ? 1 : 0;
  if (bInteract !== aInteract) return bInteract - aInteract;

  // 2. Prefer primary content region (inMain && !inNavOrFooter) among valid equivalent candidates
  const aPrimary = a.candidate.inMain && !a.candidate.inNavOrFooter ? 1 : 0;
  const bPrimary = b.candidate.inMain && !b.candidate.inNavOrFooter ? 1 : 0;
  if (bPrimary !== aPrimary) return bPrimary - aPrimary;

  // 3. Higher confidence
  if (b.confidence !== a.confidence) return b.confidence - a.confidence;

  // 4. Inside viewport
  const aVp = a.candidate.inViewport !== false ? 1 : 0;
  const bVp = b.candidate.inViewport !== false ? 1 : 0;
  if (bVp !== aVp) return bVp - aVp;

  // 5. Stronger text/context evidence
  const aEvidence = (a.factors?.textScore || 0) + (a.factors?.contextScore || 0);
  const bEvidence = (b.factors?.textScore || 0) + (b.factors?.contextScore || 0);
  return bEvidence - aEvidence;
}

function groupEquivalentCandidates(items, profile) {
  const groupsMap = new Map();
  for (const item of items) {
    const key = getEquivalenceKey(item.candidate, profile);
    if (!groupsMap.has(key)) {
      groupsMap.set(key, []);
    }
    groupsMap.get(key).push(item);
  }

  const groups = [];
  for (const [equivalenceKey, members] of groupsMap.entries()) {
    const sortedMembers = [...members].sort(compareRepresentativePriority);
    const representative = sortedMembers[0];
    groups.push({
      equivalenceKey,
      representative,
      members: sortedMembers,
      memberCount: sortedMembers.length,
    });
  }

  groups.sort((a, b) => compareRepresentativePriority(a.representative, b.representative));
  return groups;
}

function describeCandidateDifference(c) {
  const parts = [];
  const label = c.label || c.text || c.placeholder || c.tagName;
  if (c.hrefHostname) {
    parts.push(`${c.hrefHostname}${c.hrefPath && c.hrefPath !== '/' ? c.hrefPath : '/'}`);
  }
  if (c.formId || c.formName) {
    parts.push(`form "${c.formId || c.formName}"`);
  }
  if (c.siblingContext) {
    parts.push(`near "${c.siblingContext}"`);
  }
  if (c.containerContext?.role || c.containerContext?.tag) {
    const cName = c.containerContext.label || c.containerContext.role || c.containerContext.tag;
    parts.push(`in ${cName}`);
  } else if (c.inMain) {
    parts.push('in main content');
  } else if (c.inNavOrFooter) {
    parts.push('in navigation/footer');
  }
  return parts.length > 0 ? `"${label}" [${parts.join(', ')}]` : `"${label}"`;
}

function buildAmbiguityClarificationMessage(candidates, topConfidence) {
  const summaries = candidates
    .slice(0, 4)
    .map((item, idx) => `(${idx + 1}) ${describeCandidateDifference(item.candidate)}`);
  return `Multiple matching elements (${candidates.length}) found with similar confidence (${topConfidence}%): ${summaries.join('; ')}. Please clarify which element to target.`;
}

function buildGroundedTarget(candidate, confidence, matchingReasons, intentKind = 'GENERAL') {
  return {
    elementId: candidate.elementId,
    observationEpoch: candidate.observationEpoch ?? null,
    url: typeof window !== 'undefined' ? window.location.href : '',
    role: candidate.role || '',
    tagName: candidate.tagName,
    accessibleName: candidate.label || '',
    region: candidate.region || 'page',
    selector: candidate.selector || null,
    confidence,
    intentKind,
    reasons: matchingReasons || [],
  };
}

function findSearchDiscoveryTrigger(interactiveElements, options = {}) {
  const triggerTarget = {
    category: 'clickable',
    accessibleName: 'Search',
    text: 'Search',
  };
  const triggerIntent = {
    intentKind: 'SEARCH_TRIGGER',
    isSearchInputIntent: false,
    isSearchTriggerIntent: true,
    isGenericSearchPhrase: true,
  };
  const scoredTriggers = [];

  for (const cand of interactiveElements) {
    if (!cand.visible || !cand.enabled || cand.obscured) continue;
    if (cand.category !== 'clickable') continue;
    // Skip ordinary external navigation links unless expandable/dialog trigger
    const isExternalNavLink =
      cand.tagName === 'A' &&
      cand.hrefHostname &&
      !cand.expandable?.isExpandable &&
      !cand.inSearchRegion;
    if (isExternalNavLink) continue;

    const triggerText = [
      cand.label,
      cand.text,
      cand.title,
      cand.aria?.['aria-label'],
      cand.aria?.['aria-controls'],
    ]
      .filter(Boolean)
      .join(' ');
    const looksLikeSearchTrigger =
      Boolean(cand.isSearchControl) || SEARCH_INTENT_RE.test(triggerText);
    if (!looksLikeSearchTrigger) continue;

    let score = 60;
    const reasons = ['Visible enabled search trigger'];
    if (cand.expandable?.ariaExpanded === 'false') {
      score += 15;
      reasons.push('Collapsed expandable control (aria-expanded="false")');
    } else if (cand.expandable?.isExpandable) {
      score += 10;
      reasons.push('Expandable/dialog trigger control');
    }
    if (cand.isIconOnly) {
      score += 8;
      reasons.push('Icon-only search trigger');
    }
    if (cand.inHeader || cand.inSearchRegion) {
      score += 7;
      reasons.push('Located in header/search region');
    }
    if (cand.isSubmitButton && cand.inForm) {
      score -= 15;
    }

    if (score >= (options.minConfidence ?? DEFAULT_RESOLVER_OPTIONS.minConfidence)) {
      scoredTriggers.push({
        candidate: cand,
        confidence: Math.min(100, score),
        matchingReasons: reasons,
        factors: { intentKind: triggerIntent.intentKind },
      });
    }
  }

  if (scoredTriggers.length === 0) {
    return {
      available: false,
      strategy: null,
      reason: 'NO_SEARCH_INTERFACE',
      trigger: null,
      candidates: [],
    };
  }

  scoredTriggers.sort((a, b) => b.confidence - a.confidence);
  const top = scoredTriggers[0];
  const second = scoredTriggers[1];
  const margin = second ? top.confidence - second.confidence : null;

  if (second && margin <= (options.ambiguityMargin ?? DEFAULT_RESOLVER_OPTIONS.ambiguityMargin)) {
    const tied = scoredTriggers.filter((t) => top.confidence - t.confidence <= (options.ambiguityMargin ?? DEFAULT_RESOLVER_OPTIONS.ambiguityMargin));
    const groups = groupEquivalentCandidates(tied, INTENT_PROFILES.GENERAL_INTERACTION);
    if (groups.length > 1) {
      return {
        available: false,
        strategy: null,
        reason: 'AMBIGUOUS_SEARCH_TRIGGERS',
        trigger: null,
        candidates: groups.map((g) =>
          formatResolvedElement(
            g.representative.candidate,
            g.representative.confidence,
            g.representative.matchingReasons,
            g.representative.factors
          )
        ),
      };
    }
  }

  const formattedTrigger = formatResolvedElement(
    top.candidate,
    top.confidence,
    top.matchingReasons,
    top.factors
  );
  return {
    available: true,
    strategy: 'CLICK_SEARCH_TRIGGER',
    reason: 'No visible search input found; unique search trigger button detected.',
    trigger: formattedTrigger,
    groundedTrigger: buildGroundedTarget(
      top.candidate,
      top.confidence,
      top.matchingReasons,
      'SEARCH_TRIGGER'
    ),
    suggestedAction: {
      actionType: 'CLICK',
      target: {
        role: formattedTrigger.role || 'button',
        accessibleName: formattedTrigger.accessibleName || undefined,
        category: 'clickable',
      },
    },
    candidates: [],
  };
}

function formatResolvedElement(candidate, confidence, matchingReasons, factors = null) {
  return {
    elementId: candidate.elementId,
    category: candidate.category,
    tagName: candidate.tagName,
    accessibleName: candidate.label,
    text: candidate.text,
    placeholder: candidate.placeholder,
    inputType: candidate.inputType,
    role: candidate.role,
    hrefHostname: candidate.hrefHostname || '',
    hrefDomain: candidate.hrefDomain || '',
    hrefPath: candidate.hrefPath || '',
    normalizedHref: candidate.normalizedHref || '',
    inViewport: candidate.inViewport ?? true,
    obscured: candidate.obscured ?? false,
    interactable: candidate.interactable ?? (candidate.visible && candidate.enabled),
    inForm: candidate.inForm ?? false,
    formId: candidate.formId || '',
    formName: candidate.formName || '',
    inMain: candidate.inMain ?? false,
    inMenu: candidate.inMenu ?? false,
    siblingContext: candidate.siblingContext || '',
    containerContext: candidate.containerContext || null,
    boundingRect: candidate.boundingRect || null,
    confidence,
    factors,
    matchingReasons,
    selector: candidate.selector,
  };
}

function buildDiagnostics({
  target,
  profile,
  totalDiscovered,
  filteredOutReasons,
  scored,
  ambiguityDecision,
  outcome,
}) {
  return {
    intentProfile: profile.name,
    targetSummary: {
      role: target.role || null,
      tagName: target.tagName || null,
      accessibleName: target.accessibleName || null,
      text: target.text || null,
      placeholder: target.placeholder || null,
      category: target.category || null,
      contextDescription: target.contextDescription || null,
      domainHint: target.domainHint || null,
      urlHint: target.urlHint || null,
    },
    totalDiscovered,
    filteredOutCount:
      filteredOutReasons.hiddenOrDisabled +
      filteredOutReasons.hardConstraint +
      filteredOutReasons.noSemanticMatch +
      filteredOutReasons.belowMinConfidence,
    filteredOutReasons,
    evaluatedCount: scored.length,
    ranking: scored.slice(0, 6).map((item, index) => ({
      rank: index + 1,
      elementId: item.candidate.elementId,
      tagName: item.candidate.tagName,
      role: item.candidate.role,
      accessibleName: item.candidate.label,
      hrefHostname: item.candidate.hrefHostname || null,
      inForm: Boolean(item.candidate.inForm),
      inMain: Boolean(item.candidate.inMain),
      inMenu: Boolean(item.candidate.inMenu),
      inViewport: item.candidate.inViewport ?? true,
      obscured: Boolean(item.candidate.obscured),
      confidence: item.confidence,
      factors: item.factors,
      matchingReasons: item.matchingReasons,
    })),
    ambiguityDecision,
    outcome,
  };
}

/**
 * Resolves a structured target description against the current page's interactive elements.
 * @param {object} rawTarget
 * @param {Partial<typeof DEFAULT_RESOLVER_OPTIONS> & { resolutionContext?: object }} [customOptions]
 * @returns {object}
 */
export function resolveTarget(rawTarget, customOptions = {}) {
  const options = {
    ...DEFAULT_RESOLVER_OPTIONS,
    ...(typeof customOptions === 'object' && customOptions !== null ? customOptions : {}),
  };
  const resolutionContext = customOptions?.resolutionContext || null;

  const validation = validateTargetDescription(rawTarget);
  if (!validation.valid) {
    return {
      success: false,
      status: TARGET_STATUS.INVALID_TARGET,
      data: null,
      candidates: [],
      diagnostics: null,
      error: validation.error,
    };
  }

  const target = validation.target;
  const profile = inferIntentProfile(target, resolutionContext);
  const targetIntent = interpretTargetIntent(target, resolutionContext);

  // Direct reference resolution when elementId is provided
  if (target.elementId) {
    const expectedEpoch = customOptions?.expectedObservationEpoch ?? null;
    const refResult = resolveElementReference(target.elementId, expectedEpoch);
    if (refResult.status !== 'FOUND') {
      return {
        success: false,
        status:
          refResult.status === 'STALE_ELEMENT'
            ? TARGET_STATUS.STALE_ELEMENT
            : TARGET_STATUS.NOT_FOUND,
        data: null,
        candidates: [],
        diagnostics: { outcome: refResult.status, elementId: target.elementId },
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
        diagnostics: { outcome: TARGET_STATUS.STALE_ELEMENT, elementId: target.elementId },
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
      diagnostics: { outcome: TARGET_STATUS.FOUND, elementId: target.elementId },
      error: null,
    };
  }

    const { interactiveElements, observationEpoch } = detectInteractiveElements();
    const filteredOutReasons = {
    hiddenOrDisabled: 0,
    hardConstraint: 0,
    contradiction: 0, // alias kept for backward compatibility
    noSemanticMatch: 0,
    belowMinConfidence: 0,
    hardConstraintDetails: {},
  };
  const scored = [];
  let bestBelowThreshold = 0;

  for (const candidate of interactiveElements) {
    const result = scoreCandidate(target, candidate, resolutionContext, profile, targetIntent);
    if (result.rejectedReason) {
      filteredOutReasons[result.rejectedReason] += 1;
      if (result.rejectedReason === 'hardConstraint') {
        filteredOutReasons.contradiction += 1;
        if (result.detail) {
          filteredOutReasons.hardConstraintDetails[result.detail] =
            (filteredOutReasons.hardConstraintDetails[result.detail] || 0) + 1;
        }
      }
      continue;
    }
    if (result.confidence >= options.minConfidence) {
      scored.push(result);
    } else {
      filteredOutReasons.belowMinConfidence += 1;
      if (result.confidence > bestBelowThreshold) {
        bestBelowThreshold = result.confidence;
      }
    }
  }

  if (scored.length === 0) {
    const discovery = targetIntent.isSearchInputIntent
      ? findSearchDiscoveryTrigger(interactiveElements, options)
      : null;
    const poorQuality = bestBelowThreshold > 0;
    const errorMsg = discovery?.available
      ? 'No visible search input found; a search trigger button is available to reveal it.'
      : poorQuality
        ? `No candidate met minimum confidence (${options.minConfidence}%; best match was ${bestBelowThreshold}%).`
        : 'No matching visible, enabled element satisfied the target constraints.';
    return {
      success: false,
      status: TARGET_STATUS.NOT_FOUND,
      data: null,
      groundedTarget: null,
      candidates: discovery?.candidates || [],
      diagnostics: {
        ...buildDiagnostics({
          target,
          profile,
          totalDiscovered: interactiveElements.length,
          filteredOutReasons,
          scored: [],
          ambiguityDecision: {
            isAmbiguous: false,
            reason: discovery?.available
              ? 'SEARCH_TRIGGER_DISCOVERY_AVAILABLE'
              : poorQuality
                ? 'LOW_CONFIDENCE_TARGET'
                : 'NO_MATCHING_CANDIDATES',
          },
          outcome: TARGET_STATUS.NOT_FOUND,
        }),
        observationEpoch,
        intentKind: targetIntent.intentKind,
        ...(discovery ? { discovery } : {}),
      },
      error: errorMsg,
    };
  }

  scored.sort((a, b) => b.confidence - a.confidence);
  const top = scored[0];
  const second = scored[1];
  const margin = second ? top.confidence - second.confidence : null;

  if (second && margin <= options.ambiguityMargin) {
    const tiedItems = scored.filter(
      (item) => top.confidence - item.confidence <= options.ambiguityMargin
    );
    const groups = groupEquivalentCandidates(tiedItems, profile);
    const equivalenceSummary = {
      groupsFormed: groups.length,
      collapsedDuplicateCount: tiedItems.length - groups.length,
      groups: groups.slice(0, 6).map((g) => ({
        equivalenceKey: g.equivalenceKey,
        memberCount: g.memberCount,
        representativeId: g.representative.candidate.elementId,
        confidence: g.representative.confidence,
      })),
    };

    // If all tied candidates collapse into a single equivalent outcome, select the best representative
    if (groups.length === 1) {
      const winner = groups[0].representative;
      const alternatives = scored
        .filter((item) => item.candidate.elementId !== winner.candidate.elementId)
        .slice(0, options.maxAlternatives)
        .map((item) =>
          formatResolvedElement(
            item.candidate,
            item.confidence,
            item.matchingReasons,
            item.factors
          )
        );

      return {
        success: true,
        status: TARGET_STATUS.FOUND,
        data: formatResolvedElement(
          winner.candidate,
          winner.confidence,
          winner.matchingReasons,
          winner.factors
        ),
        groundedTarget: buildGroundedTarget(
          winner.candidate,
          winner.confidence,
          winner.matchingReasons,
          targetIntent.intentKind
        ),
        candidates: alternatives,
        diagnostics: {
          ...buildDiagnostics({
            target,
            profile,
            totalDiscovered: interactiveElements.length,
            filteredOutReasons,
            scored,
            ambiguityDecision: {
              isAmbiguous: false,
              topConfidence: winner.confidence,
              secondConfidence: second.confidence,
              margin,
              threshold: options.ambiguityMargin,
              reason: 'EQUIVALENT_OUTCOME_GROUPED',
            },
            outcome: TARGET_STATUS.FOUND,
          }),
          equivalenceGrouping: equivalenceSummary,
        },
        error: null,
      };
    }

    // Multiple distinct outcome groups remain within ambiguity margin
    const distinctRepresentatives = groups.map((g) => g.representative);
    const ambiguousCandidates = distinctRepresentatives
      .slice(0, options.maxAlternatives)
      .map((item) =>
        formatResolvedElement(
          item.candidate,
          item.confidence,
          item.matchingReasons,
          item.factors
        )
      );

    return {
      success: false,
      status: TARGET_STATUS.AMBIGUOUS,
      data: null,
      candidates: ambiguousCandidates,
      diagnostics: {
        ...buildDiagnostics({
          target,
          profile,
          totalDiscovered: interactiveElements.length,
          filteredOutReasons,
          scored,
          ambiguityDecision: {
            isAmbiguous: true,
            topConfidence: top.confidence,
            secondConfidence: distinctRepresentatives[1]?.confidence ?? second.confidence,
            margin,
            threshold: options.ambiguityMargin,
            reason: 'MULTIPLE_PLAUSIBLE_CANDIDATES',
          },
          outcome: TARGET_STATUS.AMBIGUOUS,
        }),
        equivalenceGrouping: equivalenceSummary,
      },
      error: buildAmbiguityClarificationMessage(distinctRepresentatives, top.confidence),
    };
  }

  const alternatives = scored
    .slice(1, 1 + options.maxAlternatives)
    .map((item) =>
      formatResolvedElement(
        item.candidate,
        item.confidence,
        item.matchingReasons,
        item.factors
      )
    );

  return {
    success: true,
    status: TARGET_STATUS.FOUND,
    data: formatResolvedElement(
      top.candidate,
      top.confidence,
      top.matchingReasons,
      top.factors
    ),
    groundedTarget: buildGroundedTarget(
      top.candidate,
      top.confidence,
      top.matchingReasons,
      targetIntent.intentKind
    ),
    candidates: alternatives,
    diagnostics: buildDiagnostics({
      target,
      profile,
      totalDiscovered: interactiveElements.length,
      filteredOutReasons,
      scored,
      ambiguityDecision: {
        isAmbiguous: false,
        topConfidence: top.confidence,
        secondConfidence: second ? second.confidence : null,
        margin,
        threshold: options.ambiguityMargin,
        reason: 'UNIQUE_TOP_CANDIDATE',
      },
      outcome: TARGET_STATUS.FOUND,
    }),
    error: null,
  };
}
