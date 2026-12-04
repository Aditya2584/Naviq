import { buildPrompt } from '../prompts/promptRegistry.js';
import '../prompts/templates/taskAnalysisPrompt.js';
import { createGeminiService } from './geminiService.js';

/**
 * Reusable Structured AI Output Framework.
 * Separates: 1. Prompt definition -> 2. Model generation -> 3. JSON parsing -> 4. Zod validation -> 5. Normalization.
 */
export function createStructuredAiService(config, deps = {}) {
  const geminiService = deps.geminiService || createGeminiService(config, deps);

  async function runStructuredPrompt({
    templateId,
    templateVersion = '1.0.0',
    variables = {},
    responseSchema,
    normalize = (data) => data,
    timeoutMs,
    maxRetries,
    requestId,
    taskId,
    operation,
    signal,
  }) {
    // 1. Prompt definition & variable validation
    const { systemInstruction, userPrompt, version } = buildPrompt(
      templateId,
      variables,
      templateVersion
    );

    // 2–4. Model generation, JSON parsing, and strict Zod schema validation
    const { data, model } = await geminiService.generateStructuredJson({
      prompt: userPrompt,
      systemInstruction,
      schema: responseSchema,
      timeoutMs,
      maxRetries,
      requestId,
      taskId,
      operation: operation || templateId,
      signal,
    });

    // 5. Response normalization
    const normalizedData = normalize(data);

    return {
      data: normalizedData,
      meta: {
        templateId,
        promptVersion: version,
        model,
      },
    };
  }

  return {
    runStructuredPrompt,
  };
}
