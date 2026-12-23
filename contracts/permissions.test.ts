import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const copy = (service: string) =>
  readFileSync(join(__dirname, '../services', service, 'src/permissions/permission-records.ts'), 'utf8');

test('the API and the worker apply the same permission check', () => {
  assert.equal(copy('spider-worker'), copy('fetch-api'));
});
