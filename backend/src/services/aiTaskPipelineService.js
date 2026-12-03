import { createIntentService } from './intentService.js';
import { createActionPlannerService } from './actionPlannerService.js';
import { logger } from '../utils/logger.js';

function buildAssistantSummary(intent, plan, validation) {
  if (intent.status === 'UNSUPPORTED' || intent.status === 'INVALID') {
    return intent.unsupportedReason || 'This task cannot be processed.';
  }

  if (intent.status === 'NEEDS_CLARIFICATION') {
    return (
      intent.clarificationQuestions?.[0] ||
      'Please provide more details to clarify your request.'
    );
  }

  if (!validation?.valid) {
    return (
      validation?.errors?.[0]?.message ||
      'Generated action plan failed safety validation.'
    );
  }

  const completeness = validation?.completeness;
  if (completeness?.status === 'INCOMPLETE') {
    return `Plan for "${intent.goal}" is incomplete (${plan.totalActions} step(s)): ${completeness.summary}`;
  }

  if (validation.status === 'APPROVAL_REQUIRED') {
    return `I understood that you want to ${intent.goal}. A ${plan.totalActions}-step plan was prepared and requires your approval before sensitive actions can proceed.`;
  }

  if (completeness?.status === 'VALID_WITH_LIMITATIONS') {
    return `Prepared a ${plan.totalActions}-step plan for "${intent.goal}" with ${completeness.limitations.length} execution limitation(s) noted for review.`;
  }

  return `I understood that you want to ${intent.goal}. Prepared a validated ${plan.totalActions}-step plan ready for review.`;
}

/**
 * Orchestrates Intent Understanding -> Clarification -> Action Planning -> Safety Validation.
 * Never executes browser actions.
 */
export function createAiTaskPipelineService(config, deps = {}) {
  const intentService = deps.intentService || createIntentService(config, deps);
  const actionPlannerService =
    deps.actionPlannerService || createActionPlannerService(config, deps);

  async function processIntentToPlan(taskId, intent, pageContext, meta) {
    if (intent.status === 'UNSUPPORTED' || intent.status === 'INVALID') {
      return {
        data: {
          taskId,
          status: 'FAILED',
          intent,
          clarificationQuestions: [],
          plan: null,
          validation: null,
          completeness: null,
          assistantMessage: buildAssistantSummary(intent, null, null),
        },
        meta,
      };
    }

    if (intent.status === 'NEEDS_CLARIFICATION') {
      return {
        data: {
          taskId,
          status: 'NEEDS_CLARIFICATION',
          intent,
          clarificationQuestions: intent.clarificationQuestions,
          plan: null,
          validation: null,
          completeness: null,
          assistantMessage: buildAssistantSummary(intent, null, null),
        },
        meta,
      };
    }

    const planResult = await actionPlannerService.generateActionPlan(
      intent,
      pageContext
    );
    const plan = planResult.data;
    const validation = planResult.validation;
    const completeness = planResult.completeness || validation?.completeness || null;

    let taskStatus = 'COMPLETED';
    if (!validation.valid || completeness?.status === 'INVALID') {
      taskStatus = 'FAILED';
    } else if (
      validation.status === 'NEEDS_CLARIFICATION' ||
      completeness?.status === 'NEEDS_CLARIFICATION'
    ) {
      taskStatus = 'NEEDS_CLARIFICATION';
    } else if (completeness?.status === 'INCOMPLETE') {
      taskStatus = 'INCOMPLETE';
    } else if (validation.status === 'APPROVAL_REQUIRED') {
      taskStatus = 'AWAITING_APPROVAL';
    }

    return {
      data: {
        taskId,
        status: taskStatus,
        intent,
        clarificationQuestions: [],
        plan,
        validation,
        completeness,
        assistantMessage: buildAssistantSummary(intent, plan, validation),
      },
      meta: planResult.meta || meta,
    };
  }

  async function submitTask({ taskId, instruction, pageContext = null }) {
    logger.info('Submitting AI task', {
      taskId,
      hasInstruction: Boolean(instruction),
      hasPageContext: Boolean(pageContext),
    });
    const intentResult = await intentService.understandIntent(instruction);
    return processIntentToPlan(
      taskId,
      intentResult.data,
      pageContext,
      intentResult.meta
    );
  }

  async function clarifyTask({ taskId, intent, response, pageContext = null }) {
    logger.info('Clarifying AI task', {
      taskId,
      hasIntent: Boolean(intent),
      hasResponse: Boolean(response),
      hasPageContext: Boolean(pageContext),
      previousTurnCount: Array.isArray(intent?.clarificationUpdates)
        ? intent.clarificationUpdates.length
        : 0,
      previousQuestionCount: Array.isArray(intent?.clarificationQuestions)
        ? intent.clarificationQuestions.length
        : 0,
    });
    const clarifiedResult = await intentService.clarifyIntent(intent, response);
    return processIntentToPlan(
      taskId,
      clarifiedResult.data,
      pageContext,
      clarifiedResult.meta
    );
  }

  return {
    submitTask,
    clarifyTask,
  };
}
