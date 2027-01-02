import assert from 'node:assert/strict';
import { test } from 'node:test';
import sharp from 'sharp';
import { hashPicture, lookOf, type PictureHash } from '../src/copies/picture-hash';
import { distanceBetween, findNear } from '../src/services/picture-distance';
import { SAME_LOOK_BITS } from '../src/services/same-pictures';
import { inventedPicture, placeholderPicture, watermarked } from './invented-picture';

const SEEDS = Array.from({ length: 12 }, (_, seed) => seed);

async function hashOf(bytes: Buffer): Promise<PictureHash> {
  const hash = await hashPicture(bytes);
  assert.ok(hash);
  return hash;
}

const small = (picture: Buffer) => sharp(picture).resize({ width: 320 }).webp({ quality: 75 }).toBuffer();

const CHANGES: Record<string, (picture: Buffer) => Promise<Buffer>> = {
  resized: (picture) => sharp(picture).resize({ width: 640 }).jpeg().toBuffer(),
  recompressed: (picture) => sharp(picture).jpeg({ quality: 40 }).toBuffer(),
  watermarked,
};

for (const [change, apply] of Object.entries(CHANGES)) {
  test(`a ${change} picture still looks the same`, async () => {
    for (const seed of SEEDS) {
      const picture = await inventedPicture(seed);
      const distance = distanceBetween(await hashOf(await small(picture)), await hashOf(await small(await apply(picture))));
      assert.ok(distance <= SAME_LOOK_BITS, `picture ${seed}: ${distance} bits`);
    }
  });
}

test('different pictures do not look the same', async () => {
  const hashes = await Promise.all(SEEDS.map(async (seed) => hashOf(await inventedPicture(seed))));

  assert.deepEqual(findNear(hashes, SAME_LOOK_BITS), []);
  assert.match(hashes[0].phash + hashes[0].dhash, /^[0-9a-f]{32}$/);
});

test('a plain picture or a placeholder gives no hash, and a broken or missing file is named so', async () => {
  const blank = await sharp({ create: { width: 320, height: 240, channels: 3, background: 'teal' } }).webp().toBuffer();

  assert.equal(await hashPicture(blank), undefined);
  assert.equal(await lookOf(await placeholderPicture()), 'plain');
  assert.deepEqual([await lookOf(Buffer.from('not a picture')), await lookOf(undefined)], ['unreadable', 'unreadable']);
});

test('the distance is the larger one of both hashes, and near pictures are found up to the limit', () => {
  const zeros = '0'.repeat(16);
  const hash = (phash: string, dhash = zeros): PictureHash => ({ phash: phash.padStart(16, '0'), dhash });
  const hashes = [hash('0'), hash('7'), hash('8000000000000000', 'f'.padStart(16, '0'))];

  assert.equal(distanceBetween(hashes[0], hashes[2]), 4);
  assert.deepEqual(findNear(hashes, 3), [{ a: 0, b: 1, distance: 3 }]);
  assert.deepEqual(findNear(hashes, 4).map(({ distance }) => distance), [3, 4, 4]);
});
