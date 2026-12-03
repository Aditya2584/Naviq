/**
 * Shared CORS configuration for Express and Socket.IO.
 * Uses an explicit allowlist in production (never unrestricted wildcard).
 */

export function createCorsOptions(config) {
  const allowlist = new Set(config.allowedOrigins);

  return {
    origin(origin, callback) {
      // Allow non-browser / same-origin requests with no Origin header
      if (!origin) {
        return callback(null, true);
      }

      if (allowlist.has(origin)) {
        return callback(null, true);
      }

      // In development/test with no explicit CLIENT_ORIGIN set, allow local dev & unpacked extension origins
      if (!config.isProduction && allowlist.size === 0) {
        try {
          const parsed = new URL(origin);
          if (
            parsed.hostname === 'localhost' ||
            parsed.hostname === '127.0.0.1' ||
            (parsed.protocol === 'chrome-extension:' && /^[a-p]{32}$/i.test(parsed.hostname))
          ) {
            return callback(null, true);
          }
        } catch {
          // Fall through to reject
        }
      }

      const corsError = new Error('Not allowed by CORS');
      corsError.statusCode = 403;
      corsError.code = 'CORS_FORBIDDEN';
      return callback(corsError);
    },
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
  };
}
