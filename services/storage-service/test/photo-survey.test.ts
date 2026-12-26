import assert from 'node:assert/strict';
import { test } from 'node:test';
import { formatPhotoSurvey, surveyPhotos } from '../src/services/photo-survey';

test('counts images per place with min, median and max across cards and pages', () => {
  const html = `
    <html>
      <body>
        <div data-to-posting="https://site.example/alquiler/99887766">
          <div data-qa="POSTING_CARD_GALLERY" class="gallery">
            <img src="https://img.example/360x266/secret-one.jpg" alt="Calle Falsa 123, contact@example.com" />
            <img src="data:image/gif;base64,R0lGODlhAQAB" data-src="https://img.example/360x266/secret-two.jpg" alt="Listing 99887766" />
          </div>
          <div class="publisher"><img class="logo" src="https://logo.example/brand.png" alt="Brand text" /></div>
        </div>
        <div data-to-posting="https://site.example/alquiler/99887767">
          <div data-qa="POSTING_CARD_GALLERY" class="gallery">
            <img src="https://img.example/720x532/secret-three.jpg" />
          </div>
        </div>
        <div data-to-posting="https://site.example/alquiler/99887768">
          <div data-qa="POSTING_CARD_GALLERY" class="gallery">
            <img src="https://img.example/720x532/secret-four.jpg" />
            <img src="https://img.example/720x532/secret-five.jpg" />
            <img src="https://img.example/720x532/secret-six.jpg" />
            <img src="https://img.example/720x532/secret-seven.jpg" />
          </div>
        </div>
        <script type="application/ld+json">{
          "@type": "RealEstateListing",
          "image": [
            "https://img.example/360x266/ld-one.jpg",
            { "@type": "ImageObject", "url": "https://img.example/ld-two-800x600.webp" },
            { "@type": "ImageObject", "contentUrl": "https://cdn.example/c_fill,w_640,h_480/ld-three.png" }
          ],
          "logo": "https://ignored.example/logo.png",
          "publisher": { "image": "https://ignored.example/pub.png" }
        }</script>
        <script type="application/ld+json">{ not valid json</script>
        <script>
          window.__DATA__ = {
            photo: "https:\\/\\/script.example\\/gallery\\/room-1200w.jpg?w=1200&token=secret999",
            other: "https:\\u002F\\u002Fscript.example\\u002Fgallery\\u002Fkit.jpg?resize=800x600",
            api: "https://api.example/listings/99887766"
          };
        </script>
      </body>
    </html>
  `;

  const report = surveyPhotos('site.example', [{ url: 'https://site.example/buscar', html }], 'div[data-to-posting]');

  assert.equal(report.pages, 1);
  assert.equal(report.cards, 3);

  const gallery = report.places.find((entry) => entry.place.includes('POSTING_CARD_GALLERY'));
  assert.deepEqual(gallery, {
    place: 'div > div[data-qa="POSTING_CARD_GALLERY"].gallery > img',
    scope: 'card',
    images: 7,
    inCount: 3,
    totalCount: 3,
    min: 1,
    median: 2,
    max: 4,
  });

  const publisher = report.places.find((entry) => entry.place.includes('publisher'));
  assert.equal(publisher?.images, 1);
  assert.equal(publisher?.inCount, 1);

  const jsonLd = report.places.find((entry) => entry.place === 'JSON-LD image');
  assert.deepEqual(jsonLd, {
    place: 'JSON-LD image',
    scope: 'page',
    images: 3,
    inCount: 1,
    totalCount: 1,
    min: 3,
    median: 3,
    max: 3,
  });

  const scriptData = report.places.find((entry) => entry.place === 'script data');
  assert.deepEqual(scriptData, {
    place: 'script data',
    scope: 'page',
    images: 2,
    inCount: 1,
    totalCount: 1,
    min: 2,
    median: 2,
    max: 2,
  });

  assert.deepEqual(report.hosts, [
    { value: 'img.example', count: 9 },
    { value: 'script.example', count: 2 },
    { value: 'cdn.example', count: 1 },
    { value: 'logo.example', count: 1 },
  ]);

  assert.deepEqual(report.sizeForms, [
    { value: '/NxN/', count: 8 },
    { value: '-Nw.jpg', count: 1 },
    { value: '-NxN.webp', count: 1 },
    { value: '?resize=NxN', count: 1 },
    { value: '?w=N', count: 1 },
    { value: '/h_N/', count: 1 },
    { value: '/w_N/', count: 1 },
  ]);
});

test('reads lazy attributes, srcset with commas, picture sources and relative URLs', () => {
  const html = `
    <article class="snippet">
      <div data-test="snippet__image">
        <picture>
          <source data-srcset="https://cdn.example/c_fill,w_400,h_300/a.webp 400w,https://cdn.example/c_fill,w_800,h_600/a.webp 800w" />
          <img
            src="data:image/svg+xml;base64,PHN2Zz4="
            data-lazy="/photos/room@2x.png"
            data-original="https://img.example/room_320x240.jpg"
            srcset="data:image/png;base64,AAA= 1x, https://img.example/room_640x480.jpg 2x"
          />
        </picture>
      </div>
    </article>
  `;

  const report = surveyPhotos('properati.com.pe', [{ url: 'https://www.properati.com.pe/s', html }], 'article.snippet');

  assert.equal(report.cards, 1);
  assert.deepEqual(
    report.places.map((entry) => ({ place: entry.place, images: entry.images })),
    [
      { place: 'article.snippet > div[data-test="snippet__image"] > picture > img', images: 1 },
      { place: 'article.snippet > div[data-test="snippet__image"] > picture > source', images: 1 },
    ],
  );
  assert.deepEqual(report.hosts, [
    { value: 'cdn.example', count: 2 },
    { value: 'img.example', count: 2 },
    { value: 'www.properati.com.pe', count: 1 },
  ]);
  assert.deepEqual(report.sizeForms, [
    { value: '_NxN.jpg', count: 2 },
    { value: '/h_N/', count: 2 },
    { value: '/w_N/', count: 2 },
    { value: '@Nx.png', count: 1 },
  ]);
});

test('computes fractional median for even card counts and supports null cardSelector', () => {
  const page1 = `
    <div class="property-item"><img src="https://img.example/a.jpg" /></div>
    <div class="property-item">
      <img src="https://img.example/b.jpg" />
      <img src="https://img.example/c.jpg" />
    </div>
  `;
  const report = surveyPhotos('roomver.com', [{ url: 'https://roomver.com/distrito/lince', html: page1 }], 'div.property-item');
  assert.equal(report.places[0].median, 1.5);
  assert.deepEqual(formatPhotoSurvey(report), [
    'roomver.com: 1 pages, 2 cards',
    '',
    'Places:',
    '- div.property-item > img | images: 3 | in: 2/2 cards | min: 1 | median: 1.5 | max: 2',
    '',
    'Image hosts:',
    '- img.example: 3',
    '',
    'Size forms:',
    '- (none)',
  ]);

  const jsonLdOnly = surveyPhotos(
    'nexoinmobiliario.pe',
    [
      {
        url: 'https://nexoinmobiliario.pe/proyectos',
        html: `
          <div class="card"><img src="https://ignored.example/card.jpg" /></div>
          <script type="application/ld+json">{"@type":"Apartment","image":"https://nexo.example/p.jpg"}</script>
        `,
      },
    ],
    null,
  );
  assert.equal(jsonLdOnly.cards, 0);
  assert.deepEqual(jsonLdOnly.places, [
    {
      place: 'JSON-LD image',
      scope: 'page',
      images: 1,
      inCount: 1,
      totalCount: 1,
      min: 1,
      median: 1,
      max: 1,
    },
  ]);
  assert.deepEqual(jsonLdOnly.hosts, [{ value: 'nexo.example', count: 1 }]);
});

test('never prints paths, full addresses, alt text, listing ids, page text or unsafe attribute values', () => {
  const html = `
    <div data-to-posting="/alquiler/departamento-en-miraflores-987654321">
      <div data-qa="card-987654321" data-test="owner@example.com" class="safe-class item-123456 user@mail.com w-1/2 https://leak.example/x">
        <img
          src="https://img.example/private-folder/987654321/kitchen-360x266.jpg?phone=999111222&signature=topsecret"
          alt="Av. Inventada 456 Dpto 302 llamar 999111222"
        />
        <img src="https://123456.badhost.example/photo.jpg" />
      </div>
      <p>Texto privado del anuncio con telefono 999111222</p>
      <script>const leaked = "https://script.example/private-path/987654321.jpg?token=abcxyz";</script>
    </div>
  `;

  const report = surveyPhotos('urbania.pe', [{ url: 'https://urbania.pe/alquiler/secret', html }], 'div[data-to-posting]');
  const output = formatPhotoSurvey(report).join('\n');

  const forbidden = [
    'https://',
    'http://',
    'private-folder',
    'private-path',
    '987654321',
    '123456',
    'kitchen',
    'topsecret',
    'abcxyz',
    'phone=',
    'signature=',
    'Av. Inventada',
    '999111222',
    'Texto privado',
    'owner@example.com',
    'user@mail.com',
    'leak.example',
    '@',
    'miraflores',
    'departamento',
  ];
  for (const snippet of forbidden) {
    assert.equal(output.includes(snippet), false, `Output must not include "${snippet}":\n${output}`);
  }

  assert.match(output, /\[data-qa="\(hidden\)"\]/);
  assert.match(output, /\[data-test="\(hidden\)"\]/);
  assert.match(output, /\.safe-class\.\(hidden\)\.w-1\/2/);
  assert.match(output, /- \(hidden\): 1/);
  assert.match(output, /- img\.example: 1/);
  assert.match(output, /- -NxN\.jpg: 1/);
});

test('hides control characters, percent-encoded @ and relative paths in data-qa/data-test while keeping Tailwind classes', () => {
  const html = `
    <div data-to-posting="/alquiler/1">
      <div data-qa="alquiler/departamento-miraflores" data-test="owner%40mail.example" class="w-1/2 ctrl\u001b[31m pct%40tok">
        <img src="https://img.example/photo.jpg" />
      </div>
    </div>
  `;

  const report = surveyPhotos('urbania.pe', [{ url: 'https://urbania.pe/alquiler', html }], 'div[data-to-posting]');
  const output = formatPhotoSurvey(report).join('\n');

  assert.equal(output.includes('alquiler/departamento-miraflores'), false);
  assert.equal(output.includes('%40'), false);
  assert.equal(output.includes('\u001b'), false);
  assert.match(output, /\[data-qa="\(hidden\)"\]/);
  assert.match(output, /\[data-test="\(hidden\)"\]/);
  assert.match(output, /\.w-1\/2\.\(hidden\)/);
});
