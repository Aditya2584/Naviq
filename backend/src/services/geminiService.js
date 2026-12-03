import { GoogleGenAI } from '@google/genai';
import { logger } from '../utils/logger.js';

export class AiServiceError extends Error {
  constructor(statusCode, code, message) {
    super(message);
    this.name = 'AiServiceError';
    this.statusCode = statusCode;
    this.code = code;
    this.isOperational = true;
  }
}

function classifyProviderError(error) {
  if (error instanceof AiServiceError) {
    return error;
  }

  if (error?.name === 'AbortError' || /timed out|timeout/i.test(error?.message || '')) {
    return new AiServiceError(
      504,
      'AI_TIMEOUT',
      'Gemini API request timed out.'
    );
  }

  const status = error?.status || error?.statusCode;
  const rawMsg = String(error?.message || '');

  if (status === 401 || status === 403 || /api[_\s]?key.*invalid|permission_denied|unauthorized/i.test(rawMsg)) {
    return new AiServiceError(
      502,
      'AI_AUTH_ERROR',
      'Gemini API authentication failed.'
    );
  }

  if (status === 429 || /rate[_\s]?limit|resource_exhausted|quota/i.test(rawMsg)) {
    return new AiServiceError(
      429,
      'AI_RATE_LIMITED',
      'Gemini API rate limit exceeded. Please try again later.'
    );
  }

  if (status === 404 || /model.*not found|not_found/i.test(rawMsg)) {
    return new AiServiceError(
      502,
      'AI_MODEL_UNAVAILABLE',
      'Configured Gemini model is unavailable.'
    );
  }

  return new AiServiceError(
    502,
    'AI_PROVIDER_ERROR',
    'Failed to communicate with Gemini API.'
  );
}

/**
 * Creates a reusable Gemini AI service encapsulated behind Naviq's error and validation boundaries.
 * @param {{ geminiApiKey: string, geminiModel: string, aiRequestTimeoutMs: number }} config
 * @param {{ createClient?: (apiKey: string) => any }} [deps={}]
 */
export function createGeminiService(config, deps = {}) {
  let cachedClient = null;

  function getClient() {
    if (!config.geminiApiKey) {
      throw new AiServiceError(
        503,
        'AI_NOT_CONFIGURED',
        'Gemini API key is not configured on the backend.'
      );
    }

    if (!cachedClient) {
      cachedClient = deps.createClient
        ? deps.createClient(config.geminiApiKey)
        : new GoogleGenAI({ apiKey: config.geminiApiKey });
    }

    return cachedClient;
  }

  async function callModel({ prompt, systemInstruction, responseMimeType, timeoutMs }) {
    if (typeof prompt !== 'string' || prompt.trim().length === 0) {
      throw new AiServiceError(400, 'VALIDATION_ERROR', 'Prompt must be a non-empty string.');
    }

    const client = getClient();
    const effectiveTimeout = timeoutMs ?? config.aiRequestTimeoutMs ?? 15000;
    const controller = new AbortController();

    let timeoutHandle;
    const timeoutPromise = new Promise((_resolve, reject) => {
      timeoutHandle = setTimeout(() => {
        controller.abort();
        reject(new AiServiceError(504, 'AI_TIMEOUT', 'Gemini API request timed out.'));
      }, effectiveTimeout);
    });

    const requestConfig = {
      abortSignal: controller.signal,
    };

    if (typeof systemInstruction === 'string' && systemInstruction.trim().length > 0) {
      requestConfig.systemInstruction = systemInstruction.trim();
    }

    if (responseMimeType) {
      requestConfig.responseMimeType = responseMimeType;
    }

    try {
      let response;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          response = await Promise.race([
            client.models.generateContent({
              model: config.geminiModel,
              contents: prompt.trim(),
              config: requestConfig,
            }),
            timeoutPromise,
          ]);
          break;
        } catch (err) {
          const isTransient503 =
            err?.status === 503 ||
            err?.statusCode === 503 ||
            /UNAVAILABLE|high demand/i.test(String(err?.message || ''));
          if (isTransient503 && attempt === 0) {
            await new Promise((r) => setTimeout(r, 600));
            continue;
          }
          throw err;
        }
      }

      const text = typeof response?.text === 'string' ? response.text.trim() : '';
      if (!text) {
        throw new AiServiceError(
          502,
          'AI_EMPTY_RESPONSE',
          'Gemini returned an empty response.'
        );
      }

      return {
        text,
        model: config.geminiModel,
      };
    } catch (error) {
      const classified = classifyProviderError(error);
      logger.error('Gemini API request failed', {
        code: classified.code,
        statusCode: classified.statusCode,
        model: config.geminiModel,
      });
      throw classified;
    } finally {
      clearTimeout(timeoutHandle);
    }
  }

  async function generateText({ prompt, systemInstruction, timeoutMs } = {}) {
    return callModel({ prompt, systemInstruction, timeoutMs });
  }

  async function generateStructuredJson({
    prompt,
    systemInstruction,
    schema,
    timeoutMs,
  } = {}) {
    if (!schema || typeof schema.safeParse !== 'function') {
      throw new AiServiceError(
        500,
        'INTERNAL_SERVER_ERROR',
        'A valid Zod schema is required for structured JSON output.'
      );
    }

    const { text, model } = await callModel({
      prompt,
      systemInstruction,
      responseMimeType: 'application/json',
      timeoutMs,
    });

    let parsedJson;
    try {
      parsedJson = JSON.parse(text);
    } catch {
      logger.warn('Gemini returned malformed JSON', { model });
      throw new AiServiceError(
        502,
        'AI_INVALID_STRUCTURED_OUTPUT',
        'Gemini returned malformed JSON output.'
      );
    }

    let validated = schema.safeParse(parsedJson);
    if (!validated.success) {
      const issueSummary = validated.error.issues.map((issue) => ({
        path: issue.path.join('.') || '<root>',
        code: issue.code,
        message: issue.message,
      }));
      logger.warn('Gemini JSON output failed schema validation', {
        model,
        issueCount: validated.error.issues.length,
        issues: issueSummary.map(({ path, code }) => ({ path, code })),
      });

      // Bounded single-attempt structured-output repair
      try {
        const repairPrompt = [
          'Your previous JSON output failed strict schema validation with these issues:',
          JSON.stringify(issueSummary),
          'Fix ONLY the schema structure/types/empty optional fields in the JSON below and return valid JSON matching the exact schema. Omit or set unused optional fields to null instead of empty strings "".',
          '<PREVIOUS_JSON>',
          text,
          '</PREVIOUS_JSON>',
        ].join('\n');

        const repaired = await callModel({
          prompt: repairPrompt,
          systemInstruction,
          responseMimeType: 'application/json',
          timeoutMs,
        });
        const repairedJson = JSON.parse(repaired.text);
        const revalidated = schema.safeParse(repairedJson);
        if (revalidated.success) {
          logger.info('Gemini structured output repaired on retry', { model: repaired.model });
          return {
            data: revalidated.data,
            model: repaired.model,
          };
        }
      } catch {
        // Fall through to strict AI_INVALID_STRUCTURED_OUTPUT error
      }

      throw new AiServiceError(
        502,
        'AI_INVALID_STRUCTURED_OUTPUT',
        'Gemini returned structured output that did not match the expected schema.'
      );
    }

    return {
      data: validated.data,
      model,
    };
  }

  return {
    generateText,
    generateStructuredJson,
  };
}
