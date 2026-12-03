import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { io as createClient } from 'socket.io-client';

import { loadEnvConfig } from '../src/config/env.js';
import { createApp } from '../src/app.js';
import {
  closeSocketServer,
  createSocketServer,
  getSocketStatus,
} from '../src/sockets/socketServer.js';
import {
  SOCKET_ERROR_CODES,
  SOCKET_EVENTS,
  getSessionRoomName,
} from '../src/sockets/socketEvents.js';

async function startSocketTestServer() {
  const config = loadEnvConfig({ NODE_ENV: 'test', PORT: '5000' });
  const app = createApp(config, {
    getDatabaseStatus: () => ({ connected: true, readyState: 1, stateLabel: 'connected' }),
  });
  const httpServer = http.createServer(app);
  const io = createSocketServer(httpServer, config);

  await new Promise((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  const { port } = httpServer.address();

  return {
    httpServer,
    io,
    url: `http://127.0.0.1:${port}`,
    async stop() {
      await closeSocketServer(io);
      if (httpServer.listening) {
        await new Promise((resolve) => httpServer.close(resolve));
      }
    },
  };
}

function connectClient(url) {
  return new Promise((resolve, reject) => {
    const client = createClient(url, {
      transports: ['websocket'],
      reconnection: false,
    });

    let connectedPayload = null;
    client.once(SOCKET_EVENTS.SERVER_CONNECTED, (payload) => {
      connectedPayload = payload;
    });

    client.once('connect', () => {
      // Wait briefly for server:connected event
      setTimeout(() => resolve({ client, connectedPayload }), 30);
    });

    client.once('connect_error', (err) => reject(err));
  });
}

test('Socket.IO server lifecycle: connect, ping/pong, join, duplicate join, leave, invalid payloads, disconnect, and shutdown', async () => {
  const srv = await startSocketTestServer();

  try {
    assert.deepEqual(getSocketStatus(), { ready: true, status: 'ready' });

    const { client, connectedPayload } = await connectClient(srv.url);
    assert.ok(client.connected);
    assert.ok(connectedPayload);
    assert.equal(connectedPayload.socketId, client.id);
    assert.equal(connectedPayload.authenticated, false);

    // Ping / Pong
    const pongPromise = new Promise((resolve) =>
      client.once(SOCKET_EVENTS.SERVER_PONG, resolve)
    );
    const pingAck = await client.emitWithAck(SOCKET_EVENTS.CLIENT_PING, {});
    assert.equal(pingAck.success, true);
    assert.ok(pingAck.timestamp);
    const pongPayload = await pongPromise;
    assert.ok(pongPayload.timestamp);

    // Malformed ping payload
    const badPingAck = await client.emitWithAck(
      SOCKET_EVENTS.CLIENT_PING,
      'not-an-object'
    );
    assert.equal(badPingAck.success, false);
    assert.equal(badPingAck.error.code, SOCKET_ERROR_CODES.INVALID_PAYLOAD);

    // Valid join-session
    const joinedPromise = new Promise((resolve) =>
      client.once(SOCKET_EVENTS.SESSION_JOINED, resolve)
    );
    const joinAck = await client.emitWithAck(SOCKET_EVENTS.CLIENT_JOIN_SESSION, {
      sessionId: 'session_test_01',
    });
    assert.equal(joinAck.success, true);
    assert.equal(joinAck.alreadyJoined, false);
    assert.equal(joinAck.sessionId, 'session_test_01');
    const joinedPayload = await joinedPromise;
    assert.equal(joinedPayload.sessionId, 'session_test_01');

    // Duplicate join handled cleanly
    const dupJoinAck = await client.emitWithAck(SOCKET_EVENTS.CLIENT_JOIN_SESSION, {
      sessionId: 'session_test_01',
    });
    assert.equal(dupJoinAck.success, true);
    assert.equal(dupJoinAck.alreadyJoined, true);

    // Invalid sessionId rejected
    const badJoinAck = await client.emitWithAck(SOCKET_EVENTS.CLIENT_JOIN_SESSION, {
      sessionId: 'bad room!*',
    });
    assert.equal(badJoinAck.success, false);
    assert.equal(badJoinAck.error.code, SOCKET_ERROR_CODES.INVALID_SESSION_ID);

    // Leave session
    const leftPromise = new Promise((resolve) =>
      client.once(SOCKET_EVENTS.SESSION_LEFT, resolve)
    );
    const leaveAck = await client.emitWithAck(SOCKET_EVENTS.CLIENT_LEAVE_SESSION, {
      sessionId: 'session_test_01',
    });
    assert.equal(leaveAck.success, true);
    assert.equal(leaveAck.sessionId, 'session_test_01');
    const leftPayload = await leftPromise;
    assert.equal(leftPayload.sessionId, 'session_test_01');

    // Re-join and verify disconnect removes socket from room
    await client.emitWithAck(SOCKET_EVENTS.CLIENT_JOIN_SESSION, {
      sessionId: 'session_cleanup_02',
    });
    const roomName = getSessionRoomName('session_cleanup_02');
    assert.equal(srv.io.sockets.adapter.rooms.has(roomName), true);

    client.disconnect();
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(srv.io.sockets.adapter.rooms.has(roomName), false);
  } finally {
    await srv.stop();
    assert.deepEqual(getSocketStatus(), { ready: false, status: 'unavailable' });
  }
});

test('CORS allows unpacked chrome-extension origin in dev (when CLIENT_ORIGIN is empty) and enforces allowlist in production', async () => {
  const devConfig = loadEnvConfig({ NODE_ENV: 'development', PORT: '5000', CLIENT_ORIGIN: '' });
  const devApp = createApp(devConfig);
  const devServer = http.createServer(devApp);
  const devIo = createSocketServer(devServer, devConfig);
  await new Promise((r) => devServer.listen(0, '127.0.0.1', r));
  const devPort = devServer.address().port;

  try {
    // HTTP check with chrome-extension origin
    const healthRes = await fetch(`http://127.0.0.1:${devPort}/api/health`, {
      headers: { Origin: 'chrome-extension://knpjejmfmjpjdahgnbbenadakecagejd' },
    });
    assert.equal(healthRes.status, 200);
    assert.equal(
      healthRes.headers.get('access-control-allow-origin'),
      'chrome-extension://knpjejmfmjpjdahgnbbenadakecagejd'
    );

    // WebSocket check with chrome-extension origin
    const client = createClient(`http://127.0.0.1:${devPort}`, {
      transports: ['websocket'],
      reconnection: false,
      extraHeaders: { Origin: 'chrome-extension://knpjejmfmjpjdahgnbbenadakecagejd' },
    });
    await new Promise((resolve, reject) => {
      client.once('connect', resolve);
      client.once('connect_error', reject);
    });
    assert.equal(client.connected, true);
    client.disconnect();
  } finally {
    await closeSocketServer(devIo);
    if (devServer.listening) {
      await new Promise((r) => devServer.close(r));
    }
  }

  // Production must reject unlisted chrome-extension origin
  const prodConfig = loadEnvConfig({
    NODE_ENV: 'production',
    PORT: '5000',
    CLIENT_ORIGIN: 'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  });
  const prodApp = createApp(prodConfig);
  const prodServer = http.createServer(prodApp);
  const prodIo = createSocketServer(prodServer, prodConfig);
  await new Promise((r) => prodServer.listen(0, '127.0.0.1', r));
  const prodPort = prodServer.address().port;

  try {
    const blockedRes = await fetch(`http://127.0.0.1:${prodPort}/api/health`, {
      headers: { Origin: 'chrome-extension://knpjejmfmjpjdahgnbbenadakecagejd' },
    });
    assert.equal(blockedRes.status, 403);

    const blockedClient = createClient(`http://127.0.0.1:${prodPort}`, {
      transports: ['websocket'],
      reconnection: false,
      extraHeaders: { Origin: 'chrome-extension://knpjejmfmjpjdahgnbbenadakecagejd' },
    });
    const err = await new Promise((resolve) => {
      blockedClient.once('connect_error', resolve);
    });
    assert.equal(err.message, 'websocket error');
  } finally {
    await closeSocketServer(prodIo);
    if (prodServer.listening) {
      await new Promise((r) => prodServer.close(r));
    }
  }
});
