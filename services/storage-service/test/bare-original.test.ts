import assert from 'node:assert/strict';
import { test } from 'node:test';
import sharp from 'sharp';
import { isBareOriginal } from '../src/copies/bare-original';

const picture = () =>
  sharp({ create: { width: 40, height: 30, channels: 3, background: 'gray', noise: { type: 'gaussian', mean: 128, sigma: 40 } } });
const segment = (marker: number, content: Buffer) => {
  const head = Buffer.from([0xff, marker, 0, 0]);
  head.writeUInt16BE(content.length + 2, 2);
  return Buffer.concat([head, content]);
};
const afterStart = (jpeg: Buffer, extra: Buffer) => Buffer.concat([jpeg.subarray(0, 2), extra, jpeg.subarray(2)]);

test('a JPEG or WebP with nothing but the picture is bare', async () => {
  assert.equal(isBareOriginal(await picture().jpeg().toBuffer(), 'image/jpeg'), true);
  assert.equal(isBareOriginal(await picture().jpeg({ progressive: true }).toBuffer(), 'image/jpeg'), true);
  assert.equal(isBareOriginal(await picture().webp().toBuffer(), 'image/webp'), true);
  assert.equal(isBareOriginal(await picture().webp({ lossless: true }).toBuffer(), 'image/webp'), true);
});

test('a JPEG with anything hidden is not bare', async () => {
  const jpeg = await picture().jpeg().toBuffer();
  const hidden = {
    exif: await picture().withExif({ IFD0: { Copyright: 'invented' } }).jpeg().toBuffer(),
    colorProfile: await picture().withIccProfile('p3').jpeg().toBuffer(),
    comment: afterStart(jpeg, segment(0xfe, Buffer.from('invented comment'))),
    thumbnail: afterStart(jpeg, segment(0xe0, Buffer.concat([Buffer.from('JFIF\0'), Buffer.alloc(30)]))),
    unknownMarker: afterStart(jpeg, segment(0xef, Buffer.from('invented'))),
    afterTheEnd: Buffer.concat([jpeg, Buffer.from('invented')]),
    cutShort: jpeg.subarray(0, jpeg.length - 2),
    cutInASegment: jpeg.subarray(0, 23),
    onlyTheStart: jpeg.subarray(0, 2),
  };

  const bare = Object.entries(hidden).filter(([, bytes]) => isBareOriginal(bytes, 'image/jpeg'));

  assert.deepEqual(bare.map(([name]) => name), []);
});

test('a WebP with anything hidden is not bare', async () => {
  const webp = await picture().webp().toBuffer();
  const hidden = {
    exif: await picture().withExif({ IFD0: { Copyright: 'invented' } }).webp().toBuffer(),
    afterTheEnd: Buffer.concat([webp, Buffer.from('invented')]),
    cutShort: webp.subarray(0, webp.length - 2),
    onlyTheStart: webp.subarray(0, 12),
  };

  const bare = Object.entries(hidden).filter(([, bytes]) => isBareOriginal(bytes, 'image/webp'));

  assert.deepEqual(bare.map(([name]) => name), []);
});

test('no other type is kept as it came', async () => {
  assert.equal(isBareOriginal(await picture().png().toBuffer(), 'image/png'), false);
  assert.equal(isBareOriginal(await picture().avif().toBuffer(), 'image/avif'), false);
});
