import assert from 'node:assert/strict';
import { test, TestContext } from 'node:test';
import type { InValue } from '@libsql/client';
import { createTursoClient } from '../src/turso/client';
import { migrate } from '../src/turso/migrate';
import { MIGRATIONS } from '../src/turso/migrations';
import { TursoProjectPhotoStore } from '../src/turso/project-photo-store';
import type { ListingPhotos } from '../src/types/listing-photos.types';

const SITE = 'projects.example.test';
const SEARCH = `https://${SITE}/valle-inventado`;
const SEEN = new Date('2026-03-10T12:00:00.000Z');
const LATER = new Date('2026-03-11T12:00:00.000Z');
const DAY_MS = 24 * 60 * 60 * 1000;
const day = (offset: number) => new Date(Date.now() + offset * DAY_MS).toISOString().slice(0, 10);
const allowed = () => true;
const urlOf = (name: string) => `https://photos.example.test/${name}.jpg`;
const photosOf = (projectId: string, ...names: string[]): ListingPhotos => ({
  listing: [SITE, projectId, 'sale'],
  photos: names.map((name) => ({ key: name, url: urlOf(name) })),
});

async function setUp(t: TestContext) {
  const client = createTursoClient({ url: ':memory:', authToken: '' });
  t.after(() => client.close());
  await migrate(client, MIGRATIONS);
  const insert = (table: string, row: Record<string, InValue>) =>
    client.execute({
      sql: `INSERT INTO ${table} (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map(() => '?').join(', ')})`,
      args: Object.values(row),
    });
  for (const id of ['a', 'b']) {
    const seen = { first_seen_at: SEEN.toISOString(), last_seen_at: SEEN.toISOString() };
    await insert('projects', { domain: SITE, project_id: id, url: `${SEARCH}/${id}`, district: 'Valle Inventado', ...seen });
  }
  const seenAgain = () => client.execute({ sql: 'UPDATE projects SET last_seen_at = ?', args: [LATER.toISOString()] });
  const rows = async () =>
    (await client.execute('SELECT project_id, position, photo_key FROM project_photos ORDER BY 1, 2')).rows.map(
      (row) => `${row.project_id}${row.position} ${row.photo_key}`,
    );
  return { client, store: new TursoProjectPhotoStore(client), insert, rows, seenAgain };
}

test('the kept photos follow the page, and each keeps the day it was added', async (t) => {
  const { client, store, rows, seenAgain } = await setUp(t);
  await store.save([photosOf('a', 'one', 'two'), photosOf('b', 'four')], SEEN, allowed);
  assert.deepEqual(await rows(), ['a1 one', 'a2 two', 'b1 four']);

  await seenAgain();
  await store.save([photosOf('a', 'two', 'three'), photosOf('b', 'four')], LATER, allowed);

  assert.deepEqual(await rows(), ['a1 two', 'a2 three', 'b1 four']);
  const { rows: added } = await client.execute("SELECT added_at FROM project_photos WHERE project_id = 'a' ORDER BY position");
  assert.deepEqual(added.map((row) => row.added_at), [SEEN.toISOString(), LATER.toISOString()]);
});

test('photos that did not change are not written again', async (t) => {
  const { client, store } = await setUp(t);
  await store.save([photosOf('a', 'one')], SEEN, allowed);
  const batch = t.mock.method(client, 'batch');

  await store.save([photosOf('a', 'one')], SEEN, allowed);

  assert.deepEqual(batch.mock.calls.map(({ arguments: [, mode] }) => mode), ['read']);
});

test('a page without photos, an older page, an unknown project and a refusal change nothing', async (t) => {
  const { store, rows } = await setUp(t);
  await store.save([photosOf('a', 'one')], SEEN, allowed);

  await store.save([photosOf('a'), photosOf('b')], SEEN, allowed);
  await store.save([photosOf('a', 'two')], new Date(SEEN.getTime() - 1), allowed);
  await store.save([photosOf('nowhere', 'two')], SEEN, allowed);
  assert.equal(await store.save([photosOf('a', 'two')], SEEN, () => false), false);

  assert.deepEqual(await rows(), ['a1 one']);
});

test('a purge deletes only the photos no search allows today', async (t) => {
  const { store, insert, rows } = await setUp(t);
  await insert('project_searches', { domain: SITE, project_id: 'a', search: SEARCH });
  await insert('project_searches', { domain: SITE, project_id: 'b', search: `${SEARCH}/otro` });
  await insert('photo_permissions', { search: SEARCH, starts_on: day(-1), ends_on: day(1) });
  await insert('photo_permissions', { search: `${SEARCH}/otro`, starts_on: day(-9), ends_on: day(-1) });
  await store.save([photosOf('a', 'one'), photosOf('b', 'two', 'three')], SEEN, allowed);

  assert.equal(await store.purge(day(0)), 2);

  assert.deepEqual(await rows(), ['a1 one']);
});

test('a photo or a whole project taken down does not come back', async (t) => {
  const { store, rows } = await setUp(t);
  const page = [photosOf('a', 'one', 'two'), photosOf('b', 'one', 'three')];
  await store.save(page, SEEN, allowed);

  assert.equal(await store.takeDownPhoto(`${SITE}:a`, urlOf('one'), SEEN), 1);
  assert.equal(await store.takeDownPhoto(`${SITE}:a`, urlOf('one'), SEEN), 0);
  await store.takeDownProject(`${SITE}:b`, SEEN);
  await store.save(page, SEEN, allowed);

  assert.deepEqual(await rows(), ['a2 two']);
});

test('a takedown that lands while a page is being saved still wins', async (t) => {
  const { client, store, rows, insert } = await setUp(t);
  const batch = client.batch.bind(client);
  t.mock.method(client, 'batch', async (...call: Parameters<typeof client.batch>) => {
    if (call[1] === 'write') {
      const takenDown = { domain: SITE, taken_down_at: SEEN.toISOString() };
      await insert('project_photo_takedowns', { ...takenDown, project_id: 'a', photo_key: 'one' });
      await insert('project_photo_takedowns', { ...takenDown, project_id: 'b', photo_key: '' });
    }
    return batch(...call);
  });

  await store.save([photosOf('a', 'one', 'two'), photosOf('b', 'three')], SEEN, allowed);

  assert.deepEqual(await rows(), ['a2 two']);
});

test('the photos of a project are read by its code, and an unknown code gives none', async (t) => {
  const { client, store, insert } = await setUp(t);
  await insert('project_searches', { domain: SITE, project_id: 'a', search: SEARCH });
  await insert('search_permissions', { search: SEARCH, starts_on: day(-1), ends_on: day(1) });
  await insert('photo_permissions', { search: SEARCH, starts_on: day(-1), ends_on: day(1) });
  await store.save([photosOf('a', 'one'), photosOf('b', 'two')], SEEN, allowed);

  await client.execute({ sql: 'UPDATE projects SET last_seen_at = ?', args: [new Date().toISOString()] });

  const read = await store.photosOfProject(`${SITE}:a`);
  const notShown = await store.photosOfProject(`${SITE}:b`);

  assert.deepEqual(read, {
    stored: [{ source: SITE, url: urlOf('one') }],
    shown: [{ source: SITE, url: urlOf('one'), position: 1 }],
  });
  assert.deepEqual([notShown?.stored.length, notShown?.shown], [1, []]);
  assert.equal(await store.photosOfProject('a'), null);
});
