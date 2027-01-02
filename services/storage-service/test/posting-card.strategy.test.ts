import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, mock, test } from 'node:test';
import { JobOutcomeService } from '../src/services/job-outcome.service';
import { RealEstateExtractorService } from '../src/services/real-estate-extractor.service';
import { PostingCardStrategy } from '../src/services/real-estate-strategies/posting-card.strategy';

const SITES = [
  { name: 'Urbania', domain: 'urbania.pe', fixture: 'property-search-cards.html' },
  { name: 'Adondevivir', domain: 'adondevivir.com', fixture: 'adondevivir-search-cards.html' },
];

beforeEach(() => {
  mock.method(console, 'log', () => {});
});

for (const { name, domain, fixture } of SITES) {
  const html = readFileSync(join(__dirname, 'fixtures', fixture), 'utf-8');
  const search = `https://www.${domain}/buscar/alquiler-de-departamentos-en-valle-inventado--ciudad-ficticia`;

  test(`${name}: reads every fact of the posting cards`, () => {
    const { listings, rejections, metadata } = new RealEstateExtractorService().extractListings(html, search);
    const [full] = listings;

    assert.equal(metadata.strategyUsed, name);
    assert.equal(listings.length, 2);
    assert.deepEqual(rejections, []);
    assert.deepEqual(
      [full.listingId, full.domain, full.url],
      ['900000001', domain, `https://${domain}/inmueble/invented-900000001`],
    );
    assert.deepEqual([full.operation, full.propertyType], ['rent', 'apartment']);
    assert.deepEqual(full.price, { amount: 1234, currency: 'PEN', usdAmount: 321 });
    assert.deepEqual(full.maintenance, { amount: 111, currency: 'PEN' });
    assert.deepEqual([full.areaM2, full.bedrooms, full.bathrooms], [50, 2, 1]);
    assert.deepEqual([full.district, full.publishedAt], ['Valle Inventado', '2026-03-04']);
    assert.deepEqual([full.parking, full.balcony, full.petsAllowed, full.furnished], [true, true, true, true]);
  });

  test(`${name}: passes the address and texts on`, () => {
    const [candidate] = new PostingCardStrategy(name, domain).extract(html, search);

    assert.equal(candidate.address, 'Calle Imaginaria 123');
    assert.equal(candidate.category, 'alquiler de departamentos');
    assert.equal(candidate.description, 'Departamento ficticio creado para pruebas.');
  });

  test(`${name}: takes the photos of the card's gallery, then those of its structured data, and no other picture`, () => {
    const withPhotos = html
      .replace('"datePosted"', '"image": ["/avisos/4.jpg"], "datePosted"')
      .replace(
        '<div data-qa="POSTING_CARD_PRICE">',
        `<div data-qa="POSTING_CARD_GALLERY"><div class="lazyload-wrapper"><img src="/avisos/1.jpg"></div>
           <div class="lazyload-wrapper"><div class="gallery-container"><img data-src="/avisos/2.jpg"><button class="gallery-nav-button--next"><img src="/iconos/flecha.png"></button></div></div></div>
         <div class="multimediaGallery"><div class="flickity-slider"><img class="flickity-lazyloaded" src="/avisos/3.jpg"></div></div>
         <div class="postingPublisher-module__logos-containers"><img data-qa="POSTING_CARD_PUBLISHER" src="/logos/agencia.jpg"></div>
         <div class="postingPrices-module__discount"><img src="/iconos/descuento.png"></div>$&`,
      )
      .concat('<script type="application/ld+json">{"@type": "Organization", "image": "/logos/sitio.jpg"}</script>');
    const { galleries } = new RealEstateExtractorService().extractListings(withPhotos, search);

    assert.deepEqual(galleries, [
      {
        listing: [domain, '900000001', 'rent'],
        images: [1, 2, 3, 4].map((photo) => ({ sizes: [{ url: `https://www.${domain}/avisos/${photo}.jpg` }] })),
      },
      { listing: [domain, '900000002', 'rent'], images: [] },
    ]);
  });

  test(`${name}: leaves a building with many units out without failing the page`, () => {
    const building = `<div data-id="900000003" data-posting-type="DEVELOPMENT" data-to-posting="/inmueble/invented-900000003">
      <span>Departamentos desde</span>
      <div data-qa="POSTING_CARD_PRICE">S/ 1,000</div>
      <div data-qa="POSTING_CARD_FEATURES"><span>40 m² tot.</span><span>1 dorm.</span></div>
    </div>`;
    const { listings, unread, metadata } = new RealEstateExtractorService().extractListings(html + building, search);

    assert.deepEqual(listings.map(({ listingId }) => listingId), ['900000001', '900000002']);
    assert.deepEqual(unread, [[domain, '900000003', 'other']]);
    assert.equal(metadata.errors, undefined);
  });

  test(`${name}: sends a page without cards or structured data to review`, async () => {
    const log = mock.method(console, 'log', () => {});
    const save = async () => assert.fail('nothing to save');
    const outcomes = new JobOutcomeService(
      { saveProducts: save, correctProducts: save },
      { saveListings: save, correctListings: save },
      { recordPage: save, closeUnaccepted: save },
      { request: async () => null },
      { saveFetched: async () => {}, saveReprocessed: async () => {} },
      { saveProjects: save },
      { saveFetched: async () => {}, saveReprocessed: async () => {} },
    );

    await outcomes.recordFetched({ jobId: 'job', url: search, html: '<p>nothing here</p>', fetchedAt: new Date() });

    const { state, reason } = JSON.parse(String(log.mock.calls.at(-1)?.arguments[0]));
    assert.deepEqual([state, reason], ['needs_review', 'No listings extracted: no listings on the page']);
  });
}

const postingCard = (link: string, location = 'Valle Inventado') => `<div data-id="900000001" data-to-posting="${link}">
  <div data-qa="POSTING_CARD_PRICE">S/ 1,500</div>
  <div data-qa="POSTING_CARD_LOCATION">${location}</div>
  <div data-qa="POSTING_CARD_DESCRIPTION">Aviso inventado</div>
</div>`;
const readCard = (link: string, search: string) =>
  new RealEstateExtractorService().extractListings(postingCard(link), search).listings[0];

test('Urbania: in a search of every property type, only a link that states a home gives a whole home', () => {
  const read = (slug: string) => {
    const link = `/inmueble/clasificado/${slug}-900000001`;
    const listing = readCard(link, 'https://urbania.pe/buscar/alquiler-de-propiedades-en-lince--lima--lima?page=2');
    return [listing.operation, listing.rentalUnit];
  };
  const homes = ['invented-alquiler-de-departamento-en-valle-inventado', 'invented-alquiler-de-casa-en-valle-inventado'];
  const others = [
    'invented-alquiler-de-habitacion-en-casas-inventadas',
    'invented-alquiler-de-oficina-en-valle-inventado',
    'invented-habitacion-amoblada-casa-familiar',
    'invented-alquiler-de-casa-oficina-en-valle-inventado',
    'invented-habitacion-alquiler-de-casa-en-valle-inventado',
    'invented',
  ];

  for (const slug of homes) assert.deepEqual(read(slug), ['rent', 'whole_home'], slug);
  for (const slug of others) assert.deepEqual(read(slug), ['rent', 'unknown'], slug);
});

test('Urbania: in a search of apartments, houses and rooms, the link says what each card is', () => {
  const read = (slug: string) => {
    const search = 'https://urbania.pe/buscar/alquiler-de-casas-o-departamentos-o-habitaciones-en-lince--lima--lima?page=2';
    const listing = readCard(`/inmueble/clasificado/${slug}-900000001`, search);
    return [listing.operation, listing.propertyType, listing.rentalUnit];
  };

  assert.deepEqual(read('invented-alquiler-de-departamento-en-valle-inventado'), ['rent', 'apartment', 'whole_home']);
  assert.deepEqual(read('invented-alquiler-de-casa-en-valle-inventado'), ['rent', 'house', 'whole_home']);
  assert.deepEqual(read('invented-alquiler-de-habitacion-en-valle-inventado'), ['rent', 'other', 'unknown']);
});

test('Urbania: a district search keeps the district that each card shows', () => {
  const search = 'https://urbania.pe/buscar/alquiler-de-propiedades-en-lince--lima--lima';
  const districtOf = (location: string) =>
    new RealEstateExtractorService().extractListings(postingCard('/inmueble/clasificado/invented-900000001', location), search).listings[0].district;

  assert.equal(districtOf('Lince, Lima'), 'Lince');
  assert.equal(districtOf('Zona Azul, Jesús María, Lima, Lima'), 'Jesús María');
});

test('Adondevivir: every page of the search gives the operation and the type', () => {
  for (const page of ['', '-pagina-2']) {
    const search = `https://www.adondevivir.com/departamentos-en-alquiler-en-lince${page}.html`;
    const listing = readCard('/propiedades/clasificado/invented-de-estreno-900000001.html', search);

    assert.deepEqual([listing.operation, listing.propertyType, listing.rentalUnit], ['rent', 'apartment', 'whole_home']);
  }
});

test('Adondevivir: the number before .html ties a card to its structured data', () => {
  const link = '/propiedades/clasificado/invented-900000001.html';
  const entity = { url: link, datePosted: '3/4/26' };
  const data = JSON.stringify({ '@type': 'RealEstateListing', mainEntity: [entity] });
  const html = `<script type="application/ld+json">${data}</script>${postingCard(link)}`;
  const [candidate] = new PostingCardStrategy('Adondevivir', 'adondevivir.com').extract(html, 'https://www.adondevivir.com/invented.html');

  assert.equal(candidate.publishedAt, '2026-03-04');
});

for (const { name, domain } of SITES) {
  const read = (description: string, field = '') => {
    const card = `<div data-id="900000001" data-to-posting="/inmueble/invented-900000001">
      <div data-qa="POSTING_CARD_PRICE">S/ 1,500</div><div data-qa="expensas">${field}</div>
      <div data-qa="POSTING_CARD_DESCRIPTION">${description}</div>
    </div>`;
    const search = `https://${domain}/buscar/alquiler-de-departamentos-en-valle-inventado`;
    return new RealEstateExtractorService().extractListings(card, search).listings[0];
  };

  test(`${name}: reads the utilities from the description, line by line`, () => {
    const bills = (description: string) => {
      const { billsIncluded, billsCovered, billsCoveredBy } = read(description);
      return [billsIncluded, billsCovered, billsCoveredBy];
    };

    assert.deepEqual(bills('Departamento en Lince<br>- El mantenimiento incluye agua'), ['some', ['water'], 'maintenance']);
    assert.deepEqual(bills('Precio incluye mantenimiento, luz y agua'), ['all', ['electricity', 'water'], 'rent']);
    assert.deepEqual(bills('Servicios no incluidos'), ['none', null, null]);
    assert.deepEqual(bills('Incluye agua y luz<br>a cargo del inquilino'), [null, null, null]);
  });

  test(`${name}: takes the maintenance from the description only when the card's own field has none`, () => {
    const soles = (amount: number) => ({ amount, currency: 'PEN' });

    assert.deepEqual(read('Mantenimiento: S/ 222', 'S/ 111 Mantenimiento').maintenance, soles(111));
    assert.deepEqual(read('Incluye mantenimiento', 'S/ 111 Mantenimiento').maintenance, soles(111));
    assert.deepEqual(read('Mantenimiento: S/. 222 (incluye agua)').maintenance, soles(222));
    assert.deepEqual(read('Mantenimiento US$ 1,222.50 mensual').maintenance, { amount: 1222.5, currency: 'USD' });
    assert.equal(read('Precio incluye mantenimiento').maintenance, 'included');
    assert.equal(read('Precio con mantenimiento S/ 1,722').maintenance, null);
    assert.equal(read('No incluye mantenimiento').maintenance, null);
  });

  test(`${name}: never stores or logs the description`, () => {
    const log = mock.method(console, 'log', () => {});

    const listing = read('Precio incluye agua. Contacto inventado: 900 000 000');

    const output = JSON.stringify([listing, log.mock.calls.map((call) => call.arguments)]);
    assert.doesNotMatch(output, /Contacto|900 000 000/);
  });

  const RENTALS = `https://${domain}/buscar/alquiler-de-departamentos-en-valle-inventado`;
  const structured = (entity: object) => {
    const mainEntity = [{ url: '/inmueble/invented-900000001', numberOfBedrooms: 1, ...entity }];
    return `<script type="application/ld+json">${JSON.stringify({ '@type': 'RealEstateListing', mainEntity })}</script>`;
  };
  const furnishedOf = (html: string, search = RENTALS) =>
    new RealEstateExtractorService().extractListings(html, search).listings[0].furnished;

  test(`${name}: reads if a rental is furnished from the description of its card`, () => {
    assert.equal(read('Departamento amoblado<br>Cerca al parque').furnished, true);
    assert.equal(read('Vista al parque<br>Sin muebles').furnished, false);
    assert.equal(read('Vista al parque. Departamento amoblado con…').furnished, null);
    assert.equal(read('Cocina amoblada').furnished, null);
  });

  test(`${name}: reads if a rental is furnished from the title and amenities of its structured data`, () => {
    const card = postingCard('/inmueble/invented-900000001');
    const label = (value: unknown) => ({ amenityFeature: [{ name: 'Amoblado', value }] });

    for (const html of [card, '']) {
      assert.equal(furnishedOf(structured({ name: 'Departamento amoblado' }) + html), true);
      assert.equal(furnishedOf(structured(label(true)) + html), true);
      assert.equal(furnishedOf(structured(label(false)) + html), false);
      assert.equal(furnishedOf(structured({ ...label(true), name: 'Departamento sin amoblar' }) + html), null);
    }
    assert.equal(furnishedOf(structured({ description: 'Departamento amoblado' })), true);
  });

  test(`${name}: a home for sale is furnished only when a label says so`, () => {
    const sales = RENTALS.replace('alquiler', 'venta');
    const described = { name: 'Departamento amoblado', description: 'Departamento amoblado' };
    const labelled = { ...described, description: 'Sin muebles', amenityFeature: ['Amoblado'] };
    const card = postingCard('/inmueble/invented-900000001').replace('Aviso inventado', 'Departamento amoblado');

    for (const html of [card, '']) {
      assert.equal(furnishedOf(structured(described) + html, sales), null);
      assert.equal(furnishedOf(structured(labelled) + html, sales), true);
    }
  });

  test(`${name}: never stores or logs the title or the description that says it is furnished`, () => {
    const log = mock.method(console, 'log', () => {});
    const texts = { name: 'Departamento amoblado, Titulillo', description: 'Amoblado. Textillo inventado' };
    const card = postingCard('/inmueble/invented-900000001').replace('Aviso inventado', texts.description);

    const pages = [structured(texts) + card, structured(texts)];
    const results = pages.map((html) => new RealEstateExtractorService().extractListings(html, RENTALS));

    assert.deepEqual(results.map(({ listings }) => listings[0].furnished), [true, true]);
    const output = JSON.stringify([results, log.mock.calls.map((call) => call.arguments)]);
    assert.doesNotMatch(output, /Titulillo|Textillo|amoblado/i);
  });

  test(`${name}: reads fridge and washing machine for rentals, leaves sales empty, and logs no text`, () => {
    const log = mock.method(console, 'log', () => {});
    const sales = RENTALS.replace('alquiler', 'venta');
    const card = postingCard('/inmueble/invented-900000001').replace(
      'Aviso inventado',
      'Incluye refrigeradora y lavadora. Textillo inventado',
    );
    const saleCardHtml = card.replace('S/ 1,500', 'US$ 120,000');
    const structuredRental = structured({
      name: 'Titulillo incluye refrigeradora',
      description: 'Sin lavadora. Textillo inventado',
    });

    const [cardResult] = new RealEstateExtractorService().extractListings(card, RENTALS).listings;
    const [structuredResult] = new RealEstateExtractorService().extractListings(structuredRental, RENTALS).listings;
    const [saleCard] = new RealEstateExtractorService().extractListings(saleCardHtml, sales).listings;
    const [saleStructured] = new RealEstateExtractorService().extractListings(structuredRental, sales).listings;

    assert.deepEqual([cardResult.fridge, cardResult.washingMachine], [true, true]);
    assert.deepEqual([structuredResult.fridge, structuredResult.washingMachine], [true, false]);
    assert.deepEqual([saleCard.fridge, saleCard.washingMachine], [null, null]);
    assert.deepEqual([saleStructured.fridge, saleStructured.washingMachine], [null, null]);
    const output = JSON.stringify([cardResult, structuredResult, log.mock.calls.map((call) => call.arguments)]);
    assert.doesNotMatch(output, /Titulillo|Textillo|refrigeradora|lavadora/i);
  });
}

test('Urbania: in a sale search of every property type, only a sale home link gives a whole home', () => {
  const read = (slug: string) => {
    const link = `/inmueble/clasificado/${slug}-900000001`;
    const html = postingCard(link).replace('S/ 1,500', 'US$ 120,000');
    const listing = new RealEstateExtractorService().extractListings(
      html,
      'https://urbania.pe/buscar/venta-de-propiedades-en-lince--lima--lima?page=2',
    ).listings[0];
    return [listing.operation, listing.propertyType, listing.rentalUnit];
  };

  assert.deepEqual(read('invented-venta-de-departamento-en-valle-inventado'), ['sale', 'apartment', 'whole_home']);
  assert.deepEqual(read('invented-venta-de-casa-en-valle-inventado'), ['sale', 'house', 'whole_home']);
  assert.deepEqual(read('invented-venta-de-oficina-en-valle-inventado'), ['sale', 'office', 'unknown']);
  assert.deepEqual(read('invented-venta-de-terreno-en-valle-inventado'), ['sale', 'land', 'unknown']);
  assert.deepEqual(read('invented-venta-de-lote-en-valle-inventado'), ['sale', 'land', 'unknown']);
  assert.deepEqual(read('invented-venta-de-local-comercial-en-valle-inventado'), ['sale', 'commercial', 'unknown']);
  assert.deepEqual(read('invented-venta-de-tienda-en-valle-inventado'), ['sale', 'commercial', 'unknown']);
});

test('each posting card site takes only the price labelled for its operation', () => {
  const cardWithPrice = (price: string) => `<div data-id="900000001" data-to-posting="/inmueble/invented-900000001">
    <div data-qa="POSTING_CARD_PRICE">${price}</div>
    <div data-qa="POSTING_CARD_FEATURES"><span>80 m² tot.</span><span>2 dorm.</span></div>
    <div data-qa="POSTING_CARD_LOCATION">Valle Inventado</div>
  </div>`;

  for (const { domain } of SITES) {
    const saleSearch = `https://${domain}/buscar/venta-de-departamentos-en-valle-inventado`;
    const rentSearch = `https://${domain}/buscar/alquiler-de-departamentos-en-valle-inventado`;
    const priceOf = (price: string, search: string) =>
      new RealEstateExtractorService().extractListings(cardWithPrice(price), search).listings[0].price;

    assert.deepEqual(
      priceOf('Venta: US$ 120,000 | Alquiler: S/ 3,500', saleSearch),
      { amount: 120000, currency: 'USD', usdAmount: null },
    );
    assert.deepEqual(
      priceOf('Alquiler: S/ 3,500 | Venta: US$ 120,000', saleSearch),
      { amount: 120000, currency: 'USD', usdAmount: null },
    );
    assert.deepEqual(
      priceOf('Alquiler: S/ 3,500 | Venta: US$ 120,000', rentSearch),
      { amount: 3500, currency: 'PEN', usdAmount: null },
    );
    assert.deepEqual(
      priceOf('Venta: S/ 450,000 · US$ 120,000 | Alquiler: S/ 3,500 · US$ 950', saleSearch),
      { amount: 450000, currency: 'PEN', usdAmount: 120000 },
    );
    assert.equal(priceOf('Venta o alquiler: US$ 120,000 / S/ 3,500', saleSearch), null);
    assert.equal(priceOf('Venta / Alquiler: US$ 120,000', saleSearch), null);
    assert.equal(priceOf('US$ 120,000 (venta) / S/ 3,500 (alquiler)', saleSearch), null);
    assert.equal(priceOf('Alquiler: S/ 3,500', saleSearch), null);
  }
});

test('each posting card site reads a sale card with its price, area, rooms, parking and district', () => {
  const card = `<div data-id="900000001" data-to-posting="/inmueble/invented-900000001">
    <div data-qa="POSTING_CARD_PRICE">US$ 145,000</div>
    <div data-qa="POSTING_CARD_FEATURES"><span>72 m² cub.</span><span>90 m² tot.</span><span>3 dorm.</span><span>2 baños</span><span>1 estac.</span></div>
    <div data-qa="POSTING_CARD_LOCATION">Valle Inventado</div>
    <div data-qa="POSTING_CARD_DESCRIPTION">Departamento en venta, ideal para alquilar por habitaciones.</div>
  </div>`;

  for (const { domain } of SITES) {
    const saleSearch = `https://${domain}/buscar/venta-de-departamentos-en-valle-inventado`;
    const [listing] = new RealEstateExtractorService().extractListings(card, saleSearch).listings;

    assert.equal(listing.operation, 'sale');
    assert.equal(listing.propertyType, 'apartment');
    assert.deepEqual(listing.price, { amount: 145000, currency: 'USD', usdAmount: null });
    assert.deepEqual(
      [listing.areaM2, listing.builtAreaM2, listing.bedrooms, listing.bathrooms, listing.parking],
      [90, 72, 3, 2, true],
    );
    assert.equal(listing.district, 'Valle Inventado');
    assert.equal(listing.rentalUnit, 'whole_home');
    assert.equal(listing.roommateOption, null);
  }
});

test('each posting card site has a parser version', () => {
  for (const { name, domain } of SITES) assert.equal(new PostingCardStrategy(name, domain).version, 8);
});
