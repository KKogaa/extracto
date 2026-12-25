import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, mock, test } from 'node:test';
import { JobOutcomeService } from '../src/services/job-outcome.service';
import type { FetchResult } from '../src/types';

const search = 'https://urbania.pe/buscar/alquiler-de-departamentos-en-valle-inventado--ciudad-ficticia--ciudad-ficticia';
const cards = readFileSync(join(__dirname, 'fixtures', 'property-search-cards.html'), 'utf-8');

const saved: unknown[][] = [];
const interim: string[] = [];
let upserts = 0;
let upsertErrors = 0;
const upsert = async () => {
  upserts += 1;
  return { inserted: 1, updated: 0, errors: upsertErrors };
};
const outcomes = new JobOutcomeService(
  {
    saveResult: async (result, state, reason) => {
      if (state === 'unknown') {
        interim.push(result.jobId);
        return;
      }
      saved.push([result.statusCode, state, reason]);
    },
  },
  { upsertProducts: upsert },
  { upsertListings: upsert },
);

const fetched = (url: string, html: string, extractedData?: FetchResult['extractedData']) =>
  outcomes.recordFetched({ jobId: 'job', url, html, extractedData, fetchedAt: new Date() });

beforeEach(() => {
  mock.method(console, 'log', () => {});
  mock.method(console, 'error', () => {});
  saved.length = 0;
  interim.length = 0;
  upserts = 0;
  upsertErrors = 0;
});

test('records a failed collection with its reason and status code, extracting nothing', async () => {
  await outcomes.recordFailure('job', search, 'The site answered with HTTP status 403', 403);

  assert.deepEqual(saved, [[403, 'failed', 'The site answered with HTTP status 403']]);
  assert.equal(upserts, 0);
});

test('counts a page with listings as a success', async () => {
  await fetched(search, cards);
  await fetched('https://shop.example.test/list', '', { data: [{ id: '1', name: 'Invented' }] });
  await fetched('https://shop.example.test/about', '<p>no listings expected</p>');

  assert.deepEqual(saved.map(([, state]) => state), ['completed', 'completed', 'completed']);
  assert.equal(upserts, 2);
});

test('flags a page that should have listings and yields none', async () => {
  await fetched(search, '<p>nothing here</p>');
  await fetched('https://www.falabella.com.pe/category', '<p>nothing here</p>');
  await fetched('https://shop.example.test/list', '', { data: [] });

  assert.deepEqual(saved.map(([, state]) => state), ['needs_review', 'needs_review', 'needs_review']);
  assert.match(String(saved[0][2]), /^No listings extracted: /);
  assert.equal(upserts, 0);
});

test('logs each rejection reason with its count', async () => {
  const log = mock.method(console, 'log', () => {});
  const broken = '<div data-to-posting=""></div><div data-to-posting="/inmueble/invented"></div>';
  const unread = '<div data-id="900000004" data-to-posting="/inmueble/invented-900000004"></div>';

  await fetched(search, cards + broken + unread);

  const lines = log.mock.calls.map(({ arguments: [line] }) => String(line));
  assert.ok(lines.some((line) => line.endsWith('rejected: 2 with no stable id, 1 with no price, area or bedrooms')));
  assert.deepEqual(saved, [[undefined, 'completed', undefined]]);
});

test('flags a page where every listing is rejected', async () => {
  await fetched(search, '<div data-to-posting="/inmueble/invented"></div>');

  assert.deepEqual(saved, [
    [undefined, 'needs_review', 'No listings extracted: every listing was rejected (1 with no stable id)'],
  ]);
  assert.equal(upserts, 0);
});

test('fails the job when its listings cannot be saved', async () => {
  upsertErrors = 2;

  await fetched(search, cards);

  assert.deepEqual(saved, [[undefined, 'failed', 'Step storage failed: 2 listings were not saved']]);
});

test('leaves a record when extraction never finishes', async () => {
  const hanging = new JobOutcomeService(
    { saveResult: async (result, state) => void interim.push(`${result.jobId} ${state}`) },
    { upsertProducts: upsert },
    { upsertListings: () => new Promise(() => {}) },
  );

  void hanging.recordFetched({ jobId: 'job', url: search, html: cards, fetchedAt: new Date() });
  await new Promise((resolve) => setImmediate(resolve));

  assert.deepEqual(interim, ['job unknown']);
});
