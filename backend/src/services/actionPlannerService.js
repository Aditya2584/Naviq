import '../prompts/templates/actionPlanningPrompt.js';
import {
  ACTION_PLANNING_TEMPLATE_ID,
  ACTION_PLANNING_TEMPLATE_VERSION,
} from '../prompts/templates/actionPlanningPrompt.js';
import { intentRepresentationSchema } from '../utils/intentSchemas.js';
import {
  modelPlanOutputSchema,
  pageContextSchema,
} from '../utils/planSchemas.js';
import { AiServiceError } from './geminiService.js';
import { validateAndNormalizePlan } from './planValidator.js';
import { validatePlanSafety } from './planSafetyService.js';
import { evaluatePlanCompleteness } from './planCompletenessService.js';
import { createStructuredAiService } from './structuredAiService.js';

/**
 * Browser Action Planning Service for Naviq.
 * Converts a READY structured intent + optional page context into a validated action plan.
 */
export function createActionPlannerService(config, deps = {}) {
  const structuredAiService =
    deps.structuredAiService || createStructuredAiService(config, deps);

  async function generateActionPlan(rawIntent, rawPageContext = null, options = {}) {
    const parsedIntent = intentRepresentationSchema.safeParse(rawIntent);
    if (!parsedIntent.success) {
      throw new AiServiceError(
        400,
        'VALIDATION_ERROR',
        'Invalid intent representation provided for planning.'
      );
    }

    const intent = parsedIntent.data;

    if (intent.status === 'NEEDS_CLARIFICATION') {
      throw new AiServiceError(
        400,
        'INTENT_NOT_READY',
        'Intent requires clarification before an action plan can be generated.'
      );
    }

    if (intent.status === 'UNSUPPORTED' || intent.status === 'INVALID') {
      throw new AiServiceError(
        400,
        'INTENT_UNSUPPORTED',
        intent.unsupportedReason || 'Intent cannot be planned.'
      );
    }

    let pageContext = null;
    if (rawPageContext !== null && rawPageContext !== undefined) {
      const parsedCtx = pageContextSchema.safeParse(rawPageContext);
      if (!parsedCtx.success) {
        throw new AiServiceError(
          400,
          'VALIDATION_ERROR',
          'Invalid pageContext structure.'
        );
      }
      pageContext = parsedCtx.data;
    }

    const variables = {
      intentJson: JSON.stringify({
        originalInstruction: intent.originalInstruction,
        goal: intent.goal,
        category: intent.category,
        expectedOutcome: intent.expectedOutcome ?? null,
        entities: intent.entities,
        constraints: intent.constraints,
        clarificationUpdates: intent.clarificationUpdates,
      }),
      pageContextJson: JSON.stringify(pageContext),
    };

    const { data: modelPlan, meta } =
      await structuredAiService.runStructuredPrompt({
        templateId: ACTION_PLANNING_TEMPLATE_ID,
        templateVersion: ACTION_PLANNING_TEMPLATE_VERSION,
        variables,
        responseSchema: modelPlanOutputSchema,
        requestId: options.requestId,
        taskId: options.taskId,
        operation: 'generate-action-plan',
        signal: options.signal,
      });

    let validatedPlan = validateAndNormalizePlan(modelPlan, intent);
    let safetyValidation = validatePlanSafety(validatedPlan, { pageContext });
    let completeness = evaluatePlanCompleteness(
      validatedPlan,
      intent,
      safetyValidation
    );

    // Bounded single-attempt completeness refinement if constraints or intermediate steps were omitted
    if (
      completeness.status === 'INCOMPLETE' &&
      (completeness.missingConstraints.length > 0 || completeness.missingSteps.length > 0)
    ) {
      try {
        const feedback = [
          'Your previous plan was flagged INCOMPLETE.',
          completeness.missingSteps.length > 0
            ? `Missing steps: ${completeness.missingSteps.join('; ')}`
            : '',
          completeness.missingConstraints.length > 0
            ? `Omitted constraints/entities that MUST appear in planned actions (search text, filter clicks, or inspection steps): ${completeness.missingConstraints.join(', ')}`
            : '',
          'Regenerate a complete, ordered plan using ONLY supported Phase 2 actions and preserve all omitted constraints/entities.',
        ]
          .filter(Boolean)
          .join('\n');

        const refined = await structuredAiService.runStructuredPrompt({
          templateId: ACTION_PLANNING_TEMPLATE_ID,
          templateVersion: ACTION_PLANNING_TEMPLATE_VERSION,
          variables: {
            ...variables,
            refinementFeedback: feedback,
          },
          responseSchema: modelPlanOutputSchema,
          requestId: options.requestId,
          taskId: options.taskId,
          operation: 'refine-action-plan',
          signal: options.signal,
        });

        const refinedPlan = validateAndNormalizePlan(refined.data, intent);
        const refinedSafety = validatePlanSafety(refinedPlan, { pageContext });
        const refinedCompleteness = evaluatePlanCompleteness(
          refinedPlan,
          intent,
          refinedSafety
        );

        if (
          refinedSafety.valid &&
          (refinedCompleteness.complete ||
            refinedCompleteness.missingConstraints.length <
              completeness.missingConstraints.length)
        ) {
          validatedPlan = refinedPlan;
          safetyValidation = refinedSafety;
          completeness = refinedCompleteness;
        }
      } catch {
        // Keep original validated plan and INCOMPLETE status rather than fabricating
      }
    }

    if (completeness.limitations.length > 0 && validatedPlan.limitations.length === 0) {
      validatedPlan.limitations = completeness.limitations;
    }

    // Ensure returned plan actions match the exact normalized riskLevel/requiresApproval used for hashing
    if (safetyValidation.valid && Array.isArray(safetyValidation.actionAssessments)) {
      validatedPlan = {
        ...validatedPlan,
        actions: validatedPlan.actions.map((act, idx) => ({
          ...act,
          riskLevel: safetyValidation.actionAssessments[idx]?.effectiveRiskLevel ?? act.riskLevel,
          requiresApproval:
            safetyValidation.actionAssessments[idx]?.requiresApproval ?? Boolean(act.requiresApproval),
        })),
      };
    }

    return {
      data: validatedPlan,
      validation: {
        ...safetyValidation,
        completeness,
      },
      completeness,
      meta,
    };
  }

  return {
    generateActionPlan,
  };
}
