import assert from 'node:assert/strict';
import { test, TestContext } from 'node:test';
import type { Client } from '@libsql/client';
import { runMatchHomesCli } from '../src/match-homes-cli';
import { TursoMatchStore } from '../src/turso/match-store';
import { addAdvert, addCopy, emptyDatabase } from './match-database';

const TURSO = { url: ':memory:', authToken: '' };
const ONE = 'one.example.test';
const TWO = 'two.example.test';
const TABLES = ['homes', 'home_sources', 'listing_photos', 'sqlite_schema'];

const contents = (client: Client) => Promise.all(TABLES.map(async (table) => (await client.execute(`SELECT * FROM ${table}`)).rows));

async function setUp(t: TestContext) {
  const client = await emptyDatabase(t);
  const secret = { address: 'Calle Inventada 123', address_key: 'secret-fingerprint' };
  await addAdvert(client, ONE, 'secret-a', secret, ['k1', 'k2']);
  await addAdvert(client, TWO, 'secret-b', secret, ['k1', 'k2']);
  await addAdvert(client, ONE, 'secret-c', { operation: 'sale' }, ['k3']);
  await addAdvert(client, TWO, 'secret-d', { operation: 'sale' }, ['k3']);
  await addAdvert(client, ONE, 'secret-e', { bathrooms: 1 }, ['k4']);
  await addAdvert(client, TWO, 'secret-f', { bathrooms: 2 }, ['k4']);

  const lines: string[] = [];
  const close = t.mock.fn();
  const openStore = t.mock.fn(() => ({ store: new TursoMatchStore(client), close }));
  const cli = (...args: string[]) => runMatchHomesCli(args, TURSO, openStore, (line) => lines.push(line));
  return { client, lines, close, openStore, cli };
}

test('report prints counts only and changes nothing', async (t) => {
  const { client, lines, close, cli } = await setUp(t);
  const before = await contents(client);

  await cli('report');

  assert.deepEqual(lines.slice(0, lines.indexOf('')), [
    'Homes for rent: 4 active',
    'Pictures used by several homes of one site, so they prove nothing: 0',
    'Pairs on different sites with the same photo file name: 2 (with equal facts: 2)',
    '- with the same file name and photo host: 2 (with equal facts: 2)',
    'Of the pairs with the same file and host:',
    '- contradict each other: 1 of 2 (50.0%)',
    '  - bathrooms: 1',
    '- have equal facts but contradict another: 1 of 2 (50.0%)',
    '  - bathrooms: 1',
    '- state a different rent or price (not a contradiction): 0',
    'Rule same-file:',
    '- pairs left out, a home has several possible partners: 0',
    '- pairs left out, another home of the group does not agree: 0',
    '- pairs it would join: 1',
    `  - ${ONE} + ${TWO}: 1`,
    '- repeated homes it would hide: 1',
  ]);
  assert.ok(lines.includes('Homes for sale: 2 active'));
  assert.doesNotMatch(lines.join('\n'), /secret|https?:|Inventad|photos\.example|k\d/);
  assert.deepEqual(await contents(client), before);
  assert.equal(close.mock.callCount(), 1);
});

test('report works on a database without homes', async (t) => {
  const client = await emptyDatabase(t);
  const lines: string[] = [];
  const openStore = () => ({ store: new TursoMatchStore(client), close: () => {} });
  await runMatchHomesCli(['report'], TURSO, openStore, (line) => lines.push(line));
  assert.ok(lines.includes('- contradict each other: 0 of 0 (0.0%)'));
});

test('sample prints the codes and links of the pairs of one offer and changes nothing', async (t) => {
  const { client, lines, cli } = await setUp(t);
  const before = await contents(client);

  await cli('sample', '--rule', 'same-file', '--count', '100', '--offer', 'rent');

  assert.deepEqual(lines, [
    '1. rent, same pictures: 2',
    `   secret-a https://${ONE}/secret-a`,
    `   secret-b https://${TWO}/secret-b`,
    '1 of 1 pairs. Nothing was changed.',
  ]);
  assert.deepEqual(await contents(client), before);
});

test('sample takes at most the asked number, from both offers by default', async (t) => {
  const { lines, cli } = await setUp(t);

  await cli('sample', '--rule', 'same-file', '--count', '1');

  assert.equal(lines.length, 4);
  assert.equal(lines[3], '1 of 2 pairs. Nothing was changed.');
});

async function setUpLooks(t: TestContext) {
  const given = await setUp(t);
  const { client } = given;
  for (const [site, homeId, host] of [[ONE, 'look-a', 'photos.example.com'], [TWO, 'look-b', 'other.example.com']]) {
    const keys = ['x', 'y'].map((name) => `${homeId}-${name}`);
    await addAdvert(client, site, homeId, { area_m2: 71 }, keys, host);
    await addCopy(client, site, keys[0], { phash: '0f'.repeat(8), dhash: '0f'.repeat(8) });
    await addCopy(client, site, keys[1], { phash: 'f0f0f0f000000000', dhash: 'f0f0f0f000000000' });
  }
  await addCopy(client, ONE, 'k1');
  return given;
}

test('report counts what the rules by look would join, and sample shows those pairs', async (t) => {
  const { client, lines, cli } = await setUpLooks(t);
  const before = await contents(client);

  await cli('report');

  const byLook = lines.slice(lines.indexOf('Homes for rent, by look:'));
  assert.deepEqual(byLook.slice(0, 13), [
    'Homes for rent, by look:',
    '- pictures used in several districts, so they prove nothing: 0',
    '- homes with equal facts on another site, and how many have at least 1, 2 and 3 hashed pictures on both sides:',
    `  - ${ONE} on ${TWO}: 3 (1, 1, 0)`,
    `  - ${TWO} on ${ONE}: 3 (1, 1, 0)`,
    'Rule same-picture, on top of same-file:',
    '- pairs with enough pictures in common: 2',
    '- contradict each other: 0 of 2 (0.0%)',
    '- of those pairs, the ones that same-file does not prove: 1',
    '- of these, contradict each other: 0 of 1 (0.0%)',
    '- pairs left out, a home has several possible partners: 0',
    '- pairs left out, another home of the group does not agree: 0',
    '- pairs it would join: 1',
  ]);
  assert.ok(lines.includes('- stored copies still without a hash: 1'));
  assert.ok(lines.some((line) => line.startsWith('- at most 12: known ')));
  assert.doesNotMatch(lines.join('\n'), /secret|look-|https?:|Inventad|photos\.example|k\d/);

  lines.length = 0;
  await cli('sample', '--rule', 'same-picture', '--count', '100');
  assert.deepEqual(lines, [
    '1. rent, same pictures: 2',
    `   look-a https://${ONE}/look-a`,
    `   look-b https://${TWO}/look-b`,
    '1 of 1 pairs. Nothing was changed.',
  ]);
  assert.deepEqual(await contents(client), before);
});

const VIEWS = ['encaja_homes_v1', 'encaja_sales_v1', 'encaja_home_photos_v1', 'encaja_home_adverts_v1', 'encaja_home_codes_v1'];

async function setUpVisible(t: TestContext) {
  const given = await setUp(t);
  const { client } = given;
  const now = new Date().toISOString();
  await client.batch([
    { sql: 'UPDATE homes SET last_seen_at = ?', args: [now] },
    { sql: 'UPDATE home_sources SET last_seen_at = ?', args: [now] },
    "INSERT INTO home_source_searches (domain, listing_id, search) SELECT domain, listing_id, 'invented' FROM home_sources",
    "INSERT INTO search_permissions (search, starts_on, ends_on) VALUES ('invented', '2020-01-01', '2099-12-31')",
    "INSERT INTO photo_permissions (search, starts_on, ends_on) VALUES ('invented', '2020-01-01', '2099-12-31')",
  ]);
  const views = async () =>
    (await client.batch(VIEWS.map((view) => `SELECT * FROM ${view} ORDER BY code`))).map(({ rows }) => rows.map((row) => ({ ...row })));
  const hidden = async () =>
    (await client.execute('SELECT code FROM encaja_home_codes_v1 ORDER BY code')).rows.map(({ code }) => code);
  return { ...given, views, hidden };
}

test('apply joins the pairs of the rule, and undo --all leaves the views as before', async (t) => {
  const { cli, lines, views, hidden } = await setUpVisible(t);
  const before = await views();

  await cli('apply', '--rule', 'same-file');
  assert.equal(lines[0], 'Joined 2 pairs and separated 0.');
  assert.deepEqual(await hidden(), ['secret-b', 'secret-d']);
  assert.deepEqual((await views()).map((rows) => rows.length), [3, 1, 5, 6, 2]);

  await cli('undo', '--all');
  assert.equal(lines.at(-1), 'Undid 2 joins.');
  assert.deepEqual(await views(), before);
});

test('undo --run undoes only the joins of that run', async (t) => {
  const { client, cli, lines, hidden } = await setUpVisible(t);
  await cli('apply', '--rule', 'same-file');
  await client.execute("UPDATE home_joins SET run_id = 'earlier-run' WHERE home_a = 'secret-c'");
  const run = lines[1].split(' ').at(-1) ?? '';

  await cli('undo', '--run', run);

  assert.equal(lines.at(-1), 'Undid 1 joins.');
  assert.deepEqual(await hidden(), ['secret-d']);
});

test('apart separates two homes for good, in any order of the codes', async (t) => {
  const { cli, hidden } = await setUpVisible(t);
  await cli('apply', '--rule', 'same-file');

  await cli('apart', 'secret-b', 'secret-a');
  assert.deepEqual(await hidden(), ['secret-d']);
  await cli('apply', '--rule', 'same-file');
  assert.deepEqual(await hidden(), ['secret-d']);
  await assert.rejects(cli('apart', 'secret-a', 'unknown'), /two different stored homes/);
});

test('arguments that are not understood are refused before the database is opened', async (t) => {
  const { cli, openStore } = await setUp(t);
  const wrong = [
    [],
    ['apply'],
    ['apply', '--rule', 'other'],
    ['apply', '--rule', 'same-picture'],
    ['apply', '--rule', 'near-miss'],
    ['apply', '--rule', 'same-site'],
    ['undo'],
    ['undo', '--all', '--run', 'some-run'],
    ['apart', 'secret-a'],
    ['apart', 'secret-a', 'secret-b', 'secret-c'],
    ['toString'],
    ['report', '--all'],
    ['sample'],
    ['sample', '--rule', 'other', '--count', '5'],
    ['sample', '--rule', 'same-file', '--count', '0'],
    ['sample', '--rule', 'same-file', '--count', '5', '--offer', 'room'],
    ['sample', '--rule', 'same-file', '--count', '5', '--all'],
  ];

  for (const args of wrong) await assert.rejects(cli(...args), /Usage|Unknown option/, args.join(' '));
  assert.equal(openStore.mock.callCount(), 0);
});
