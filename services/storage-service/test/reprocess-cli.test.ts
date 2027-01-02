import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { CONFIG } from '../src/config';
import type { MongoConfig } from '../src/raw-pages/client';
import { RawPageStore, type ReprocessCount } from '../src/raw-pages/raw-page-store';
import { knownSiteVersions, runReprocessCli, type ReprocessStore } from '../src/reprocess-cli';
import { JobOutcomeService } from '../src/services/job-outcome.service';
import { ListingPhotosService } from '../src/services/listing-photos.service';
import { PageProcessor } from '../src/services/page-processor';
import { createTursoClient } from '../src/turso/client';
import { TursoCollectionStore } from '../src/turso/collection-store';
import { TursoHomeStore } from '../src/turso/home-store';
import { migrate } from '../src/turso/migrate';
import { MIGRATIONS } from '../src/turso/migrations';
import { TursoProductStore } from '../src/turso/product-store';
import { TursoProjectPhotoStore } from '../src/turso/project-photo-store';
import { TursoProjectStore } from '../src/turso/project-store';
import { fakeCollection, LIMITS } from './fake-raw-pages';

const MONGO: MongoConfig = {
  ...LIMITS,
  url: 'mongodb://invented-host:27017',
  user: 'invented-user',
  password: 'invented-password',
  database: 'extracto',
  collection: 'raw_pages',
  connectTimeoutMs: 5_000,
  socketTimeoutMs: 9_000,
};

function makeFakeStore() {
  const raw = fakeCollection();
  const store = new RawPageStore(raw.pages, raw.database, LIMITS);
  let closed = false;
  let updateManyCalls = 0;
  const wrapped: ReprocessStore = {
    previewReprocess: (site, version, all) => store.previewReprocess(site, version, all),
    markForReprocess: (site, version, all) => {
      updateManyCalls++;
      return store.markForReprocess(site, version, all);
    },
    close: async () => {
      closed = true;
    },
  };
  return {
    raw,
    store,
    wrapped,
    isClosed: () => closed,
    updateManyCalls: () => updateManyCalls,
  };
}

async function seed(
  raw: ReturnType<typeof fakeCollection>,
  store: RawPageStore,
  id: string,
  url: string,
  state: 'waiting' | 'reprocess' | 'completed' | 'needs_review' | 'failed',
  parserVersion: number | null,
) {
  await store.save({
    jobId: id,
    url,
    html: '<div />',
    statusCode: 200,
    fetchedAt: new Date(Date.UTC(2026, 0, 1)),
  });
  await raw.pages.updateOne({ _id: id }, { $set: { state, parserVersion } });
}

test('knownSiteVersions includes every scheduled real-estate and product site', () => {
  const sites = knownSiteVersions();
  assert.deepEqual([...sites.keys()].sort(), [
    'adondevivir.com',
    'falabella.com.pe',
    'nexoinmobiliario.pe',
    'properati.com.pe',
    'roommatesperu.com',
    'roomver.com',
    'urbania.pe',
  ]);
  assert.equal(sites.get('properati.com.pe'), 9);
});

test('unknown site or bad arguments fail before touching MongoDB', async () => {
  let opened = false;
  const openStore = () => {
    opened = true;
    throw new Error('should not open');
  };

  await assert.rejects(runReprocessCli([], MONGO, openStore), /Usage:/);
  await assert.rejects(runReprocessCli(['--unknown'], MONGO, openStore), /Unknown option: --unknown/);
  await assert.rejects(runReprocessCli(['urbania.pe', 'roomver.com'], MONGO, openStore), /one site at a time/);
  await assert.rejects(runReprocessCli(['no-such-site.example'], MONGO, openStore), /Unknown site: no-such-site\.example/);
  assert.equal(opened, false);
});

test('--dry-run prints counts by state and parser version and changes nothing', async () => {
  const fake = makeFakeStore();
  await seed(fake.raw, fake.store, 'a', 'https://www.properati.com.pe/a', 'completed', 1);
  await seed(fake.raw, fake.store, 'b', 'https://www.properati.com.pe/b', 'completed', 1);
  await seed(fake.raw, fake.store, 'c', 'https://www.properati.com.pe/c', 'needs_review', 1);
  await seed(fake.raw, fake.store, 'd', 'https://www.properati.com.pe/d', 'completed', 9);
  await seed(fake.raw, fake.store, 'e', 'https://www.properati.com.pe/e', 'failed', null);
  await seed(fake.raw, fake.store, 'f', 'https://www.properati.com.pe/f', 'waiting', 1);
  await seed(fake.raw, fake.store, 'g', 'https://urbania.pe/g', 'completed', 1);

  const lines: string[] = [];
  await runReprocessCli(['properati.com.pe', '--dry-run'], MONGO, () => fake.wrapped, (line) => lines.push(line));

  assert.equal(fake.updateManyCalls(), 0);
  assert.equal(fake.isClosed(), true);
  assert.deepEqual(lines, [
    'properati.com.pe (current parser version: 9, dry run)',
    'completed, parser version 1: 2',
    'needs_review, parser version 1: 1',
    'Total: 3 pages would be marked for reprocessing (nothing changed).',
  ]);
  assert.deepEqual(
    fake.raw.records().map(({ _id, state }) => [_id, state]).sort(),
    [
      ['a', 'completed'],
      ['b', 'completed'],
      ['c', 'needs_review'],
      ['d', 'completed'],
      ['e', 'failed'],
      ['f', 'waiting'],
      ['g', 'completed'],
    ],
  );
});

test('without --all, marks only older parser versions of the named site', async () => {
  const fake = makeFakeStore();
  await seed(fake.raw, fake.store, 'old-ok', 'https://www.properati.com.pe/1', 'completed', 1);
  await seed(fake.raw, fake.store, 'old-review', 'https://properati.com.pe/2', 'needs_review', 1);
  await seed(fake.raw, fake.store, 'old-fail', 'https://www.properati.com.pe/3', 'failed', 1);
  await seed(fake.raw, fake.store, 'current', 'https://www.properati.com.pe/4', 'completed', 9);
  await seed(fake.raw, fake.store, 'null-ver', 'https://www.properati.com.pe/5', 'failed', null);
  await seed(fake.raw, fake.store, 'waiting', 'https://www.properati.com.pe/6', 'waiting', 1);
  await seed(fake.raw, fake.store, 'other-site', 'https://urbania.pe/1', 'completed', 1);

  const lines: string[] = [];
  await runReprocessCli(['Properati.com.pe'], MONGO, () => fake.wrapped, (line) => lines.push(line));

  assert.equal(fake.isClosed(), true);
  assert.deepEqual(lines, [
    'properati.com.pe (current parser version: 9)',
    'completed, parser version 1: 1',
    'needs_review, parser version 1: 1',
    'failed, parser version 1: 1',
    'Total: 3 pages marked for reprocessing.',
  ]);
  assert.deepEqual(
    fake.raw.records().map(({ _id, state }) => [_id, state]).sort(),
    [
      ['current', 'completed'],
      ['null-ver', 'failed'],
      ['old-fail', 'reprocess'],
      ['old-ok', 'reprocess'],
      ['old-review', 'reprocess'],
      ['other-site', 'completed'],
      ['waiting', 'waiting'],
    ],
  );
});

test('with --all, marks current version and unversioned processed pages too', async () => {
  const fake = makeFakeStore();
  await seed(fake.raw, fake.store, 'old-ok', 'https://www.properati.com.pe/1', 'completed', 1);
  await seed(fake.raw, fake.store, 'current', 'https://www.properati.com.pe/2', 'completed', 9);
  await seed(fake.raw, fake.store, 'null-ver', 'https://www.properati.com.pe/3', 'failed', null);
  await seed(fake.raw, fake.store, 'waiting', 'https://www.properati.com.pe/4', 'waiting', 1);
  await seed(fake.raw, fake.store, 'other-site', 'https://urbania.pe/1', 'completed', 1);

  const lines: string[] = [];
  await runReprocessCli(['properati.com.pe', '--all', '--dry-run'], MONGO, () => fake.wrapped, (line) => lines.push(line));
  assert.deepEqual(lines, [
    'properati.com.pe (current parser version: 9, dry run)',
    'completed, parser version 1: 1',
    'completed, parser version 9: 1',
    'failed, parser version none: 1',
    'Total: 3 pages would be marked for reprocessing (nothing changed).',
  ]);

  lines.length = 0;
  await runReprocessCli(['properati.com.pe', '--all'], MONGO, () => fake.wrapped, (line) => lines.push(line));
  assert.equal(lines.at(-1), 'Total: 3 pages marked for reprocessing.');
  assert.deepEqual(
    fake.raw.records().map(({ _id, state }) => [_id, state]).sort(),
    [
      ['current', 'reprocess'],
      ['null-ver', 'reprocess'],
      ['old-ok', 'reprocess'],
      ['other-site', 'completed'],
      ['waiting', 'waiting'],
    ],
  );
});

test('MongoDB failure exits with error, marks nothing, and closes the store', async () => {
  let closed = false;
  const failing: ReprocessStore = {
    previewReprocess: async (): Promise<ReprocessCount[]> => {
      throw new Error('Raw page reprocess count failed: MongoServerError NetworkTimeout');
    },
    markForReprocess: async () => {
      throw new Error('Raw page reprocess mark failed: MongoServerError NetworkTimeout');
    },
    close: async () => {
      closed = true;
    },
  };

  await assert.rejects(
    runReprocessCli(['urbania.pe'], MONGO, () => failing, () => {}),
    /Raw page reprocess mark failed/,
  );
  assert.equal(closed, true);
});

test('reprocessing a saved Nexo page puts its projects and their photos in the tables and the views', async (t) => {
  t.mock.method(console, 'log', () => {});
  const client = createTursoClient({ url: ':memory:', authToken: '' });
  t.after(() => client.close());
  await migrate(client, MIGRATIONS);
  const search = 'https://nexoinmobiliario.pe/departamentos/valle-inventado';
  await client.execute({
    sql: `INSERT INTO search_permissions (search, starts_on, ends_on) VALUES (?, date('now', '-1 day'), date('now', '+1 day'))`,
    args: [search],
  });
  await client.execute('INSERT INTO photo_permissions SELECT * FROM search_permissions');
  const folder = mkdtempSync(join(tmpdir(), 'reprocess-'));
  t.after(() => rmSync(folder, { recursive: true }));
  const recordsPath = join(folder, 'permissions.json');
  const record = { source: 'nexoinmobiliario.pe', collect: ['/departamentos'], startDate: '2020-01-01', endDate: '2099-12-31', photos: true };
  writeFileSync(recordsPath, JSON.stringify([record]));
  const collections = new TursoCollectionStore(client, { abandonedAfterMs: 1, minFailedInARow: 2, confirmedNextLinkHosts: [] });
  const fake = makeFakeStore();
  const fetchedAt = new Date();
  await fake.store.save(
    {
      jobId: 'nexo',
      url: search,
      html: readFileSync(join(__dirname, 'fixtures', 'nexoinmobiliario-search-data.html'), 'utf-8'),
      statusCode: 200,
      fetchedAt,
    },
    { search, startedAt: fetchedAt.toISOString(), page: 1, pages: 1, pageParam: 'page' },
  );
  await fake.raw.pages.updateOne({ _id: 'nexo' }, { $set: { state: 'completed', parserVersion: 7 } });
  const processor = new PageProcessor(
    fake.store,
    new JobOutcomeService(
      new TursoProductStore(client),
      new TursoHomeStore(client),
      collections,
      { request: async () => null },
      { saveFetched: async () => assert.fail('not homes'), saveReprocessed: async () => assert.fail('not homes') },
      new TursoProjectStore(client),
      new ListingPhotosService(new TursoProjectPhotoStore(client), collections, CONFIG.photos, recordsPath),
    ),
    () => client.execute('SELECT 1'),
  );
  t.after(() => processor.stop());

  await runReprocessCli(['nexoinmobiliario.pe'], MONGO, () => fake.wrapped, () => {});
  await processor.run();

  for (const [table, column] of [['projects', 'project_id'], ['encaja_projects_v1', 'code']]) {
    const { rows } = await client.execute(`SELECT ${column} AS id FROM ${table} ORDER BY id`);
    assert.deepEqual(rows.map(({ id }) => String(id).replace('nexoinmobiliario.pe:', '')), ['9001', '9002'], table);
  }
  const { rows } = await client.execute('SELECT code, count(*) AS photos FROM encaja_project_photos_v1 GROUP BY code ORDER BY code');
  assert.deepEqual(rows.map(({ code, photos }) => [code, photos]), [['nexoinmobiliario.pe:9001', 3], ['nexoinmobiliario.pe:9002', 1]]);
});
