import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

import { loadEnvConfig } from '../src/config/env.js';
import { createApp } from '../src/app.js';
import { createErrorHandler } from '../src/middleware/errorHandler.js';

async function startTestServer(app) {
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  return {
    server,
    baseUrl: `http://127.0.0.1:${address.port}`,
  };
}

test('loadEnvConfig validates PORT, NODE_ENV, and CLIENT_ORIGIN', () => {
  const devConfig = loadEnvConfig({ NODE_ENV: 'development', PORT: '5000' });
  assert.equal(devConfig.port, 5000);
  assert.equal(devConfig.nodeEnv, 'development');
  assert.deepEqual(devConfig.allowedOrigins, []);

  assert.throws(() => loadEnvConfig({ PORT: '99999' }), /Invalid PORT/);
  assert.throws(() => loadEnvConfig({ NODE_ENV: 'staging' }), /Invalid NODE_ENV/);
  assert.throws(
    () => loadEnvConfig({ NODE_ENV: 'production', CLIENT_ORIGIN: '*' }),
    /Wildcard/
  );
  assert.throws(
    () => loadEnvConfig({ CLIENT_ORIGIN: 'not-a-valid-url' }),
    /Invalid origin/
  );

  const extConfig = loadEnvConfig({
    NODE_ENV: 'production',
    CLIENT_ORIGIN: 'chrome-extension://abcdefghijklmnop',
  });
  assert.deepEqual(extConfig.allowedOrigins, ['chrome-extension://abcdefghijklmnop']);
});

test('GET /api/health and /api/health/ready return 200 and expected payloads', async () => {
  const config = loadEnvConfig({ NODE_ENV: 'test', PORT: '5000' });
  const app = createApp(config);
  const { server, baseUrl } = await startTestServer(app);

  try {
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const healthBody = await healthRes.json();
    assert.equal(healthBody.success, true);
    assert.equal(healthBody.message, 'Naviq backend is running');
    assert.equal(healthBody.environment, 'test');
    assert.ok(healthBody.timestamp);

    const readyRes = await fetch(`${baseUrl}/api/health/ready`);
    assert.equal(readyRes.status, 200);
    const readyBody = await readyRes.json();
    assert.equal(readyBody.success, true);
    assert.equal(readyBody.ready, true);
    assert.equal(readyBody.environment, 'test');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('Unknown routes return HTTP 404 with consistent error structure', async () => {
  const config = loadEnvConfig({ NODE_ENV: 'test', PORT: '5000' });
  const app = createApp(config);
  const { server, baseUrl } = await startTestServer(app);

  try {
    const res = await fetch(`${baseUrl}/api/non-existent-route`);
    assert.equal(res.status, 404);
    const body = await res.json();
    assert.equal(body.success, false);
    assert.equal(body.error.code, 'NOT_FOUND');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test('Centralized error handler returns consistent 500 JSON without leaking internals', async () => {
  const config = loadEnvConfig({ NODE_ENV: 'production', PORT: '5000' });
  const errorHandler = createErrorHandler(config);

  const fakeReq = { method: 'GET', originalUrl: '/api/boom' };
  let capturedStatus = null;
  let capturedJson = null;
  const fakeRes = {
    status(code) {
      capturedStatus = code;
      return this;
    },
    json(payload) {
      capturedJson = payload;
    },
  };

  errorHandler(new Error('Database secret leaked!'), fakeReq, fakeRes, () => {});
  assert.equal(capturedStatus, 500);
  assert.equal(capturedJson.success, false);
  assert.equal(capturedJson.error.code, 'INTERNAL_SERVER_ERROR');
  assert.equal(capturedJson.error.message, 'An internal server error occurred.');
});
