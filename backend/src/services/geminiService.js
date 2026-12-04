import crypto from 'node:crypto';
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

const DEFAULT_TIMEOUT_MS = 15000;
const DEFAULT_MAX_RETRIES = 1;
const DEFAULT_RETRY_BASE_DELAY_MS = 500;
const MAX_RETRY_DELAY_MS = 3000;

function parseRetryAfterMs(error) {
  const headers = error?.response?.headers || error?.headers;
  const raw =
    typeof headers?.get === 'function'
      ? headers.get('retry-after')
      : headers?.['retry-after'] ?? error?.retryAfter;
  if (raw === undefined || raw === null || String(raw).trim() === '') return null;
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(MAX_RETRY_DELAY_MS, Math.round(seconds * 1000));
  }
  const dateMs = Date.parse(String(raw));
  if (Number.isFinite(dateMs)) {
    return Math.max(0, Math.min(MAX_RETRY_DELAY_MS, dateMs - Date.now()));
  }
  return null;
}

function isTransientNetworkError(error) {
  const code = String(error?.code || error?.cause?.code || '').toUpperCase();
  const msg = String(error?.message || '').toLowerCase();
  return (
    code === 'ECONNRESET' ||
    code === 'ETIMEDOUT' ||
    code === 'EAI_AGAIN' ||
    code === 'ENOTFOUND' ||
    code === 'ECONNREFUSED' ||
    code === 'UND_ERR_CONNECT_TIMEOUT' ||
    /fetch failed|network|socket hang up|econnreset|etimedout|connection reset/i.test(msg)
  );
}

function classifyProviderError(error, { externalAborted = false } = {}) {
  if (externalAborted || (error instanceof AiServiceError && error.code === 'AI_CANCELLED')) {
    return new AiServiceError(499, 'AI_CANCELLED', 'Gemini API request was cancelled.');
  }

  if (error instanceof AiServiceError) {
    return error;
  }

  if (error?.name === 'AbortError' || /timed out|timeout/i.test(error?.message || '')) {
    return new AiServiceError(504, 'AI_TIMEOUT', 'Gemini API request timed out.');
  }

  const status = error?.status || error?.statusCode;
  const rawMsg = String(error?.message || '');

  if (status === 400) {
    return new AiServiceError(400, 'AI_INVALID_REQUEST', 'Invalid request sent to Gemini API.');
  }

  if (
    status === 401 ||
    status === 403 ||
    /api[_\s]?key.*invalid|permission_denied|unauthorized/i.test(rawMsg)
  ) {
    return new AiServiceError(502, 'AI_AUTH_ERROR', 'Gemini API authentication failed.');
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

  if (status === 503 || /unavailable|high demand|overloaded/i.test(rawMsg)) {
    return new AiServiceError(
      503,
      'AI_SERVICE_UNAVAILABLE',
      'Gemini API service is temporarily unavailable.'
    );
  }

  if (isTransientNetworkError(error)) {
    return new AiServiceError(
      502,
      'AI_NETWORK_ERROR',
      'Temporary network error communicating with Gemini API.'
    );
  }

  if (status === 500 || status === 502 || status === 504) {
    return new AiServiceError(
      502,
      'AI_PROVIDER_ERROR',
      'Temporary server error from Gemini API.'
    );
  }

  return new AiServiceError(502, 'AI_PROVIDER_ERROR', 'Failed to communicate with Gemini API.');
}

function isRetryableClassifiedError(classified) {
  return (
    classified.code === 'AI_TIMEOUT' ||
    classified.code === 'AI_NETWORK_ERROR' ||
    classified.code === 'AI_RATE_LIMITED' ||
    classified.code === 'AI_SERVICE_UNAVAILABLE' ||
    classified.code === 'AI_PROVIDER_ERROR'
  );
}

function computeBackoffMs(retryNumber, baseDelayMs, retryAfterMs) {
  if (retryAfterMs !== null) {
    return retryAfterMs;
  }
  const exp = baseDelayMs * Math.pow(2, Math.max(0, retryNumber - 1));
  const jitter = Math.floor(Math.random() * Math.max(10, Math.round(baseDelayMs * 0.4)));
  return Math.min(MAX_RETRY_DELAY_MS, exp + jitter);
}

function sleepWithSignal(ms, externalSignal) {
  if (ms <= 0) {
    return externalSignal?.aborted
      ? Promise.reject(new AiServiceError(499, 'AI_CANCELLED', 'Gemini API request was cancelled.'))
      : Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    if (externalSignal?.aborted) {
      reject(new AiServiceError(499, 'AI_CANCELLED', 'Gemini API request was cancelled.'));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      externalSignal?.removeEventListener?.('abort', onAbort);
      reject(new AiServiceError(499, 'AI_CANCELLED', 'Gemini API request was cancelled.'));
    };
    const timer = setTimeout(() => {
      externalSignal?.removeEventListener?.('abort', onAbort);
      resolve();
    }, ms);
    externalSignal?.addEventListener?.('abort', onAbort, { once: true });
  });
}

/**
 * Creates a reusable Gemini AI service encapsulated behind Naviq's error and validation boundaries.
 * Each attempt uses an independent AbortController and timeout lifecycle.
 *
 * @param {{ geminiApiKey: string, geminiModel: string, aiRequestTimeoutMs?: number, aiMaxRetries?: number, aiRetryBaseDelayMs?: number }} config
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

  async function executeSingleAttempt({
    client,
    prompt,
    systemInstruction,
    responseMimeType,
    timeoutMs,
    externalSignal,
  }) {
    if (externalSignal?.aborted) {
      throw new AiServiceError(499, 'AI_CANCELLED', 'Gemini API request was cancelled.');
    }

    // Fresh AbortController & timeout lifecycle for this attempt only
    const attemptController = new AbortController();
    let timedOut = false;
    let externalAborted = false;
    let timeoutHandle = null;

    const onExternalAbort = () => {
      externalAborted = true;
      attemptController.abort();
    };
    externalSignal?.addEventListener?.('abort', onExternalAbort, { once: true });

    const timeoutPromise = new Promise((_resolve, reject) => {
      timeoutHandle = setTimeout(() => {
        timedOut = true;
        attemptController.abort();
        reject(new AiServiceError(504, 'AI_TIMEOUT', 'Gemini API request timed out.'));
      }, timeoutMs);
    });

    const requestConfig = {
      abortSignal: attemptController.signal,
    };
    if (typeof systemInstruction === 'string' && systemInstruction.trim().length > 0) {
      requestConfig.systemInstruction = systemInstruction.trim();
    }
    if (responseMimeType) {
      requestConfig.responseMimeType = responseMimeType;
    }

    try {
      const response = await Promise.race([
        client.models.generateContent({
          model: config.geminiModel,
          contents: prompt.trim(),
          config: requestConfig,
        }),
        timeoutPromise,
      ]);
      return response;
    } catch (error) {
      if (externalAborted || externalSignal?.aborted) {
        throw new AiServiceError(499, 'AI_CANCELLED', 'Gemini API request was cancelled.');
      }
      if (timedOut) {
        throw new AiServiceError(504, 'AI_TIMEOUT', 'Gemini API request timed out.');
      }
      throw error;
    } finally {
      if (timeoutHandle) clearTimeout(timeoutHandle);
      externalSignal?.removeEventListener?.('abort', onExternalAbort);
    }
  }

  async function callModel({
    prompt,
    systemInstruction,
    responseMimeType,
    timeoutMs,
    maxRetries,
    requestId = null,
    taskId = null,
    operation = 'generate',
    signal = null,
  }) {
    if (typeof prompt !== 'string' || prompt.trim().length === 0) {
      throw new AiServiceError(400, 'VALIDATION_ERROR', 'Prompt must be a non-empty string.');
    }

    const client = getClient();
    const effectiveTimeout = timeoutMs ?? config.aiRequestTimeoutMs ?? DEFAULT_TIMEOUT_MS;
    const effectiveMaxRetries = maxRetries ?? config.aiMaxRetries ?? DEFAULT_MAX_RETRIES;
    const baseDelayMs = config.aiRetryBaseDelayMs ?? DEFAULT_RETRY_BASE_DELAY_MS;
    const reqId = requestId || `ai-${crypto.randomUUID()}`;
    const overallStartedAt = Date.now();

    let lastClassified = null;

    for (let attempt = 1; attempt <= effectiveMaxRetries + 1; attempt += 1) {
      const attemptStartMs = Date.now();
      try {
        const response = await executeSingleAttempt({
          client,
          prompt,
          systemInstruction,
          responseMimeType,
          timeoutMs: effectiveTimeout,
          externalSignal: signal,
        });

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
          meta: {
            requestId: reqId,
            taskId,
            operation,
            attempt,
            configuredTimeoutMs: effectiveTimeout,
            elapsedMs: Date.now() - overallStartedAt,
          },
        };
      } catch (err) {
        const classified = classifyProviderError(err, {
          externalAborted: Boolean(signal?.aborted),
        });
        lastClassified = classified;

        const canRetry =
          attempt <= effectiveMaxRetries &&
          !signal?.aborted &&
          isRetryableClassifiedError(classified);

        logger.error('Gemini API request failed', {
          requestId: reqId,
          taskId,
          operation,
          model: config.geminiModel,
          attempt,
          configuredTimeoutMs: effectiveTimeout,
          elapsedMs: Date.now() - attemptStartMs,
          errorCategory: classified.code,
          code: classified.code,
          statusCode: classified.statusCode,
          retryDecision: canRetry ? 'RETRY' : 'ABORT',
        });

        if (!canRetry) {
          throw classified;
        }

        const retryAfterMs = parseRetryAfterMs(err);
        const delayMs = computeBackoffMs(attempt, baseDelayMs, retryAfterMs);
        await sleepWithSignal(delayMs, signal);
      }
    }

    throw lastClassified || new AiServiceError(502, 'AI_PROVIDER_ERROR', 'Gemini API request failed.');
  }

  async function generateText({
    prompt,
    systemInstruction,
    timeoutMs,
    maxRetries,
    requestId,
    taskId,
    operation,
    signal,
  } = {}) {
    return callModel({
      prompt,
      systemInstruction,
      timeoutMs,
      maxRetries,
      requestId,
      taskId,
      operation,
      signal,
    });
  }

  async function generateStructuredJson({
    prompt,
    systemInstruction,
    schema,
    timeoutMs,
    maxRetries,
    requestId,
    taskId,
    operation = 'structured-json',
    signal = null,
  } = {}) {
    if (!schema || typeof schema.safeParse !== 'function') {
      throw new AiServiceError(
        500,
        'INTERNAL_SERVER_ERROR',
        'A valid Zod schema is required for structured JSON output.'
      );
    }

    const reqId = requestId || `ai-${crypto.randomUUID()}`;
    const { text, model } = await callModel({
      prompt,
      systemInstruction,
      responseMimeType: 'application/json',
      timeoutMs,
      maxRetries,
      requestId: reqId,
      taskId,
      operation,
      signal,
    });

    let parsedJson;
    try {
      parsedJson = JSON.parse(text);
    } catch {
      logger.warn('Gemini returned malformed JSON', { model, requestId: reqId, taskId, operation });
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
        requestId: reqId,
        taskId,
        operation,
        issueCount: validated.error.issues.length,
        issues: issueSummary.map(({ path, code }) => ({ path, code })),
      });

      // Bounded single-attempt structured-output repair (respecting cancellation)
      if (!signal?.aborted) {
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
            maxRetries: 0,
            requestId: reqId,
            taskId,
            operation: `${operation}:repair`,
            signal,
          });
          const repairedJson = JSON.parse(repaired.text);
          const revalidated = schema.safeParse(repairedJson);
          if (revalidated.success) {
            logger.info('Gemini structured output repaired on retry', {
              model: repaired.model,
              requestId: reqId,
              taskId,
            });
            return {
              data: revalidated.data,
              model: repaired.model,
            };
          }
        } catch (repairErr) {
          if (repairErr instanceof AiServiceError && repairErr.code === 'AI_CANCELLED') {
            throw repairErr;
          }
        }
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
