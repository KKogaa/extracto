import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test, type TestContext } from 'node:test';
import sharp from 'sharp';
import { CONFIG } from '../src/config';
import { CopyPass, type CopyPassSettings } from '../src/copies/copy-pass';
import { downloadPhoto } from '../src/copies/download-photo';
import { R2Bucket } from '../src/copies/r2-bucket';
import { photoCopyDates, photoDates, permittedDates } from '../src/permissions/permitted-dates';
import { normalizeListings } from '../src/services/listing-normalizer';
import { createTursoClient } from '../src/turso/client';
import { TursoCollectionStore } from '../src/turso/collection-store';
import { TursoCopyStore } from '../src/turso/copy-store';
import { TursoHomeStore } from '../src/turso/home-store';
import { migrate } from '../src/turso/migrate';
import { MIGRATIONS } from '../src/turso/migrations';
import { TursoPermissionStore } from '../src/turso/permission-store';
import { TursoPhotoStore } from '../src/turso/photo-store';
import { TursoProjectPhotoStore } from '../src/turso/project-photo-store';
import { TursoProjectStore } from '../src/turso/project-store';
import type { ListingKey } from '../src/types/real-estate.types';
import { startFakeR2 } from './fake-r2';
import { inventedPicture } from './invented-picture';

const ONE = 'one.example.test';
const TWO = 'two.example.test';
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const FILES = ['320.webp', '640.webp', '960.webp', 'full'];
const HOSTS: Record<string, string[]> = { [ONE]: ['photos-one.example.test'], [TWO]: ['photos-two.example.test'] };

const day = (offset: number) => new Date(Date.now() + offset * DAY_MS).toISOString().slice(0, 10);
const recordOf = (source: string) => ({
  source,
  collect: ['/rentals'],
  startDate: day(-30),
  endDate: day(30),
  photos: true,
  photoCopies: true,
});
const searchOf = (site: string) => `https://${site}/rentals`;
const urlOf = (site: string, key: string) => `https://${HOSTS[site][0]}/${key}.jpg`;

async function setUp(t: TestContext, databaseFile?: string, migrations = MIGRATIONS) {
  const lines: string[] = [];
  const keep = (...parts: unknown[]) => void lines.push(parts.map(String).join(' '));
  t.mock.method(console, 'log', keep);
  t.mock.method(console, 'error', keep);

  const folder = mkdtempSync(join(tmpdir(), 'copy-pass-'));
  const recordsPath = join(folder, 'permissions.json');
  const url = databaseFile ? `file:${join(folder, databaseFile)}` : ':memory:';
  const connect = () => {
    const connection = createTursoClient({ url, authToken: '' });
    t.after(() => connection.close());
    return connection;
  };
  const client = connect();
  t.after(() => rmSync(folder, { recursive: true }));
  await migrate(client, migrations);

  const permit = async (...sites: string[]) => {
    const records = sites.map(recordOf);
    const searches = [ONE, TWO].map(searchOf);
    writeFileSync(recordsPath, JSON.stringify(records));
    await new TursoPermissionStore(client).replace(
      permittedDates(records, searches),
      photoDates(records, searches),
      photoCopyDates(records, searches),
    );
    for (const name of sites) {
      await client.execute({
        sql: `INSERT INTO photo_copy_sites (domain, day, downloads, state, batch_done_at, batch_result)
          VALUES (?, '2020-01-01', 0, 'running', '2020-01-01T00:00:00.000Z', 'passed')
          ON CONFLICT (domain) DO NOTHING`,
        args: [name],
      });
    }
  };

  const clock = { now: Date.now() };
  const r2 = await startFakeR2(t);
  const picture = await sharp({ create: { width: 50, height: 40, channels: 3, background: 'teal' } }).jpeg().toBuffer();
  const site = { statusOf: (_url: string) => 200, picture };
  const downloads: { url: string; at: number }[] = [];
  const request: typeof fetch = async (address) => {
    downloads.push({ url: String(address), at: clock.now });
    return new Response(new Uint8Array(site.picture), { status: site.statusOf(String(address)) });
  };
  const notices: string[] = [];

  const newProcess = (settings: Partial<CopyPassSettings> = {}) => {
    return new CopyPass(
      {
        store: new TursoCopyStore(databaseFile ? connect() : client),
        bucket: new R2Bucket(r2.settings),
        download: (address, name) => downloadPhoto(address, HOSTS[name], CONFIG.photoCopies.download, request),
        notice: { send: async (text) => void notices.push(text) },
        recordsPath,
        now: () => new Date(clock.now),
        wait: async (ms) => void (clock.now += ms),
      },
      { ...CONFIG.photoCopies, checkedUntil: '2021-01-01T00:00:00.000Z', ...settings },
    );
  };

  const homes = new TursoHomeStore(client);
  const collections = new TursoCollectionStore(client, CONFIG.collections);
  const photos = new TursoPhotoStore(client);
  const collectPage = async (name: string, keys: string[], minutesLater = 0, problem: string | null = null, id = 'home') => {
    const observedAt = new Date(clock.now + minutesLater * 60_000);
    const startedAt = observedAt.toISOString();
    const listing: ListingKey = [name, id, 'rent'];
    const price = { amount: 1500, currency: 'PEN' };
    const advert = { listingId: id, operation: 'rent', domain: name, url: `https://${name}/${id}`, propertyType: 'apartment', rentalUnit: 'whole_home', price };
    const listings = problem === null ? [listing] : [];
    if (problem === null) await homes.saveListings(normalizeListings([advert]).listings, observedAt);
    await collections.recordPage(
      { search: searchOf(name), startedAt, page: 1, pages: 1 },
      { problem, listings, unread: [], hasNextPage: false },
      observedAt,
      { hasNextPages: false, isRefused: false },
    );
    const found = keys.map((key) => ({ key, url: urlOf(name, key) }));
    if (problem === null) await photos.save([{ listing, photos: found }], observedAt, () => true);
  };

  const projects = new TursoProjectStore(client);
  const projectPhotos = new TursoProjectPhotoStore(client);
  const collectProject = async (name: string, keys: string[], minutesLater = 0, id = 'tower') => {
    const observedAt = new Date(clock.now + minutesLater * 60_000);
    const unknown = { areaMinM2: null, areaMaxM2: null, bedroomsMin: null, bedroomsMax: null, stage: null };
    const priceFrom = { amount: 345678, currency: 'PEN' as const };
    const project = { projectId: id, domain: name, url: `https://${name}/${id}`, district: 'Valle Inventado', priceFrom, ...unknown };
    await projects.saveProjects([project], observedAt, searchOf(name));
    const found = keys.map((key) => ({ key, url: urlOf(name, key) }));
    await projectPhotos.save([{ listing: [name, id, 'sale'], photos: found }], observedAt, () => true);
  };

  const collectWithoutHome = async (secondPageProblem: string | null) => {
    const reading = (id: string, hasNextPage: boolean, problem: string | null = null) => {
      const listings: ListingKey[] = [[ONE, id, 'rent']];
      return { listings, problem, unread: [], hasNextPage };
    };
    const pages = [reading('another', true), reading('third', false, secondPageProblem), reading('third', false)];
    const writes = [10, 20, 30].flatMap((minutesLater) =>
      pages.map((page, index) => ({ page, number: index + 1, observedAt: new Date(clock.now + minutesLater * 60_000) })),
    );
    for (const { page, number, observedAt } of writes) {
      const key = { search: searchOf(ONE), startedAt: observedAt.toISOString(), page: number, pages: pages.length };
      await collections.recordPage(key, page, observedAt, { hasNextPages: false, isRefused: false });
    }
  };

  const rows = async (sql: string) => (await client.execute(sql)).rows.map((row) => Object.values({ ...row }));
  const shown = async () => Object.fromEntries(await rows('SELECT url, copy_id FROM encaja_home_photos_v1 ORDER BY url'));
  const shownOfProjects = async () =>
    Object.fromEntries(await rows('SELECT url, copy_id FROM encaja_project_photos_v1 ORDER BY url'));
  const states = async () => (await rows('SELECT state FROM photo_copies ORDER BY changed_at, state')).flat();
  const roundOf = (name: string) =>
    lines.filter((line) => line.includes('"photo_copies"') && line.includes(name)).map((line) => JSON.parse(line)).at(-1);
  const deletedFiles = () => r2.requests.filter(({ method }) => method === 'DELETE').map(({ path }) => path);
  return {
    permit, clock, r2, site, downloads, notices, newProcess, collectPage, collectWithoutHome, client, photos,
    rows, shown, states, lines, roundOf, recordsPath, deletedFiles, collectProject, projectPhotos, shownOfProjects,
  };
}

test('each permitted photo is downloaded once, stored as four files, and shown to encaja by its copy', async (t) => {
  const { permit, collectPage, newProcess, r2, downloads, shown, rows, roundOf } = await setUp(t);
  await permit(ONE);
  await collectPage(ONE, ['front', 'kitchen']);
  assert.deepEqual(await shown(), { [urlOf(ONE, 'front')]: null, [urlOf(ONE, 'kitchen')]: null });

  await newProcess().run();

  const ids = Object.values(await shown()).map(String);
  assert.equal(new Set(ids).size, 2);
  assert.deepEqual(ids.filter((id) => !/^[0-9a-f]{32}$/.test(id)), []);
  assert.deepEqual(downloads.map(({ url }) => url), [urlOf(ONE, 'front'), urlOf(ONE, 'kitchen')]);
  assert.deepEqual(
    [...r2.objects.keys()].sort(),
    ids.flatMap((id) => FILES.map((file) => `/invented-bucket/${id}/${file}`)).sort(),
  );
  const stored = [...r2.objects.values()].reduce((total, { bytes }) => total + bytes.length, 0);
  assert.deepEqual(await rows('SELECT sum(bytes) FROM photo_copies'), [[stored]]);
  assert.deepEqual(roundOf(ONE), { event: 'photo_copies', site: ONE, copied: 2, waiting: 0, refused: {} });
});

test('a later run, a restart or a new deploy never downloads or uploads a copied photo again', async (t) => {
  const { permit, collectPage, newProcess, r2, downloads, shown, clock } = await setUp(t, 'turso.db');
  await permit(ONE);
  await collectPage(ONE, ['front', 'kitchen']);
  const firstProcess = newProcess();
  await firstProcess.run();
  const copies = await shown();
  const uploads = r2.requests.length;

  await firstProcess.run();
  await firstProcess.stop();
  clock.now += 2 * DAY_MS;
  await newProcess().run();

  assert.equal(downloads.length, 2);
  assert.equal(r2.requests.length, uploads);
  assert.deepEqual(await shown(), copies);
});

test('a new collection that rewrites the photos of a listing keeps the same copy_id', async (t) => {
  const { permit, collectPage, newProcess, downloads, shown } = await setUp(t);
  await permit(ONE);
  await collectPage(ONE, ['front', 'kitchen']);
  await newProcess().run();
  const before = await shown();

  await collectPage(ONE, ['kitchen', 'patio', 'front'], 10);
  await newProcess().run();

  const { [urlOf(ONE, 'patio')]: added, ...kept } = await shown();
  assert.deepEqual(kept, before);
  assert.match(String(added), /^[0-9a-f]{32}$/);
  assert.deepEqual(downloads.map(({ url }) => url).slice(2), [urlOf(ONE, 'patio')]);
});

test('a failed collection leaves every copy and reference as it was, and deletes nothing', async (t) => {
  const { permit, collectPage, newProcess, r2, rows, shown } = await setUp(t);
  await permit(ONE);
  await collectPage(ONE, ['front', 'kitchen']);
  await newProcess().run();
  const everything = async () => ({
    shown: await shown(),
    copies: await rows('SELECT * FROM photo_copies ORDER BY copy_id'),
    photos: await rows('SELECT * FROM listing_photos ORDER BY position'),
    files: [...r2.objects.keys()],
  });
  const before = await everything();

  for (const minutesLater of [10, 20, 30]) await collectPage(ONE, [], minutesLater, 'HTTP status 403');
  await newProcess().run();

  assert.deepEqual((await rows("SELECT count(*) FROM collections WHERE reason = 'page 1: HTTP status 403'")).flat(), [3]);
  assert.deepEqual(await everything(), before);
  assert.deepEqual([...new Set(r2.requests.map(({ method }) => method))], ['PUT']);
});

for (const file of FILES) {
  test(`copy_id is shown only after all four files are stored: a failure on ${file} shows none`, async (t) => {
    const { permit, collectPage, newProcess, r2, rows, shown, states } = await setUp(t);
    await permit(ONE);
    await collectPage(ONE, ['front']);
    r2.answers.statusOf = (path) => (path.endsWith(`/${file}`) ? 500 : 200);

    await assert.rejects(newProcess().run(), { name: 'R2Http500' });
    assert.deepEqual(await shown(), { [urlOf(ONE, 'front')]: null });
    assert.deepEqual(await states(), ['uploading']);
    assert.deepEqual(await rows('SELECT * FROM photo_copy_failures'), []);

    r2.answers.statusOf = () => 200;
    await newProcess().run();
    assert.match(String((await shown())[urlOf(ONE, 'front')]), /^[0-9a-f]{32}$/);
  });
}

test('copy_id is not shown while the files are being stored', async (t) => {
  const { permit, collectPage, newProcess, r2, shown } = await setUp(t);
  await permit(ONE);
  await collectPage(ONE, ['front']);
  const during: Promise<unknown>[] = [];
  r2.answers.statusOf = () => {
    during.push(shown());
    return 200;
  };

  await newProcess().run();

  assert.deepEqual(await Promise.all(during.slice(0, 3)), Array(3).fill({ [urlOf(ONE, 'front')]: null }));
});

test('an upload abandoned for over an hour is deleted, and the photo is copied anew', async (t) => {
  const { permit, collectPage, newProcess, r2, clock, rows, states } = await setUp(t);
  await permit(ONE);
  await collectPage(ONE, ['front']);
  r2.answers.statusOf = () => 500;
  await assert.rejects(newProcess().run());
  r2.answers.statusOf = () => 200;
  const [[abandoned]] = await rows('SELECT copy_id FROM photo_copies');

  clock.now += HOUR_MS + 1;
  await newProcess().run();

  assert.deepEqual(await states(), ['copied']);
  assert.equal(r2.objects.size, FILES.length);
  assert.deepEqual([...r2.objects.keys()].filter((path) => path.includes(String(abandoned))), []);
});


test('without a permission for copies nothing is requested or stored, and the photo is shown as before', async (t) => {
  const { permit, collectPage, newProcess, downloads, r2, rows, shown, recordsPath } = await setUp(t);
  await permit(ONE);
  await collectPage(ONE, ['front']);
  await collectPage(TWO, ['patio']);

  writeFileSync(recordsPath, JSON.stringify([{ ...recordOf(ONE), photoCopies: false }]));
  await newProcess().run();
  assert.deepEqual([downloads, r2.requests], [[], []]);

  await permit(ONE);
  await newProcess().run();
  assert.deepEqual(downloads.map(({ url }) => url), [urlOf(ONE, 'front')]);
  assert.deepEqual(await rows('SELECT DISTINCT domain FROM photo_copies'), [[ONE]]);
  assert.deepEqual(Object.keys(await shown()), [urlOf(ONE, 'front')]);
});

test('a permission withdrawn during a download stores nothing and stops the next download', async (t) => {
  const { permit, collectPage, newProcess, downloads, site, recordsPath, roundOf, states, r2 } = await setUp(t);
  await permit(ONE);
  await collectPage(ONE, ['front', 'kitchen']);
  site.statusOf = () => {
    writeFileSync(recordsPath, '[]');
    return 200;
  };

  await newProcess().run();

  assert.equal(downloads.length, 1);
  assert.equal(roundOf(ONE).copied, 0);
  assert.deepEqual(await states(), []);
  assert.equal(r2.objects.size, 0);
});

for (const status of [403, 429]) {
  test(`a ${status} stops that site for a day, says why, and the other site goes on`, async (t) => {
    const { permit, collectPage, newProcess, downloads, site, clock, roundOf } = await setUp(t);
    await permit(ONE, TWO);
    await collectPage(ONE, ['front', 'kitchen']);
    await collectPage(TWO, ['patio', 'garden']);
    site.statusOf = (url) => (url.includes('photos-one') ? status : 200);

    await newProcess().run();
    clock.now += HOUR_MS;
    await newProcess().run();

    assert.deepEqual(downloads.filter(({ url }) => url.includes('photos-one')).map(({ url }) => url), [urlOf(ONE, 'front')]);
    assert.equal(downloads.length, 3);
    site.statusOf = () => 200;
    clock.now += DAY_MS;
    await newProcess().run();
    assert.equal(downloads.length, 5);
    assert.deepEqual(roundOf(ONE), { event: 'photo_copies', site: ONE, copied: 2, waiting: 0, refused: {} });
  });
}

test('one photo that always answers 403 does not keep the others of its site from being copied', async (t) => {
  const { permit, collectPage, newProcess, site, clock, shown } = await setUp(t);
  await permit(ONE);
  await collectPage(ONE, ['front', 'kitchen', 'patio']);
  site.statusOf = (url) => (url.includes('front') ? 403 : 200);

  await newProcess().run();
  clock.now += DAY_MS + HOUR_MS;
  await newProcess().run();

  const copies = await shown();
  assert.equal(copies[urlOf(ONE, 'front')], null);
  assert.ok(copies[urlOf(ONE, 'kitchen')]);
  assert.ok(copies[urlOf(ONE, 'patio')]);
});

test('a refusing site is named with its reason at the end of the round', async (t) => {
  const { permit, collectPage, newProcess, site, roundOf } = await setUp(t);
  await permit(ONE);
  await collectPage(ONE, ['front', 'kitchen']);
  site.statusOf = () => 403;

  await newProcess().run();

  assert.deepEqual(roundOf(ONE), {
    event: 'photo_copies',
    site: ONE,
    copied: 0,
    waiting: 2,
    refused: { 'status 403': 1 },
    stopped: 'status 403',
  });
});

test('an image host is asked at most once every five seconds, also in the next round', async (t) => {
  const { permit, collectPage, newProcess, downloads } = await setUp(t);
  await permit(ONE);
  await collectPage(ONE, ['front', 'kitchen', 'patio']);
  const pass = newProcess();
  await pass.run();
  await collectPage(ONE, ['garden'], 1);
  await pass.run();

  const pauses = downloads.slice(1).map(({ at }, index) => at - downloads[index].at);
  assert.equal(downloads.length, 4);
  assert.deepEqual(pauses.filter((pause) => pause < 5_000), []);
});

test('a slow database never brings two requests to an image host closer than five seconds', async (t) => {
  const { permit, collectPage, newProcess, downloads, clock } = await setUp(t);
  await permit(ONE);
  await collectPage(ONE, ['front', 'kitchen']);
  const delays = [4_500];
  const isStillWanted = TursoCopyStore.prototype.isStillWanted;
  t.mock.method(TursoCopyStore.prototype, 'isStillWanted', function (this: TursoCopyStore, ...query: Parameters<typeof isStillWanted>) {
    clock.now += delays.shift() ?? 0;
    return isStillWanted.apply(this, query);
  });

  await newProcess().run();

  assert.equal(downloads.length, 2);
  assert.ok(downloads[1].at - downloads[0].at >= 5_000);
});

test('a photo that fails is counted by its reason and tried again after a day', async (t) => {
  const { permit, collectPage, newProcess, downloads, site, clock, rows, roundOf } = await setUp(t);
  await permit(ONE);
  await collectPage(ONE, ['front', 'kitchen']);
  site.statusOf = (url) => (url.includes('front') ? 404 : 200);

  await newProcess().run();
  assert.deepEqual(roundOf(ONE), { event: 'photo_copies', site: ONE, copied: 1, waiting: 1, refused: { 'status 404': 1 } });
  clock.now += 23 * HOUR_MS;
  await newProcess().run();
  assert.equal(downloads.length, 2);

  clock.now += 2 * HOUR_MS;
  await newProcess().run();
  assert.deepEqual(await rows('SELECT photo_key, tries, reason FROM photo_copy_failures'), [['front', 2, 'status 404']]);

  site.statusOf = () => 200;
  clock.now += DAY_MS;
  await newProcess().run();
  assert.deepEqual(await rows('SELECT * FROM photo_copy_failures'), []);
});

test('five busy answers in a row end the turn of the site', async (t) => {
  const { permit, collectPage, newProcess, downloads, site, roundOf } = await setUp(t);
  await permit(ONE);
  await collectPage(ONE, ['1', '2', '3', '4', '5', '6', '7', '8']);
  site.statusOf = (url) => (url.endsWith('/2.jpg') ? 200 : 503);

  await newProcess().run();

  assert.equal(downloads.length, 7);
  assert.deepEqual([roundOf(ONE).refused, roundOf(ONE).stopped], [{ busy: 6 }, 'busy']);
});

test('another refusal between busy answers starts their count again', async (t) => {
  const { permit, collectPage, newProcess, downloads, site, roundOf } = await setUp(t);
  await permit(ONE);
  await collectPage(ONE, ['1', '2', '3', '4', '5', '6', '7', '8']);
  site.statusOf = (url) => (url.endsWith('/4.jpg') ? 404 : 503);

  await newProcess().run();

  assert.equal(downloads.length, 8);
  assert.equal(roundOf(ONE).refused.busy, 7);
});

test('an R2 failure ends the copying of the round, and the photos are tried again later', async (t) => {
  const { permit, collectPage, newProcess, downloads, r2, roundOf } = await setUp(t);
  await permit(ONE);
  await collectPage(ONE, ['front', 'kitchen']);
  r2.answers.statusOf = () => 503;

  await assert.rejects(newProcess().run(), { name: 'R2Http503' });
  assert.equal(downloads.length, 1);
  assert.deepEqual(roundOf(ONE), { event: 'photo_copies', site: ONE, copied: 0, waiting: 2, refused: {} });

  r2.answers.statusOf = () => 200;
  await newProcess().run();
  assert.equal(roundOf(ONE).copied, 2);
});

test('at the storage limit the copying stops and the operator is told once a day', async (t) => {
  const { permit, collectPage, newProcess, downloads, notices, clock } = await setUp(t);
  await permit(ONE);
  await collectPage(ONE, ['front', 'kitchen']);
  const pass = newProcess({ maxStoredBytes: 1 });

  await pass.run();
  await pass.run();
  assert.equal(downloads.length, 1);
  assert.equal(notices.length, 1);

  clock.now += DAY_MS;
  await pass.run();
  assert.equal(notices.length, 2);
});

test('a round ends when the next one is due', async (t) => {
  const { permit, collectPage, newProcess, downloads } = await setUp(t);
  await permit(ONE);
  await collectPage(ONE, ['front', 'kitchen', 'patio', 'garden']);

  await newProcess({ passIntervalMs: 10_000 }).run();

  assert.equal(downloads.length, 2);
});

test('the log never has an address, a photo or a file name', async (t) => {
  const { permit, collectPage, newProcess, site, r2, shown, lines } = await setUp(t);
  await permit(ONE, TWO);
  await collectPage(ONE, ['front', 'kitchen']);
  await collectPage(TWO, ['patio']);
  site.statusOf = (url) => (url.includes('kitchen') ? 404 : 200);
  await newProcess().run();
  await collectPage(ONE, ['front', 'garden'], 1);
  r2.answers.statusOf = () => 500;
  const pass = newProcess();
  pass.request();
  await pass.run().catch(() => undefined);

  const ids = Object.values(await shown()).filter((id) => id !== null);
  const secrets = ['front', 'kitchen', 'patio', 'garden', 'https://photos', '127.0.0.1', 'invented', ...ids.map(String)];
  assert.ok(lines.some((line) => line.includes('R2Http500')));
  assert.deepEqual(lines.filter((line) => secrets.some((secret) => line.includes(secret))), []);
});

test('a home missing from three complete collections loses its files, and gets new ones when it is back', async (t) => {
  const { permit, collectPage, collectWithoutHome, newProcess, r2, rows, shown, clock } = await setUp(t);
  await permit(ONE);
  await collectPage(ONE, ['front', 'kitchen']);
  await newProcess().run();
  const before = Object.values(await shown());

  await collectWithoutHome(null);
  await newProcess().run();
  assert.deepEqual([r2.objects.size, await rows('SELECT * FROM photo_copies')], [0, []]);

  clock.now += HOUR_MS;
  await collectPage(ONE, ['front', 'kitchen']);
  await newProcess().run();
  const after = Object.values(await shown());
  assert.equal(r2.objects.size, 2 * FILES.length);
  assert.deepEqual(after.filter((id) => id === null || before.includes(id)), []);
});

test('collections read only in part delete no copy, and neither do eight days without seeing the home', async (t) => {
  const { permit, collectPage, collectWithoutHome, newProcess, r2, rows, clock, deletedFiles } = await setUp(t);
  await permit(ONE);
  await collectPage(ONE, ['front']);
  await newProcess().run();
  const copies = await rows('SELECT * FROM photo_copies');

  await collectWithoutHome('HTTP status 500');
  assert.deepEqual(await rows("SELECT count(*) FROM collections WHERE reason = 'page 2: HTTP status 500'"), [[3]]);
  await newProcess().run();
  clock.now += 8 * DAY_MS;
  await newProcess().run();

  assert.deepEqual(deletedFiles(), []);
  assert.equal(r2.objects.size, FILES.length);
  assert.deepEqual(await rows('SELECT * FROM photo_copies'), copies);
});

test('a withdrawn permission hides the copies at once, deletes their files, and leaves the photos and the other site', async (t) => {
  const { permit, collectPage, newProcess, r2, rows, shown, recordsPath, downloads } = await setUp(t);
  await permit(ONE, TWO);
  await collectPage(ONE, ['front', 'kitchen']);
  await collectPage(TWO, ['patio']);
  await newProcess().run();
  const { [urlOf(TWO, 'patio')]: kept } = await shown();

  await permit(TWO);
  writeFileSync(recordsPath, JSON.stringify([{ ...recordOf(ONE), photoCopies: false }, recordOf(TWO)]));
  const { [urlOf(TWO, 'patio')]: stillShown, ...hidden } = await shown();
  assert.deepEqual([stillShown, Object.values(hidden).filter((id) => id !== null)], [kept, []]);
  await newProcess().run();

  assert.deepEqual(await rows('SELECT copy_id FROM photo_copies'), [[kept]]);
  assert.deepEqual([...r2.objects.keys()].filter((path) => !path.includes(String(kept))), []);
  assert.deepEqual(await rows(`SELECT count(*) FROM listing_photos WHERE domain = '${ONE}'`), [[2]]);
  assert.equal(downloads.length, 3);
});

for (const [when, records] of [
  ['no permission is left', '[]'],
  ['the last permission has ended', JSON.stringify([{ ...recordOf(ONE), endDate: day(-1) }])],
]) {
  test(`every copy is deleted when ${when}`, async (t) => {
    const { permit, collectPage, newProcess, r2, rows, recordsPath } = await setUp(t);
    await permit(ONE);
    await collectPage(ONE, ['front']);
    await newProcess().run();

    writeFileSync(recordsPath, records);
    await newProcess().run();

    assert.deepEqual([r2.objects.size, await rows('SELECT * FROM photo_copies')], [0, []]);
  });
}

for (const [problem, spoil] of [
  ['missing', (path: string) => rmSync(path)],
  ['cut short', (path: string) => writeFileSync(path, '[{"source": "one.exa')],
  ['empty', (path: string) => writeFileSync(path, '')],
  ['not a list of records', (path: string) => writeFileSync(path, '[{"source": 7}]')],
] as const) {
  test(`a permission file that is ${problem} copies nothing and deletes no copy, also right after it is repaired`, async (t) => {
    const { permit, collectPage, newProcess, r2, client, rows, recordsPath, downloads, deletedFiles, lines } = await setUp(t);
    await permit(ONE);
    await collectPage(ONE, ['front']);
    await newProcess().run();
    const copies = await rows('SELECT * FROM photo_copies');
    await collectPage(ONE, ['front', 'kitchen'], 1);

    spoil(recordsPath);
    await client.execute('DELETE FROM photo_copy_permissions');
    await newProcess().run();
    assert.equal(downloads.length, 1);
    assert.ok(lines.some((line) => line.includes('the permission file cannot be used')));

    writeFileSync(recordsPath, JSON.stringify([recordOf(ONE)]));
    await newProcess().run();
    assert.deepEqual(deletedFiles(), []);
    assert.ok(r2.objects.size >= FILES.length);
    assert.deepEqual(await rows(`SELECT * FROM photo_copies WHERE copy_id = '${copies[0][0]}'`), copies);
  });
}

test('a photo taken down leaves the view at once, loses its files, and is never copied again', async (t) => {
  const { permit, collectPage, newProcess, photos, rows, shown, downloads, clock, r2 } = await setUp(t);
  await permit(ONE);
  await collectPage(ONE, ['front', 'kitchen']);
  await newProcess().run();
  const [[code]] = await rows('SELECT home_id FROM homes');
  const { [urlOf(ONE, 'front')]: removed, ...left } = await shown();

  await photos.takeDownPhoto(String(code), urlOf(ONE, 'front'), new Date(clock.now));
  assert.deepEqual(await shown(), left);
  await newProcess().run();
  await collectPage(ONE, ['front', 'kitchen'], 1);
  await newProcess().run();

  assert.deepEqual([...r2.objects.keys()].filter((path) => path.includes(String(removed))), []);
  assert.equal(r2.objects.size, FILES.length);
  assert.deepEqual(await shown(), left);
  assert.equal(downloads.length, 2);
});

test('a home taken down whole loses every file, and is never copied again', async (t) => {
  const { permit, collectPage, newProcess, photos, rows, shown, downloads, clock, r2 } = await setUp(t);
  await permit(ONE);
  await collectPage(ONE, ['front', 'kitchen']);
  await newProcess().run();
  const [[code]] = await rows('SELECT home_id FROM homes');

  await photos.takeDownHome(String(code), new Date(clock.now));
  assert.deepEqual(await shown(), {});
  await newProcess().run();
  await collectPage(ONE, ['front', 'kitchen', 'patio'], 1);
  await newProcess().run();

  assert.deepEqual([r2.objects.size, await rows('SELECT * FROM photo_copies')], [0, []]);
  assert.equal(downloads.length, 2);
});

test('a joined home taken down by its old code loses the files of every advert', async (t) => {
  const { permit, collectPage, newProcess, photos, rows, shown, downloads, clock, client, r2 } = await setUp(t);
  await permit(ONE, TWO);
  await collectPage(ONE, ['front', 'kitchen'], 0, null, 'first');
  await collectPage(TWO, ['patio'], 0, null, 'second');
  const [[code], [oldCode]] = await rows('SELECT home_id FROM home_sources ORDER BY domain');
  await client.execute({ sql: 'UPDATE homes SET shown_as = ? WHERE home_id = ?', args: [code as string, oldCode as string] });
  await newProcess().run();
  assert.deepEqual(Object.keys(await shown()), [urlOf(ONE, 'front'), urlOf(ONE, 'kitchen')]);
  assert.equal(r2.objects.size, 3 * FILES.length);

  await photos.takeDownHome(String(oldCode), new Date(clock.now));
  assert.deepEqual(await shown(), {});
  await newProcess().run();

  assert.deepEqual([r2.objects.size, downloads.length], [0, 3]);
});

test('a photo replaced on the site loses its files, and the ones that stay keep theirs', async (t) => {
  const { permit, collectPage, newProcess, shown, r2 } = await setUp(t);
  await permit(ONE);
  await collectPage(ONE, ['front', 'kitchen']);
  await newProcess().run();
  const { [urlOf(ONE, 'front')]: replaced, [urlOf(ONE, 'kitchen')]: kept } = await shown();

  await collectPage(ONE, ['patio', 'kitchen'], 1);
  await newProcess().run();

  assert.equal((await shown())[urlOf(ONE, 'kitchen')], kept);
  assert.deepEqual([...r2.objects.keys()].filter((path) => path.includes(String(replaced))), []);
  assert.equal(r2.objects.size, 2 * FILES.length);
});

test('a file used by two homes stays until the last one leaves', async (t) => {
  const { permit, collectPage, newProcess, photos, rows, clock, r2, deletedFiles } = await setUp(t);
  await permit(ONE);
  await collectPage(ONE, ['shared']);
  await collectPage(ONE, ['shared'], 0, null, 'neighbour');
  await newProcess().run();
  const codes = (await rows('SELECT home_id FROM homes')).flat().map(String);
  assert.deepEqual([codes.length, r2.objects.size], [2, FILES.length]);

  await photos.takeDownHome(codes[0], new Date(clock.now));
  await newProcess().run();
  assert.deepEqual(deletedFiles(), []);

  await photos.takeDownHome(codes[1], new Date(clock.now));
  await newProcess().run();
  assert.equal(r2.objects.size, 0);
});

test('a deletion that R2 refuses hides the copy, copies nothing, and is finished by the next process', async (t) => {
  const { permit, collectPage, newProcess, rows, shown, states, r2, lines, downloads } = await setUp(t);
  await permit(ONE);
  await collectPage(ONE, ['front', 'kitchen']);
  await newProcess().run();
  await collectPage(ONE, ['kitchen', 'patio'], 1);
  r2.answers.statusOf = (path, method) => (method === 'DELETE' && path.endsWith('/960.webp') ? 503 : 200);

  await assert.rejects(newProcess().run(), { name: 'R2Http503' });
  assert.ok(lines.includes('{"event":"photo_copy_deletions","deletedFiles":0,"waitingFiles":4}'));
  assert.deepEqual((await states()).sort(), ['copied', 'deleting']);
  assert.equal((await shown())[urlOf(ONE, 'patio')], null);
  assert.equal(downloads.length, 2);

  r2.answers.statusOf = (path, method) => (method === 'DELETE' && path.endsWith('/320.webp') ? 404 : 200);
  await newProcess().run();
  assert.ok(lines.includes('{"event":"photo_copy_deletions","deletedFiles":4,"waitingFiles":0}'));
  assert.equal(r2.objects.size, 2 * FILES.length);
  assert.deepEqual(await rows('SELECT state, count(*) FROM photo_copies GROUP BY state'), [['copied', 2]]);
});

test('a copier stopped during a deletion ends it after a restart', async (t) => {
  const { permit, collectPage, newProcess, r2, recordsPath, states, rows } = await setUp(t);
  await permit(ONE);
  await collectPage(ONE, ['1', '2', '3', '4']);
  await newProcess().run();
  writeFileSync(recordsPath, '[]');
  const stopping = newProcess({ deletesAtOnce: 1 });
  r2.answers.statusOf = () => {
    void stopping.stop();
    return 200;
  };

  await stopping.run();
  assert.deepEqual(await states(), ['deleting', 'deleting', 'deleting']);

  r2.answers.statusOf = () => 200;
  await newProcess().run();
  assert.deepEqual([r2.objects.size, await rows('SELECT * FROM photo_copies')], [0, []]);
});

test('a database that cannot be read deletes nothing', async (t) => {
  const { permit, collectPage, newProcess, r2, recordsPath, deletedFiles } = await setUp(t);
  await permit(ONE);
  await collectPage(ONE, ['front']);
  await newProcess().run();
  writeFileSync(recordsPath, '[]');
  t.mock.method(TursoCopyStore.prototype, 'snapshot', async () => {
    throw new Error('invented failure');
  });

  await assert.rejects(newProcess().run(), /invented failure/);

  assert.deepEqual(deletedFiles(), []);
  assert.equal(r2.objects.size, FILES.length);
});

test('at the storage limit the deletions go on', async (t) => {
  const { permit, collectPage, newProcess, r2, shown, downloads } = await setUp(t);
  await permit(ONE);
  await collectPage(ONE, ['front', 'kitchen']);
  await newProcess().run();
  await collectPage(ONE, ['kitchen', 'patio'], 1);

  await newProcess({ maxStoredBytes: 1 }).run();

  assert.equal(r2.objects.size, FILES.length);
  assert.equal(downloads.length, 2);
  assert.match(String((await shown())[urlOf(ONE, 'kitchen')]), /^[0-9a-f]{32}$/);
});

test('files that no copy uses are deleted once a day, and the stored copies stay however old they are', async (t) => {
  const { permit, collectPage, newProcess, r2, clock } = await setUp(t);
  await permit(ONE);
  await collectPage(ONE, ['front']);
  const pass = newProcess();
  await pass.run();
  const files = [...r2.objects.keys()];
  const leaveOrphan = () => {
    r2.objects.set('/invented-bucket/orphan/full', { bytes: Buffer.from('invented') });
    r2.storedAt.set('/invented-bucket/orphan/full', new Date(clock.now - 2 * DAY_MS).toISOString());
  };

  leaveOrphan();
  await pass.run();
  assert.deepEqual([r2.lists.length, r2.objects.size], [1, FILES.length + 1]);

  clock.now += 2 * DAY_MS;
  await pass.run();
  assert.equal(r2.lists.length, 2);
  assert.deepEqual([...r2.objects.keys()], files);
});

test('a daily check that fails is done again at the next pass', async (t) => {
  const { newProcess, r2 } = await setUp(t);
  const pass = newProcess();
  r2.answers.statusOf = () => 500;
  await assert.rejects(pass.run(), { name: 'R2Http500' });

  r2.answers.statusOf = () => 200;
  await pass.run();
  await pass.run();

  assert.equal(r2.lists.length, 2);
});

test('a new site runs its batch, checks it in R2, notices the operator, and waits until released', async (t) => {
  const { permit, collectPage, newProcess, client, downloads, notices, lines, clock, rows } = await setUp(t);
  await permit(ONE);
  await client.execute({ sql: 'DELETE FROM photo_copy_sites WHERE domain = ?', args: [ONE] });
  await collectPage(ONE, ['front', 'kitchen']);

  await newProcess({ checkedUntil: '' }).run();
  const [[state, batchDoneAt, batchResult]] = await rows(
    'SELECT state, batch_done_at, batch_result FROM photo_copy_sites',
  );
  assert.equal(state, 'running');
  assert.ok(batchDoneAt);
  assert.equal(batchResult, 'passed');
  assert.equal(downloads.length, 2);
  assert.ok(lines.some((line) => line.includes('"photo_copy_batch"') && line.includes('"passed"')));
  assert.ok(notices.some((text) => text.includes(ONE) && text.includes('passed')));
  assert.ok(notices.every((text) => !text.includes('https://') && !text.includes('front')));

  await collectPage(ONE, ['front', 'kitchen', 'patio'], 1);
  await newProcess({ checkedUntil: '' }).run();
  assert.equal(downloads.length, 2);

  const releasedAfter = new Date(Date.parse(String(batchDoneAt)) + 1_000).toISOString();
  clock.now += 60_000;
  await newProcess({ checkedUntil: releasedAfter }).run();
  assert.deepEqual(downloads.map(({ url }) => url).slice(2), [urlOf(ONE, 'patio')]);
});

test('a batch that hits 403 is marked failed, stays held after a day, and runs again after start', async (t) => {
  const { permit, collectPage, newProcess, client, site, downloads, clock, rows } = await setUp(t);
  await permit(ONE);
  await client.execute({ sql: 'DELETE FROM photo_copy_sites WHERE domain = ?', args: [ONE] });
  await collectPage(ONE, ['front', 'kitchen']);
  site.statusOf = () => 403;

  await newProcess({ checkedUntil: '2099-01-01T00:00:00.000Z' }).run();
  assert.deepEqual(await rows('SELECT state, batch_result FROM photo_copy_sites'), [['waiting', 'failed']]);

  site.statusOf = () => 200;
  clock.now += 2 * DAY_MS;
  await newProcess({ checkedUntil: '2099-01-01T00:00:00.000Z' }).run();
  assert.equal(downloads.length, 1);

  const today = new Date(clock.now).toISOString().slice(0, 10);
  assert.equal(await new TursoCopyStore(client).startSite(ONE, today), 'batch-reset');
  await newProcess({ checkedUntil: '2099-01-01T00:00:00.000Z' }).run();
  assert.deepEqual(await rows('SELECT state, batch_result FROM photo_copy_sites'), [['running', 'passed']]);
});

test('a released site refused again after its 24h wait is stopped with a warning until started', async (t) => {
  const { permit, collectPage, newProcess, client, site, downloads, notices, clock, rows } = await setUp(t);
  await permit(ONE);
  await collectPage(ONE, ['front', 'kitchen']);
  site.statusOf = () => 403;

  await newProcess().run();
  assert.equal(downloads.length, 1);
  assert.deepEqual(await rows('SELECT state FROM photo_copy_sites'), [['waiting']]);

  clock.now += DAY_MS + 1_000;
  await newProcess().run();
  assert.equal(downloads.length, 2);
  assert.deepEqual(await rows('SELECT state FROM photo_copy_sites'), [['stopped']]);
  assert.ok(notices.some((text) => text.includes('stopped') && text.includes(ONE)));

  site.statusOf = () => 200;
  clock.now += 5 * DAY_MS;
  await newProcess().run();
  assert.equal(downloads.length, 2);

  const today = new Date(clock.now).toISOString().slice(0, 10);
  assert.equal(await new TursoCopyStore(client).startSite(ONE, today), 'resumed');
  await newProcess().run();
  assert.equal(downloads.length, 4);
});

test('a site past 3,000 downloads today keeps copying and each download is still counted', async (t) => {
  const { permit, collectPage, newProcess, client, downloads, clock, rows } = await setUp(t);
  await permit(ONE);
  await client.execute({
    sql: 'UPDATE photo_copy_sites SET day = ?, downloads = 3001 WHERE domain = ?',
    args: [new Date(clock.now).toISOString().slice(0, 10), ONE],
  });
  await collectPage(ONE, ['front', 'kitchen']);

  await newProcess().run();

  assert.equal(downloads.length, 2);
  assert.deepEqual(await rows('SELECT downloads FROM photo_copy_sites'), [[3003]]);
});

test('a photo is left out after three failures and does not hold up the rest', async (t) => {
  const { permit, collectPage, newProcess, site, downloads, clock, rows } = await setUp(t);
  await permit(ONE);
  await collectPage(ONE, ['front', 'kitchen']);
  site.statusOf = (url) => (url.includes('front') ? 404 : 200);

  for (let attempt = 0; attempt < 3; attempt += 1) {
    await newProcess().run();
    clock.now += DAY_MS + HOUR_MS;
  }
  assert.deepEqual(await rows('SELECT photo_key, tries FROM photo_copy_failures'), [['front', 3]]);
  const before = downloads.length;

  site.statusOf = () => 200;
  clock.now += 2 * DAY_MS;
  await newProcess().run();
  assert.equal(downloads.length, before);
});

test('a site without permission or copies left loses its photo_copy_sites row', async (t) => {
  const { permit, collectPage, newProcess, recordsPath, rows } = await setUp(t);
  await permit(ONE);
  await collectPage(ONE, ['front']);
  await newProcess().run();
  assert.equal((await rows('SELECT domain FROM photo_copy_sites')).length, 1);

  writeFileSync(recordsPath, '[]');
  await newProcess().run();
  assert.deepEqual(await rows('SELECT * FROM photo_copies'), []);
  assert.deepEqual(await rows('SELECT * FROM photo_copy_sites'), []);
});

test('ACTIVE_PHOTOS starts from the photos or projects of a site, and reads the copies once', async (t) => {
  const { client, clock } = await setUp(t);
  const store = new TursoCopyStore(client);
  const captured: { sql: string; args?: Record<string, unknown> }[] = [];
  const originalBatch = client.batch.bind(client);
  t.mock.method(client, 'batch', async (statements: Parameters<typeof client.batch>[0], mode?: Parameters<typeof client.batch>[1]) => {
    for (const statement of statements) {
      if (typeof statement === 'object' && statement.sql.includes('listing_photos')) {
        captured.push({ sql: statement.sql, args: statement.args as Record<string, unknown> });
      }
    }
    return originalBatch(statements, mode);
  });

  await store.snapshot(new Date(clock.now).toISOString().slice(0, 10));
  assert.equal(captured.length, 1);
  const { rows: plan } = await client.execute({
    sql: `EXPLAIN QUERY PLAN ${captured[0].sql}`,
    args: captured[0].args as never,
  });
  const steps = plan.map(({ detail }) => String(detail));
  const starts = steps.filter((_step, index) => /LEFT-MOST SUBQUERY|UNION ALL/.test(steps[index - 1] ?? ''));
  assert.match(String(starts.find((step) => / p /.test(step))), /listing_photos.*domain=\?/);
  assert.match(String(starts.find((step) => / r /.test(step))), /projects_seen.*domain=\?/);
  assert.equal(steps.filter((step) => /SCAN photo_copies/.test(step)).length, 1, steps.join('\n'));
});

test('probing a multi-host waiting site sends one request and one stopped warning on a second 403', async (t) => {
  const { permit, client, clock, r2, recordsPath, notices, lines } = await setUp(t);
  const hosts = ['host-a.example.test', 'host-b.example.test'];
  await permit(ONE);
  const observedAt = new Date(clock.now);
  const advert = {
    listingId: 'multi',
    operation: 'rent',
    domain: ONE,
    url: `https://${ONE}/multi`,
    propertyType: 'apartment',
    rentalUnit: 'whole_home',
    price: { amount: 1500, currency: 'PEN' },
  };
  await new TursoHomeStore(client).saveListings(normalizeListings([advert]).listings, observedAt);
  await new TursoCollectionStore(client, CONFIG.collections).recordPage(
    { search: searchOf(ONE), startedAt: observedAt.toISOString(), page: 1, pages: 1 },
    { problem: null, listings: [[ONE, 'multi', 'rent']], unread: [], hasNextPage: false },
    observedAt,
    { hasNextPages: false, isRefused: false },
  );
  await new TursoPhotoStore(client).save(
    [
      {
        listing: [ONE, 'multi', 'rent'],
        photos: hosts.map((host, index) => ({ key: `m${index}`, url: `https://${host}/m${index}.jpg` })),
      },
    ],
    observedAt,
    () => true,
  );
  await client.execute({
    sql: "UPDATE photo_copy_sites SET state = 'waiting', retry_at = ? WHERE domain = ?",
    args: [new Date(clock.now - 1_000).toISOString(), ONE],
  });

  const asked: string[] = [];
  const picture = await sharp({ create: { width: 50, height: 40, channels: 3, background: 'teal' } }).jpeg().toBuffer();
  const request: typeof fetch = async (address) => {
    asked.push(String(address));
    return new Response(new Uint8Array(picture), { status: 403 });
  };
  const pass = new CopyPass(
    {
      store: new TursoCopyStore(client),
      bucket: new R2Bucket(r2.settings),
      download: (address) => downloadPhoto(address, hosts, CONFIG.photoCopies.download, request),
      notice: { send: async (text) => void notices.push(text) },
      recordsPath,
      now: () => new Date(clock.now),
      wait: async (ms) => void (clock.now += ms),
    },
    { ...CONFIG.photoCopies, checkedUntil: '2021-01-01T00:00:00.000Z' },
  );

  await pass.run();

  assert.equal(asked.length, 1);
  assert.equal(notices.filter((text) => text.includes('stopped')).length, 1);
  assert.equal((await client.execute({ sql: 'SELECT state FROM photo_copy_sites WHERE domain = ?', args: [ONE] })).rows[0].state, 'stopped');
  assert.ok(lines.every((line) => !line.includes('host-a.example.test') && !line.includes('host-b.example.test')));
});

test('an interrupted batch with photos waiting on retry is not marked passed on the next pass', async (t) => {
  const { permit, collectPage, newProcess, client, site, clock, rows } = await setUp(t);
  await permit(ONE);
  await client.execute({ sql: 'DELETE FROM photo_copy_sites WHERE domain = ?', args: [ONE] });
  await collectPage(ONE, ['a', 'b', 'c', 'd', 'e', 'f']);
  site.statusOf = (url) => (url.includes('/a.jpg') ? 200 : 503);

  await newProcess({ checkedUntil: '' }).run();
  assert.deepEqual(await rows('SELECT batch_done_at, batch_result FROM photo_copy_sites'), [[null, null]]);

  clock.now += HOUR_MS;
  await newProcess({ checkedUntil: '' }).run();
  assert.deepEqual(await rows('SELECT batch_done_at, batch_result FROM photo_copy_sites'), [[null, null]]);

  await collectPage(ONE, ['a', 'b', 'c', 'd', 'e', 'f', 'g'], 120);
  await newProcess({ checkedUntil: '' }).run();
  const [[batchDoneAt, batchResult]] = await rows('SELECT batch_done_at, batch_result FROM photo_copy_sites');
  assert.ok(batchDoneAt);
  assert.equal(batchResult, 'failed');
});

test('photo_copy_daily is logged once per UTC day with per-site counts and no addresses', async (t) => {
  const { permit, collectPage, newProcess, client, clock, lines, shown } = await setUp(t);
  await permit(ONE);
  await collectPage(ONE, ['front', 'kitchen', 'leftout']);
  await client.execute({
    sql: "INSERT INTO photo_copy_failures (domain, photo_key, tries, reason, next_try_at) VALUES (?, 'leftout', 3, 'status 404', ?)",
    args: [ONE, new Date(clock.now).toISOString()],
  });
  const pass = newProcess();

  await pass.run();
  await pass.run();
  const dailyLines = () =>
    lines.filter((line) => line.includes('"event":"photo_copy_daily"')).map((line) => JSON.parse(line));
  assert.equal(dailyLines().length, 1);
  const [entry] = dailyLines();
  assert.equal(entry.site, ONE);
  assert.equal(entry.state, 'running');
  assert.equal(entry.batch, 'passed');
  assert.equal(entry.copied, 2);
  assert.equal(entry.waiting, 0);
  assert.equal(entry.leftOut, 1);
  assert.equal(entry.deleting, 0);
  assert.ok(entry.storedBytes > 0);
  const ids = Object.values(await shown()).filter((id) => id !== null).map(String);
  const raw = JSON.stringify(entry);
  for (const secret of ['front', 'kitchen', 'leftout', 'https://', ...ids]) assert.ok(!raw.includes(secret));

  clock.now += DAY_MS;
  await pass.run();
  assert.equal(dailyLines().length, 2);
});

test('finishBatch does not overwrite a stopped site with waiting', async (t) => {
  const { client, clock } = await setUp(t);
  const store = new TursoCopyStore(client);
  const now = new Date(clock.now);
  const today = now.toISOString().slice(0, 10);
  await store.stopSite(ONE, today);
  await store.finishBatch(ONE, today, 'failed', now, new Date(clock.now + DAY_MS));
  const row = (await store.snapshot(today)).sites.find((s) => s.site === ONE);
  assert.equal(row?.state, 'stopped');
  assert.equal(row?.batchResult, 'failed');
});

test('the photos of a project are copied like the ones of a home, once', async (t) => {
  const { permit, collectProject, newProcess, r2, downloads, shownOfProjects, roundOf } = await setUp(t);
  await permit(ONE);
  await collectProject(ONE, ['front', 'pool']);
  assert.deepEqual(await shownOfProjects(), { [urlOf(ONE, 'front')]: null, [urlOf(ONE, 'pool')]: null });

  await newProcess().run();
  const copies = await shownOfProjects();
  await collectProject(ONE, ['pool', 'front'], 10);
  await newProcess().run();

  assert.deepEqual(Object.values(copies).filter((id) => !/^[0-9a-f]{32}$/.test(String(id))), []);
  assert.deepEqual(await shownOfProjects(), copies);
  assert.deepEqual(downloads.map(({ url }) => url), [urlOf(ONE, 'front'), urlOf(ONE, 'pool')]);
  assert.equal(r2.objects.size, 2 * FILES.length);
  assert.deepEqual(roundOf(ONE), { event: 'photo_copies', site: ONE, copied: 2, waiting: 0, refused: {} });
});

test('a new site of projects runs its batch and waits until released', async (t) => {
  const { permit, collectProject, newProcess, client, downloads, rows } = await setUp(t);
  await permit(ONE);
  await client.execute('DELETE FROM photo_copy_sites');
  await collectProject(ONE, ['front']);

  await newProcess({ checkedUntil: '' }).run();
  assert.deepEqual(await rows('SELECT domain, batch_result FROM photo_copy_sites'), [[ONE, 'passed']]);
  await collectProject(ONE, ['front', 'pool'], 1);
  await newProcess({ checkedUntil: '' }).run();

  assert.deepEqual(downloads.map(({ url }) => url), [urlOf(ONE, 'front')]);
});

test('a project without a permission for copies is never downloaded', async (t) => {
  const { permit, collectProject, newProcess, downloads, recordsPath } = await setUp(t);
  await permit(ONE);
  await collectProject(ONE, ['front']);
  await collectProject(TWO, ['pool']);
  writeFileSync(recordsPath, JSON.stringify([{ ...recordOf(ONE), photoCopies: false }]));

  await newProcess().run();

  assert.deepEqual(downloads, []);
});

test('a permission withdrawn for the site of projects deletes its copies and no copy of a home', async (t) => {
  const { permit, collectPage, collectProject, newProcess, rows, shown, shownOfProjects, downloads, r2 } = await setUp(t);
  await permit(ONE, TWO);
  await collectPage(ONE, ['front', 'kitchen']);
  await collectProject(TWO, ['pool']);
  await newProcess().run();
  const copies = await rows(`SELECT * FROM photo_copies WHERE domain = '${ONE}' ORDER BY copy_id`);
  const before = await shown();

  await permit(ONE);
  await newProcess().run();

  assert.deepEqual(await shownOfProjects(), {});
  assert.deepEqual(await rows('SELECT * FROM photo_copies ORDER BY copy_id'), copies);
  assert.deepEqual(await shown(), before);
  assert.deepEqual([downloads.length, r2.objects.size], [3, 2 * FILES.length]);
});

test('a photo of a project taken down loses its copy, and a home with the same id and photo keeps it', async (t) => {
  const { permit, collectPage, collectProject, projectPhotos, newProcess, shown, clock, downloads, deletedFiles, r2 } = await setUp(t);
  await permit(ONE);
  await collectPage(ONE, ['shared'], 0, null, 'same');
  await collectProject(ONE, ['shared', 'pool', 'patio'], 0, 'same');
  await newProcess().run();
  const before = await shown();
  const code = `${ONE}:same`;

  await projectPhotos.takeDownPhoto(code, urlOf(ONE, 'pool'), new Date(clock.now));
  await newProcess().run();
  assert.equal(r2.objects.size, 2 * FILES.length);
  await projectPhotos.takeDownProject(code, new Date(clock.now));
  await collectProject(ONE, ['shared', 'pool', 'patio'], 1, 'same');
  await newProcess().run();

  assert.deepEqual(await shown(), before);
  assert.deepEqual([downloads.length, r2.objects.size], [3, FILES.length]);
  assert.deepEqual(deletedFiles().filter((path) => path.includes(String(before[urlOf(ONE, 'shared')]))), []);
});

test('a home taken down keeps the copy that a project with the same id still uses', async (t) => {
  const { permit, collectPage, collectProject, photos, newProcess, rows, shownOfProjects, clock, deletedFiles } = await setUp(t);
  await permit(ONE);
  await collectPage(ONE, ['shared'], 0, null, 'same');
  await collectProject(ONE, ['shared'], 0, 'same');
  await newProcess().run();
  const before = await shownOfProjects();
  const [[home]] = await rows('SELECT home_id FROM homes');

  await photos.takeDownHome(String(home), new Date(clock.now));
  await newProcess().run();

  assert.deepEqual([await shownOfProjects(), deletedFiles()], [before, []]);
});

test('a project loses its files once its site was read for over 15 days without it, and not while the site is not read', async (t) => {
  const { permit, collectProject, newProcess, clock, rows, deletedFiles } = await setUp(t);
  await permit(ONE);
  await collectProject(ONE, ['front']);
  await newProcess().run();

  clock.now += 20 * DAY_MS;
  await newProcess().run();
  assert.deepEqual(deletedFiles(), []);

  await collectProject(ONE, ['pool'], 0, 'another');
  await newProcess().run();

  assert.deepEqual(await rows('SELECT photo_key, state FROM photo_copies'), [['pool', 'copied']]);
});

test('a photo of a project taken down right before its download is not copied', async (t) => {
  const { permit, collectProject, projectPhotos, newProcess, downloads, site, clock, states } = await setUp(t);
  await permit(ONE);
  await collectProject(ONE, ['front', 'pool']);
  const takedowns: Promise<unknown>[] = [];
  site.statusOf = () => {
    takedowns.push(projectPhotos.takeDownPhoto(`${ONE}:tower`, urlOf(ONE, 'pool'), new Date(clock.now)));
    return 200;
  };

  await newProcess().run();
  await Promise.all(takedowns);

  assert.deepEqual(downloads.map(({ url }) => url), [urlOf(ONE, 'front')]);
  assert.deepEqual(await states(), ['copied']);
});

test('the migration for project photos leaves every copy of a home as it was', async (t) => {
  const before18 = MIGRATIONS.filter(({ version }) => version < 18);
  const { client, permit, collectPage, newProcess, rows, downloads, r2, shown } = await setUp(t, undefined, before18);
  const copyId = '0123456789abcdef0123456789abcdef';
  await permit(ONE);
  await collectPage(ONE, ['front']);
  await client.execute({
    sql: "INSERT INTO photo_copies (copy_id, domain, photo_key, state, bytes, changed_at) VALUES (?, ?, 'front', 'copied', 9, ?)",
    args: [copyId, ONE, day(-3)],
  });
  const readCopies = () => rows('SELECT copy_id, domain, photo_key, state, bytes, changed_at FROM photo_copies');
  const copies = await readCopies();

  await migrate(client, MIGRATIONS);
  await newProcess().run();

  assert.deepEqual(await readCopies(), copies);
  assert.deepEqual(await shown(), { [urlOf(ONE, 'front')]: copyId });
  assert.deepEqual([downloads, r2.requests.filter(({ method }) => method !== 'GET')], [[], []]);
});

const LOOKS = 'SELECT photo_key, phash, dhash, hash_state FROM photo_copies ORDER BY photo_key';
const WITHOUT_LOOKS = 'UPDATE photo_copies SET phash = NULL, dhash = NULL, hash_state = NULL';

test('a new copy is stored with its hash, and a plain picture without one', async (t) => {
  const { permit, collectPage, newProcess, site, rows } = await setUp(t);
  await permit(ONE);
  await collectPage(ONE, ['front']);
  await newProcess().run();
  assert.deepEqual(await rows(LOOKS), [['front', null, null, 'plain']]);

  site.picture = await inventedPicture(1);
  await collectPage(ONE, ['front', 'kitchen']);
  await newProcess().run();

  const [, [, phash, dhash, state]] = await rows(LOOKS);
  assert.match(`${phash} ${dhash} ${state}`, /^[0-9a-f]{16} [0-9a-f]{16} made$/);
});

test('copies stored before the hashes get the same hash from R2, some at every pass, and no site is asked', async (t) => {
  const { permit, collectPage, newProcess, site, rows, client, downloads, r2, lines } = await setUp(t);
  site.picture = await inventedPicture(1);
  await permit(ONE);
  await collectPage(ONE, ['front', 'kitchen', 'pool']);
  await newProcess().run();
  const looks = await rows(LOOKS);
  const asked = downloads.length;
  await client.execute(WITHOUT_LOOKS);
  const waiting = async () => (await rows('SELECT count(*) FROM photo_copies WHERE hash_state IS NULL'))[0][0];

  await newProcess({ hashesPerPass: 2 }).run();
  assert.equal(await waiting(), 1);
  await newProcess({ hashesPerPass: 2 }).run();

  assert.deepEqual(await rows(LOOKS), looks);
  assert.equal(downloads.length, asked);
  const read = r2.requests.filter(({ method }) => method === 'GET').map(({ path }) => path.split('/').at(-1));
  assert.deepEqual(read, ['320.webp', '320.webp', '320.webp']);
  assert.ok(lines.includes('{"event":"picture_hashes","hashed":2}'));
});

test('a file that is missing or broken in R2 is not read again', async (t) => {
  const { permit, collectPage, newProcess, rows, client, r2 } = await setUp(t);
  await permit(ONE);
  await collectPage(ONE, ['front', 'kitchen']);
  await newProcess().run();
  await client.execute(WITHOUT_LOOKS);
  const [missing, broken] = [...r2.objects.keys()].filter((path) => path.endsWith('/320.webp'));
  r2.objects.delete(missing);
  r2.objects.set(broken, { bytes: Buffer.from('not a picture') });

  await newProcess().run();
  const requests = r2.requests.length;
  await newProcess().run();

  assert.deepEqual((await rows(LOOKS)).map(([, , , state]) => state), ['unreadable', 'unreadable']);
  assert.equal(r2.requests.length, requests);
});

test('an R2 that cannot be read stops no download, and the hashes are made at the next pass', async (t) => {
  const { permit, collectPage, newProcess, rows, client, r2, lines } = await setUp(t);
  await permit(ONE);
  await collectPage(ONE, ['front']);
  await newProcess().run();
  await client.execute(WITHOUT_LOOKS);
  await collectPage(ONE, ['front', 'kitchen']);
  r2.answers.statusOf = (path, method) => (method === 'GET' && path.endsWith('/320.webp') ? 500 : 200);

  await newProcess().run();
  assert.deepEqual(await rows(LOOKS), [['front', null, null, null], ['kitchen', null, null, 'plain']]);
  assert.ok(lines.some((line) => line.startsWith('Stored copies are hashed again at the next pass:')));

  r2.answers.statusOf = () => 200;
  await newProcess().run();
  assert.deepEqual((await rows(LOOKS)).map(([, , , state]) => state), ['plain', 'plain']);
});
