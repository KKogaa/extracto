import assert from 'node:assert/strict';
import { test } from 'node:test';
import sharp from 'sharp';
import { CONFIG } from '../src/config';
import { checkBatch } from '../src/copies/check-batch';

const RULES = {
  images: CONFIG.photoCopies.images,
  minShare: CONFIG.photoCopies.batchMinShare,
  ratioTolerance: CONFIG.photoCopies.batchRatioTolerance,
};

async function makeWebp(width: number, height: number): Promise<Buffer> {
  return sharp({ create: { width, height, channels: 3, background: 'teal' } }).webp().toBuffer();
}

async function validCopy(files: Map<string, { bytes: Buffer; type: string }>, copyId: string, fullWidth = 1000, fullHeight = 500) {
  files.set(`${copyId}/full`, { bytes: await makeWebp(fullWidth, fullHeight), type: 'image/webp' });
  for (const { width } of RULES.images.sizes) {
    const w = Math.min(width, fullWidth);
    const h = Math.round((w * fullHeight) / fullWidth);
    files.set(`${copyId}/${width}.webp`, { bytes: await makeWebp(w, h), type: 'image/webp' });
  }
}

function fakeBucket(files: Map<string, { bytes: Buffer; type: string }>) {
  return { get: async (name: string) => files.get(name) };
}

test('passes when every copy has four valid files and at least 90% were copied', async () => {
  const files = new Map<string, { bytes: Buffer; type: string }>();
  const copyIds = Array.from({ length: 9 }, (_, i) => `c${i}`);
  for (const id of copyIds) await validCopy(files, id);

  assert.equal(await checkBatch(fakeBucket(files), { target: 10, copyIds, hadSiteRefusal: false }, RULES), 'passed');
});

test('fails on a site refusal or when fewer than 90% were copied', async () => {
  const files = new Map<string, { bytes: Buffer; type: string }>();
  await validCopy(files, 'c0');
  const bucket = fakeBucket(files);

  assert.equal(await checkBatch(bucket, { target: 1, copyIds: ['c0'], hadSiteRefusal: true }, RULES), 'failed');
  assert.equal(await checkBatch(bucket, { target: 0, copyIds: [], hadSiteRefusal: false }, RULES), 'failed');
  assert.equal(await checkBatch(bucket, { target: 10, copyIds: ['c0'], hadSiteRefusal: false }, RULES), 'failed');
});

test('fails when any of the four files is missing', async () => {
  for (const missing of ['full', '320.webp', '640.webp', '960.webp']) {
    const files = new Map<string, { bytes: Buffer; type: string }>();
    await validCopy(files, 'c0');
    files.delete(`c0/${missing}`);

    assert.equal(await checkBatch(fakeBucket(files), { target: 1, copyIds: ['c0'], hadSiteRefusal: false }, RULES), 'failed');
  }
});

test('fails when a small file is not WebP, is too heavy, too wide, enlarged, or has the wrong proportions', async () => {
  const jpeg = await sharp({ create: { width: 320, height: 160, channels: 3, background: 'teal' } }).jpeg().toBuffer();

  const cases: { name: string; full: [number, number]; replace: (files: Map<string, { bytes: Buffer; type: string }>) => Promise<void> }[] = [
    {
      name: 'not webp',
      full: [1000, 500],
      replace: async (files) => void files.set('c0/320.webp', { bytes: jpeg, type: 'image/webp' }),
    },
    {
      name: 'too heavy',
      full: [1000, 500],
      replace: async (files) => {
        const current = files.get('c0/320.webp')!;
        files.set('c0/320.webp', { bytes: Buffer.concat([current.bytes, Buffer.alloc(60_000)]), type: 'image/webp' });
      },
    },
    {
      name: 'too wide',
      full: [1000, 500],
      replace: async (files) => void files.set('c0/320.webp', { bytes: await makeWebp(321, 160), type: 'image/webp' }),
    },
    {
      name: 'enlarged beyond full',
      full: [200, 100],
      replace: async (files) => void files.set('c0/320.webp', { bytes: await makeWebp(320, 160), type: 'image/webp' }),
    },
    {
      name: 'wrong proportions',
      full: [1000, 500],
      replace: async (files) => void files.set('c0/320.webp', { bytes: await makeWebp(320, 200), type: 'image/webp' }),
    },
  ];

  for (const { name, full, replace } of cases) {
    const files = new Map<string, { bytes: Buffer; type: string }>();
    await validCopy(files, 'c0', full[0], full[1]);
    await replace(files);
    assert.equal(await checkBatch(fakeBucket(files), { target: 1, copyIds: ['c0'], hadSiteRefusal: false }, RULES), 'failed', name);
  }
});

test('propagates R2 errors instead of marking the batch failed', async () => {
  const error = new Error('The request to R2 failed');
  error.name = 'R2Http500';
  const bucket = {
    get: async () => {
      throw error;
    },
  };

  await assert.rejects(checkBatch(bucket, { target: 1, copyIds: ['c0'], hadSiteRefusal: false }, RULES), { name: 'R2Http500' });
});
