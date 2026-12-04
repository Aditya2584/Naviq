import dotenv from 'dotenv';

dotenv.config();

const VALID_ENVIRONMENTS = new Set(['development', 'test', 'production']);

function parsePositiveInt(rawValue, fallback, name, { min = 1, max = Number.MAX_SAFE_INTEGER } = {}) {
  if (rawValue === undefined || rawValue === null || String(rawValue).trim() === '') {
    return fallback;
  }

  const parsed = Number(rawValue);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(
      `Invalid ${name} "${rawValue}". ${name} must be an integer between ${min} and ${max}.`
    );
  }
  return parsed;
}

function parseNodeEnv(rawEnv) {
  const value =
    rawEnv === undefined || rawEnv === null || String(rawEnv).trim() === ''
      ? 'development'
      : String(rawEnv).trim();

  if (!VALID_ENVIRONMENTS.has(value)) {
    throw new Error(
      `Invalid NODE_ENV "${value}". Expected one of: development, test, production.`
    );
  }
  return value;
}

function parseAllowedOrigins(rawOrigins, nodeEnv) {
  if (!rawOrigins || String(rawOrigins).trim() === '') {
    return [];
  }

  const origins = String(rawOrigins)
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);

  for (const origin of origins) {
    if (origin === '*') {
      if (nodeEnv === 'production') {
        throw new Error(
          'Wildcard "*" is not allowed in CLIENT_ORIGIN when NODE_ENV is "production".'
        );
      }
      continue;
    }

    let parsed;
    try {
      parsed = new URL(origin);
    } catch {
      throw new Error(`Invalid origin in CLIENT_ORIGIN: "${origin}".`);
    }

    if (
      parsed.protocol !== 'http:' &&
      parsed.protocol !== 'https:' &&
      parsed.protocol !== 'chrome-extension:'
    ) {
      throw new Error(
        `Unsupported origin protocol in CLIENT_ORIGIN: "${origin}".`
      );
    }
  }

  return origins;
}

function parseMongoUri(rawUri, { required = false } = {}) {
  const trimmed = typeof rawUri === 'string' ? rawUri.trim() : '';

  if (!trimmed) {
    if (required) {
      throw new Error(
        'Missing required environment variable: MONGODB_URI. Set it in backend/.env.'
      );
    }
    return '';
  }

  if (!trimmed.startsWith('mongodb://') && !trimmed.startsWith('mongodb+srv://')) {
    throw new Error(
      'Invalid MONGODB_URI: must start with "mongodb://" or "mongodb+srv://".'
    );
  }

  if (/<username>|<password>|<cluster-url>|<database-name>/i.test(trimmed)) {
    throw new Error(
      'Invalid MONGODB_URI: replace placeholder values in backend/.env with your real MongoDB Atlas connection details.'
    );
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Invalid MONGODB_URI format.');
  }

  if (!parsed.hostname) {
    throw new Error('Invalid MONGODB_URI: missing cluster/host name.');
  }

  return trimmed;
}

/**
 * Loads and validates backend environment configuration.
 * @param {Record<string, string | undefined>} [sourceEnv=process.env]
 * @param {{ requireDatabase?: boolean }} [options={}]
 */
export function loadEnvConfig(sourceEnv = process.env, options = {}) {
  const nodeEnv = parseNodeEnv(sourceEnv.NODE_ENV);
  const port = parsePositiveInt(sourceEnv.PORT, 5000, 'PORT', { min: 1, max: 65535 });
  const allowedOrigins = parseAllowedOrigins(sourceEnv.CLIENT_ORIGIN, nodeEnv);
  const mongoUri = parseMongoUri(sourceEnv.MONGODB_URI, {
    required: Boolean(options.requireDatabase),
  });

  const rateLimitWindowMs = parsePositiveInt(
    sourceEnv.RATE_LIMIT_WINDOW_MS,
    60000,
    'RATE_LIMIT_WINDOW_MS',
    { min: 1000, max: 3600000 }
  );
  const rateLimitMaxRequests = parsePositiveInt(
    sourceEnv.RATE_LIMIT_MAX_REQUESTS,
    100,
    'RATE_LIMIT_MAX_REQUESTS',
    { min: 1, max: 10000 }
  );
  const socketRateLimitWindowMs = parsePositiveInt(
    sourceEnv.SOCKET_RATE_LIMIT_WINDOW_MS,
    10000,
    'SOCKET_RATE_LIMIT_WINDOW_MS',
    { min: 1000, max: 3600000 }
  );
  const socketRateLimitMaxEvents = parsePositiveInt(
    sourceEnv.SOCKET_RATE_LIMIT_MAX_EVENTS,
    30,
    'SOCKET_RATE_LIMIT_MAX_EVENTS',
    { min: 1, max: 5000 }
  );
  const socketMaxConnectionsPerIp = parsePositiveInt(
    sourceEnv.SOCKET_MAX_CONNECTIONS_PER_IP,
    20,
    'SOCKET_MAX_CONNECTIONS_PER_IP',
    { min: 1, max: 1000 }
  );

  const rawGeminiKey =
    typeof sourceEnv.GEMINI_API_KEY === 'string' ? sourceEnv.GEMINI_API_KEY.trim() : '';
  const geminiApiKey =
    rawGeminiKey && !/your-gemini-api-key|<gemini-api-key>/i.test(rawGeminiKey)
      ? rawGeminiKey
      : '';

  const geminiModel =
    typeof sourceEnv.GEMINI_MODEL === 'string' && sourceEnv.GEMINI_MODEL.trim()
      ? sourceEnv.GEMINI_MODEL.trim()
      : 'gemini-4-hydrogen';

  const aiRequestTimeoutMs = parsePositiveInt(
    sourceEnv.AI_REQUEST_TIMEOUT,
    15000,
    'AI_REQUEST_TIMEOUT',
    { min: 1000, max: 120000 }
  );

  const aiMaxRetries = parsePositiveInt(
    sourceEnv.AI_MAX_RETRIES,
    1,
    'AI_MAX_RETRIES',
    { min: 0, max: 3 }
  );

  const aiRetryBaseDelayMs = parsePositiveInt(
    sourceEnv.AI_RETRY_BASE_DELAY_MS,
    500,
    'AI_RETRY_BASE_DELAY_MS',
    { min: 50, max: 5000 }
  );

  const enableAiTestEndpoint =
    String(sourceEnv.ENABLE_AI_TEST_ENDPOINT || '').toLowerCase() === 'true';

  return {
    port,
    nodeEnv,
    allowedOrigins,
    mongoUri,
    rateLimitWindowMs,
    rateLimitMaxRequests,
    socketRateLimitWindowMs,
    socketRateLimitMaxEvents,
    socketMaxConnectionsPerIp,
    geminiApiKey,
    geminiModel,
    aiRequestTimeoutMs,
    aiMaxRetries,
    aiRetryBaseDelayMs,
    enableAiTestEndpoint,
    isProduction: nodeEnv === 'production',
    isDevelopment: nodeEnv === 'development',
  };
}
