import assert from 'node:assert/strict';
import { test, TestContext } from 'node:test';
import { createTursoClient } from '../src/turso/client';
import { TursoCollectionStore } from '../src/turso/collection-store';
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

  assert.equal(await store.saveProjects([PROJECT], FIRST), 1);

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
  await store.saveProjects([PROJECT], FIRST);

  await store.saveProjects([{ ...PROJECT, priceFrom: null, stage: 'ready' }], SECOND);

  const [row] = await rowsOf('projects');
  assert.deepEqual(
    [row.price_from_amount, row.price_from_currency, row.stage, row.first_seen_at, row.last_seen_at],
    [null, null, 'ready', FIRST.toISOString(), SECOND.toISOString()],
  );
});

test('an older page changes nothing', async (t) => {
  const { store, rowsOf } = await setUp(t);
  await store.saveProjects([PROJECT], SECOND);
  const before = await rowsOf('projects');

  assert.equal(await store.saveProjects([{ ...PROJECT, stage: 'planning' }], FIRST), 0);

  assert.deepEqual(await rowsOf('projects'), before);
});

test('recording a page links its projects to the search', async (t) => {
  const { client, store, rowsOf } = await setUp(t);
  const collections = new TursoCollectionStore(client, {
    abandonedAfterMs: 1,
    minFailedInARow: 2,
    confirmedNextLinkHosts: [],
  });
  const page = { search: SEARCH, startedAt: FIRST.toISOString(), page: 1, pages: 1, pageParam: 'page' };
  const reading = {
    problem: null,
    listings: [[PROJECT.domain, PROJECT.projectId, 'sale'] as [string, string, 'sale'], [PROJECT.domain, 'unsaved', 'sale'] as [string, string, 'sale']],
    unread: [],
    hasNextPage: false,
  };
  await store.saveProjects([PROJECT, { ...PROJECT, projectId: 'INV-2' }], FIRST);

  await collections.recordPage(page, reading, FIRST, { hasNextPages: false, isRefused: false });

  assert.deepEqual(await rowsOf('project_searches'), [
    { domain: 'projects.example.test', project_id: 'INV-1', search: SEARCH },
  ]);
});
