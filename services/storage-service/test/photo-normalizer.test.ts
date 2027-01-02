import assert from 'node:assert/strict';
import { test } from 'node:test';
import { normalizePhotos, type PhotoRules } from '../src/services/photo-normalizer';
import type { PhotoCandidate } from '../src/types/listing-photos.types';

const RULES: PhotoRules = { hosts: ['photos.example.com', '*.cdn.example.com'], maxPerListing: 50, maxUrlLength: 2048 };
const HOST = 'https://photos.example.com';

const image = (...urls: string[]): PhotoCandidate => ({ sizes: urls.map((url) => ({ url })) });

function normalize(images: PhotoCandidate[], rules = RULES) {
  const { listings, dropped } = normalizePhotos([{ listing: ['example.com', '1', 'rent'], images }], rules);
  return { urls: listings[0].photos.map(({ url }) => url), dropped };
}

const REASONS: [reason: string, urls: string[]][] = [
  ['not https', ['http://photos.example.com/1.jpg', 'blob:https://photos.example.com/1', 'https://']],
  ['too long', [`${HOST}/${'a'.repeat(2048)}.jpg`]],
  [
    'login or contact',
    [
      'https://user:word@photos.example.com/1.jpg',
      `${HOST}/someone@example.com/1.jpg`,
      `${HOST}/someone%40example.com/1.jpg`,
      `${HOST}/1.jpg?phone=1`,
      `${HOST}/1.jpg?telefono=1`,
      `${HOST}/1.jpg?celular=1`,
      `${HOST}/1.jpg?whatsapp_id=1`,
      `${HOST}/+00000000/1.jpg`,
      `${HOST}/1.jpg?to=%2B00000000`,
      `${HOST}/1.jpg?next=https%3A%2F%2Fwa.me%2F0`,
      'https://wa.link/1.jpg',
      'https://api.whatsapp.com/1.jpg',
      'https://t.me/1.jpg',
      'https://goo.gl/1.jpg',
    ],
  ],
  ['not a photo file', [`${HOST}/icon.svg`, `${HOST}/icon.GIF?v=1`]],
  [
    'host not expected',
    [
      'https://other.example.com/1.jpg',
      'https://cdn.example.com/1.jpg',
      'https://a.b.cdn.example.com/1.jpg',
      'https://photos.example.com.example.org/1.jpg',
      'https://photos.example.com:8443/1.jpg',
    ],
  ],
];

for (const [reason, urls] of REASONS) {
  test(`drops and counts an address: ${reason}`, () => {
    for (const url of urls) assert.deepEqual(normalize([image(url)]), { urls: [], dropped: [{ reason, count: 1 }] }, url);
  });
}

test('keeps digit ids, density marks and one more label of an expected host', () => {
  const urls = [`${HOST}/900000001234.jpg`, `${HOST}/front@2x.jpg`, 'https://a.cdn.example.com/1.jpg', `${HOST}/chat.me/2.jpg`];

  assert.deepEqual(normalize(urls.map((url) => image(url))), { urls, dropped: [] });
});

test('an empty list of hosts keeps nothing', () => {
  assert.deepEqual(normalize([image(`${HOST}/1.jpg`)], { ...RULES, hosts: [] }), {
    urls: [],
    dropped: [{ reason: 'host not expected', count: 1 }],
  });
});

test('keeps the first 50 and counts the rest, without counting repeats', () => {
  const urls = Array.from({ length: 53 }, (_, index) => `${HOST}/${index}.jpg`);

  assert.deepEqual(normalize([...urls, urls[0]].map((url) => image(url))), {
    urls: urls.slice(0, 50),
    dropped: [{ reason: 'over 50', count: 3 }],
  });
});

const SAME_PHOTO: [small: string, large: string][] = [
  ['/360x266/front.jpg', '/1200x900/front.jpg'],
  ['/front-360x266.jpg', '/front-1200x900.jpg'],
  ['/front.jpg', '/front@2x.jpg'],
  ['/front.jpg?w=360', '/front.jpg?w=1200'],
  ['/photo?id=7&width=360&q=50', '/photo?id=7&width=1200'],
];

for (const [small, large] of SAME_PHOTO) {
  test(`keeps ${large} once, in the place of ${small}`, () => {
    const images = [small, '/kitchen.jpg', large].map((path) => image(HOST + path));

    assert.deepEqual(normalize(images), { urls: [HOST + large, `${HOST}/kitchen.jpg`], dropped: [] });
  });
}

test('the same photo on another expected host is one photo', () => {
  const images = [image(`${HOST}/front.jpg`), image('https://a.cdn.example.com/front.jpg')];

  assert.deepEqual(normalize(images).urls, [`${HOST}/front.jpg`]);
});

test('addresses that differ in something other than size are different photos', () => {
  const urls = [`${HOST}/photo?id=7`, `${HOST}/photo?id=8`, `${HOST}/a/1.jpg`, `${HOST}/b/1.jpg`];

  assert.deepEqual(normalize(urls.map((url) => image(url))).urls, urls);
});

test('takes the largest size that passes, by the number of the page first', () => {
  const sizes = [
    { url: `${HOST}/a-100x100.jpg` },
    { url: `${HOST}/a-large.jpg`, width: 900 },
    { url: 'https://other.example.com/a.jpg', width: 1800 },
  ];

  assert.deepEqual(normalize([{ sizes }]), { urls: [`${HOST}/a-large.jpg`], dropped: [] });
});

test('an image without a passing size counts once, by its first size', () => {
  const twice = image(`${HOST}/icon.svg`, 'http://photos.example.com/icon.jpg');

  assert.deepEqual(normalize([twice, twice]), { urls: [], dropped: [{ reason: 'not a photo file', count: 1 }] });
});

test('each listing keeps its own photos and the reasons are added up', () => {
  const images = [image(`${HOST}/1.jpg`), image(`${HOST}/icon.svg`)];
  const { listings, dropped } = normalizePhotos(
    [{ listing: ['example.com', '1', 'rent'], images }, { listing: ['example.com', '2', 'rent'], images }, { listing: ['example.com', '3', 'rent'], images: [] }],
    RULES,
  );

  assert.deepEqual(listings.map(({ listing, photos }) => [listing[1], photos.length]), [['1', 1], ['2', 1], ['3', 0]]);
  assert.deepEqual(dropped, [{ reason: 'not a photo file', count: 2 }]);
});

test('a sizeless address gives every size of a photo one key, and changes no other key', () => {
  const keysOf = (...images: PhotoCandidate[]) =>
    normalizePhotos([{ listing: ['example.com', '1', 'sale'], images }], RULES).listings[0].photos.map(({ key }) => key);
  const sizelessUrl = `${HOST}/front.jpg`;

  const [middle] = keysOf({ ...image(`${HOST}/front_m.jpg`), sizelessUrl });
  const big = keysOf({ ...image(`${HOST}/front_b.jpg`), sizelessUrl }, { ...image(`${HOST}/front_m.jpg`), sizelessUrl });

  assert.deepEqual(big, [middle]);
  assert.deepEqual(keysOf(image(sizelessUrl)), [middle]);
  assert.notDeepEqual(keysOf(image(`${HOST}/front_m.jpg`)), [middle]);
});
