import assert from 'node:assert/strict';
import { test } from 'node:test';
import { collectionErrors, nextPagesErrors } from '../src/services/collection-validator';

const URL_OF_PAGE = 'https://listings.test/search?page=2';
const collection = (facts: object = {}) => ({
  search: 'https://listings.test/search',
  startedAt: '2026-01-02T03:04:05.000Z',
  page: 2,
  pages: 3,
  pageParam: 'page',
  ...facts,
});

test('accepts the collection of a page, with or without a page parameter', () => {
  assert.deepEqual(collectionErrors(collection(), URL_OF_PAGE), []);
  assert.deepEqual(collectionErrors(collection({ page: 0, pages: 1, pageParam: undefined }), URL_OF_PAGE), []);
});

test('names the field that is wrong', () => {
  const wrong = {
    search: [undefined, 'not a url', 'https://other.test/search'],
    startedAt: [undefined, 1767323045000, 'yesterday', '2026-01-02', '2026-02-30T00:00:00.000Z', '9999-01-01T00:00:00.000Z'],
    page: [undefined, -1, 1.5, '2'],
    pages: [undefined, 0, 1.5, '3'],
    pageParam: ['', 2, null],
  };
  const cases = Object.entries(wrong).flatMap(([field, values]) => values.map((value) => [field, value] as const));

  for (const [field, value] of cases) {
    const errors = collectionErrors(collection({ [field]: value }), URL_OF_PAGE);
    assert.equal(errors.length, 1, `${field}: ${value}`);
    assert.ok(errors[0].startsWith(`${field} must be`), errors[0]);
  }
});

test('refuses a collection that is not an object', () => {
  for (const value of [null, 'search', 1]) {
    assert.deepEqual(collectionErrors(value, URL_OF_PAGE), ['collection must be an object']);
  }
});

test('refuses nextPages when it is not an array or comes without collection', () => {
  const next = [{ url: URL_OF_PAGE, collection: collection({ page: 3 }) }];
  assert.deepEqual(nextPagesErrors(undefined, undefined), []);
  assert.deepEqual(nextPagesErrors(next, collection()), []);
  assert.deepEqual(nextPagesErrors([], collection()), []);
  assert.deepEqual(nextPagesErrors('page-2', collection()), ['nextPages must be an array']);
  assert.deepEqual(nextPagesErrors(next, undefined), ['nextPages requires collection']);
});
