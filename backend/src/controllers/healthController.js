import { getDatabaseStatus as defaultGetDatabaseStatus } from '../config/database.js';

export function createHealthController(config, deps = {}) {
  const checkDbStatus = deps.getDatabaseStatus || defaultGetDatabaseStatus;

  return {
    getHealth(_req, res) {
      res.status(200).json({
        success: true,
        message: 'Naviq backend is running',
        environment: config.nodeEnv,
        timestamp: new Date().toISOString(),
      });
    },

    getReadiness(_req, res) {
      const dbStatus = checkDbStatus();
      const isReady = Boolean(dbStatus?.connected);

      res.status(isReady ? 200 : 503).json({
        success: isReady,
        message: isReady ? 'Naviq backend is ready' : 'Naviq backend is not ready',
        checks: {
          server: 'ready',
          database: isReady ? 'connected' : 'unavailable',
        },
        environment: config.nodeEnv,
        timestamp: new Date().toISOString(),
      });
    },
  };
}
