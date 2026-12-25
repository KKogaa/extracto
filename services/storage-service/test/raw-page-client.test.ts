import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRawPageStore } from '../src/raw-pages/client';

const CONFIG = { url: 'mongodb://invented-db.invalid', user: 'invented-user', password: 'invented-password' };

test('each missing setting is named and no value is printed', () => {
  assert.throws(() => createRawPageStore({ ...CONFIG, url: '' }), { message: 'MONGODB_URL is not set' });
  assert.throws(() => createRawPageStore({ ...CONFIG, user: '' }), { message: 'MONGODB_USER is not set' });
  assert.throws(() => createRawPageStore({ ...CONFIG, password: '' }), { message: 'MONGODB_PASSWORD is not set' });
});

test('a URL the driver refuses is not quoted back', () => {
  assert.throws(() => createRawPageStore({ ...CONFIG, url: 'invented-secret-value' }), {
    message: 'MONGODB_URL is not a usable MongoDB URL',
  });
});

test('creating a store does not connect, and it can be closed', async () => {
  await createRawPageStore(CONFIG).close();
});
