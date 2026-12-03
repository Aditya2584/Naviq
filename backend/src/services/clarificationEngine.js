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

function getKnownFieldKeys(intent) {
  const keys = new Set();
  for (const entity of intent.entities || []) {
    keys.add(normalizeKey(entity.name));
  }
  for (const constraint of intent.constraints || []) {
    keys.add(normalizeKey(constraint.type));
  }
  return keys;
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
    (item) => !knownKeys.has(normalizeKey(item.field))
  );

  const blockingMissing = filteredMissing.filter(
    (item) => item.blocksPlanning && item.source !== 'DISCOVERABLE_FROM_SITE'
  );
  const ambiguities = intentDraft.ambiguities || [];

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
  // Merge entities: keep existing entities if model omitted them, override only if same name updated cleanly
  const entityMap = new Map();
  for (const entity of previousIntent.entities || []) {
    entityMap.set(normalizeKey(entity.name), entity);
  }

  const hasNewAmbiguity = (modelOutput.ambiguities || []).length > 0;
  if (!hasNewAmbiguity) {
    for (const entity of modelOutput.entities || []) {
      entityMap.set(normalizeKey(entity.name), entity);
    }
  } else {
    // When clarification itself is ambiguous, only add brand new non-conflicting entities
    for (const entity of modelOutput.entities || []) {
      const key = normalizeKey(entity.name);
      if (!entityMap.has(key)) {
        entityMap.set(key, entity);
      }
    }
  }

  // Merge explicit constraints: never silently overwrite previous constraints if ambiguous
  const constraintMap = new Map();
  for (const c of previousIntent.constraints || []) {
    constraintMap.set(`${normalizeKey(c.type)}:${normalizeKey(c.value)}`, c);
  }
  if (!hasNewAmbiguity) {
    for (const c of modelOutput.constraints || []) {
      constraintMap.set(`${normalizeKey(c.type)}:${normalizeKey(c.value)}`, c);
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
