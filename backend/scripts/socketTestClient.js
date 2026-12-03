/**
 * Temporary development-only Socket.IO test client for Naviq backend.
 * Usage: node scripts/socketTestClient.js [serverUrl]
 */

import { io } from 'socket.io-client';
import { SOCKET_EVENTS } from '../src/sockets/socketEvents.js';

const targetUrl = process.argv[2] || 'http://127.0.0.1:5000';
const testSessionId = `dev-session-${Date.now()}`;

console.info(`[SocketTestClient] Connecting to ${targetUrl}...`);

const socket = io(targetUrl, {
  transports: ['websocket', 'polling'],
  reconnectionAttempts: 2,
  timeout: 5000,
});

socket.on(SOCKET_EVENTS.SERVER_CONNECTED, (payload) => {
  console.info('[SocketTestClient] Received server:connected:', payload);
});

socket.on(SOCKET_EVENTS.SERVER_PONG, (payload) => {
  console.info('[SocketTestClient] Received server:pong:', payload);
});

socket.on(SOCKET_EVENTS.SESSION_JOINED, (payload) => {
  console.info('[SocketTestClient] Received session:joined:', payload);
});

socket.on(SOCKET_EVENTS.SESSION_LEFT, (payload) => {
  console.info('[SocketTestClient] Received session:left:', payload);
});

socket.on(SOCKET_EVENTS.SERVER_ERROR, (payload) => {
  console.warn('[SocketTestClient] Received server:error:', payload);
});

socket.on('connect_error', (err) => {
  console.error('[SocketTestClient] Connection error:', err.message);
  process.exit(1);
});

socket.on('connect', async () => {
  console.info('[SocketTestClient] Connected with ID:', socket.id);

  const pingRes = await socket.emitWithAck(SOCKET_EVENTS.CLIENT_PING, {});
  console.info('[SocketTestClient] Ping ack:', pingRes);

  const joinRes = await socket.emitWithAck(SOCKET_EVENTS.CLIENT_JOIN_SESSION, {
    sessionId: testSessionId,
  });
  console.info('[SocketTestClient] Join ack:', joinRes);

  const invalidRes = await socket.emitWithAck(SOCKET_EVENTS.CLIENT_JOIN_SESSION, {
    sessionId: 'invalid space!',
  });
  console.info('[SocketTestClient] Invalid join ack:', invalidRes);

  const leaveRes = await socket.emitWithAck(SOCKET_EVENTS.CLIENT_LEAVE_SESSION, {
    sessionId: testSessionId,
  });
  console.info('[SocketTestClient] Leave ack:', leaveRes);

  socket.disconnect();
  console.info('[SocketTestClient] Disconnected cleanly.');
  process.exit(0);
});
