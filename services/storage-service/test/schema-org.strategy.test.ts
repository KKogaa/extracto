import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, mock, test } from 'node:test';
import { JobOutcomeService } from '../src/services/job-outcome.service';
import { RealEstateExtractorService } from '../src/services/real-estate-extractor.service';
import { SchemaOrgStrategy } from '../src/services/real-estate-strategies/schema-org.strategy';

const PAGE = readFileSync(join(__dirname, 'fixtures', 'schema-org-listings.html'), 'utf-8');
const SITES = [
  { name: 'Properati', domain: 'properati.com.pe' },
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

  test(`${name}: reads the listings of an item list`, () => {
    const item = { '@type': 'Apartment', identifier: 7, url: '/inmueble/invented', numberOfBedrooms: 1 };
    const { listings } = extract(jsonLd({ '@type': 'ItemList', itemListElement: [{ '@type': 'ListItem', item }] }));

    assert.deepEqual(listings.map(({ listingId, bedrooms }) => [listingId, bedrooms]), [['7', 1]]);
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

  test(`${name}: sends a page without structured listings to review as unread`, async () => {
    const unread = ['<p>Departamento en alquiler</p>', jsonLd({ '@type': 'Organization' }), '<script type="application/ld+json">{ not json</script>'];
    const saved: unknown[][] = [];
    const upsert = async () => assert.fail('nothing to save');
    const outcomes = new JobOutcomeService(
      { saveResult: async (_result, state, reason) => void saved.push([state, reason]) },
      { upsertProducts: upsert },
      { upsertListings: upsert },
    );

    for (const html of unread) {
      await outcomes.recordFetched({ jobId: 'job', url: link, html, fetchedAt: new Date() });

      assert.deepEqual(saved.at(-1), [
        'needs_review',
        'No listings extracted: Extraction error: no reader matches the page',
      ]);
    }
  });
}
