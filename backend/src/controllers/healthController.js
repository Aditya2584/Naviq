import { getDatabaseStatus as defaultGetDatabaseStatus } from '../config/database.js';
import { getSocketStatus as defaultGetSocketStatus } from '../sockets/socketServer.js';

export function createHealthController(config, deps = {}) {
  const checkDbStatus = deps.getDatabaseStatus || defaultGetDatabaseStatus;
  const checkSocketStatus = deps.getSocketStatus || defaultGetSocketStatus;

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
      const socketStatus = checkSocketStatus();
      const dbReady = Boolean(dbStatus?.connected);
      const socketReady = Boolean(socketStatus?.ready);
      const isReady = dbReady && socketReady;

      res.status(isReady ? 200 : 503).json({
        success: isReady,
        message: isReady ? 'Naviq backend is ready' : 'Naviq backend is not ready',
        checks: {
          server: 'ready',
          database: dbReady ? 'connected' : 'unavailable',
          socket: socketReady ? 'ready' : 'unavailable',
        },
        environment: config.nodeEnv,
        timestamp: new Date().toISOString(),
      });
    },
  };
}
