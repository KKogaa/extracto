import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inspect } from 'node:util';
import { missingR2Settings, R2Bucket } from '../src/copies/r2-bucket';
import { startFakeR2 } from './fake-r2';

const FILE = Buffer.from('invented picture');

async function failureOf(sending: Promise<unknown>): Promise<string> {
  const error = await sending.then(() => assert.fail('the request did not fail'), (reason: Error) => reason);
  assert.doesNotMatch(inspect(error, { showHidden: true }), /127\.0\.0\.1|invented|copy-id/);
  return error.name;
}

test('a file is stored under its name with its type, in a signed request', async (t) => {
  const { settings, objects, requests } = await startFakeR2(t);

  await new R2Bucket(settings).put('copy-id/320.webp', FILE, 'image/webp');

  assert.deepEqual([...objects], [['/invented-bucket/copy-id/320.webp', { type: 'image/webp', bytes: FILE }]]);
  assert.equal(requests[0].method, 'PUT');
  assert.match(String(requests[0].authorization), /^AWS4-HMAC-SHA256 Credential=invented-id\/\d{8}\/auto\/s3\/aws4_request/);
});

test('an answer that is not a success fails with its status only, and is not tried again', async (t) => {
  for (const status of [301, 403, 429, 500]) {
    const { settings, requests, answers } = await startFakeR2(t);
    answers.statusOf = () => status;

    assert.equal(await failureOf(new R2Bucket(settings).put('copy-id/full', FILE, 'image/webp')), `R2Http${status}`);
    assert.equal(requests.length, 1);
  }
});

test('a bucket that cannot be reached fails without quoting its address', async (t) => {
  const { settings } = await startFakeR2(t);

  for (const endpoint of ['http://127.0.0.1:1', 'invented endpoint']) {
    const bucket = new R2Bucket({ ...settings, endpoint });
    assert.equal(await failureOf(bucket.put('copy-id/full', FILE, 'image/webp')), 'R2Unreachable');
  }
});

test('the missing settings are named, never their values', async (t) => {
  const { settings } = await startFakeR2(t);

  assert.deepEqual(missingR2Settings(settings), []);
  assert.deepEqual(missingR2Settings({ ...settings, bucket: '', secretAccessKey: '' }), [
    'PHOTO_COPIES_R2_BUCKET',
    'PHOTO_COPIES_R2_SECRET_ACCESS_KEY',
  ]);
});

test('a file is deleted by its name, and one that is not there counts as deleted', async (t) => {
  const { settings, objects, requests, answers } = await startFakeR2(t);
  const bucket = new R2Bucket(settings);
  for (const name of ['copy-id/full', 'copy-id/320.webp', 'left over?&#.txt']) {
    objects.set(`/invented-bucket/${name}`, { bytes: FILE });
  }

  await bucket.delete('copy-id/full');
  await bucket.delete('left over?&#.txt');
  answers.statusOf = () => 404;
  await bucket.delete('copy-id/full');

  assert.deepEqual([...objects.keys()], ['/invented-bucket/copy-id/320.webp']);
  assert.deepEqual([...new Set(requests.map(({ method }) => method))], ['DELETE']);
  assert.match(String(requests[0].authorization), /^AWS4-HMAC-SHA256 Credential=invented-id/);
});

test('every page of the list is read, with the name and the time of each file', async (t) => {
  const { settings, objects, storedAt, lists, answers } = await startFakeR2(t);
  const names = ['one/full', 'two/full', 'three/a & b.txt', 'four/full', 'five/full'];
  names.forEach((name) => {
    objects.set(`/invented-bucket/${name}`, { bytes: FILE });
    storedAt.set(`/invented-bucket/${name}`, '2026-03-10T12:00:00.000Z');
  });
  answers.pageSize = 2;

  const files = await new R2Bucket(settings).list();

  assert.deepEqual(files, names.map((name) => ({ name, storedAt: new Date('2026-03-10T12:00:00.000Z') })));
  assert.equal(lists.length, 3);
  assert.match(String(lists[2].authorization), /^AWS4-HMAC-SHA256 Credential=invented-id/);
});

test('a failed delete or list says its status only, also when a later page fails', async (t) => {
  const { settings, objects, answers } = await startFakeR2(t);
  const bucket = new R2Bucket(settings);
  ['one', 'two'].forEach((name) => objects.set(`/invented-bucket/${name}`, { bytes: FILE }));
  answers.pageSize = 1;

  answers.statusOf = (path) => (path.includes('continuation-token') ? 503 : 200);
  assert.equal(await failureOf(bucket.list()), 'R2Http503');
  answers.statusOf = () => 403;
  assert.equal(await failureOf(bucket.list()), 'R2Http403');
  assert.equal(await failureOf(bucket.delete('copy-id/full')), 'R2Http403');
});

test('a stored file is read back with its type, a missing one returns undefined, and failures say status only', async (t) => {
  const { settings, objects, requests, answers } = await startFakeR2(t);
  const bucket = new R2Bucket(settings);
  objects.set('/invented-bucket/copy-id/320.webp', { type: 'image/webp', bytes: FILE });

  assert.deepEqual(await bucket.get('copy-id/320.webp'), { bytes: FILE, type: 'image/webp' });
  assert.equal(await bucket.get('copy-id/missing.webp'), undefined);
  assert.match(String(requests[0].authorization), /^AWS4-HMAC-SHA256 Credential=invented-id/);

  answers.statusOf = () => 500;
  assert.equal(await failureOf(bucket.get('copy-id/320.webp')), 'R2Http500');
});
