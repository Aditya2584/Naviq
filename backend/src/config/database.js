import mongoose from 'mongoose';
import { logger } from '../utils/logger.js';

const READY_STATE_LABELS = {
  0: 'disconnected',
  1: 'connected',
  2: 'connecting',
  3: 'disconnecting',
};

let connectPromise = null;
let listenersAttached = false;

function attachConnectionListeners() {
  if (listenersAttached) return;
  listenersAttached = true;

  mongoose.connection.on('connected', () => {
    logger.info('MongoDB connected', {
      host: mongoose.connection.host || 'unknown',
      database: mongoose.connection.name || 'unknown',
    });
  });

  mongoose.connection.on('reconnected', () => {
    logger.info('MongoDB reconnected', {
      host: mongoose.connection.host || 'unknown',
      database: mongoose.connection.name || 'unknown',
    });
  });

  mongoose.connection.on('disconnected', () => {
    logger.warn('MongoDB disconnected');
  });

  mongoose.connection.on('error', (error) => {
    // Log only the error message, never connection strings or credentials
    logger.error('MongoDB connection error', {
      message: error?.message || 'Unknown database error',
    });
  });
}

/**
 * Establishes a single shared Mongoose connection to MongoDB Atlas.
 * Prevents duplicate concurrent connection attempts.
 * @param {string} mongoUri
 */
export async function connectDatabase(mongoUri) {
  if (typeof mongoUri !== 'string' || mongoUri.trim().length === 0) {
    throw new Error('Cannot connect to MongoDB: MONGODB_URI is missing.');
  }

  if (mongoose.connection.readyState === 1) {
    return mongoose.connection;
  }

  if (connectPromise) {
    return connectPromise;
  }

  attachConnectionListeners();

  connectPromise = (async () => {
    try {
      await mongoose.connect(mongoUri.trim(), {
        serverSelectionTimeoutMS: 10000,
        socketTimeoutMS: 45000,
      });
      return mongoose.connection;
    } catch (error) {
      throw new Error(
        `Failed to connect to MongoDB: ${error?.message || 'Connection error'}`
      );
    } finally {
      connectPromise = null;
    }
  })();

  return connectPromise;
}

/**
 * Closes the active Mongoose connection cleanly.
 */
export async function disconnectDatabase() {
  if (mongoose.connection.readyState === 0) {
    return;
  }

  await mongoose.disconnect();
}

/**
 * Returns the current Mongoose connection status for readiness checks.
 * @returns {{ connected: boolean, readyState: number, stateLabel: string }}
 */
export function getDatabaseStatus() {
  const readyState = mongoose.connection.readyState;
  return {
    connected: readyState === 1,
    readyState,
    stateLabel: READY_STATE_LABELS[readyState] || 'unknown',
  };
}

/**
 * Verifies live database connectivity by pinging the connected MongoDB instance.
 * @returns {Promise<{ connected: boolean, pingOk: boolean }>}
 */
export async function verifyDatabaseConnectivity() {
  const status = getDatabaseStatus();
  if (!status.connected || !mongoose.connection.db) {
    return { connected: false, pingOk: false };
  }

  await mongoose.connection.db.admin().ping();
  return { connected: true, pingOk: true };
}
