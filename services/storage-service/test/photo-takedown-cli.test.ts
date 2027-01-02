import assert from 'node:assert/strict';
import { test, TestContext } from 'node:test';
import { runPhotoTakedownCli } from '../src/photo-takedown-cli';
import type { HomePhotos } from '../src/turso/photo-store';

const TURSO = { url: ':memory:', authToken: '' };
const SITE = 'one.example.test';
const PROJECT = `${SITE}:9001`;
const urlOf = (name: string) => `https://photos.example.com/${name}.jpg`;
const stored = ['one', 'two', 'three'].map((name) => ({ source: SITE, url: urlOf(name) }));
const HOME: HomePhotos = {
  stored,
  shown: stored.slice(0, 2).map((photo, index) => ({ ...photo, position: index + 1 })),
};

function setUp(t: TestContext) {
  const lines: string[] = [];
  const takeDownHome = t.mock.fn(async (_code: string, _takenDownAt: Date) => {});
  const takeDownPhoto = t.mock.fn(async (_code: string, _url: string, _takenDownAt: Date) => 1);
  const close = t.mock.fn();
  const store = {
    photosOfHome: async (code: string) => (['home', PROJECT].includes(code) ? HOME : null),
    takeDownHome,
    takeDownPhoto,
  };
  const cli = (...args: string[]) =>
    runPhotoTakedownCli(args, TURSO, () => ({ store, close }), (line) => lines.push(line));
  const writes = () => [
    ...takeDownHome.mock.calls.map(({ arguments: [code] }) => [code]),
    ...takeDownPhoto.mock.calls.map(({ arguments: [code, url] }) => [code, url]),
  ];
  return { cli, lines, writes, close, takeDownPhoto };
}

test('a home code takes down every photo, and a position takes down that one', async (t) => {
  const { cli, lines, writes, close } = setUp(t);

  await cli('home');
  await cli('home', '2');

  assert.deepEqual(writes(), [['home'], ['home', urlOf('two')]]);
  assert.deepEqual(lines, [
    'Every photo of the home was taken down: 3 addresses deleted.',
    'The photo copier deletes any stored copies within an hour.',
    'The photo at position 2 was taken down. The next photo has that position now.',
    'The photo copier deletes any stored copies within an hour.',
  ]);
  assert.equal(close.mock.callCount(), 2);
});

test('a photo that changed before it was taken down is reported as a failure', async (t) => {
  const { cli, lines, close, takeDownPhoto } = setUp(t);
  takeDownPhoto.mock.mockImplementationOnce(async () => 0);

  await assert.rejects(cli('home', '1'), /Nothing was taken down/);

  assert.deepEqual(lines, []);
  assert.equal(close.mock.callCount(), 1);
});

test('a dry run shows the photos and writes nothing', async (t) => {
  const { cli, lines, writes } = setUp(t);

  await cli('home', '--dry-run');
  await cli('home', '1', '--dry-run');

  assert.deepEqual(writes(), []);
  assert.deepEqual(lines, [
    ...['one', 'two', 'three'].map((name) => `${SITE} ${urlOf(name)}`),
    'Total: 3 photos would be taken down (nothing changed).',
    `${SITE} ${urlOf('one')}`,
    'Total: 1 photo would be taken down (nothing changed).',
  ]);
});

test('an unknown home or position is refused, writes nothing and closes the database', async (t) => {
  const { cli, writes, close } = setUp(t);

  await assert.rejects(cli('nowhere'), /Unknown home: nowhere/);
  await assert.rejects(cli('home', '3'), /no photo at position 3: it shows 2/);

  assert.deepEqual(writes(), []);
  assert.equal(close.mock.callCount(), 2);
});

test('arguments that are not understood are refused before the database is opened', async (t) => {
  const { cli, close } = setUp(t);

  await assert.rejects(cli(), /Usage/);
  await assert.rejects(cli('home', '1', '2'), /Usage/);
  await assert.rejects(cli('home', '0'), /Not a position: 0/);
  await assert.rejects(cli('home', '--all'), /Unknown option: --all/);

  assert.equal(close.mock.callCount(), 0);
});

test('a project is taken down by its code, and is called a project', async (t) => {
  const { cli, lines, writes } = setUp(t);

  await cli(PROJECT);
  await cli(PROJECT, '1');
  await assert.rejects(cli(`${SITE}:1`), /Unknown project: one\.example\.test:1/);
  await assert.rejects(cli(PROJECT, '3'), /The project shows no photo at position 3/);

  assert.deepEqual(writes(), [[PROJECT], [PROJECT, urlOf('one')]]);
  assert.equal(lines[0], 'Every photo of the project was taken down: 3 addresses deleted.');
});
