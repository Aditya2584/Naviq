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
import { createStructuredAiService } from './structuredAiService.js';

/**
 * Browser Action Planning Service for Naviq.
 * Converts a READY structured intent + optional page context into a validated action plan.
 */
export function createActionPlannerService(config, deps = {}) {
  const structuredAiService =
    deps.structuredAiService || createStructuredAiService(config, deps);

  async function generateActionPlan(rawIntent, rawPageContext = null) {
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

    const { data: modelPlan, meta } =
      await structuredAiService.runStructuredPrompt({
        templateId: ACTION_PLANNING_TEMPLATE_ID,
        templateVersion: ACTION_PLANNING_TEMPLATE_VERSION,
        variables: {
          intentJson: JSON.stringify({
            goal: intent.goal,
            category: intent.category,
            entities: intent.entities,
            constraints: intent.constraints,
            clarificationUpdates: intent.clarificationUpdates,
          }),
          pageContextJson: JSON.stringify(pageContext),
        },
        responseSchema: modelPlanOutputSchema,
      });

    const validatedPlan = validateAndNormalizePlan(modelPlan, intent);
    const safetyValidation = validatePlanSafety(validatedPlan, { pageContext });

    return {
      data: validatedPlan,
      validation: safetyValidation,
      meta,
    };
  }

  return {
    generateActionPlan,
  };
}
