import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { downloadPhoto } from '../src/copies/download-photo';

const HOSTS = ['photos.example.test'];
const URL_OF_PHOTO = 'https://photos.example.test/front.jpg';
const RULES = { timeoutMs: 1_000, maxBytes: 100 };
const JPEG = Buffer.concat([Buffer.from('ffd8ffe0', 'hex'), Buffer.alloc(20)]);

function siteOf(t: TestContext, answer: () => Response | Promise<Response>) {
  return t.mock.fn<typeof fetch>(async () => answer());
}

const reply = (bytes: Buffer, init?: ResponseInit) => () => new Response(new Uint8Array(bytes), init);

test('a picture is known by its first bytes, whatever type the site says', async (t) => {
  const pictures: [type: string, bytes: Buffer][] = [
    ['image/jpeg', JPEG],
    ['image/png', Buffer.from('89504e470d0a1a0a00', 'hex')],
    ['image/webp', Buffer.from('RIFF\0\0\0\0WEBPVP8 ')],
    ['image/avif', Buffer.from('\0\0\0\x20ftypavif')],
  ];

  for (const [type, bytes] of pictures) {
    const site = siteOf(t, reply(bytes, { headers: { 'content-type': 'application/octet-stream' } }));
    assert.deepEqual(await downloadPhoto(URL_OF_PHOTO, HOSTS, RULES, site), { bytes, type });
  }
});

test('the site is asked once, as extracto, without following redirects', async (t) => {
  const site = siteOf(t, reply(JPEG));

  await downloadPhoto(URL_OF_PHOTO, HOSTS, RULES, site);

  assert.equal(site.mock.callCount(), 1);
  const [url, init] = site.mock.calls[0].arguments;
  assert.equal(url, URL_OF_PHOTO);
  assert.equal(init?.redirect, 'manual');
  assert.equal(new Headers(init?.headers).get('user-agent'), 'extracto');
});

test('an address outside the image hosts of the site is not requested', async (t) => {
  const site = siteOf(t, reply(JPEG));
  const addresses = [
    'https://other.example.test/front.jpg',
    'https://photos.example.test:8443/front.jpg',
    'https://photos.example.test@other.example.test/front.jpg',
    'http://photos.example.test/front.jpg',
    'not an address',
  ];

  for (const url of addresses) {
    assert.deepEqual(await downloadPhoto(url, HOSTS, RULES, site), { refused: 'host' });
  }
  assert.equal(site.mock.callCount(), 0);
});

const REFUSALS: [name: string, answer: () => Response, refused: string][] = [
  ['a redirect', reply(Buffer.alloc(0), { status: 302, headers: { location: URL_OF_PHOTO } }), 'redirect'],
  ['a page sent as a picture', reply(Buffer.from('<html>'), { headers: { 'content-type': 'image/jpeg' } }), 'type'],
  ['an empty answer', () => new Response(null), 'type'],
  ['more bytes than allowed', reply(Buffer.concat([JPEG, Buffer.alloc(100)])), 'size'],
  ['a photo that is gone', reply(JPEG, { status: 404 }), 'status 404'],
  ['a forbidden photo', reply(JPEG, { status: 403 }), 'status 403'],
  ['too many requests', reply(JPEG, { status: 429 }), 'status 429'],
  ['a site that is down', reply(JPEG, { status: 503 }), 'busy'],
];

for (const [name, answer, refused] of REFUSALS) {
  test(`${name} is refused as "${refused}"`, async (t) => {
    assert.deepEqual(await downloadPhoto(URL_OF_PHOTO, HOSTS, RULES, siteOf(t, answer)), { refused });
  });
}

test('a site that does not answer in time is busy', async (t) => {
  const site = t.mock.fn<typeof fetch>(
    (_url, init) =>
      new Promise((_resolve, reject) => {
        const keepsTestAlive = setTimeout(() => reject(new Error('never aborted')), 5_000);
        init?.signal?.addEventListener('abort', () => {
          clearTimeout(keepsTestAlive);
          reject(init.signal?.reason);
        });
      }),
  );

  assert.deepEqual(await downloadPhoto(URL_OF_PHOTO, HOSTS, { ...RULES, timeoutMs: 5 }, site), { refused: 'busy' });
});
