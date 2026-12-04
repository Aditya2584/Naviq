import { detectConstraintContradictions } from './clarificationEngine.js';
import {
  buildCapabilityLimitationMessage,
  detectRequestedCapabilities,
  isUnsupportedOutputOrExtractionEntity,
} from './capabilityRegistry.js';

/**
 * Independent Plan Completeness Validation Engine for Naviq (Phase 4.7).
 * Evaluates whether a structurally valid and safe action plan actually satisfies
 * the user's complete objective, constraints, intermediate operations, and
 * surfaces unsupported Phase 2 execution capabilities as explicit limitations.
 */

export const PLAN_COMPLETENESS_STATUSES = {
  VALID_COMPLETE: 'VALID_COMPLETE',
  VALID_WITH_LIMITATIONS: 'VALID_WITH_LIMITATIONS',
  INCOMPLETE: 'INCOMPLETE',
  INVALID: 'INVALID',
  NEEDS_CLARIFICATION: 'NEEDS_CLARIFICATION',
};

export const REQUIREMENT_STATUSES = {
  PRESERVED: 'PRESERVED',
  REPRESENTED_IN_ACTION: 'REPRESENTED_IN_ACTION',
  REQUIRES_PAGE_OBSERVATION: 'REQUIRES_PAGE_OBSERVATION',
  UNSUPPORTED: 'UNSUPPORTED',
  NEEDS_CLARIFICATION: 'NEEDS_CLARIFICATION',
  LOST: 'LOST',
};

const MULTI_STEP_SIGNAL_PATTERN =
  /\b(find|search|compare|filter|under|below|less than|top\s+\d+|recommend|best|summarize|summary|extract|fill|submit|book|purchase|buy|delete|remove|contact form|latest)\b/i;

const EXTRACTION_OR_ANALYSIS_PATTERN =
  /\b(compare|comparison|recommend|best\s+value|summarize|summary|extract|analyze|analyse)\b/i;

const SEARCH_OR_FILTER_SIGNAL_PATTERN =
  /\b(find|search|under|below|budget|filter|top\s+\d+|compare|latest)\b/i;

const FORM_FILL_SIGNAL_PATTERN = /\b(fill|form|contact|enter details|submit)\b/i;

const SENSITIVE_SIGNAL_PATTERN =
  /\b(delete|remove\s+account|close\s+account|deactivate|purchase|buy|checkout|pay|payment|book\s+a?\s*flight|confirm\s+booking|submit)\b/i;

const INTERACTIVE_OR_OBSERVATION_ACTIONS = new Set([
  'CLICK',
  'TYPE',
  'CLEAR',
  'FOCUS',
  'SCROLL',
  'SCROLL_INTO_VIEW',
]);

function normalizeForMatch(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/₹/g, ' inr ')
    .replace(/\$/g, ' usd ')
    .replace(/€/g, ' eur ')
    .replace(/£/g, ' gbp ')
    .replace(/,/g, '')
    .replace(/[^a-z0-9.\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function buildActionCorpus(plan) {
  const parts = [];

  for (const action of plan.actions || []) {
    parts.push(
      action.actionType,
      action.description,
      action.expectedOutcome,
      action.verificationRequirement,
      action.approvalReason,
      action.input?.text,
      action.input?.url,
      action.target?.accessibleName,
      action.target?.text,
      action.target?.placeholder,
      action.target?.name,
      action.target?.contextDescription,
      ...(action.preconditions || [])
    );
  }

  return normalizeForMatch(parts.filter(Boolean).join(' '));
}

const NUMBER_WORD_ALIASES = {
  '3': 'three',
  '4': 'four',
  '5': 'five',
  '6': 'six',
  '10': 'ten',
};

function corpusContainsToken(corpus, token) {
  if (corpus.includes(token)) return true;
  if (token.length > 3 && token.endsWith('s') && corpus.includes(token.slice(0, -1))) {
    return true;
  }
  return false;
}

function tokenAppearsInCorpus(rawValue, corpus) {
  const normalized = normalizeForMatch(rawValue);
  if (!normalized) return true;
  if (corpus.includes(normalized)) return true;

  if (NUMBER_WORD_ALIASES[normalized] && corpus.includes(NUMBER_WORD_ALIASES[normalized])) {
    return true;
  }

  // Fallback for multi-word values (e.g., "70000 inr" -> check significant tokens or numeric core)
  const tokens = normalized
    .split(' ')
    .filter((t) => t.length >= 3 && !['inr', 'usd', 'eur', 'gbp', 'rs'].includes(t));
  if (tokens.length === 0) return true;
  if (tokens.length === 1) {
    return corpusContainsToken(corpus, tokens[0]);
  }
  const matched = tokens.filter((t) => corpusContainsToken(corpus, t));
  return matched.length >= Math.ceil(tokens.length * 0.6);
}

function detectDeterministicLimitations(intentText, intent, plan) {
  const limitations = new Set(
    (plan.limitations || []).map((item) => item.trim()).filter(Boolean)
  );

  const { unsupported } = detectRequestedCapabilities(intentText, intent);
  const nonExecutableOutcome = ['COMPARISON', 'RECOMMENDATION', 'SUMMARY', 'EXTRACTED_INFORMATION'].includes(
    intent?.expectedOutcome
  );

  if (unsupported.length > 0 || EXTRACTION_OR_ANALYSIS_PATTERN.test(intentText) || nonExecutableOutcome) {
    const hasMention = Array.from(limitations).some((item) =>
      /\b(extract|compar|summariz|recommend|phase 2|not executable|manual|cannot automatically|unsupported)\b/i.test(
        item
      )
    );
    if (!hasMention) {
      limitations.add(
        buildCapabilityLimitationMessage(unsupported) ||
          'Structured data extraction, cross-item comparison, summarization, and recommendation synthesis are not executable actions in the current Phase 2 browser executor; browser steps prepare and display the relevant pages for review.'
      );
    }
  }

  return Array.from(limitations);
}

const NON_BLOCKING_PLATFORM_ENTITIES = new Set([
  'website',
  'site',
  'platform',
  'search_engine',
  'browser',
]);

function matchesRequirementInCorpus(req, corpus) {
  if (req.numericValue !== undefined && req.numericValue !== null) {
    const numStr = String(req.numericValue);
    if (corpus.includes(numStr) || tokenAppearsInCorpus(req.value, corpus)) {
      return true;
    }
  }
  if (tokenAppearsInCorpus(req.value, corpus)) return true;
  if (req.originalText && tokenAppearsInCorpus(req.originalText, corpus)) return true;
  return false;
}

function traceRequirements(plan, intent, actionCorpus, limitations, intentText = '') {
  const actions = plan.actions || [];
  const hasObservationAction = actions.some((a) =>
    ['SCROLL', 'SCROLL_INTO_VIEW', 'CLICK'].includes(a.actionType)
  );
  const hasNavigateAction = actions.some((a) => a.actionType === 'NAVIGATE');
  const traceability = [];

  for (const constraint of intent?.constraints || []) {
    const inActions = matchesRequirementInCorpus(constraint, actionCorpus);
    const isObservationCriterion =
      ['COMPARATIVE', 'QUALITATIVE'].includes(constraint.category) ||
      /\b(criteria|rating|battery|popularity|difficulty|use_cases|quality)\b/i.test(
        constraint.type
      );
    const isPreference = constraint.requirementLevel === 'PREFERRED';

    let status = REQUIREMENT_STATUSES.LOST;
    let reason = 'Constraint was not represented in planned browser actions.';

    if (inActions) {
      status = REQUIREMENT_STATUSES.REPRESENTED_IN_ACTION;
      reason = 'Constraint is directly represented in planned browser actions.';
    } else if ((isObservationCriterion || isPreference) && hasObservationAction) {
      status = REQUIREMENT_STATUSES.REQUIRES_PAGE_OBSERVATION;
      reason = 'Criterion/preference is observable during planned page inspection steps.';
    } else if (
      (constraint.category === 'OPERATIONAL' || isObservationCriterion) &&
      limitations.length > 0
    ) {
      status = REQUIREMENT_STATUSES.UNSUPPORTED;
      reason = 'Requirement involves analysis/execution outside Phase 2 capabilities and is documented in limitations.';
    }

    traceability.push({
      kind: 'constraint',
      name: constraint.type,
      value: constraint.value,
      operator: constraint.operator ?? null,
      unit: constraint.unit ?? null,
      polarity: constraint.polarity ?? 'INCLUDE',
      requirementLevel: constraint.requirementLevel ?? 'MANDATORY',
      originalText: constraint.originalText ?? null,
      status,
      reason,
    });
  }

  for (const entity of intent?.entities || []) {
    const entityName = String(entity.name || '').toLowerCase();
    const inActions = tokenAppearsInCorpus(entity.value, actionCorpus);

    // Website/platform entities are satisfied if the plan navigates to a matching host/URL
    if (NON_BLOCKING_PLATFORM_ENTITIES.has(entityName) && hasNavigateAction && !inActions) {
      traceability.push({
        kind: 'entity',
        name: entity.name,
        value: entity.value,
        operator: null,
        unit: null,
        polarity: 'INCLUDE',
        requirementLevel: 'MANDATORY',
        originalText: null,
        status: REQUIREMENT_STATUSES.PRESERVED,
        reason: 'Target website/platform is addressed via navigation.',
      });
      continue;
    }

    // Requested information/extraction targets are outside Phase 2 execution; mark UNSUPPORTED when browser steps prepare the page and limitations document it
    if (
      !inActions &&
      isUnsupportedOutputOrExtractionEntity(entity, intentText, intent) &&
      (hasObservationAction || hasNavigateAction) &&
      limitations.length > 0
    ) {
      traceability.push({
        kind: 'entity',
        name: entity.name,
        value: entity.value,
        operator: null,
        unit: null,
        polarity: 'INCLUDE',
        requirementLevel: 'MANDATORY',
        originalText: null,
        status: REQUIREMENT_STATUSES.UNSUPPORTED,
        reason:
          'Requested information extraction/output is outside Phase 2 execution capabilities and is documented in limitations; browser steps navigate to and display the target page.',
      });
      continue;
    }

    traceability.push({
      kind: 'entity',
      name: entity.name,
      value: entity.value,
      operator: null,
      unit: null,
      polarity: 'INCLUDE',
      requirementLevel: 'MANDATORY',
      originalText: null,
      status: inActions
        ? REQUIREMENT_STATUSES.REPRESENTED_IN_ACTION
        : REQUIREMENT_STATUSES.LOST,
      reason: inActions
        ? 'Entity is represented in planned browser actions.'
        : 'Entity was omitted from planned browser actions.',
    });
  }

  return traceability;
}

/**
 * Evaluates plan completeness independently of Zod schema validity.
 *
 * @param {object} plan - Normalized action plan from validateAndNormalizePlan
 * @param {object} intent - Validated intent representation
 * @param {object} safetyValidation - Output from validatePlanSafety
 * @returns {object} Completeness assessment summary
 */
export function evaluatePlanCompleteness(plan, intent, safetyValidation) {
  const missingSteps = [];
  const missingConstraints = [];
  const warnings = [];

  if (!safetyValidation?.valid || (safetyValidation.unsupportedActions || []).length > 0) {
    return {
      status: PLAN_COMPLETENESS_STATUSES.INVALID,
      complete: false,
      summary: 'Plan failed safety validation or contains unsupported browser actions.',
      checks: {
        addressesObjective: false,
        preservesConstraints: false,
        includesIntermediateSteps: false,
        logicalOrder: false,
        clearPreconditions: false,
        definedExpectedOutcomes: false,
        unsupportedCapabilitiesIdentified: false,
        noDuplicateActions: false,
      },
      missingSteps: [],
      missingConstraints: [],
      limitations: plan?.limitations || [],
      warnings: [],
    };
  }

  const contradictions = detectConstraintContradictions(intent?.constraints || []);
  if (intent?.status === 'NEEDS_CLARIFICATION' || plan?.status === 'NEEDS_CONTEXT' || contradictions.length > 0) {
    return {
      status: PLAN_COMPLETENESS_STATUSES.NEEDS_CLARIFICATION,
      complete: false,
      summary:
        contradictions.length > 0
          ? `Contradictory constraints detected: ${contradictions[0].description}`
          : 'Additional user clarification or page context is required to complete the plan.',
      checks: {
        addressesObjective: false,
        preservesConstraints: true,
        includesIntermediateSteps: false,
        logicalOrder: true,
        clearPreconditions: true,
        definedExpectedOutcomes: true,
        unsupportedCapabilitiesIdentified: true,
        noDuplicateActions: true,
      },
      missingSteps: [],
      missingConstraints: [],
      limitations: plan?.limitations || [],
      warnings: [],
    };
  }

  const actions = plan.actions || [];
  const intentText = [
    intent?.originalInstruction,
    intent?.goal,
    ...(intent?.clarificationUpdates || []),
  ]
    .filter(Boolean)
    .join(' ');
  const corpus = buildActionCorpus(plan);

  const isMultiStepObjective =
    MULTI_STEP_SIGNAL_PATTERN.test(intentText) ||
    ['SEARCH', 'COMPARE', 'EXTRACT_INFORMATION', 'FORM_FILLING', 'PURCHASE', 'BOOKING'].includes(
      intent?.category
    );

  const hasOnlySingleNavigate =
    actions.length === 1 && actions[0]?.actionType === 'NAVIGATE';

  // 1 & 3. Objective coverage and intermediate operations
  if (isMultiStepObjective && hasOnlySingleNavigate) {
    missingSteps.push(
      'Plan only navigates to a website and omits the required search, filtering, form interaction, or observation steps.'
    );
  }

  if (
    SEARCH_OR_FILTER_SIGNAL_PATTERN.test(intentText) &&
    !hasOnlySingleNavigate &&
    !actions.some((a) => INTERACTIVE_OR_OBSERVATION_ACTIONS.has(a.actionType))
  ) {
    missingSteps.push(
      'Search, filtering, or observation steps are missing from the action sequence.'
    );
  }

  if (
    FORM_FILL_SIGNAL_PATTERN.test(intentText) &&
    !actions.some((a) => a.actionType === 'TYPE' || a.actionType === 'FOCUS')
  ) {
    missingSteps.push(
      'Form filling objective requires field input actions (TYPE/FOCUS) before submission.'
    );
  }

  if (
    SENSITIVE_SIGNAL_PATTERN.test(intentText) &&
    !plan.stoppedAtApprovalBoundary &&
    !actions.some((a) => a.requiresApproval)
  ) {
    warnings.push(
      'Sensitive or irreversible intent detected without an explicit approval-boundary action.'
    );
  }

  // 2 & 7. Unsupported capabilities & generalized per-requirement traceability
  const capabilities = detectRequestedCapabilities(intentText, intent);
  const limitations = detectDeterministicLimitations(intentText, intent, plan);
  const requirementTraceability = traceRequirements(
    plan,
    intent,
    corpus,
    limitations,
    intentText
  );

  for (const item of requirementTraceability) {
    if (item.status === REQUIREMENT_STATUSES.LOST) {
      missingConstraints.push(`${item.name}: ${item.value}`);
    }
  }

  // 4, 5, 6, 8. Structural & semantic step checks
  const logicalOrder = actions.every((a, idx) => a.stepNumber === idx + 1);
  const clearPreconditions = actions.every(
    (a) => Array.isArray(a.preconditions) && a.preconditions.length > 0
  );
  const definedExpectedOutcomes =
    actions.every(
      (a) =>
        typeof a.expectedOutcome === 'string' &&
        a.expectedOutcome.trim().length > 0 &&
        typeof a.verificationRequirement === 'string' &&
        a.verificationRequirement.trim().length > 0
    ) && Boolean(plan.expectedFinalOutcome || plan.goal);

  const noDuplicateActions = !(safetyValidation.errors || []).some(
    (e) => e.code === 'DUPLICATE_CONSECUTIVE_ACTION'
  );

  const hasLimitations = limitations.length > 0;

  const addressesObjective = missingSteps.length === 0 && actions.length > 0;
  const preservesConstraints = missingConstraints.length === 0;
  const includesIntermediateSteps = missingSteps.length === 0;

  const isComplete =
    addressesObjective &&
    preservesConstraints &&
    includesIntermediateSteps &&
    logicalOrder &&
    clearPreconditions &&
    definedExpectedOutcomes &&
    noDuplicateActions;

  let status = PLAN_COMPLETENESS_STATUSES.VALID_COMPLETE;
  let summary = `Plan covers all ${actions.length} required browser step(s) and preserves stated constraints.`;

  if (!isComplete) {
    status = PLAN_COMPLETENESS_STATUSES.INCOMPLETE;
    summary =
      missingSteps[0] ||
      (missingConstraints.length > 0
        ? `Plan omitted requested constraint(s)/entity(ies): ${missingConstraints.join(', ')}.`
        : 'Plan is missing required intermediate steps or expected outcomes.');
  } else if (hasLimitations) {
    status = PLAN_COMPLETENESS_STATUSES.VALID_WITH_LIMITATIONS;
    summary = `Plan covers all achievable Phase 2 browser steps (${actions.length} steps) with ${limitations.length} documented execution limitation(s).`;
  }

  return {
    status,
    complete: isComplete,
    summary,
    checks: {
      addressesObjective,
      preservesConstraints,
      includesIntermediateSteps,
      logicalOrder,
      clearPreconditions,
      definedExpectedOutcomes,
      unsupportedCapabilitiesIdentified: true,
      noDuplicateActions,
    },
    missingSteps,
    missingConstraints,
    requirementTraceability,
    capabilities,
    limitations,
    warnings,
  };
}
