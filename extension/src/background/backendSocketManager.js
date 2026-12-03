/**
 * Background-owned Socket.IO client & development session manager for Naviq.
 * Persists development session metadata in chrome.storage.local for MV3 worker restarts.
 * Note: Development sessions are NOT authenticated or production-secure.
 */

import { io } from 'socket.io-client';
import { BACKEND_CONFIG } from '../config/backendConfig.js';
import { MESSAGE_TYPES, SOCKET_EVENTS } from '../shared/messages.js';
import { checkBackendHealth, checkBackendReadiness } from '../services/backendApi.js';

const STORAGE_KEY = 'naviq_dev_session';
const SESSION_ID_REGEX = /^[a-zA-Z0-9_-]{4,64}$/;

let socket = null;
let connectPromise = null;
const taskEventListeners = new Set();

export function registerTaskSocketListener(listener) {
  if (typeof listener === 'function') {
    taskEventListeners.add(listener);
    return () => taskEventListeners.delete(listener);
  }
  return () => {};
}

export async function getActiveSessionId() {
  if (state.session?.sessionId) {
    return state.session.sessionId;
  }
  const stored = await readStoredSession();
  return stored?.sessionId || null;
}

export function emitSocketEvent(eventName, payload) {
  if (!socket || !socket.connected) {
    return false;
  }
  socket.emit(eventName, payload);
  return true;
}

const state = {
  backendStatus: 'disconnected', // 'connected' | 'disconnected'
  databaseStatus: 'unknown', // 'ready' | 'unavailable' | 'unknown'
  socketStatus: 'disconnected', // 'connected' | 'connecting' | 'disconnected'
  session: {
    sessionId: null,
    active: false,
  },
  lastError: null,
  lastCheckedAt: null,
};

function broadcastStatusUpdate() {
  if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) return;
  try {
    chrome.runtime.sendMessage(
      {
        type: MESSAGE_TYPES.BACKEND_STATUS_UPDATED,
        payload: getBackendConnectionSnapshot(),
      },
      () => {
        // Ignore error when popup is closed (no receiving end)
        void chrome.runtime.lastError;
      }
    );
  } catch {
    // Ignore when popup is closed
  }
}

async function readStoredSession() {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return null;
  try {
    const result = await chrome.storage.local.get(STORAGE_KEY);
    const stored = result?.[STORAGE_KEY];
    if (
      stored &&
      typeof stored.sessionId === 'string' &&
      SESSION_ID_REGEX.test(stored.sessionId)
    ) {
      return stored;
    }
    return null;
  } catch {
    return null;
  }
}

async function writeStoredSession(sessionObj) {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return;
  await chrome.storage.local.set({ [STORAGE_KEY]: sessionObj });
}

async function clearStoredSession() {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return;
  await chrome.storage.local.remove(STORAGE_KEY);
}

function attachSocketListeners(client) {
  client.on(SOCKET_EVENTS.SERVER_CONNECTED, () => {
    state.socketStatus = 'connected';
    state.backendStatus = 'connected';
    state.lastError = null;
    broadcastStatusUpdate();
  });

  client.on('connect', async () => {
    state.socketStatus = 'connected';
    state.backendStatus = 'connected';
    state.lastError = null;

    // Rejoin stored development session on reconnect / SW restart
    const stored = await readStoredSession();
    if (stored?.sessionId && !state.session.active) {
      try {
        await joinSessionRoom(stored.sessionId);
      } catch (err) {
        state.lastError = err?.message || 'Failed to restore development session.';
      }
    }

    broadcastStatusUpdate();
  });

  client.on('disconnect', (reason) => {
    state.socketStatus = 'disconnected';
    state.session.active = false;
    if (reason !== 'io client disconnect') {
      state.lastError = `Socket disconnected (${reason}).`;
    }
    broadcastStatusUpdate();
  });

  client.on('connect_error', (err) => {
    state.socketStatus = 'disconnected';
    state.backendStatus = 'disconnected';
    state.lastError = err?.message || 'Socket connection failed.';
    broadcastStatusUpdate();
  });

  client.on(SOCKET_EVENTS.SERVER_ERROR, (payload) => {
    state.lastError = payload?.message || 'Backend socket error.';
    broadcastStatusUpdate();
  });

  client.on(SOCKET_EVENTS.SESSION_LEFT, () => {
    state.session.active = false;
    broadcastStatusUpdate();
  });

  const taskEvents = [
    SOCKET_EVENTS.TASK_CREATED,
    SOCKET_EVENTS.TASK_STATE_CHANGED,
    SOCKET_EVENTS.TASK_CLARIFICATION_REQUIRED,
    SOCKET_EVENTS.TASK_PLAN_READY,
    SOCKET_EVENTS.TASK_APPROVAL_REQUIRED,
    SOCKET_EVENTS.TASK_FAILED,
    SOCKET_EVENTS.TASK_COMPLETED,
    SOCKET_EVENTS.TASK_RECOVERY_STARTED,
    SOCKET_EVENTS.TASK_RECOVERY_ATTEMPTED,
    SOCKET_EVENTS.TASK_RECOVERY_SUCCEEDED,
    SOCKET_EVENTS.TASK_RECOVERY_FAILED,
    SOCKET_EVENTS.EXECUTION_ACTION_REQUESTED,
    SOCKET_EVENTS.EXECUTION_ACTION_CANCELLED,
    SOCKET_EVENTS.EXECUTION_PROGRESS,
    SOCKET_EVENTS.EXECUTION_OBSERVE_REQUESTED,
  ];
  for (const eventName of taskEvents) {
    client.on(eventName, (payload) => {
      for (const listener of taskEventListeners) {
        try {
          listener(eventName, payload);
        } catch {
          // Non-fatal listener error
        }
      }
    });
  }
}

function emitWithAck(eventName, payload, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    if (!socket || !socket.connected) {
      reject(new Error('Socket is not connected to backend.'));
      return;
    }

    socket.timeout(timeoutMs).emit(eventName, payload, (err, response) => {
      if (err) {
        reject(new Error(`Timed out waiting for "${eventName}" acknowledgement.`));
        return;
      }
      resolve(response);
    });
  });
}

async function joinSessionRoom(sessionId) {
  const ack = await emitWithAck(SOCKET_EVENTS.CLIENT_JOIN_SESSION, { sessionId });
  if (!ack?.success) {
    throw new Error(ack?.error?.message || 'Failed to join session room.');
  }
  state.session = { sessionId, active: true };
  state.lastError = null;
  broadcastStatusUpdate();
  return ack;
}

export function getBackendConnectionSnapshot() {
  return {
    backendUrl: BACKEND_CONFIG.baseUrl,
    backendStatus: state.backendStatus,
    databaseStatus: state.databaseStatus,
    socketStatus: state.socketStatus,
    session: { ...state.session },
    lastError: state.lastError,
    lastCheckedAt: state.lastCheckedAt,
  };
}

export async function refreshBackendHealth() {
  const health = await checkBackendHealth();
  state.backendStatus = health.backendStatus;
  state.lastCheckedAt = new Date().toISOString();
  state.lastError = health.error;
  broadcastStatusUpdate();
  return { ...health, snapshot: getBackendConnectionSnapshot() };
}

export async function refreshBackendReadiness() {
  const readiness = await checkBackendReadiness();
  state.backendStatus = readiness.backendStatus;
  state.databaseStatus = readiness.databaseStatus;
  state.lastCheckedAt = new Date().toISOString();
  state.lastError = readiness.error;
  broadcastStatusUpdate();
  return { ...readiness, snapshot: getBackendConnectionSnapshot() };
}

export async function connectBackendSocket() {
  if (socket && socket.connected) {
    state.socketStatus = 'connected';
    return { success: true, snapshot: getBackendConnectionSnapshot(), error: null };
  }

  if (connectPromise) {
    return connectPromise;
  }

  state.socketStatus = 'connecting';
  state.lastError = null;
  broadcastStatusUpdate();

  connectPromise = new Promise((resolve) => {
    if (!socket) {
      socket = io(BACKEND_CONFIG.baseUrl, {
        transports: ['websocket'],
        timeout: BACKEND_CONFIG.socketConnectTimeoutMs,
        reconnection: true,
        reconnectionAttempts: 5,
        reconnectionDelay: 1500,
        autoConnect: false,
      });
      attachSocketListeners(socket);
    }

    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      state.socketStatus = 'disconnected';
      state.lastError = 'Timed out connecting Socket.IO to backend.';
      broadcastStatusUpdate();
      resolve({
        success: false,
        snapshot: getBackendConnectionSnapshot(),
        error: state.lastError,
      });
    }, BACKEND_CONFIG.socketConnectTimeoutMs + 500);

    const onConnect = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.off('connect_error', onError);
      resolve({
        success: true,
        snapshot: getBackendConnectionSnapshot(),
        error: null,
      });
    };

    const onError = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.off('connect', onConnect);
      state.socketStatus = 'disconnected';
      state.lastError = err?.message || 'Failed to connect Socket.IO.';
      broadcastStatusUpdate();
      resolve({
        success: false,
        snapshot: getBackendConnectionSnapshot(),
        error: state.lastError,
      });
    };

    socket.once('connect', onConnect);
    socket.once('connect_error', onError);
    socket.connect();
  }).finally(() => {
    connectPromise = null;
  });

  return connectPromise;
}

export async function disconnectBackendSocket() {
  if (socket) {
    socket.disconnect();
    socket.removeAllListeners();
    socket = null;
  }
  state.socketStatus = 'disconnected';
  state.session.active = false;
  broadcastStatusUpdate();
  return { success: true, snapshot: getBackendConnectionSnapshot(), error: null };
}

export async function startTestSession() {
  const existing = await readStoredSession();
  if (existing?.sessionId && state.session.active) {
    return {
      success: true,
      alreadyActive: true,
      snapshot: getBackendConnectionSnapshot(),
      error: null,
    };
  }

  const conn = await connectBackendSocket();
  if (!conn.success) {
    return {
      success: false,
      snapshot: getBackendConnectionSnapshot(),
      error: conn.error || 'Cannot start session without Socket.IO connection.',
    };
  }

  const sessionId =
    existing?.sessionId ||
    (typeof crypto !== 'undefined' && crypto.randomUUID
      ? `dev-${crypto.randomUUID()}`
      : `dev-${Date.now()}`);

  try {
    await writeStoredSession({
      sessionId,
      createdAt: new Date().toISOString(),
    });
    await joinSessionRoom(sessionId);
    return {
      success: true,
      alreadyActive: false,
      snapshot: getBackendConnectionSnapshot(),
      error: null,
    };
  } catch (error) {
    await clearStoredSession();
    state.session = { sessionId: null, active: false };
    state.lastError = error?.message || 'Failed to start development session.';
    broadcastStatusUpdate();
    return {
      success: false,
      snapshot: getBackendConnectionSnapshot(),
      error: state.lastError,
    };
  }
}

export async function endTestSession() {
  const stored = await readStoredSession();
  const targetSessionId = state.session.sessionId || stored?.sessionId;

  if (targetSessionId && socket?.connected) {
    try {
      await emitWithAck(SOCKET_EVENTS.CLIENT_LEAVE_SESSION, {
        sessionId: targetSessionId,
      });
    } catch {
      // Proceed with local cleanup even if leave ack fails
    }
  }

  await clearStoredSession();
  state.session = { sessionId: null, active: false };
  state.lastError = null;
  broadcastStatusUpdate();

  return {
    success: true,
    snapshot: getBackendConnectionSnapshot(),
    error: null,
  };
}

/**
 * Restores stored development session on MV3 service-worker startup/wakeup.
 */
export async function restoreBackendSessionIfPresent() {
  const stored = await readStoredSession();
  if (!stored?.sessionId) return;

  state.session = { sessionId: stored.sessionId, active: false };
  const conn = await connectBackendSocket();
  if (conn.success) {
    try {
      await joinSessionRoom(stored.sessionId);
    } catch (error) {
      state.lastError = error?.message || 'Failed to restore session on worker restart.';
      broadcastStatusUpdate();
    }
  }
}
