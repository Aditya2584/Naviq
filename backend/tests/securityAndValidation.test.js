import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { io as createClient } from 'socket.io-client';

import { loadEnvConfig } from '../src/config/env.js';
import { createApp } from '../src/app.js';
import { validateRequest } from '../src/middleware/validateRequest.js';
import { safeNonEmptyString } from '../src/utils/validationSchemas.js';
import { createErrorHandler } from '../src/middleware/errorHandler.js';
import {
  closeSocketServer,
  createSocketServer,
} from '../src/sockets/socketServer.js';
import {
  SOCKET_ERROR_CODES,
  SOCKET_EVENTS,
} from '../src/sockets/socketEvents.js';
import { logger } from '../src/utils/logger.js';

async function startHttpServer(app) {
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return {
    server,
    baseUrl: `http://127.0.0.1:${server.address().port}`,
  };
}

test('HTTP validation rejects unexpected query parameters on /api/health', async () => {
  const config = loadEnvConfig({ NODE_ENV: 'test', PORT: '5000' });
  const app = createApp(config);
  const { server, baseUrl } = await startHttpServer(app);

  try {
    const res = await fetch(`${baseUrl}/api/health?unexpected=1`);
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.equal(body.success, false);
    assert.equal(body.error.code, 'VALIDATION_ERROR');
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('HTTP handles malformed JSON (400 INVALID_JSON) and oversized body (413 PAYLOAD_TOO_LARGE)', async () => {
  const config = loadEnvConfig({ NODE_ENV: 'test', PORT: '5000' });
  const testApp = express();
  testApp.use(express.json({ limit: '100kb' }));
  testApp.post(
    '/test-validate',
    validateRequest({
      body: safeNonEmptyString({ field: 'instruction' }),
    }),
    (_req, res) => res.json({ ok: true })
  );
  testApp.use(createErrorHandler(config));

  const { server, baseUrl } = await startHttpServer(testApp);

  try {
    const badJsonRes = await fetch(`${baseUrl}/test-validate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{"broken": ',
    });
    assert.equal(badJsonRes.status, 400);
    const badJsonBody = await badJsonRes.json();
    assert.equal(badJsonBody.error.code, 'INVALID_JSON');

    const hugePayload = JSON.stringify({ data: 'x'.repeat(120 * 1024) });
    const largeRes = await fetch(`${baseUrl}/test-validate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: hugePayload,
    });
    assert.equal(largeRes.status, 413);
    const largeBody = await largeRes.json();
    assert.equal(largeBody.error.code, 'PAYLOAD_TOO_LARGE');
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('HTTP rate limiting returns 429 RATE_LIMIT_EXCEEDED and Helmet sets security headers', async () => {
  const config = loadEnvConfig({
    NODE_ENV: 'test',
    PORT: '5000',
    RATE_LIMIT_WINDOW_MS: '60000',
    RATE_LIMIT_MAX_REQUESTS: '2',
  });
  const app = createApp(config);
  const { server, baseUrl } = await startHttpServer(app);

  try {
    const res1 = await fetch(`${baseUrl}/api/health`);
    assert.equal(res1.status, 200);
    assert.equal(res1.headers.get('x-content-type-options'), 'nosniff');

    const res2 = await fetch(`${baseUrl}/api/health`);
    assert.equal(res2.status, 200);

    const res3 = await fetch(`${baseUrl}/api/health`);
    assert.equal(res3.status, 429);
    const body3 = await res3.json();
    assert.equal(body3.success, false);
    assert.equal(body3.error.code, 'RATE_LIMIT_EXCEEDED');
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test('Socket.IO rejects unexpected keys, oversized payloads, and enforces rate limiting', async () => {
  const config = loadEnvConfig({
    NODE_ENV: 'test',
    PORT: '5000',
    SOCKET_RATE_LIMIT_WINDOW_MS: '10000',
    SOCKET_RATE_LIMIT_MAX_EVENTS: '3',
  });
  const app = createApp(config);
  const server = http.createServer(app);
  const io = createSocketServer(server, config);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}`;

  try {
    const client = createClient(url, {
      transports: ['websocket'],
      reconnection: false,
    });
    await new Promise((resolve, reject) => {
      client.once('connect', resolve);
      client.once('connect_error', reject);
    });

    // Event 1: Unexpected key rejected by Zod .strict()
    const extraKeyAck = await client.emitWithAck(SOCKET_EVENTS.CLIENT_JOIN_SESSION, {
      sessionId: 'valid_session_01',
      adminOverride: true,
    });
    assert.equal(extraKeyAck.success, false);
    assert.equal(extraKeyAck.error.code, SOCKET_ERROR_CODES.INVALID_PAYLOAD);

    // Event 2: Oversized payload rejected (>4096 bytes)
    const oversizedAck = await client.emitWithAck(SOCKET_EVENTS.CLIENT_JOIN_SESSION, {
      sessionId: 'a'.repeat(5000),
    });
    assert.equal(oversizedAck.success, false);
    assert.equal(oversizedAck.error.code, SOCKET_ERROR_CODES.PAYLOAD_TOO_LARGE);

    // Event 3: Valid ping (reaches maxEvents = 3)
    const okPing = await client.emitWithAck(SOCKET_EVENTS.CLIENT_PING, {});
    assert.equal(okPing.success, true);

    // Event 4: Exceeds rate limit of 3
    const rateLimited = await client.emitWithAck(SOCKET_EVENTS.CLIENT_PING, {});
    assert.equal(rateLimited.success, false);
    assert.equal(rateLimited.error.code, SOCKET_ERROR_CODES.RATE_LIMIT_EXCEEDED);

    client.disconnect();
  } finally {
    await closeSocketServer(io);
    if (server.listening) {
      await new Promise((r) => server.close(r));
    }
  }
});

test('Logger redacts sensitive fields', () => {
  const originalInfo = console.info;
  let captured = '';
  console.info = (msg) => {
    captured = msg;
  };

  try {
    logger.info('Auth test', {
      password: 'super-secret-password',
      apiKey: 'AIzaSyTestKey',
      mongodb_uri: 'mongodb+srv://user:pass@cluster.mongodb.net/db',
      safeField: 'visible',
    });
    assert.match(captured, /\[REDACTED\]/);
    assert.match(captured, /visible/);
    assert.equal(captured.includes('super-secret-password'), false);
    assert.equal(captured.includes('AIzaSyTestKey'), false);
  } finally {
    console.info = originalInfo;
  }
});
