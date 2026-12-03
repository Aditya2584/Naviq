import { createIntentService } from './intentService.js';
import { createActionPlannerService } from './actionPlannerService.js';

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

  if (validation.status === 'APPROVAL_REQUIRED') {
    return `I understood that you want to ${intent.goal}. A ${plan.totalActions}-step plan was prepared and requires your approval before sensitive actions can proceed.`;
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

    let taskStatus = 'COMPLETED';
    if (!validation.valid) {
      taskStatus = 'FAILED';
    } else if (validation.status === 'NEEDS_CLARIFICATION') {
      taskStatus = 'NEEDS_CLARIFICATION';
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
        assistantMessage: buildAssistantSummary(intent, plan, validation),
      },
      meta: planResult.meta || meta,
    };
  }

  async function submitTask({ taskId, instruction, pageContext = null }) {
    const intentResult = await intentService.understandIntent(instruction);
    return processIntentToPlan(
      taskId,
      intentResult.data,
      pageContext,
      intentResult.meta
    );
  }

  async function clarifyTask({ taskId, intent, response, pageContext = null }) {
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
