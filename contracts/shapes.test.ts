import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { compareNamedFieldsInEveryVariant, compareShapes, readShapes, SharedType } from './shapes';

const SERVICES = join(__dirname, '../services');
const REFERENCE = 'fetch-api';

const EXPECTED: Record<string, SharedType[]> = {
  'fetch-api': ['Action', 'AdvertPage', 'CollectionPage', 'FetchJobData', 'FetchResult'],
  scheduler: ['Action', 'CollectionPage'],
  'spider-worker': ['Action', 'AdvertPage', 'CollectionPage', 'FetchJobData', 'FetchResult'],
  'storage-service': ['AdvertPage', 'CollectionPage', 'FetchResult'],
};

const INDEX_SIGNATURE_COPIES = new Set(['scheduler Action']);
const UNCHECKED_PATHS: Record<string, string> = { 'storage-service': 'FetchResult.actionResults[].action' };

const services = readdirSync(SERVICES);
const shapes = new Map(
  services.map((service) => {
    const types = join(SERVICES, service, 'src/types');
    const files = readdirSync(types).filter((file) => file.endsWith('.ts'));
    return [service, readShapes(files.map((file) => join(types, file)))];
  }),
);

test('every service still declares the shared types it is checked for', () => {
  const declared = Object.fromEntries(services.map((service) => [service, [...shapes.get(service)!.keys()]]));

  assert.deepEqual(declared, EXPECTED);
});

const copies = services
  .filter((service) => service !== REFERENCE)
  .flatMap((service) => [...shapes.get(service)!].map(([name, shape]) => ({ service, name, shape })));

for (const { service, name, shape } of copies) {
  test(`${service} agrees with ${REFERENCE} on ${name}`, () => {
    const reference = shapes.get(REFERENCE)!.get(name)!;
    const unchecked = UNCHECKED_PATHS[service];
    const compare = INDEX_SIGNATURE_COPIES.has(`${service} ${name}`) ? compareNamedFieldsInEveryVariant : compareShapes;

    const differences = compare(reference, shape).filter(
      (difference) => !unchecked || !(difference.startsWith(`${unchecked}:`) || difference.startsWith(`${unchecked}<`)),
    );

    assert.equal(differences.length, 0, `${REFERENCE} != ${service}\n${differences.join('\n')}`);
  });
}

function shapeOf(source: string) {
  const directory = mkdtempSync(join(tmpdir(), 'shapes-'));
  try {
    const file = join(directory, 'types.ts');
    writeFileSync(file, source);
    return readShapes([file]).get('FetchResult')!;
  } finally {
    rmSync(directory, { recursive: true });
  }
}

test('requires each named field of an index-signature copy in every variant', () => {
  const reference = new Map([
    ['Action<click>.type', '"click"'],
    ['Action<click>.selector', 'string'],
    ['Action<scroll>.type', '"scroll"'],
  ]);
  const partial = new Map([
    ['Action.type', 'string'],
    ['Action.selector', 'string'],
    ['Action[*]', 'any'],
  ]);

  assert.deepEqual(compareNamedFieldsInEveryVariant(reference, partial), [
    'Action<scroll>.selector: not declared != string',
  ]);
});

test('names the field when two copies disagree', () => {
  const one = shapeOf('export interface FetchResult { jobId: string; statusCode?: number; meta: { at: Date } }');
  const other = shapeOf('export interface FetchResult { jobId: string; statusCode: string; meta: { at: Date; by: string } }');

  assert.deepEqual(compareShapes(one, other), [
    'FetchResult.meta.by: not declared != string',
    'FetchResult.meta.by (presence): not declared != required',
    'FetchResult.statusCode: number != string',
    'FetchResult.statusCode (presence): optional != required',
  ]);
});

test('looks inside an object that is part of a union', () => {
  const one = shapeOf('interface M { at: string } export interface FetchResult { meta: M | null }');
  const other = shapeOf('interface M { at: number } export interface FetchResult { meta: M | null }');

  assert.deepEqual(compareShapes(one, other), ['FetchResult.meta<M>.at: string != number']);
});
