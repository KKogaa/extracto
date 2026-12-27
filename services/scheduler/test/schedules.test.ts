import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { mock, test } from 'node:test';
import cron from 'node-cron';
import { ApiClientService } from '../src/services/api-client.service';
import { ExecutorService } from '../src/services/executor.service';
import type { CollectionPage, PageRequest, ScrapeSchedule } from '../src/types/schedule.types';

const SCHEDULES = join(__dirname, '../src/schedules');
const LIMA_DISTRICTS = 43;
const MOST_PAGES_OF_A_SEARCH = 10;
const SLOWEST_PAGE_SECONDS = 33;
const DAY_SECONDS = 24 * 60 * 60;
const WEEK_SECONDS = 7 * DAY_SECONDS;
const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];
const CRON_SCHEDULE = /^(\d+) (\d+(?:,\d+)*) \* \* (\*|\d+(?:,\d+)*)$/;
const SALE_PAGE_CAPS = new Map([
  ['urbania-lima-sales', 5],
  ['adondevivir-lima-sales', 5],
  ['properati-lima-sales', 10],
]);

const shipped: ScrapeSchedule[] = readdirSync(SCHEDULES).map((file) =>
  JSON.parse(readFileSync(join(SCHEDULES, file), 'utf-8')),
);
const propertyPlans = shipped.filter(({ id }) => id !== 'falabella-celulares-12h');
const byId = Object.fromEntries(shipped.map((schedule) => [schedule.id, schedule.scrapeConfig]));

const submissions = async (schedule: ScrapeSchedule) => {
  const submit = mock.method(ApiClientService.prototype, 'submitScrapeJob', async () => ({ success: true, jobId: 'job-test' }));
  const log = mock.method(console, 'log', () => {});
  const { scrapeConfig } = schedule;
  const rateLimit = { ...scrapeConfig.rateLimit, delayBetweenPages: 0, delayBetweenBatches: 0, batchSize: Infinity };

  await new ExecutorService().executeSchedule({ ...schedule, scrapeConfig: { ...scrapeConfig, rateLimit } });

  log.mock.restore();
  submit.mock.restore();
  return submit.mock.calls.flatMap(({ arguments: args }) => {
    const [url, , , collection, nextPages] = args as unknown as [
      string,
      unknown,
      unknown,
      CollectionPage,
      PageRequest[] | undefined,
    ];
    return [{ url, ...collection }, ...(nextPages ?? []).map((page) => ({ url: page.url, ...page.collection }))];
  });
};
const urlsOf = async (id: string) => (await submissions(shipped.find((schedule) => schedule.id === id)!)).map(({ url }) => url);

test('only Urbania, Adondevivir, Properati, Roomver, RoommatesPeru and Nexo Inmobiliario are enabled', () => {
  const idsWhere = (enabled: boolean) => shipped.filter((schedule) => schedule.enabled === enabled).map(({ id }) => id).sort();

  assert.deepEqual(idsWhere(true), [
    'adondevivir-lima-24h',
    'nexoinmobiliario-lima-weekly',
    'properati-lima-24h',
    'roommatesperu-lima-12h',
    'roomver-lima-24h',
    'urbania-lima-24h',
  ]);
  assert.deepEqual(idsWhere(false), [
    'adondevivir-lima-sales',
    'falabella-celulares-12h',
    'properati-lima-sales',
    'urbania-lima-sales',
  ]);
});

test('the Nexo Inmobiliario plan runs once a week, on Sunday at 18:00', () => {
  assert.equal(shipped.find(({ id }) => id === 'nexoinmobiliario-lima-weekly')?.schedule, '0 18 * * 0');
});

test('sale plans stay within their page limits', async () => {
  for (const [id, maxPages] of SALE_PAGE_CAPS) {
    const schedule = shipped.find((entry) => entry.id === id)!;
    const pages = await submissions(schedule);
    const perSearch = Map.groupBy(pages, ({ search }) => search);

    assert.equal(schedule.enabled, false, id);
    assert.ok(pages.every(({ page }) => page <= maxPages), id);
    assert.ok([...perSearch.values()].every(({ length }) => length <= maxPages), id);
  }
});

test('no plan goes past page 10 of a search', async () => {
  for (const schedule of shipped) {
    const pages = await submissions(schedule);
    const perSearch = Map.groupBy(pages, ({ search }) => search);

    assert.ok(pages.length > 0, schedule.id);
    assert.ok(pages.every(({ page }) => page <= MOST_PAGES_OF_A_SEARCH), schedule.id);
    assert.ok([...perSearch.values()].every(({ length }) => length <= MOST_PAGES_OF_A_SEARCH), schedule.id);
  }
});

test('each site is searched by district, without repeating one or leaving a slot unfilled', async () => {
  const searchesOf = (id: string) => byId[id].searches ?? [];
  for (const id of [
    'urbania-lima-24h',
    'adondevivir-lima-24h',
    'properati-lima-24h',
    'urbania-lima-sales',
    'adondevivir-lima-sales',
    'properati-lima-sales',
  ]) {
    assert.equal(new Set(searchesOf(id)).size, LIMA_DISTRICTS, id);
  }
  for (const schedule of propertyPlans) {
    const { searches = [] } = schedule.scrapeConfig;
    const urls = (await submissions(schedule)).map(({ url }) => url);

    assert.equal(new Set(searches).size, searches.length, schedule.id);
    assert.equal(new Set(urls).size, urls.length, schedule.id);
    assert.ok(urls.every((url) => !url.includes('{{')), schedule.id);
  }
});

test('each site gets the address of its own pages', async () => {
  const firstAndLast = async (id: string) => {
    const urls = await urlsOf(id);
    return [urls[0], urls[1], urls.at(-1)];
  };

  assert.deepEqual(await firstAndLast('urbania-lima-24h'), [
    'https://urbania.pe/buscar/alquiler-de-casas-o-departamentos-o-habitaciones-en-ancon--lima--lima',
    'https://urbania.pe/buscar/alquiler-de-casas-o-departamentos-o-habitaciones-en-ancon--lima--lima?page=2',
    'https://urbania.pe/buscar/alquiler-de-casas-o-departamentos-o-habitaciones-en-villa-maria-del-triunfo--lima--lima?page=10',
  ]);
  assert.deepEqual(await firstAndLast('adondevivir-lima-24h'), [
    'https://www.adondevivir.com/departamentos-en-alquiler-en-ancon.html',
    'https://www.adondevivir.com/departamentos-en-alquiler-en-ancon-pagina-2.html',
    'https://www.adondevivir.com/departamentos-en-alquiler-en-villa-maria-del-triunfo-pagina-10.html',
  ]);
  assert.deepEqual(await firstAndLast('properati-lima-24h'), [
    'https://www.properati.com.pe/s/ancon/alquiler?propertyType=apartment%2Chouse%2Croom',
    'https://www.properati.com.pe/s/ancon/alquiler/2?propertyType=apartment%2Chouse%2Croom',
    'https://www.properati.com.pe/s/villa-maria-del-triunfo/alquiler/10?propertyType=apartment%2Chouse%2Croom',
  ]);
  assert.deepEqual(await firstAndLast('roomver-lima-24h'), [
    'https://www.roomver.com/distrito/ate/',
    'https://www.roomver.com/distrito/ate/page/2/',
    'https://www.roomver.com/distrito/villa-maria-del-triunfo/page/10/',
  ]);
  assert.deepEqual(await firstAndLast('nexoinmobiliario-lima-weekly'), [
    'https://nexoinmobiliario.pe/departamentos/ancon',
    'https://nexoinmobiliario.pe/departamentos/ate',
    'https://nexoinmobiliario.pe/departamentos/surquillo',
  ]);
  assert.deepEqual(await firstAndLast('urbania-lima-sales'), [
    'https://urbania.pe/buscar/venta-de-casas-o-departamentos-en-ancon--lima--lima',
    'https://urbania.pe/buscar/venta-de-casas-o-departamentos-en-ancon--lima--lima?page=2',
    'https://urbania.pe/buscar/venta-de-casas-o-departamentos-en-villa-maria-del-triunfo--lima--lima?page=5',
  ]);
  assert.deepEqual(await firstAndLast('adondevivir-lima-sales'), [
    'https://www.adondevivir.com/departamentos-en-venta-en-ancon.html',
    'https://www.adondevivir.com/departamentos-en-venta-en-ancon-pagina-2.html',
    'https://www.adondevivir.com/departamentos-en-venta-en-villa-maria-del-triunfo-pagina-5.html',
  ]);
  assert.deepEqual(await firstAndLast('properati-lima-sales'), [
    'https://www.properati.com.pe/s/ancon/venta?propertyType=apartment%2Chouse',
    'https://www.properati.com.pe/s/ancon/venta/2?propertyType=apartment%2Chouse',
    'https://www.properati.com.pe/s/villa-maria-del-triunfo/venta/10?propertyType=apartment%2Chouse',
  ]);
  assert.deepEqual(await urlsOf('roommatesperu-lima-12h'), ['https://roommatesperu.com/buscar']);
});

test('no plan asks for a sort order', async () => {
  const urls = (await Promise.all(propertyPlans.map(({ id }) => urlsOf(id)))).flat();

  assert.deepEqual(urls.filter((url) => /[?&]sort=|ordenado-por/.test(url)), []);
});

test('each run of a property plan ends before the next one starts, on every day of the week, also with every plan on', async () => {
  const runsOf = async (schedule: ScrapeSchedule) => {
    assert.ok(cron.validate(schedule.schedule), schedule.id);
    const [, minuteText, hoursText, daysText] = schedule.schedule.match(CRON_SCHEDULE) ?? assert.fail(schedule.id);
    const minute = Number(minuteText);
    const hours = hoursText.split(',').map(Number);
    const days = daysText === '*' ? ALL_DAYS : daysText.split(',').map(Number);
    const seconds = (await submissions(schedule)).length * SLOWEST_PAGE_SECONDS;
    return days.flatMap((day) =>
      hours.map((hour) => {
        const start = day * DAY_SECONDS + (hour * 60 + minute) * 60;
        return { id: schedule.id, start, end: start + seconds };
      }),
    );
  };
  const runs = (await Promise.all(propertyPlans.map(runsOf))).flat().sort((one, other) => one.start - other.start);

  runs.forEach(({ id, end }, index) => {
    const next = runs[index + 1] ?? { ...runs[0], start: runs[0].start + WEEK_SECONDS };
    assert.ok(end <= next.start, `${id} ends after ${next.id} starts`);
  });
});

test('the property plans start at page 1 and keep the slowest shipped pace', () => {
  for (const { id, scrapeConfig } of propertyPlans) {
    const { pagination, rateLimit, actions } = scrapeConfig;
    assert.equal(pagination?.startPage ?? 1, 1, id);
    assert.ok(rateLimit.delayBetweenPages >= 3000 && Number(rateLimit.delayBetweenBatches) >= 8000, id);
    assert.ok(Number(rateLimit.batchSize) <= 3, id);
    assert.equal(actions[0].url, '{{url}}', id);
  }
});

test('Urbania, Adondevivir and Roomver do not wait for the network to be idle before reading a page', () => {
  for (const id of [
    'urbania-lima-24h',
    'adondevivir-lima-24h',
    'roomver-lima-24h',
    'urbania-lima-sales',
    'adondevivir-lima-sales',
  ]) {
    assert.deepEqual(
      byId[id].actions.slice(0, 2),
      [
        { type: 'navigate', url: '{{url}}', waitUntil: 'domcontentloaded', timeout: 30000 },
        { type: 'waitForTimeout', timeout: 3000 },
      ],
      id,
    );
  }
});
