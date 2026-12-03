import { AiServiceError } from '../services/geminiService.js';

/**
 * Central versioned prompt template registry.
 * Keeps prompt definitions and variable validation separate from Gemini SDK calls.
 */

const templates = new Map();

function makeKey(id, version) {
  return `${id}@${version}`;
}

export function registerPromptTemplate(template) {
  if (!template?.id || !template?.version || typeof template.buildUserPrompt !== 'function') {
    throw new Error('Invalid prompt template definition.');
  }
  templates.set(makeKey(template.id, template.version), template);
  return template;
}

export function getPromptTemplate(id, version = '1.0.0') {
  const template = templates.get(makeKey(id, version));
  if (!template) {
    throw new AiServiceError(
      500,
      'PROMPT_TEMPLATE_NOT_FOUND',
      `Prompt template "${id}@${version}" is not registered.`
    );
  }
  return template;
}

/**
 * Validates dynamic variables and builds separated systemInstruction and userPrompt.
 * @param {string} id
 * @param {object} variables
 * @param {string} [version='1.0.0']
 */
export function buildPrompt(id, variables, version = '1.0.0') {
  const template = getPromptTemplate(id, version);

  if (template.variableSchema) {
    const parsed = template.variableSchema.safeParse(variables ?? {});
    if (!parsed.success) {
      const firstMsg = parsed.error.issues[0]?.message || 'Invalid prompt template variables.';
      throw new AiServiceError(400, 'VALIDATION_ERROR', firstMsg);
    }
    return {
      templateId: template.id,
      version: template.version,
      systemInstruction: template.systemInstruction,
      userPrompt: template.buildUserPrompt(parsed.data),
    };
  }

  return {
    templateId: template.id,
    version: template.version,
    systemInstruction: template.systemInstruction,
    userPrompt: template.buildUserPrompt(variables ?? {}),
  };
}
