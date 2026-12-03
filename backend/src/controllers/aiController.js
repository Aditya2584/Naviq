import { createGeminiService } from '../services/geminiService.js';
import { createStructuredAiService } from '../services/structuredAiService.js';
import { createIntentService } from '../services/intentService.js';
import {
  TASK_ANALYSIS_TEMPLATE_ID,
  TASK_ANALYSIS_TEMPLATE_VERSION,
} from '../prompts/templates/taskAnalysisPrompt.js';
import {
  aiTestResponseSchema,
  normalizeTaskSummary,
  taskSummarySchema,
} from '../utils/validationSchemas.js';

const AI_TEST_SYSTEM_INSTRUCTION = [
  'You are a helpful assistant testing structured JSON output for Naviq.',
  'Always respond with a JSON object containing exactly two keys:',
  '- "message": a concise response string answering the prompt.',
  '- "status": either "success" or "needs_clarification".',
].join(' ');

export function createAiController(config, deps = {}) {
  const geminiService = deps.geminiService || createGeminiService(config, deps);
  const structuredAiService =
    deps.structuredAiService || createStructuredAiService(config, { geminiService });
  const intentService =
    deps.intentService || createIntentService(config, { structuredAiService });

  return {
    async testPrompt(req, res, next) {
      try {
        const { prompt } = req.body;
        const result = await geminiService.generateStructuredJson({
          prompt,
          systemInstruction: AI_TEST_SYSTEM_INSTRUCTION,
          schema: aiTestResponseSchema,
        });

        res.status(200).json({
          success: true,
          data: result.data,
          meta: {
            model: result.model,
          },
        });
      } catch (error) {
        next(error);
      }
    },

    async analyzeTaskTest(req, res, next) {
      try {
        const { task } = req.body;
        const result = await structuredAiService.runStructuredPrompt({
          templateId: TASK_ANALYSIS_TEMPLATE_ID,
          templateVersion: TASK_ANALYSIS_TEMPLATE_VERSION,
          variables: { task },
          responseSchema: taskSummarySchema,
          normalize: normalizeTaskSummary,
        });

        res.status(200).json({
          success: true,
          data: result.data,
          meta: result.meta,
        });
      } catch (error) {
        next(error);
      }
    },

    async understandTest(req, res, next) {
      try {
        const { task } = req.body;
        const result = await intentService.understandIntent(task);

        res.status(200).json({
          success: true,
          data: result.data,
          meta: result.meta,
        });
      } catch (error) {
        next(error);
      }
    },

    async clarifyTest(req, res, next) {
      try {
        const { intent, response } = req.body;
        const result = await intentService.clarifyIntent(intent, response);

        res.status(200).json({
          success: true,
          data: result.data,
          meta: result.meta,
        });
      } catch (error) {
        next(error);
      }
    },
  };
}
