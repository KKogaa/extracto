import assert from 'node:assert/strict';
import { test } from 'node:test';
import { advertErrors } from '../src/services/advert-validator';

const past = '2026-01-02T03:04:05.000Z';
const valid = { id: 'adv-42', requestedAt: past };

test('accepts a valid advert reference with no collection or nextPages', () => {
  assert.deepEqual(advertErrors(undefined, undefined, undefined), []);
  assert.deepEqual(advertErrors(valid, undefined, undefined), []);
  assert.deepEqual(advertErrors({ id: 'a'.repeat(200), requestedAt: past }, undefined, undefined), []);
});

test('refuses non-object advert values', () => {
  assert.deepEqual(advertErrors(null, undefined, undefined), ['advert must be an object']);
  assert.deepEqual(advertErrors('adv-42', undefined, undefined), ['advert must be an object']);
  assert.deepEqual(advertErrors([], undefined, undefined), ['advert must be an object']);
});

test('refuses missing, blank, or overly long ids', () => {
  for (const id of [undefined, '', '   ', 'a'.repeat(201), 42]) {
    const errors = advertErrors({ ...valid, id }, undefined, undefined);
    assert.ok(errors.some((e) => e.includes('id')), `expected id error for ${String(id)}`);
  }
});

test('refuses invalid or future requestedAt timestamps', () => {
  const future = new Date(Date.now() + 60_000).toISOString();
  for (const requestedAt of [undefined, 'not-a-date', '2026-01-02T03:04:05Z', future]) {
    const errors = advertErrors({ ...valid, requestedAt }, undefined, undefined);
    assert.ok(errors.some((e) => e.includes('requestedAt')), `expected requestedAt error for ${String(requestedAt)}`);
  }
});

test('refuses combining advert with collection or nextPages', () => {
  const collection = { search: 'https://listings.test/s', startedAt: past, page: 1, pages: 1 };
  assert.ok(advertErrors(valid, collection, undefined).some((e) => e.includes('collection')));
  assert.ok(advertErrors(valid, undefined, []).some((e) => e.includes('nextPages')));
});
