import assert from 'node:assert/strict';
import { test, TestContext } from 'node:test';
import type { Client, InValue } from '@libsql/client';
import { createTursoClient } from '../src/turso/client';
import { migrate } from '../src/turso/migrate';
import { MIGRATIONS } from '../src/turso/migrations';

type Facts = Record<string, InValue>;

const DOMAIN = 'projects.example.test';
const SEARCH = `https://${DOMAIN}/valle-inventado`;
const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const day = (offset: number) => ago(-offset * DAY_MS).slice(0, 10);

async function emptyDatabase(t: TestContext): Promise<Client> {
  const client = createTursoClient({ url: ':memory:', authToken: '' });
  t.after(() => client.close());
  await migrate(client, MIGRATIONS);
  return client;
}

async function permittedDatabase(t: TestContext): Promise<Client> {
  const client = await emptyDatabase(t);
  await permit(client, SEARCH);
  return client;
}

function insert(client: Client, table: string, row: Facts) {
  const columns = Object.keys(row);
  return client.execute({
    sql: `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
    args: Object.values(row),
  });
}

function permit(client: Client, search: string, startsOn = day(-30), endsOn = day(30)) {
  return insert(client, 'search_permissions', { search, starts_on: startsOn, ends_on: endsOn });
}

async function addProject(client: Client, projectId: string, facts: Facts = {}, search: string | null = SEARCH) {
  const seen = ago(MINUTE_MS);
  await insert(client, 'projects', {
    domain: DOMAIN,
    project_id: projectId,
    url: `https://${DOMAIN}/${projectId}`,
    price_from_amount: 345678,
    price_from_currency: 'PEN',
    first_seen_at: seen,
    last_seen_at: seen,
    ...facts,
  });
  if (search) await insert(client, 'project_searches', { domain: DOMAIN, project_id: projectId, search });
}

async function readView(client: Client, view = 'encaja_projects_v1') {
  const { rows } = await client.execute(`SELECT * FROM ${view} ORDER BY code`);
  return rows.map((row) => ({ ...row }));
}

async function ids(client: Client) {
  return (await readView(client)).map(({ code }) => String(code).replace(`${DOMAIN}:`, ''));
}

test('a permitted project has one row with its "from" price and ranges, and is in no home view', async (t) => {
  const client = await permittedDatabase(t);
  await permit(client, 'https://projects.example.test/otro-valle');
  const lastSeenAt = ago(MINUTE_MS);
  await addProject(client, 'full', {
    price_from_amount: 345678.456,
    area_min_m2: 41.456,
    area_max_m2: 98,
    bedrooms_min: 1,
    bedrooms_max: 3,
    district: 'Valle Inventado',
    stage: 'construction',
    last_seen_at: lastSeenAt,
  });
  await insert(client, 'project_searches', {
    domain: DOMAIN,
    project_id: 'full',
    search: 'https://projects.example.test/otro-valle',
  });

  assert.deepEqual(await readView(client), [
    {
      code: 'projects.example.test:full',
      url: 'https://projects.example.test/full',
      price_from_amount: 345678.46,
      price_from_currency: 'PEN',
      area_min_m2: 41.46,
      area_max_m2: 98,
      bedrooms_min: 1,
      bedrooms_max: 3,
      district: 'Valle Inventado',
      stage: 'construction',
      last_seen_at: lastSeenAt,
    },
  ]);
  for (const view of ['encaja_homes_v1', 'encaja_rooms_v1', 'encaja_sales_v1']) {
    assert.deepEqual(await readView(client, view), [], view);
  }
});

test('a missing price stays null and each other fact is enough for a row', async (t) => {
  const client = await permittedDatabase(t);
  const noPrice = { price_from_amount: null, price_from_currency: null };
  await addProject(client, 'area', { ...noPrice, area_max_m2: 98 });
  await addProject(client, 'district', { ...noPrice, district: 'Valle Inventado' });
  await addProject(client, 'nothing', noPrice);
  await addProject(client, 'stage', { ...noPrice, stage: 'planning' });
  await addProject(client, 'studio', { ...noPrice, bedrooms_min: 0 });
  await addProject(client, 'unreadable', { ...noPrice, price_from_amount: 0.001, district: 'Lima 999' });

  const rows = await readView(client);

  assert.deepEqual(await ids(client), ['area', 'district', 'stage', 'studio']);
  assert.ok(rows.every((row) => row.price_from_amount === null && row.price_from_currency === null));
});

test('the table refuses values that cannot be true', async (t) => {
  const client = await emptyDatabase(t);
  const refused: Facts[] = [
    { price_from_amount: 0 },
    { price_from_currency: 'EUR' },
    { area_min_m2: 0 },
    { area_min_m2: 90, area_max_m2: 40 },
    { bedrooms_min: -1 },
    { bedrooms_min: 3, bedrooms_max: 1 },
    { stage: 'sold' },
  ];

  for (const facts of refused) {
    await assert.rejects(addProject(client, 'refused', facts), /CHECK constraint failed/, JSON.stringify(facts));
  }
});

test('a project needs a search with a permission that covers today', async (t) => {
  const client = await permittedDatabase(t);
  const search = (name: string) => `https://${DOMAIN}/${name}`;
  await permit(client, search('not-started'), day(1), day(30));
  await permit(client, search('ended'), day(-30), day(-1));
  await addProject(client, 'permitted');
  await addProject(client, 'not-started', {}, search('not-started'));
  await addProject(client, 'ended', {}, search('ended'));
  await addProject(client, 'missing', {}, search('missing'));
  await addProject(client, 'no-search', {}, null);

  assert.deepEqual(await ids(client), ['permitted']);
});

test('a withdrawn permission hides its projects at once', async (t) => {
  const client = await emptyDatabase(t);
  await addProject(client, 'project');
  await permit(client, SEARCH, day(0), day(0));
  assert.deepEqual(await ids(client), ['project']);

  await client.execute('DELETE FROM search_permissions');

  assert.deepEqual(await ids(client), []);
});

test('a project outlives one missed weekly run and leaves after 15 days', async (t) => {
  const client = await permittedDatabase(t);
  await addProject(client, 'one-run-missed', { last_seen_at: ago(14 * DAY_MS) });
  await addProject(client, 'past-fifteen', { last_seen_at: ago(15 * DAY_MS + MINUTE_MS) });

  assert.deepEqual(await ids(client), ['one-run-missed']);
});

test('contact details in the link or the district are nulled while the project stays', async (t) => {
  const client = await permittedDatabase(t);
  await addProject(client, 'a', { url: `https://${DOMAIN}/a?whatsapp=1` });
  await addProject(client, 'b', { district: 'Lima 999' });

  assert.deepEqual(
    (await readView(client)).map(({ url, district }) => [url, district]),
    [
      [null, null],
      [`https://${DOMAIN}/b`, null],
    ],
  );
});

test('reading encaja_projects_v1 looks up the searches of a project by index', async (t) => {
  const client = await emptyDatabase(t);

  const { rows } = await client.execute('EXPLAIN QUERY PLAN SELECT * FROM encaja_projects_v1');

  const plan = rows.map(({ detail }) => String(detail));
  assert.ok(plan.some((step) => /SEARCH f USING .*INDEX/.test(step)), plan.join('\n'));
});
