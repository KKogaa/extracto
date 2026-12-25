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

  test(`${name}: sends a page without cards or structured data to review`, async () => {
    const log = mock.method(console, 'log', () => {});
    const save = async () => assert.fail('nothing to save');
    const outcomes = new JobOutcomeService({ saveProducts: save }, { saveListings: save }, { recordPage: save });

    await outcomes.recordFetched({ jobId: 'job', url: search, html: '<p>nothing here</p>', fetchedAt: new Date() });

    const { state, reason } = JSON.parse(String(log.mock.calls.at(-1)?.arguments[0]));
    assert.deepEqual([state, reason], ['needs_review', 'No listings extracted: no listings on the page']);
  });
}

const postingCard = (link: string) => `<div data-id="900000001" data-to-posting="${link}">
  <div data-qa="POSTING_CARD_PRICE">S/ 1,500</div>
  <div data-qa="POSTING_CARD_LOCATION">Valle Inventado</div>
  <div data-qa="POSTING_CARD_DESCRIPTION">Aviso inventado</div>
</div>`;
const readCard = (link: string, search: string) =>
  new RealEstateExtractorService().extractListings(postingCard(link), search).listings[0];

test('Urbania: a search of every property type takes the category from each link', () => {
  const read = (type: string) => {
    const link = `/inmueble/clasificado/invented-alquiler-de-${type}-en-casas-inventadas-900000001`;
    const listing = readCard(link, 'https://urbania.pe/buscar/alquiler-de-propiedades-en-lima?page=2');
    return [listing.operation, listing.rentalUnit];
  };

  assert.deepEqual(read('departamento'), ['rent', 'whole_home']);
  assert.deepEqual(read('casa'), ['rent', 'whole_home']);
  assert.deepEqual(read('habitacion'), ['rent', 'unknown']);
  assert.deepEqual(read('oficina'), ['rent', 'unknown']);
});

test('Adondevivir: every page of the search gives the operation and the type', () => {
  for (const page of ['', '-pagina-2']) {
    const search = `https://www.adondevivir.com/departamentos-en-alquiler-en-lima-provincia${page}.html`;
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
