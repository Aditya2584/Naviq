export function createHealthController(config) {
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
      res.status(200).json({
        success: true,
        ready: true,
        message: 'Naviq backend is ready to accept requests',
        environment: config.nodeEnv,
        timestamp: new Date().toISOString(),
      });
    },
  };
}
