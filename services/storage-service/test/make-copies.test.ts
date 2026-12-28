import assert from 'node:assert/strict';
import { test } from 'node:test';
import sharp from 'sharp';
import { CONFIG } from '../src/config';
import type { DownloadedPhoto, Refusal } from '../src/copies/download-photo';
import { makeCopies, type CopyFile } from '../src/copies/make-copies';

const RULES = CONFIG.photoCopies.images;
const MOST_BYTES: Record<string, number> = { '320.webp': 60_000, '640.webp': 60_000, '960.webp': 150_000 };

const plain = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: { r: 200, g: 80, b: 40 } } });
const noisy = (width: number, height: number, sigma = 60) =>
  sharp({ create: { width, height, channels: 3, background: 'gray', noise: { type: 'gaussian', mean: 128, sigma } } });
const jpegOf = (bytes: Buffer): DownloadedPhoto => ({ bytes, type: 'image/jpeg' });

function filesOf(copies: CopyFile[] | Refusal): CopyFile[] {
  assert.ok(Array.isArray(copies), JSON.stringify(copies));
  return copies;
}

async function shapesOf(files: CopyFile[]) {
  return Promise.all(
    files.map(async ({ name, bytes, type }) => {
      const { width, height, format } = await sharp(bytes).metadata();
      assert.equal(type, `image/${format}`);
      return `${name} ${width}x${height}`;
    }),
  );
}

test('a photo becomes three small sizes and one of its own size', async () => {
  const photo = jpegOf(await noisy(1200, 800).jpeg({ quality: 95 }).toBuffer());

  const files = filesOf(await makeCopies(photo, RULES));

  assert.deepEqual(await shapesOf(files), ['320.webp 320x213', '640.webp 640x427', '960.webp 960x640', 'full 1200x800']);
  assert.deepEqual(files.filter(({ name, bytes }) => bytes.length > (MOST_BYTES[name] ?? photo.bytes.length)), []);
  assert.deepEqual([...new Set(files.map(({ type }) => type))], ['image/webp']);
});

test('a photo narrower than a size is never enlarged, and every file still exists', async () => {
  const files = filesOf(await makeCopies(jpegOf(await noisy(500, 700, 20).jpeg().toBuffer()), RULES));

  assert.deepEqual(await shapesOf(files), ['320.webp 320x448', '640.webp 500x700', '960.webp 500x700', 'full 500x700']);
});

test('a photo stored on its side is upright in every file, without hidden data', async () => {
  const sideways = await noisy(800, 400, 20)
    .withMetadata({ orientation: 6 })
    .withExifMerge({ IFD0: { Copyright: 'invented owner' }, IFD3: { GPSLatitudeRef: 'S' } })
    .jpeg()
    .toBuffer();

  const files = filesOf(await makeCopies(jpegOf(sideways), RULES));

  assert.deepEqual(await shapesOf(files), ['320.webp 320x640', '640.webp 400x800', '960.webp 400x800', 'full 400x800']);
  const hidden = await Promise.all(
    files.map(async ({ bytes }) => {
      const { orientation, exif, icc, xmp, iptc, comments } = await sharp(bytes).metadata();
      return [orientation, exif, icc, xmp, iptc, comments].filter((value) => value !== undefined);
    }),
  );
  assert.deepEqual(hidden, [[], [], [], []]);
});

test('the picture is kept as it came only when it is smaller and has no hidden data', async () => {
  const small = await noisy(600, 400).jpeg({ quality: 5 }).toBuffer();
  const smallWithExif = await noisy(600, 400).withExif({ IFD0: { Copyright: 'invented' } }).jpeg({ quality: 5 }).toBuffer();

  const kept = filesOf(await makeCopies(jpegOf(small), RULES)).at(-1);
  const changed = filesOf(await makeCopies(jpegOf(smallWithExif), RULES)).at(-1);

  assert.deepEqual(kept, { name: 'full', bytes: small, type: 'image/jpeg' });
  assert.equal(changed?.type, 'image/webp');
  assert.ok(changed.bytes.length > smallWithExif.length);
});

test('PNG and AVIF pictures become WebP', async () => {
  for (const [type, bytes] of [
    ['image/png', await noisy(100, 80).png().toBuffer()],
    ['image/avif', await noisy(100, 80).avif().toBuffer()],
  ] as const) {
    const files = filesOf(await makeCopies({ bytes, type }, RULES));
    assert.deepEqual([files.at(-1)?.type, (await shapesOf(files)).at(-1)], ['image/webp', 'full 100x80']);
  }
});

test('a picture with a side or a total of pixels over the limit is refused', async () => {
  const long = await plain(8_193, 10).jpeg().toBuffer();
  const large = await plain(6_400, 6_300).jpeg().toBuffer();

  assert.deepEqual(await makeCopies(jpegOf(long), RULES), { refused: 'pixels' });
  assert.deepEqual(await makeCopies(jpegOf(large), RULES), { refused: 'pixels' });
});

test('a picture that cannot be read is refused', async () => {
  const jpeg = await noisy(600, 400).jpeg().toBuffer();

  assert.deepEqual(await makeCopies(jpegOf(jpeg.subarray(0, jpeg.length / 2)), RULES), { refused: 'unreadable' });
  assert.deepEqual(await makeCopies(jpegOf(Buffer.from('ffd8ff00', 'hex')), RULES), { refused: 'unreadable' });
});

test('a size over its weight is made again at a lower quality, and refused when none fits', async () => {
  const photo = jpegOf(await noisy(700, 500).jpeg().toBuffer());
  const weighing = async (quality: number) =>
    (await sharp(photo.bytes).resize({ width: 640 }).webp({ quality }).toBuffer()).length;
  const rulesFor = (maxBytes: number) => ({ ...RULES, sizes: [{ width: 640, maxBytes }] });
  const second = await weighing(50);

  const [file] = filesOf(await makeCopies(photo, rulesFor(second)));

  assert.equal(file.bytes.length, second);
  assert.deepEqual(await makeCopies(photo, rulesFor((await weighing(15)) - 1)), { refused: 'weight' });
});