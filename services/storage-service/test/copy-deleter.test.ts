import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { CONFIG } from '../src/config';
import { CopyDeleter } from '../src/copies/copy-deleter';
import type { StoredCopy } from '../src/copies/plan-pass';
import type { StoredFile } from '../src/copies/r2-bucket';

const NOW = new Date('2026-03-10T12:00:00.000Z');
const HOUR_MS = 60 * 60 * 1000;
const hoursAgo = (hours: number) => new Date(NOW.getTime() - hours * HOUR_MS);
const copies = Array.from({ length: 20 }, (_, index): StoredCopy => ({
  site: 'one.example.test',
  key: String(index),
  copyId: `copy-${index}`,
  state: 'copied',
  bytes: 10,
}));

function setUp(t: TestContext, files: StoredFile[] = [], copyIds: string[] = []) {
  const lines: string[] = [];
  t.mock.method(console, 'log', (line: string) => void lines.push(line));
  const errors: string[] = [];
  t.mock.method(console, 'error', (...parts: unknown[]) => void errors.push(parts.join(' ')));
  const deleted: string[] = [];
  const forgotten: string[] = [];
  const notices: string[] = [];
  const bucket = {
    list: async () => files,
    delete: async (name: string) => void deleted.push(name),
  };
  const store = {
    markDeleting: async () => {},
    forget: async (copyId: string) => void forgotten.push(copyId),
    copyIds: async () => copyIds,
  };
  const notice = { send: async (text: string) => void notices.push(text) };
  const parts = { store, bucket, notice, fileNames: ['320.webp', 'full'], isStopped: () => false };
  const newDeleter = () => new CopyDeleter(parts, CONFIG.photoCopies);
  return { newDeleter, parts, bucket, store, notice, deleted, forgotten, notices, lines, errors };
}

test('eight files are deleted at a time, each copy is forgotten after its files, and the freed space is told', async (t) => {
  const { newDeleter, bucket, forgotten, deleted, lines } = setUp(t);
  const running = { now: 0, most: 0 };
  bucket.delete = async (name) => {
    running.now += 1;
    running.most = Math.max(running.most, running.now);
    assert.ok(!forgotten.includes(name.split('/')[0]));
    await sleep(1);
    running.now -= 1;
    deleted.push(name);
  };

  assert.equal(await newDeleter().deleteCopies(copies, NOW), 200);

  assert.equal(running.most, 8);
  assert.equal(new Set(deleted).size, 40);
  assert.equal(forgotten.length, 20);
  assert.deepEqual(lines.map((line) => JSON.parse(line)), [
    { event: 'photo_copy_deletions', deletedFiles: 40, waitingFiles: 0 },
  ]);
});

test('a copy whose file was not deleted is not forgotten, and the files that still wait are counted', async (t) => {
  const { newDeleter, bucket, forgotten, lines } = setUp(t);
  bucket.delete = async (name) => {
    if (name === 'copy-3/full') throw new Error('invented failure');
  };

  await assert.rejects(newDeleter().deleteCopies(copies, NOW), /invented failure/);

  assert.equal(forgotten.length, 19);
  assert.ok(!forgotten.includes('copy-3'));
  assert.deepEqual(JSON.parse(lines[0]), { event: 'photo_copy_deletions', deletedFiles: 38, waitingFiles: 2 });
});

test('when every delete fails, each of the eight stops at its first failure', async (t) => {
  const { newDeleter, bucket, forgotten } = setUp(t);
  const tried: string[] = [];
  bucket.delete = async (name) => {
    tried.push(name);
    throw new Error('invented failure');
  };

  await assert.rejects(newDeleter().deleteCopies(copies, NOW));

  assert.equal(tried.length, 8);
  assert.deepEqual(forgotten, []);
});

test('nothing is deleted when the copies cannot be marked first', async (t) => {
  const { newDeleter, store, deleted } = setUp(t);
  store.markDeleting = async () => {
    throw new Error('invented failure');
  };

  await assert.rejects(newDeleter().deleteCopies(copies, NOW));

  assert.deepEqual(deleted, []);
});

test('only files older than a day that belong to no copy are deleted as orphans', async (t) => {
  const { newDeleter, deleted, notices } = setUp(
    t,
    [
      { name: 'known/full', storedAt: hoursAgo(100) },
      { name: 'orphan/full', storedAt: hoursAgo(25) },
      { name: 'stray.txt', storedAt: hoursAgo(25) },
      { name: 'new/full', storedAt: hoursAgo(23) },
      { name: 'undated/full', storedAt: new Date('') },
    ],
    ['known'],
  );

  await newDeleter().deleteOrphans(NOW);

  assert.deepEqual(deleted, ['orphan/full', 'stray.txt']);
  assert.deepEqual(notices, []);
});

test('a thousand orphans are deleted, and one more deletes none and warns the operator', async (t) => {
  const orphans = Array.from({ length: 1_001 }, (_, index) => ({ name: `${index}/full`, storedAt: hoursAgo(25) }));
  const atLimit = setUp(t, orphans.slice(1));
  await atLimit.newDeleter().deleteOrphans(NOW);
  assert.equal(atLimit.deleted.length, 1_000);
  assert.deepEqual(atLimit.notices, []);

  const overLimit = setUp(t, orphans);
  await overLimit.newDeleter().deleteOrphans(NOW);
  assert.deepEqual(overLimit.deleted, []);
  assert.match(overLimit.notices.join(), /^Extracto deleted none of them: 1001 files/);
});

test('a warning that is not sent does not end the pass', async (t) => {
  const orphans = Array.from({ length: 1_001 }, (_, index) => ({ name: `${index}/full`, storedAt: hoursAgo(25) }));
  const { newDeleter, notice, errors } = setUp(t, orphans);
  notice.send = async () => {
    throw Object.assign(new Error('invented'), { name: 'TelegramUnreachable' });
  };

  await newDeleter().deleteOrphans(NOW);

  assert.match(errors.join(), /The operator was not told .*1001 files.*TelegramUnreachable/);
});

test('no orphan is deleted when the bucket or the database cannot be read', async (t) => {
  const { newDeleter, bucket, store, deleted } = setUp(t, [{ name: 'orphan/full', storedAt: hoursAgo(25) }]);
  const failing = async () => {
    throw new Error('invented failure');
  };

  store.copyIds = failing;
  await assert.rejects(newDeleter().deleteOrphans(NOW));
  bucket.list = failing;
  await assert.rejects(newDeleter().deleteOrphans(NOW));

  assert.deepEqual(deleted, []);
});
