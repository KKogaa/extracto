import assert from 'node:assert/strict';
import { test } from 'node:test';
import { load } from 'cheerio';
import { readGallery, readStructuredImages } from '../src/services/photo-candidates';

const PAGE = 'https://example.com/rent/page';

function read(html: string) {
  const $ = load(html);
  return readGallery($, $('img'), PAGE);
}

test('each image is one candidate, in page order, resolved against the page', () => {
  assert.deepEqual(read('<img src="one.jpg"><img src="/two.jpg"><img src="//photos.example.com/three.jpg">'), [
    { sizes: [{ url: 'https://example.com/rent/one.jpg' }] },
    { sizes: [{ url: 'https://example.com/two.jpg' }] },
    { sizes: [{ url: 'https://photos.example.com/three.jpg' }] },
  ]);
});

for (const attribute of ['data-src', 'data-lazy', 'data-original']) {
  test(`${attribute} is read instead of the picture shown while loading`, () => {
    assert.deepEqual(read(`<img src="/loading.jpg" ${attribute}="/one.jpg">`), [
      { sizes: [{ url: 'https://example.com/one.jpg' }] },
    ]);
  });
}

for (const attribute of ['srcset', 'data-srcset']) {
  test(`${attribute} gives every size with its number`, () => {
    const html = `<img src="/one.jpg" ${attribute}="/w_360,h_266/one.jpg 360w, /one-big.jpg 1.5x,/one-plain.jpg">`;

    assert.deepEqual(read(html), [
      {
        sizes: [
          { url: 'https://example.com/w_360,h_266/one.jpg', width: 360 },
          { url: 'https://example.com/one-big.jpg', density: 1.5 },
          { url: 'https://example.com/one-plain.jpg' },
          { url: 'https://example.com/one.jpg' },
        ],
      },
    ]);
  });
}

test('the sources of a picture are sizes of its image', () => {
  const html = '<picture><source srcset="/one.webp 720w"><img src="/one.jpg"></picture><img src="/two.jpg">';

  assert.deepEqual(read(html), [
    { sizes: [{ url: 'https://example.com/one.jpg' }, { url: 'https://example.com/one.webp', width: 720 }] },
    { sizes: [{ url: 'https://example.com/two.jpg' }] },
  ]);
});

test('an inline placeholder or an image without address is no candidate', () => {
  assert.deepEqual(read('<img src="data:image/gif;base64,AAAA"><img alt=""><img src=" ">'), []);
  assert.deepEqual(read('<img src="data:image/gif;base64,AAAA" data-src="/one.jpg">'), [
    { sizes: [{ url: 'https://example.com/one.jpg' }] },
  ]);
});

test('an address that cannot be resolved is kept as written', () => {
  assert.deepEqual(read('<img src="https://">'), [{ sizes: [{ url: 'https://' }] }]);
});

test('structured images are read from a text, an object or a list', () => {
  const one = [{ sizes: [{ url: 'https://example.com/one.jpg' }] }];

  assert.deepEqual(readStructuredImages('/one.jpg', PAGE), one);
  assert.deepEqual(readStructuredImages({ url: '/one.jpg' }, PAGE), one);
  assert.deepEqual(readStructuredImages([{ contentUrl: '/one.jpg', url: '/viewer' }, null, 7], PAGE), one);
  assert.deepEqual(readStructuredImages(undefined, PAGE), []);
});
