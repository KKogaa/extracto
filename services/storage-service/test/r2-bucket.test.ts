import assert from 'node:assert/strict';
import { test } from 'node:test';
import { inspect } from 'node:util';
import { missingR2Settings, R2Bucket } from '../src/copies/r2-bucket';
import { startFakeR2 } from './fake-r2';

const FILE = Buffer.from('invented picture');

async function failureOf(sending: Promise<void>): Promise<string> {
  const error = await sending.then(() => assert.fail('the upload did not fail'), (reason: Error) => reason);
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
