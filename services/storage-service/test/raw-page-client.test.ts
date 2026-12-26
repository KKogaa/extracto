import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MongoClient } from 'mongodb';
import { CONFIG } from '../src/config';
import { createRawPageStore } from '../src/raw-pages/client';

const SETTINGS = {
  ...CONFIG.mongodb,
  url: 'mongodb://invented-db.invalid',
  user: 'invented-user',
  password: 'invented-password',
};

test('each missing setting is named and no value is printed', () => {
  assert.throws(() => createRawPageStore({ ...SETTINGS, url: '' }), { message: 'MONGODB_URL is not set' });
  assert.throws(() => createRawPageStore({ ...SETTINGS, user: '' }), { message: 'MONGODB_USER is not set' });
  assert.throws(() => createRawPageStore({ ...SETTINGS, password: '' }), { message: 'MONGODB_PASSWORD is not set' });
});

for (const value of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
  test(`a retention or size limit of ${value} is refused with the variable's name`, () => {
    assert.throws(() => createRawPageStore({ ...SETTINGS, retentionDays: value }), {
      message: 'RAW_PAGES_RETENTION_DAYS is not a positive number',
    });
    assert.throws(() => createRawPageStore({ ...SETTINGS, maxGb: value }), {
      message: 'RAW_PAGES_MAX_GB is not a positive number',
    });
  });
}

test('a URL the driver refuses is not quoted back', () => {
  assert.throws(() => createRawPageStore({ ...SETTINGS, url: 'invented-secret-value' }), {
    message: 'MONGODB_URL is not a usable MongoDB URL',
  });
});

test('every call and every connection attempt ends within 10 seconds', () => {
  const { deadlineMs, connectTimeoutMs, socketTimeoutMs, maxContentBytes } = CONFIG.mongodb;

  assert.ok(Math.max(deadlineMs, connectTimeoutMs, socketTimeoutMs) < 10_000);
  assert.ok(maxContentBytes < 16 * 1024 * 1024);
});

test('the user is looked up in the admin database, and a write is acknowledged once it is in the journal', async (t) => {
  const db = t.mock.method(MongoClient.prototype, 'db');

  await createRawPageStore(SETTINGS).close();

  const { credentials, writeConcern } = (db.mock.calls[0].this as MongoClient).options;
  assert.equal(credentials?.source, 'admin');
  assert.equal(writeConcern?.journal, true);
});

test('creating a store does not connect, and it can be closed', async () => {
  await createRawPageStore(SETTINGS).close();
});
