import assert from 'node:assert/strict';
import { test, TestContext } from 'node:test';
import { createTursoClient } from '../src/turso/client';
import { migrate } from '../src/turso/migrate';
import { MIGRATIONS } from '../src/turso/migrations';
import { TursoProjectStore } from '../src/turso/project-store';
import type { RealEstateProject } from '../src/types/project.types';

const SEARCH = 'https://projects.example.test/valle-inventado';
const FIRST = new Date('2026-01-04T23:00:00.000Z');
const SECOND = new Date('2026-01-11T23:00:00.000Z');
const PROJECT: RealEstateProject = {
  projectId: 'INV-1',
  domain: 'projects.example.test',
  url: 'https://projects.example.test/invented',
  priceFrom: { amount: 345678, currency: 'PEN' },
  areaMinM2: 41.5,
  areaMaxM2: 98,
  bedroomsMin: 1,
  bedroomsMax: 3,
  district: 'Valle Inventado',
  stage: 'construction',
};

async function setUp(t: TestContext) {
  const client = createTursoClient({ url: ':memory:', authToken: '' });
  t.after(() => client.close());
  await migrate(client, MIGRATIONS);
  const rowsOf = async (table: string) => (await client.execute(`SELECT * FROM ${table}`)).rows.map((row) => ({ ...row }));
  return { client, store: new TursoProjectStore(client), rowsOf };
}

test('saves every fact of a project and nothing as a home', async (t) => {
  const { store, rowsOf } = await setUp(t);

  assert.equal(await store.saveProjects([PROJECT], FIRST, SEARCH), 1);

  assert.deepEqual(await rowsOf('projects'), [
    {
      domain: 'projects.example.test',
      project_id: 'INV-1',
      url: 'https://projects.example.test/invented',
      price_from_amount: 345678,
      price_from_currency: 'PEN',
      area_min_m2: 41.5,
      area_max_m2: 98,
      bedrooms_min: 1,
      bedrooms_max: 3,
      district: 'Valle Inventado',
      stage: 'construction',
      first_seen_at: FIRST.toISOString(),
      last_seen_at: FIRST.toISOString(),
    },
  ]);
  assert.deepEqual([await rowsOf('homes'), await rowsOf('home_sources')], [[], []]);
});

test('a later reading replaces the facts, also with unknown ones, and keeps the first date', async (t) => {
  const { store, rowsOf } = await setUp(t);
  await store.saveProjects([PROJECT], FIRST, SEARCH);

  await store.saveProjects([{ ...PROJECT, priceFrom: null, stage: 'ready' }], SECOND, SEARCH);

  const [row] = await rowsOf('projects');
  assert.deepEqual(
    [row.price_from_amount, row.price_from_currency, row.stage, row.first_seen_at, row.last_seen_at],
    [null, null, 'ready', FIRST.toISOString(), SECOND.toISOString()],
  );
});

test('an older page changes nothing', async (t) => {
  const { store, rowsOf } = await setUp(t);
  await store.saveProjects([PROJECT], SECOND, SEARCH);
  const before = await rowsOf('projects');

  assert.equal(await store.saveProjects([{ ...PROJECT, stage: 'planning' }], FIRST, SEARCH), 0);

  assert.deepEqual(await rowsOf('projects'), before);
});

test('links the projects to their search once, also from an older page', async (t) => {
  const { store, rowsOf } = await setUp(t);

  await store.saveProjects([PROJECT], SECOND, null);
  assert.deepEqual(await rowsOf('project_searches'), []);

  await store.saveProjects([PROJECT], FIRST, SEARCH);
  await store.saveProjects([PROJECT], SECOND, SEARCH);

  assert.deepEqual(await rowsOf('project_searches'), [
    { domain: 'projects.example.test', project_id: 'INV-1', search: SEARCH },
  ]);
});
