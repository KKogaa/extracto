import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { permissionRefusal as refusalInApi } from '../services/fetch-api/src/permissions/permission-records';
import { permissionRefusal as refusalInWorker } from '../services/spider-worker/src/permissions/permission-records';
import { permissionRefusal as refusalInStorage } from '../services/storage-service/src/permissions/permission-records';

const REFUSALS = { 'fetch-api': refusalInApi, 'spider-worker': refusalInWorker, 'storage-service': refusalInStorage };
const SEARCH = 'https://listings.example.com/rentals';
const RECORD = {
  source: 'listings.example.com',
  collect: ['/rentals'],
  startDate: '2000-01-01',
  endDate: '2999-12-31',
};

const copy = (service: string) =>
  readFileSync(join(__dirname, '../services', service, 'src/permissions/permission-records.ts'), 'utf8');

test('the API and the worker apply the same permission check', () => {
  assert.equal(copy('spider-worker'), copy('fetch-api'));
});

test('the export applies the same permission check, without the job actions', () => {
  const check = copy('fetch-api')
    .replace("import type { Action } from '../types/actions';\n", '')
    .replace(/\nexport function requestedUrls[^]*$/, '');

  assert.equal(copy('storage-service'), check);
});

for (const [service, refusal] of Object.entries(REFUSALS)) {
  test(`${service} accepts records with and without photos, and refuses the file when photos is not a flag`, (t) => {
    const folder = mkdtempSync(join(tmpdir(), 'contract-permissions-'));
    t.after(() => rmSync(folder, { recursive: true }));
    const path = join(folder, 'permissions.json');
    const refusalOf = (...records: object[]) => {
      writeFileSync(path, JSON.stringify(records));
      return refusal(path, [SEARCH]);
    };

    assert.equal(refusalOf(RECORD), undefined);
    assert.equal(refusalOf({ ...RECORD, photos: true }), undefined);
    assert.equal(refusalOf({ ...RECORD, photos: false }), undefined);
    for (const photos of ['true', 1, null, []]) {
      assert.equal(
        refusalOf(RECORD, { ...RECORD, photos }),
        'Permission records unavailable: the field "photos" of a permission record must be true or false',
      );
    }
  });

  test(`${service} accepts the example file`, () => {
    assert.equal(refusal(join(__dirname, '../permissions.example.json'), []), undefined);
  });
}
