import '../prompts/templates/intentUnderstandingPrompt.js';
import '../prompts/templates/intentClarificationPrompt.js';
import {
  INTENT_UNDERSTANDING_TEMPLATE_ID,
  INTENT_UNDERSTANDING_TEMPLATE_VERSION,
} from '../prompts/templates/intentUnderstandingPrompt.js';
import {
  INTENT_CLARIFICATION_TEMPLATE_ID,
  INTENT_CLARIFICATION_TEMPLATE_VERSION,
} from '../prompts/templates/intentClarificationPrompt.js';
import {
  intentModelOutputSchema,
  intentRepresentationSchema,
} from '../utils/intentSchemas.js';
import {
  evaluateIntentClarification,
  mergeClarificationSafely,
} from './clarificationEngine.js';
import { AiServiceError } from './geminiService.js';
import { createStructuredAiService } from './structuredAiService.js';
import { logger } from '../utils/logger.js';

/**
 * High-level Intent Understanding and Multi-Turn Clarification Service.
 * Reuses Phase 4.2's Structured AI Service and Prompt Registry.
 */
export function createIntentService(config, deps = {}) {
  const structuredAiService =
    deps.structuredAiService || createStructuredAiService(config, deps);

  async function understandIntent(task, options = {}) {
    const { data: modelOutput, meta } =
      await structuredAiService.runStructuredPrompt({
        templateId: INTENT_UNDERSTANDING_TEMPLATE_ID,
        templateVersion: INTENT_UNDERSTANDING_TEMPLATE_VERSION,
        variables: { task },
        responseSchema: intentModelOutputSchema,
        requestId: options.requestId,
        taskId: options.taskId,
        operation: 'understand-intent',
        signal: options.signal,
      });

    const draft = {
      originalInstruction: task.trim(),
      goal: modelOutput.goal,
      category: modelOutput.category,
      expectedOutcome: modelOutput.expectedOutcome ?? null,
      confidence: Math.min(1, Math.max(0, Number(modelOutput.confidence) || 0)),
      entities: modelOutput.entities,
      constraints: modelOutput.constraints,
      missingInformation: modelOutput.missingInformation,
      ambiguities: modelOutput.ambiguities,
      clarificationUpdates: [],
      unsupportedReason: modelOutput.unsupportedReason ?? null,
    };

    const evaluated = evaluateIntentClarification(draft);
    const validated = intentRepresentationSchema.parse(evaluated);

    return {
      data: validated,
      meta,
    };
  }

  async function clarifyIntent(previousIntent, clarificationResponse, options = {}) {
    const parsedPrev = intentRepresentationSchema.safeParse(previousIntent);
    if (!parsedPrev.success) {
      throw new AiServiceError(
        400,
        'VALIDATION_ERROR',
        'Invalid existing intent representation.'
      );
    }

    const prev = parsedPrev.data;
    logger.info('Clarifying intent with conversation context', {
      hasOriginalInstruction: Boolean(prev.originalInstruction),
      entityCount: prev.entities.length,
      constraintCount: prev.constraints.length,
      missingInfoCount: prev.missingInformation.length,
      previousQuestionCount: prev.clarificationQuestions.length,
      previousTurnCount: prev.clarificationUpdates.length,
      nextTurnCount: prev.clarificationUpdates.length + 1,
    });

    const { data: modelOutput, meta } =
      await structuredAiService.runStructuredPrompt({
        templateId: INTENT_CLARIFICATION_TEMPLATE_ID,
        templateVersion: INTENT_CLARIFICATION_TEMPLATE_VERSION,
        variables: {
          originalInstruction: prev.originalInstruction,
          currentIntentJson: JSON.stringify({
            goal: prev.goal,
            category: prev.category,
            expectedOutcome: prev.expectedOutcome ?? null,
            confidence: prev.confidence,
            entities: prev.entities,
            constraints: prev.constraints,
            missingInformation: prev.missingInformation,
            ambiguities: prev.ambiguities,
            clarificationQuestions: prev.clarificationQuestions,
            clarificationUpdates: prev.clarificationUpdates,
            unsupportedReason: prev.unsupportedReason,
          }),
          clarificationResponse,
        },
        responseSchema: intentModelOutputSchema,
        requestId: options.requestId,
        taskId: options.taskId,
        operation: 'clarify-intent',
        signal: options.signal,
      });

    const merged = mergeClarificationSafely(
      prev,
      modelOutput,
      clarificationResponse
    );
    const evaluated = evaluateIntentClarification(merged);
    const validated = intentRepresentationSchema.parse(evaluated);

    logger.info('Intent clarification merged', {
      status: validated.status,
      entityCount: validated.entities.length,
      constraintCount: validated.constraints.length,
      remainingMissingCount: validated.missingInformation.length,
      clarificationQuestionCount: validated.clarificationQuestions.length,
      turnCount: validated.clarificationUpdates.length,
    });

    return {
      data: validated,
      meta,
    };
  }

  return {
    understandIntent,
    clarifyIntent,
  };
}
