import assert from 'node:assert/strict';
import { test, TestContext } from 'node:test';
import type { Client } from '@libsql/client';
import { runMatchHomesCli } from '../src/match-homes-cli';
import { TursoMatchStore } from '../src/turso/match-store';
import { addAdvert, emptyDatabase } from './match-database';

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

test('arguments that are not understood are refused before the database is opened', async (t) => {
  const { cli, openStore } = await setUp(t);
  const wrong = [
    [],
    ['apply'],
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
