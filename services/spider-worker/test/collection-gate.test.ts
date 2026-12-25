import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { CollectionGate } from '../src/permissions/collection-gate';
import type { RobotsReading } from '../src/robots/robots-reader';
import { parseRobots } from '../src/robots/robots-rules';

const directory = mkdtempSync(join(tmpdir(), 'gate-'));
const record = { source: 'site.test', collect: ['/rentals'], startDate: '2000-01-01', endDate: '2999-12-31' };
let files = 0;

after(() => rmSync(directory, { recursive: true, force: true }));

function gateFor(reading: RobotsReading, ...records: object[]) {
  const recordsPath = join(directory, `${(files += 1)}.json`);
  writeFileSync(recordsPath, JSON.stringify(records));
  const asked: string[] = [];
  const robots = {
    read: async (origin: string) => {
      asked.push(origin);
      return reading;
    },
  };
  return { gate: new CollectionGate(recordsPath, robots, 60), asked };
}

const robots = (...lines: string[]): RobotsReading => ({
  rules: parseRobots(['User-agent: *', ...lines].join('\n'), 'extracto'),
});
const rental = 'https://site.test/rentals/1';
const wanted = () => true;

test('does not ask for robots.txt without permission', async () => {
  const { gate, asked } = gateFor(robots(), record);

  assert.equal(await gate.refusal(['https://other.test/rentals']), 'No permission record for other.test');
  assert.equal(await gate.refusal([rental, 'https://site.test/sales']), 'Permission for site.test does not cover /sales');
  assert.deepEqual(asked, []);
});

test('refuses when the permission ends while robots.txt is read', async () => {
  const recordsPath = join(directory, 'ending.json');
  writeFileSync(recordsPath, JSON.stringify([record]));
  const read = async () => {
    writeFileSync(recordsPath, JSON.stringify([{ ...record, withdrawnDate: '2000-01-02' }]));
    return robots();
  };

  assert.equal(
    await new CollectionGate(recordsPath, { read }, 60).refusal([rental]),
    'Permission for site.test was withdrawn on 2000-01-02',
  );
});

test('refuses a path that robots.txt disallows, the query included', async () => {
  const { gate, asked } = gateFor(robots('Disallow: /rentals/closed', 'Disallow: /*?sort='), record);

  assert.equal(await gate.refusal([rental]), undefined);
  assert.equal(
    await gate.refusal([rental, 'https://site.test/rentals/closed']),
    'robots.txt of site.test disallows /rentals/closed',
  );
  assert.equal(await gate.refusal([`${rental}?sort=price`]), 'robots.txt of site.test disallows /rentals/1');
  assert.ok(asked.every((origin) => origin === 'https://site.test'));
});

test('refuses a site whose robots.txt cannot be read, even with an exception for all of it', async () => {
  const { gate } = gateFor({ unreadable: 'HTTP status 503' }, { ...record, robotsExceptions: ['/'] });

  assert.equal(await gate.refusal([rental]), 'robots.txt of site.test cannot be read: HTTP status 503');
});

test('allows a disallowed path that the record names as an exception, and only that path', async () => {
  const { gate } = gateFor(robots('Disallow: /'), { ...record, robotsExceptions: ['/rentals/feed'] });

  assert.equal(await gate.refusal(['https://site.test/rentals/feed/1']), undefined);
  assert.equal(await gate.refusal([rental]), 'robots.txt of site.test disallows /rentals/1');
  assert.equal(
    await gate.refusal(['https://site.test/rentals/feeds']),
    'robots.txt of site.test disallows /rentals/feeds',
  );
});

test('does not let an exception widen what the record permits', async () => {
  const { gate } = gateFor(robots('Disallow: /'), { ...record, robotsExceptions: ['/sales'] });

  assert.equal(await gate.refusal(['https://site.test/sales']), 'Permission for site.test does not cover /sales');
});

test('takes an exception only from an active record that covers the path itself', async () => {
  const expired = { ...record, endDate: '2000-12-31', robotsExceptions: ['/rentals'] };
  const elsewhere = { ...record, collect: ['/sales'], robotsExceptions: ['/rentals'] };
  const { gate } = gateFor(robots('Disallow: /'), record, expired, elsewhere);

  assert.equal(await gate.refusal([rental]), 'robots.txt of site.test disallows /rentals/1');
});

test('refuses a crawl delay longer than the worker waits, even with an exception', async () => {
  const exception = { ...record, robotsExceptions: ['/'] };

  assert.equal(await gateFor(robots('Crawl-delay: 60'), exception).gate.refusal([rental]), undefined);
  assert.equal(
    await gateFor(robots('Crawl-delay: 61'), exception).gate.refusal([rental]),
    'robots.txt of site.test asks for 61 s between pages, more than the worker waits',
  );
});

test('spaces the turns of one host and leaves other hosts alone', async () => {
  const { gate } = gateFor(robots('Crawl-delay: 0.2'));
  const started = performance.now();
  const turn = async (url: string) => {
    await gate.waitTurn(url, wanted);
    return performance.now() - started;
  };

  const [first, second, third, other] = await Promise.all([
    turn(rental),
    turn('https://site.test:8443/rentals/2'),
    turn(rental),
    turn('https://other.test/'),
  ]);

  assert.ok(first < 150 && other < 150);
  assert.ok(second >= 190 && third >= 390, `${second}, ${third}`);
});

test('gives back a turn whose request is no longer wanted', async () => {
  const { gate } = gateFor(robots('Crawl-delay: 0.3'));
  let cancelled = false;
  const started = performance.now();
  await gate.waitTurn(rental, wanted);

  const unwanted = Array.from({ length: 5 }, () => gate.waitTurn(rental, () => !cancelled));
  const next = gate.waitTurn(rental, wanted);
  cancelled = true;

  assert.deepEqual(await Promise.all(unwanted), Array(5).fill(false));
  assert.equal(await next, true);
  const waited = performance.now() - started;
  assert.ok(waited >= 290 && waited < 550, String(waited));
});

test('does not wait when the site sets no crawl delay', async () => {
  const { gate } = gateFor(robots());
  const started = performance.now();

  await Promise.all(Array.from({ length: 20 }, () => gate.waitTurn(rental, wanted)));

  assert.ok(performance.now() - started < 150);
});
