import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { MATCH_RULES, type MatchMode } from '../src/services/match-homes';
import { MatchPass } from '../src/services/match-pass';
import { TursoMatchStore } from '../src/turso/match-store';
import { addAdvert, emptyDatabase } from './match-database';

const ONE = 'one.example.test';
const TWO = 'two.example.test';
const HOUR_MS = 60 * 60 * 1000;

async function setUp(t: TestContext, mode: MatchMode, photosOfB: string[] = ['front']) {
  const client = await emptyDatabase(t);
  await addAdvert(client, ONE, 'a', {}, ['front']);
  await addAdvert(client, TWO, 'b', { first_seen_at: '2026-01-03T00:00:00.000Z' }, photosOfB);
  const logged = t.mock.method(console, 'log', () => {});
  const pass = new MatchPass(new TursoMatchStore(client), { mode, rules: MATCH_RULES, intervalMs: HOUR_MS });
  t.after(() => pass.stop());
  const codes = async () =>
    (await client.execute('SELECT home_id, code FROM homes ORDER BY home_id')).rows.map((row) => [row.home_id, row.code]);
  const joins = async () => (await client.execute('SELECT home_a, home_b, rule, pictures, run_id FROM home_joins')).rows;
  const lines = () => logged.mock.calls.map(({ arguments: [line] }) => JSON.parse(String(line)));
  return { client, pass, codes, joins, lines };
}

test('homes are joined at the first pass after their photos arrive, and only once', async (t) => {
  const { client, pass, codes, joins, lines } = await setUp(t, 'apply', []);
  await pass.run();
  assert.deepEqual(await codes(), [['a', 'a'], ['b', 'b']]);

  await client.execute({
    sql: `INSERT INTO listing_photos (domain, listing_id, position, photo_key, url)
      VALUES (?, 'b', 1, 'front', 'https://photos.example.com/front.jpg')`,
    args: [TWO],
  });
  await pass.run();
  await pass.run();

  assert.deepEqual(await codes(), [['a', 'a'], ['b', 'a']]);
  const [, second, third] = lines();
  assert.deepEqual((await joins()).map((row) => ({ ...row })), [
    { home_a: 'a', home_b: 'b', rule: 'same-file', pictures: 1, run_id: second.runId },
  ]);
  assert.deepEqual(second, { event: 'home_matching', mode: 'apply', runId: second.runId, join: 1, separate: 0, hidden: 1 });
  assert.deepEqual([third.join, third.separate, third.hidden], [0, 0, 1]);
});

test('joined homes separate at the next pass when their bedrooms change, and not when the rent does', async (t) => {
  const { client, pass, codes, joins } = await setUp(t, 'apply');
  await pass.run();

  await client.execute("UPDATE homes SET price_amount = 2900 WHERE home_id = 'b'");
  await pass.run();
  assert.deepEqual(await codes(), [['a', 'a'], ['b', 'a']]);

  await client.execute("UPDATE homes SET bedrooms = 3 WHERE home_id = 'b'");
  await pass.run();
  assert.deepEqual(await codes(), [['a', 'a'], ['b', 'b']]);
  assert.equal((await joins()).length, 0);
});

test('a delisted home keeps its group, and a home that became a room leaves it', async (t) => {
  const { client, pass, codes } = await setUp(t, 'apply');
  await pass.run();

  await client.batch([
    "UPDATE homes SET active = 0 WHERE home_id = 'a'",
    "UPDATE home_sources SET active = 0 WHERE home_id = 'a'",
  ]);
  await pass.run();
  assert.deepEqual(await codes(), [['a', 'a'], ['b', 'a']]);

  await client.execute("UPDATE homes SET rental_unit = 'private_room', bedrooms = NULL WHERE home_id = 'b'");
  await pass.run();
  assert.deepEqual(await codes(), [['a', 'a'], ['b', 'b']]);
});

test('report writes nothing and logs what it would do', async (t) => {
  const { pass, codes, joins, lines } = await setUp(t, 'report');

  await pass.run();

  assert.deepEqual([await codes(), (await joins()).length], [[['a', 'a'], ['b', 'b']], 0]);
  assert.deepEqual(lines().map(({ mode, join }) => [mode, join]), [['report', 1]]);
});

test('off never reads the database, and the other modes start at once', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const startedIn = async (mode: MatchMode) => {
    const { pass } = await setUp(t, mode);
    const run = t.mock.method(pass, 'run', async () => {});
    pass.start();
    t.mock.timers.tick(HOUR_MS);
    return run.mock.callCount();
  };

  assert.deepEqual([await startedIn('off'), await startedIn('report'), await startedIn('apply')], [0, 2, 2]);
});
