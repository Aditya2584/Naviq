import test from 'node:test';
import assert from 'node:assert/strict';

import { BACKEND_CONFIG } from '../src/config/backendConfig.js';
import {
  checkBackendHealth,
  checkBackendReadiness,
} from '../src/services/backendApi.js';

test('BACKEND_CONFIG defaults to http://localhost:5000', () => {
  assert.equal(BACKEND_CONFIG.baseUrl, 'http://localhost:5000');
  assert.ok(BACKEND_CONFIG.requestTimeoutMs > 0);
});

test('checkBackendHealth handles 200 OK response', async () => {
  const mockFetch = async () => ({
    ok: true,
    status: 200,
    async json() {
      return { success: true, message: 'Naviq backend is running' };
    },
  });

  const res = await checkBackendHealth({ fetchImpl: mockFetch });
  assert.equal(res.success, true);
  assert.equal(res.backendStatus, 'connected');
  assert.equal(res.error, null);
});

test('checkBackendReadiness distinguishes 200 ready from 503 database unavailable', async () => {
  const readyFetch = async () => ({
    ok: true,
    status: 200,
    async json() {
      return {
        success: true,
        checks: { server: 'ready', database: 'connected', socket: 'ready' },
      };
    },
  });

  const readyRes = await checkBackendReadiness({ fetchImpl: readyFetch });
  assert.equal(readyRes.success, true);
  assert.equal(readyRes.backendStatus, 'connected');
  assert.equal(readyRes.databaseStatus, 'ready');

  const unreadyFetch = async () => ({
    ok: false,
    status: 503,
    async json() {
      return {
        success: false,
        message: 'Naviq backend is not ready',
        checks: { server: 'ready', database: 'unavailable', socket: 'ready' },
      };
    },
  });

  const unreadyRes = await checkBackendReadiness({ fetchImpl: unreadyFetch });
  assert.equal(unreadyRes.success, false);
  assert.equal(unreadyRes.backendStatus, 'connected');
  assert.equal(unreadyRes.databaseStatus, 'unavailable');
});

test('checkBackendHealth handles network errors, timeouts, and malformed JSON', async () => {
  const networkFetch = async () => {
    throw new Error('ECONNREFUSED');
  };
  const netRes = await checkBackendHealth({ fetchImpl: networkFetch });
  assert.equal(netRes.success, false);
  assert.equal(netRes.backendStatus, 'disconnected');
  assert.match(netRes.error, /Unable to reach Naviq backend/);

  const timeoutFetch = async (_url, { signal }) =>
    new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => {
        const err = new Error('Aborted');
        err.name = 'AbortError';
        reject(err);
      });
    });
  const timeoutRes = await checkBackendHealth({
    fetchImpl: timeoutFetch,
    timeoutMs: 20,
  });
  assert.equal(timeoutRes.success, false);
  assert.match(timeoutRes.error, /timed out/);

  const badJsonFetch = async () => ({
    ok: true,
    status: 200,
    async json() {
      throw new SyntaxError('Unexpected token');
    },
  });
  const jsonRes = await checkBackendHealth({ fetchImpl: badJsonFetch });
  assert.equal(jsonRes.success, false);
  assert.match(jsonRes.error, /Invalid JSON/);
});
