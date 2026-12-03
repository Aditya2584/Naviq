/**
 * Deterministic Clarification Engine for Naviq.
 * Evaluates whether a structured intent has enough information to proceed,
 * generates concise clarification questions, and safely merges multi-turn updates.
 */

function normalizeKey(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

const CANONICAL_FIELD_ALIASES = {
  departure: 'origin',
  departurecity: 'origin',
  departurelocation: 'origin',
  from: 'origin',
  arrival: 'destination',
  arrivalcity: 'destination',
  to: 'destination',
  traveldate: 'date',
  departuredate: 'date',
  budget: 'maxprice',
  price: 'maxprice',
  item: 'product',
};

function canonicalizeKey(value) {
  const norm = normalizeKey(value);
  return CANONICAL_FIELD_ALIASES[norm] || norm;
}

const SINGLE_VALUED_CONSTRAINT_TYPES = new Set([
  'maxprice',
  'minprice',
  'budget',
  'date',
  'departuredate',
  'returndate',
  'timeframe',
  'location',
  'origin',
  'destination',
  'sortby',
  'limit',
  'quantity',
]);

function getKnownFieldKeys(intent) {
  const keys = new Set();
  for (const entity of intent.entities || []) {
    keys.add(canonicalizeKey(entity.name));
  }
  for (const constraint of intent.constraints || []) {
    keys.add(canonicalizeKey(constraint.type));
  }
  return keys;
}

export function detectConstraintContradictions(constraints = []) {
  const contradictions = [];
  const byNumericBound = new Map();
  const byValuePolarity = new Map();

  for (const c of constraints) {
    const typeKey = normalizeKey(c.type);
    const valueKey = normalizeKey(c.value);

    // Check INCLUDE vs EXCLUDE conflict on same value
    if (valueKey) {
      const pol = c.polarity === 'EXCLUDE' ? 'EXCLUDE' : 'INCLUDE';
      const existingPol = byValuePolarity.get(valueKey);
      if (existingPol && existingPol !== pol) {
        contradictions.push({
          description: `Conflicting requirement for "${c.value}" (both included and excluded).`,
          interpretations: [`Include ${c.value}`, `Exclude ${c.value}`],
          reason: 'A requirement cannot be both included and excluded simultaneously.',
        });
      } else {
        byValuePolarity.set(valueKey, pol);
      }
    }

    // Check min_X > max_X numeric contradiction
    if (typeof c.numericValue === 'number' && Number.isFinite(c.numericValue)) {
      if (typeKey.startsWith('min')) {
        const base = typeKey.slice(3) || 'value';
        const entry = byNumericBound.get(base) || {};
        entry.min = c;
        byNumericBound.set(base, entry);
      } else if (typeKey.startsWith('max')) {
        const base = typeKey.slice(3) || 'value';
        const entry = byNumericBound.get(base) || {};
        entry.max = c;
        byNumericBound.set(base, entry);
      }
    }
  }

  for (const [base, { min, max }] of byNumericBound.entries()) {
    if (min && max && min.numericValue > max.numericValue) {
      contradictions.push({
        description: `Minimum ${base} (${min.value}) exceeds maximum ${base} (${max.value}).`,
        interpretations: [
          `Use minimum ${min.value}`,
          `Use maximum ${max.value}`,
        ],
        reason: 'Minimum bound cannot be greater than maximum bound.',
      });
    }
  }

  return contradictions;
}

function buildClarificationQuestions(blockingMissing, ambiguities) {
  const questions = [];

  for (const item of blockingMissing) {
    if (questions.length >= 4) break;
    questions.push(`Please specify ${item.field} (${item.reason}).`);
  }

  for (const amb of ambiguities) {
    if (questions.length >= 5) break;
    const options = amb.interpretations.slice(0, 3).join(' or ');
    questions.push(`${amb.description} Did you mean ${options}?`);
  }

  return Array.from(new Set(questions));
}

/**
 * Evaluates an intent draft and computes clarification status and questions.
 * @param {object} intentDraft
 * @returns {object}
 */
export function evaluateIntentClarification(intentDraft) {
  const knownKeys = getKnownFieldKeys(intentDraft);

  // Filter out missingInformation items that are already satisfied by entities/constraints
  const filteredMissing = (intentDraft.missingInformation || []).filter(
    (item) => !knownKeys.has(canonicalizeKey(item.field))
  );

  const blockingMissing = filteredMissing.filter(
    (item) => item.blocksPlanning && item.source !== 'DISCOVERABLE_FROM_SITE'
  );

  const detectedContradictions = detectConstraintContradictions(
    intentDraft.constraints || []
  );
  const existingDescriptions = new Set(
    (intentDraft.ambiguities || []).map((a) => a.description)
  );
  const ambiguities = [
    ...(intentDraft.ambiguities || []),
    ...detectedContradictions.filter((c) => !existingDescriptions.has(c.description)),
  ].slice(0, 10);

  let status = 'READY';
  let clarificationQuestions = [];

  if (intentDraft.unsupportedReason) {
    status = 'UNSUPPORTED';
  } else if (
    blockingMissing.length > 0 ||
    ambiguities.length > 0 ||
    intentDraft.confidence < 0.35
  ) {
    status = 'NEEDS_CLARIFICATION';
    clarificationQuestions = buildClarificationQuestions(
      blockingMissing,
      ambiguities
    );
    if (clarificationQuestions.length === 0) {
      clarificationQuestions.push(
        'Could you provide more specific details about what you want to accomplish?'
      );
    }
  }

  return {
    ...intentDraft,
    missingInformation: filteredMissing,
    ambiguities,
    status,
    clarificationQuestions,
  };
}

/**
 * Merges a model-updated intent with the previous validated intent without losing
 * previously provided entities or explicit constraints.
 * @param {object} previousIntent
 * @param {object} modelOutput
 * @param {string} clarificationResponse
 * @returns {object}
 */
export function mergeClarificationSafely(
  previousIntent,
  modelOutput,
  clarificationResponse
) {
  // Merge entities: keep existing entities if model omitted them, override only if same canonical name updated cleanly
  const entityMap = new Map();
  for (const entity of previousIntent.entities || []) {
    entityMap.set(canonicalizeKey(entity.name), entity);
  }

  const hasNewAmbiguity = (modelOutput.ambiguities || []).length > 0;
  if (!hasNewAmbiguity) {
    for (const entity of modelOutput.entities || []) {
      entityMap.set(canonicalizeKey(entity.name), entity);
    }
  } else {
    // When clarification itself is ambiguous, only add brand new non-conflicting entities
    for (const entity of modelOutput.entities || []) {
      const key = canonicalizeKey(entity.name);
      if (!entityMap.has(key)) {
        entityMap.set(key, entity);
      }
    }
  }

  // Merge explicit constraints: update single-valued constraint types cleanly, accumulate multi-valued ones
  const constraintMap = new Map();
  for (const c of previousIntent.constraints || []) {
    const canonType = canonicalizeKey(c.type);
    const mapKey = SINGLE_VALUED_CONSTRAINT_TYPES.has(canonType)
      ? canonType
      : `${canonType}:${normalizeKey(c.value)}`;
    constraintMap.set(mapKey, c);
  }
  if (!hasNewAmbiguity) {
    for (const c of modelOutput.constraints || []) {
      const canonType = canonicalizeKey(c.type);
      const mapKey = SINGLE_VALUED_CONSTRAINT_TYPES.has(canonType)
        ? canonType
        : `${canonType}:${normalizeKey(c.value)}`;
      constraintMap.set(mapKey, c);
    }
  }

  return {
    originalInstruction: previousIntent.originalInstruction,
    goal: modelOutput.goal || previousIntent.goal,
    category: modelOutput.category || previousIntent.category,
    expectedOutcome: modelOutput.expectedOutcome ?? previousIntent.expectedOutcome ?? null,
    confidence: Math.min(1, Math.max(0, Number(modelOutput.confidence) || 0)),
    entities: Array.from(entityMap.values()).slice(0, 30),
    constraints: Array.from(constraintMap.values()).slice(0, 20),
    missingInformation: modelOutput.missingInformation || [],
    ambiguities: modelOutput.ambiguities || [],
    clarificationUpdates: [
      ...(previousIntent.clarificationUpdates || []),
      clarificationResponse.trim(),
    ].slice(0, 20),
    unsupportedReason: modelOutput.unsupportedReason ?? null,
  };
}
