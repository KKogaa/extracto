import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createTursoClient } from '../src/turso/client';

const REMOTE_URL = 'libsql://invented-db.invalid';

test('a local client answers without a token', async () => {
  const client = createTursoClient({ url: ':memory:', authToken: '' });

  const { rows } = await client.execute('SELECT 1 AS one');
  client.close();

  assert.equal(rows[0].one, 1);
});

test('a missing URL is named', () => {
  assert.throws(() => createTursoClient({ url: '', authToken: 'invented-token' }), {
    message: 'TURSO_DATABASE_URL is not set',
  });
});

test('a remote URL without a token names the token variable and prints no value', () => {
  assert.throws(() => createTursoClient({ url: REMOTE_URL, authToken: '' }), {
    message: 'TURSO_AUTH_TOKEN is not set',
  });
});

test('a URL the library refuses is not quoted back', () => {
  assert.throws(
    () => createTursoClient({ url: 'invented-secret-value', authToken: 'invented-token' }),
    { message: 'TURSO_DATABASE_URL is not a usable database URL (URL_INVALID)' },
  );
});

test('every request to a remote database has a time limit', async (t) => {
  const timeout = t.mock.method(AbortSignal, 'timeout');
  const request = t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('offline');
  });
  const client = createTursoClient({ url: REMOTE_URL, authToken: 'invented-token' });

  await assert.rejects(client.execute('SELECT 1'));
  client.close();

  assert.ok(request.mock.callCount() > 0);
  assert.deepEqual(timeout.mock.calls[0].arguments, [15_000]);
  assert.equal(request.mock.calls[0].arguments[1]?.signal, timeout.mock.calls[0].result);
});
