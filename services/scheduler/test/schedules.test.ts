import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import cron from 'node-cron';
import type { ScrapeSchedule } from '../src/types/schedule.types';

const SCHEDULES = join(__dirname, '../src/schedules');
const EVERY_12_HOURS = /^0 (\d+),(\d+) \* \* \*$/;

const shipped: ScrapeSchedule[] = readdirSync(SCHEDULES).map((file) =>
  JSON.parse(readFileSync(join(SCHEDULES, file), 'utf-8')),
);
const enabled = shipped.filter((schedule) => schedule.enabled);

test('only the Lima property plans are enabled', () => {
  const searches = Object.fromEntries(enabled.map(({ id, scrapeConfig }) => [id, scrapeConfig.baseUrl]));

  assert.deepEqual(searches, {
    'adondevivir-lima-12h': 'https://www.adondevivir.com/departamentos-en-alquiler-en-lima-provincia.html',
    'nexoinmobiliario-lima-12h': 'https://nexoinmobiliario.pe/departamentos',
    'properati-lima-12h': 'https://www.properati.com.pe/s/lima/alquiler',
    'roommatesperu-lima-12h': 'https://roommatesperu.com/',
    'roomver-lima-12h': 'https://www.roomver.com/pais/peru/',
    'urbania-lima-12h': 'https://urbania.pe/buscar/alquiler-de-propiedades-en-lima',
  });
  assert.deepEqual(shipped.filter((schedule) => !schedule.enabled).map(({ id }) => id), ['falabella-celulares-12h']);
});

test('the enabled plans run every 12 hours and never start together', () => {
  const starts = enabled.map(({ id, schedule }) => {
    assert.ok(cron.validate(schedule), id);
    const [, first, second] = schedule.match(EVERY_12_HOURS) ?? [];
    assert.equal(Number(second) - Number(first), 12, id);
    return first;
  });

  assert.equal(new Set(starts).size, enabled.length);
});

test('the enabled plans start at page 1 and keep the slowest shipped pace', () => {
  for (const { id, scrapeConfig } of enabled) {
    const { pagination, rateLimit, actions } = scrapeConfig;
    assert.equal(pagination?.startPage ?? 1, 1, id);
    assert.ok(rateLimit.delayBetweenPages >= 3000 && Number(rateLimit.delayBetweenBatches) >= 8000, id);
    assert.ok(Number(rateLimit.batchSize) <= 3, id);
    assert.equal(actions[0].url, '{{url}}', id);
  }
});
