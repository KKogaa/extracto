import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizeProjects } from '../src/services/project-normalizer';
import type { ProjectCandidate } from '../src/types/project.types';

const CANDIDATE: ProjectCandidate = {
  projectId: 'INV-1',
  domain: 'projects.example.test',
  url: 'https://projects.example.test/invented',
  priceFrom: { amount: 345678, currency: 'PEN' },
};

const read = (facts: ProjectCandidate) => normalizeProjects([{ ...CANDIDATE, ...facts }]).projects[0];

test('rejects a project without an id, a link or a main fact, and counts each reason', () => {
  const { projects, rejections } = normalizeProjects([
    CANDIDATE,
    { ...CANDIDATE, projectId: undefined },
    { ...CANDIDATE, projectId: undefined },
    { ...CANDIDATE, url: 'mailto:nobody' },
    { ...CANDIDATE, priceFrom: undefined, district: 'Valle Inventado' },
  ]);

  assert.deepEqual(projects.map(({ projectId }) => projectId), ['INV-1']);
  assert.deepEqual(rejections, [
    { reason: 'no stable id', count: 2 },
    { reason: 'no link of its own', count: 1 },
    { reason: 'no price, area or bedrooms', count: 1 },
  ]);
});

test('a "from" price too low for a sale is unknown', () => {
  const priceOf = (amount: number, currency: string) => read({ priceFrom: { amount, currency }, bedroomsMin: 1 }).priceFrom;

  assert.equal(priceOf(2500, 'PEN'), null);
  assert.equal(priceOf(900, 'USD'), null);
  assert.deepEqual(priceOf(90000, 'USD'), { amount: 90000, currency: 'USD' });
});

test('a range whose ends are swapped is unknown', () => {
  const project = read({ areaMinM2: 90, areaMaxM2: 40, bedroomsMin: 3, bedroomsMax: 1 });

  assert.deepEqual(
    [project.areaMinM2, project.areaMaxM2, project.bedroomsMin, project.bedroomsMax],
    [null, null, null, null],
  );
});

test('keeps a studio, and drops an unknown stage and an overlong district', () => {
  const project = read({ bedroomsMin: 0, bedroomsMax: 2, stage: 'sold', district: 'x'.repeat(61) });

  assert.deepEqual([project.bedroomsMin, project.bedroomsMax, project.stage, project.district], [0, 2, null, null]);
});

test('a project listed twice is kept once and loses no fact', () => {
  const { projects } = normalizeProjects([CANDIDATE, { ...CANDIDATE, priceFrom: undefined, bedroomsMin: 1, bedroomsMax: 3 }]);

  assert.deepEqual(
    projects.map(({ priceFrom, bedroomsMin, bedroomsMax }) => [priceFrom, bedroomsMin, bedroomsMax]),
    [[{ amount: 345678, currency: 'PEN' }, 1, 3]],
  );
});

test('two readings of a project that make a swapped range leave it unknown', () => {
  const { projects } = normalizeProjects([
    { ...CANDIDATE, areaMinM2: 90 },
    { ...CANDIDATE, areaMaxM2: 40 },
  ]);

  assert.deepEqual(projects.map(({ areaMinM2, areaMaxM2 }) => [areaMinM2, areaMaxM2]), [[null, null]]);
});

test('rejects what is not for sale', () => {
  for (const operation of ['rent', 'vacation_rental', 'other']) {
    assert.deepEqual(normalizeProjects([{ ...CANDIDATE, operation }]), {
      projects: [],
      rejections: [{ reason: 'not for sale', count: 1 }],
      galleries: [],
    });
  }
  assert.equal(normalizeProjects([{ ...CANDIDATE, operation: 'sale' }]).projects.length, 1);
});

test('each kept project has one gallery, with the photos of every entry that repeats it', () => {
  const images = (name: string) => [{ sizes: [{ url: `https://photos.example.test/${name}.jpg` }] }];

  const { galleries } = normalizeProjects([
    { ...CANDIDATE, images: images('front') },
    { ...CANDIDATE, images: images('patio') },
    { ...CANDIDATE, projectId: 'INV-2' },
    { ...CANDIDATE, projectId: undefined, images: images('nobody') },
  ]);

  assert.deepEqual(galleries, [
    { listing: ['projects.example.test', 'INV-1', 'sale'], images: [...images('front'), ...images('patio')] },
    { listing: ['projects.example.test', 'INV-2', 'sale'], images: [] },
  ]);
});
