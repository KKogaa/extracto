import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, mock, test } from 'node:test';
import { JobOutcomeService } from '../src/services/job-outcome.service';
import { RealEstateExtractorService } from '../src/services/real-estate-extractor.service';
import { SchemaOrgStrategy } from '../src/services/real-estate-strategies/schema-org.strategy';

const PAGE = readFileSync(join(__dirname, 'fixtures', 'schema-org-listings.html'), 'utf-8');
const SITES = [
  { name: 'Nexoinmobiliario', domain: 'nexoinmobiliario.pe' },
];
const jsonLd = (data: unknown) => `<script type="application/ld+json">${JSON.stringify(data)}</script>`;

beforeEach(() => {
  mock.method(console, 'log', () => {});
  mock.method(console, 'error', () => {});
});

for (const { name, domain } of SITES) {
  const link = `https://www.${domain}/buscar/inventado`;
  const extract = (html: string) => new RealEstateExtractorService().extractListings(html, link);

  test(`${name}: reads every fact the structured data states`, () => {
    const { listings, rejections, metadata } = extract(PAGE);
    const [full] = listings;

    assert.equal(metadata.strategyUsed, name);
    assert.deepEqual(rejections, [{ reason: 'no stable id', count: 1 }]);
    assert.equal(listings.length, 1);
    assert.deepEqual(
      [full.listingId, full.domain, full.url],
      ['INV-1', domain, `https://www.${domain}/inmueble/alquiler-invented-111`],
    );
    assert.deepEqual([full.operation, full.propertyType], ['rent', 'apartment']);
    assert.deepEqual(full.price, { amount: 2345, currency: 'PEN', usdAmount: null });
    assert.deepEqual(full.maintenance, { amount: 150, currency: 'PEN' });
    assert.deepEqual([full.areaM2, full.bedrooms, full.bathrooms], [64, 2, 1]);
    assert.deepEqual([full.district, full.publishedAt], ['Valle Inventado', '2026-03-04']);
    assert.deepEqual([full.parking, full.balcony, full.petsAllowed, full.furnished], [true, true, true, true]);
  });

  test(`${name}: passes the address, type and texts on`, () => {
    const [candidate] = new SchemaOrgStrategy(name, domain).extract(PAGE, link);

    assert.deepEqual(
      [candidate.address, candidate.category, candidate.title, candidate.description],
      [
        'Calle Imaginaria 123',
        'Apartment',
        'Departamento ficticio en alquiler',
        'Departamento inventado para pruebas.',
      ],
    );
  });

  test(`${name}: takes the images of the listing in order and no logo`, () => {
    const listing = {
      '@type': 'Apartment',
      identifier: 7,
      url: '/inmueble/invented',
      numberOfBedrooms: 1,
      image: ['/fotos/1.jpg', { '@type': 'ImageObject', contentUrl: '/fotos/2.jpg' }],
      logo: '/logo.jpg',
      seller: { image: '/persona.jpg' },
    };

    assert.deepEqual(extract(jsonLd(listing)).galleries, [
      {
        listing: [domain, '7', 'other'],
        images: [1, 2].map((photo) => ({ sizes: [{ url: `https://www.${domain}/fotos/${photo}.jpg` }] })),
      },
    ]);
  });

  test(`${name}: reads the listings of an item list`, () => {
    const item = { '@type': 'Apartment', identifier: 7, url: '/inmueble/invented', numberOfBedrooms: 1 };
    const { listings } = extract(jsonLd({ '@type': 'ItemList', itemListElement: [{ '@type': 'ListItem', item }] }));

    assert.deepEqual(listings.map(({ listingId, bedrooms }) => [listingId, bedrooms]), [['7', 1]]);
  });

  test(`${name}: reads an item list that is the page's main entity`, () => {
    const item = { '@type': 'Apartment', identifier: 7, url: '/inmueble/invented', numberOfBedrooms: 1 };
    const list = { '@type': 'ItemList', itemListElement: [{ '@type': 'ListItem', item }] };

    const { listings } = extract(jsonLd({ '@type': 'RealEstateListing', mainEntity: list }));

    assert.deepEqual(listings.map(({ listingId }) => listingId), ['7']);
  });

  test(`${name}: reads a single offer in a list, the locality under a city and a family residence`, () => {
    const listing = {
      '@type': 'SingleFamilyResidence',
      identifier: 'INV-2',
      url: '/inmueble/invented',
      offers: [{ price: 900, priceCurrency: 'PEN' }],
      contentLocation: { name: 'Lima' },
      address: { addressLocality: 'Valle Inventado' },
    };

    const [read] = extract(jsonLd(listing)).listings;

    assert.deepEqual([read.price?.amount, read.district, read.propertyType], [900, 'Valle Inventado', 'house']);
  });

  test(`${name}: rejects a listing without one identifier and takes none from the link`, () => {
    for (const identifier of [undefined, ['INV-1', 'INV-2']]) {
      const listing = { '@type': 'Apartment', identifier, url: '/inmueble/900000001', numberOfBedrooms: 1 };

      const { listings, rejections } = extract(jsonLd(listing));

      assert.deepEqual([listings, rejections], [[], [{ reason: 'no stable id', count: 1 }]]);
    }
  });

  test(`${name}: reads maintenance that is included`, () => {
    const [listing] = extract(PAGE.replace('"value": 150', '"value": "Incluido"')).listings;

    assert.equal(listing.maintenance, 'included');
  });

  const home = { '@type': 'Apartment', identifier: 7, url: '/inmueble/alquiler-invented', numberOfBedrooms: 1 };

  test(`${name}: reads if a rental is furnished from its title, description and amenities`, () => {
    const furnishedOf = (facts: object) => extract(jsonLd({ ...home, ...facts })).listings[0].furnished;

    assert.equal(furnishedOf({ name: 'Departamento amoblado' }), true);
    assert.equal(furnishedOf({ description: 'Vista al parque.\nSin muebles' }), false);
    assert.equal(furnishedOf({ description: 'Vista al parque. Departamento amoblado con...' }), null);
    assert.equal(furnishedOf({ amenityFeature: [{ name: 'Amoblado', value: false }] }), false);
    assert.equal(furnishedOf({ amenityFeature: ['Amoblado'], description: 'Sin muebles' }), null);
  });

  test(`${name}: a home for sale is furnished only when a label says so`, () => {
    const sale = { ...home, url: '/inmueble/venta-invented', description: 'Sin muebles' };

    assert.equal(extract(jsonLd(sale)).listings[0].furnished, null);
    assert.equal(extract(jsonLd({ ...sale, amenityFeature: ['Amoblado'] })).listings[0].furnished, true);
  });

  test(`${name}: never stores or logs the title or the description`, () => {
    const log = mock.method(console, 'log', () => {});

    const result = extract(jsonLd({ ...home, name: 'Titulillo', description: 'Amoblado. Textillo inventado' }));

    assert.equal(result.listings[0].furnished, true);
    const output = JSON.stringify([result, log.mock.calls.map((call) => call.arguments)]);
    assert.doesNotMatch(output, /Titulillo|Textillo|amoblado/i);
  });

  test(`${name}: reads fridge and washing machine for rentals, leaves sales empty, and logs no text`, () => {
    const log = mock.method(console, 'log', () => {});
    const sale = { ...home, url: '/inmueble/venta-invented', description: 'Incluye refrigeradora y lavadora' };

    const rentalResult = extract(
      jsonLd({ ...home, name: 'Titulillo', description: 'Incluye refrigeradora y sin lavadora. Textillo inventado' }),
    );
    const [rental] = rentalResult.listings;
    const [saleListing] = extract(jsonLd(sale)).listings;
    const [amenityRental] = extract(
      jsonLd({ ...home, amenityFeature: [{ name: 'Refrigeradora', value: true }, { name: 'Lavadora', value: false }] }),
    ).listings;

    assert.deepEqual([rental.fridge, rental.washingMachine], [true, false]);
    assert.deepEqual([amenityRental.fridge, amenityRental.washingMachine], [true, false]);
    assert.deepEqual([saleListing.fridge, saleListing.washingMachine], [null, null]);
    const output = JSON.stringify([rentalResult, log.mock.calls.map((call) => call.arguments)]);
    assert.doesNotMatch(output, /Titulillo|Textillo|refrigeradora|lavadora/i);
  });

  test(`${name}: reports a block that is not valid JSON next to readable listings`, () => {
    const { listings, rejections } = extract(`${PAGE}<script type="application/ld+json">{ not json</script>`);

    assert.equal(listings.length, 1);
    assert.deepEqual(rejections, [{ reason: 'no stable id', count: 2 }]);
  });

  test(`${name}: sends a page without structured listings to review as unread`, async () => {
    const unread = ['<p>Departamento en alquiler</p>', jsonLd({ '@type': 'Organization' }), '<script type="application/ld+json">{ not json</script>'];
    const log = mock.method(console, 'log', () => {});
    const save = async () => assert.fail('nothing to save');
    const outcomes = new JobOutcomeService(
      { saveProducts: save, correctProducts: save },
      { saveListings: save, correctListings: save },
      { recordPage: save, closeUnaccepted: save },
      { request: async () => null },
      { saveFetched: async () => {}, saveReprocessed: async () => {} },
    );

    for (const html of unread) {
      await outcomes.recordFetched({ jobId: 'job', url: link, html, fetchedAt: new Date() });

      const { state, reason } = JSON.parse(String(log.mock.calls.at(-1)?.arguments[0]));
      assert.deepEqual([state, reason], [
        'needs_review',
        'No listings extracted: Extraction error: no reader matches the page',
      ]);
    }
  });
  test(`${name}: forwards amenityFeature to ageYears and saleCondition`, () => {
    const html = jsonLd({
      '@type': 'Apartment',
      identifier: 'INV-AGE-1',
      url: `https://www.${domain}/inmueble/venta-invented-112`,
      name: 'Departamento en venta',
      offers: { price: 150000, priceCurrency: 'USD' },
      amenityFeature: [{ name: '5 años' }, { name: 'Reventa' }],
    });
    const [listing] = extract(html).listings;

    assert.deepEqual([listing.ageYears, listing.saleCondition], [5, 'resale']);
  });
}

test('each structured data site has a parser version', () => {
  for (const { name, domain } of SITES) assert.equal(new SchemaOrgStrategy(name, domain).version, 5);
});
