import test from 'node:test';
import assert from 'node:assert/strict';

import {
  connectDatabase,
  disconnectDatabase,
  getDatabaseStatus,
  verifyDatabaseConnectivity,
} from '../src/config/database.js';

test('getDatabaseStatus reports disconnected initially', () => {
  const status = getDatabaseStatus();
  assert.equal(status.connected, false);
  assert.equal(status.readyState, 0);
  assert.equal(status.stateLabel, 'disconnected');
});

test('connectDatabase rejects missing URI without crashing', async () => {
  await assert.rejects(() => connectDatabase(''), /MONGODB_URI is missing/);
});

test('disconnectDatabase is safe when already disconnected', async () => {
  await assert.doesNotReject(() => disconnectDatabase());
});

test('verifyDatabaseConnectivity reports false when disconnected', async () => {
  const res = await verifyDatabaseConnectivity();
  assert.deepEqual(res, { connected: false, pingOk: false });
});

test(
  'Live MongoDB Atlas connectivity (runs only when MONGODB_URI is set)',
  { skip: !process.env.MONGODB_URI },
  async () => {
    await connectDatabase(process.env.MONGODB_URI);
    try {
      const status = getDatabaseStatus();
      assert.equal(status.connected, true);
      const pingRes = await verifyDatabaseConnectivity();
      assert.deepEqual(pingRes, { connected: true, pingOk: true });
    } finally {
      await disconnectDatabase();
    }
  }
);
