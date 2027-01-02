import assert from 'node:assert/strict';
import { test, TestContext } from 'node:test';
import type { Client, InValue } from '@libsql/client';
import { createTursoClient } from '../src/turso/client';
import { migrate } from '../src/turso/migrate';
import { MIGRATIONS } from '../src/turso/migrations';

const DOMAIN = 'projects.example.test';
const SEARCH = `https://${DOMAIN}/valle-inventado`;
const COPY_ID = '0123456789abcdef0123456789abcdef';
const DAY_MS = 24 * 60 * 60 * 1000;
const day = (offset: number) => new Date(Date.now() + offset * DAY_MS).toISOString().slice(0, 10);
const urlOf = (key: string) => `https://photos.example.test/${key}.jpg`;

function insert(client: Client, table: string, row: Record<string, InValue>) {
  const columns = Object.keys(row);
  return client.execute({
    sql: `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
    args: Object.values(row),
  });
}

function permit(client: Client, table: string, startsOn = day(-30), endsOn = day(30)) {
  return insert(client, table, { search: SEARCH, starts_on: startsOn, ends_on: endsOn });
}

async function setUp(t: TestContext, permissions = ['search_permissions', 'photo_permissions', 'photo_copy_permissions']) {
  const client = createTursoClient({ url: ':memory:', authToken: '' });
  t.after(() => client.close());
  await migrate(client, MIGRATIONS);
  for (const table of permissions) await permit(client, table);
  return client;
}

async function addProject(client: Client, projectId: string, keys: string[], facts: Record<string, InValue> = {}) {
  const now = new Date().toISOString();
  const project = { domain: DOMAIN, project_id: projectId };
  const seen = { first_seen_at: now, last_seen_at: now };
  await insert(client, 'projects', { ...project, url: `https://${DOMAIN}/${projectId}`, district: 'Valle Inventado', ...seen, ...facts });
  await insert(client, 'project_searches', { ...project, search: SEARCH });
  for (const [index, key] of keys.entries()) {
    await insert(client, 'project_photos', { ...project, position: index + 1, photo_key: key, url: urlOf(key), added_at: now });
  }
}

const addCopy = (client: Client, key: string, state = 'copied') =>
  insert(client, 'photo_copies', { copy_id: COPY_ID, domain: DOMAIN, photo_key: key, state, changed_at: new Date().toISOString() });

async function read(client: Client) {
  const { rows } = await client.execute('SELECT * FROM encaja_project_photos_v1 ORDER BY code, position');
  return rows.map((row) => ({ ...row }));
}

test('each photo of a shown project has its code, position, address, source and copy', async (t) => {
  const client = await setUp(t);
  await addProject(client, 'one', ['front', 'patio']);
  await addProject(client, 'two', ['pool']);
  await addCopy(client, 'patio');

  const shared = { source: DOMAIN, copy_id: null };
  assert.deepEqual(await read(client), [
    { ...shared, code: `${DOMAIN}:one`, position: 1, url: urlOf('front') },
    { ...shared, code: `${DOMAIN}:one`, position: 2, url: urlOf('patio'), copy_id: COPY_ID },
    { ...shared, code: `${DOMAIN}:two`, position: 1, url: urlOf('pool') },
  ]);
});

test('a project that the projects view does not show has no photos', async (t) => {
  const client = await setUp(t);
  await addProject(client, 'old', ['front'], { last_seen_at: new Date(Date.now() - 60 * DAY_MS).toISOString() });
  await addProject(client, 'empty', ['front'], { district: null });

  assert.deepEqual((await client.execute('SELECT * FROM encaja_projects_v1')).rows, []);
  assert.deepEqual(await read(client), []);
});

test('photos are shown only while a search of the project permits them', async (t) => {
  const client = await setUp(t, ['search_permissions', 'photo_copy_permissions']);
  await addProject(client, 'one', ['front']);
  await permit(client, 'photo_permissions', day(-30), day(-1));
  await permit(client, 'photo_permissions', day(1), day(30));
  assert.deepEqual(await read(client), []);

  await permit(client, 'photo_permissions', day(0), day(0));

  assert.equal((await read(client)).length, 1);
});

test('a copy is shown only when it is complete and copies are permitted today', async (t) => {
  const client = await setUp(t, ['search_permissions', 'photo_permissions']);
  await addProject(client, 'one', ['front']);
  await addCopy(client, 'front');
  assert.deepEqual((await read(client)).map(({ copy_id }) => copy_id), [null]);

  await permit(client, 'photo_copy_permissions');
  assert.deepEqual((await read(client)).map(({ copy_id }) => copy_id), [COPY_ID]);

  await client.execute("UPDATE photo_copies SET state = 'deleting'");
  assert.deepEqual((await read(client)).map(({ copy_id }) => copy_id), [null]);
});

test('a photo taken down leaves no gap, and a project taken down has none', async (t) => {
  const client = await setUp(t);
  await addProject(client, 'one', ['front', 'patio']);
  await addProject(client, 'two', ['front']);
  const takeDown = (projectId: string, key: string) =>
    insert(client, 'project_photo_takedowns', { domain: DOMAIN, project_id: projectId, photo_key: key, taken_down_at: day(0) });

  await takeDown('one', 'front');
  await takeDown('two', '');

  assert.deepEqual((await read(client)).map(({ code, position, url }) => [code, position, url]), [[`${DOMAIN}:one`, 1, urlOf('patio')]]);
});

test('reading the photos of one project scans no table', async (t) => {
  const client = await setUp(t);

  const { rows } = await client.execute({
    sql: 'EXPLAIN QUERY PLAN SELECT * FROM encaja_project_photos_v1 WHERE code = ?',
    args: [`${DOMAIN}:one`],
  });

  const scans = rows.map(({ detail }) => String(detail)).filter((detail) => detail.startsWith('SCAN'));
  assert.deepEqual(scans.filter((detail) => !/subquery|encaja_project_photos_v1/.test(detail)), []);
});
