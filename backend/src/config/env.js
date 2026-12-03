import dotenv from 'dotenv';

dotenv.config();

const VALID_ENVIRONMENTS = new Set(['development', 'test', 'production']);

function parsePort(rawPort) {
  if (rawPort === undefined || rawPort === null || String(rawPort).trim() === '') {
    return 5000;
  }

  const parsed = Number(rawPort);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 65535) {
    throw new Error(
      `Invalid PORT "${rawPort}". PORT must be an integer between 1 and 65535.`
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
  const port = parsePort(sourceEnv.PORT);
  const allowedOrigins = parseAllowedOrigins(sourceEnv.CLIENT_ORIGIN, nodeEnv);
  const mongoUri = parseMongoUri(sourceEnv.MONGODB_URI, {
    required: Boolean(options.requireDatabase),
  });

  return {
    port,
    nodeEnv,
    allowedOrigins,
    mongoUri,
    isProduction: nodeEnv === 'production',
    isDevelopment: nodeEnv === 'development',
  };
}
