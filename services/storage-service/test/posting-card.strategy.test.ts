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

  test(`${name}: leaves a building with many units out without failing the page`, () => {
    const building = `<div data-id="900000003" data-posting-type="DEVELOPMENT" data-to-posting="/inmueble/invented-900000003">
      <span>Departamentos desde</span>
      <div data-qa="POSTING_CARD_PRICE">S/ 1,000</div>
      <div data-qa="POSTING_CARD_FEATURES"><span>40 m² tot.</span><span>1 dorm.</span></div>
    </div>`;
    const { listings, unread, metadata } = new RealEstateExtractorService().extractListings(html + building, search);

    assert.deepEqual(listings.map(({ listingId }) => listingId), ['900000001', '900000002']);
    assert.deepEqual(unread, [[domain, '900000003']]);
    assert.equal(metadata.errors, undefined);
  });

  test(`${name}: sends a page without cards or structured data to review`, async () => {
    const log = mock.method(console, 'log', () => {});
    const save = async () => assert.fail('nothing to save');
    const outcomes = new JobOutcomeService(
      { saveProducts: save, correctProducts: save },
      { saveListings: save, correctListings: save },
      { recordPage: save },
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

    assert.deepEqual(bills('El mantenimiento incluye:<br>- Agua<br>- Limpieza'), ['some', ['water'], 'maintenance']);
    assert.deepEqual(bills('Precio incluye mantenimiento, luz y agua'), ['all', ['electricity', 'water'], 'rent']);
    assert.deepEqual(bills('Luz independiente<br>Agua independiente'), ['none', null, null]);
    assert.deepEqual(bills('Terma a gas, luz natural'), [null, null, null]);
  });

  test(`${name}: takes the maintenance from the description only when the card's own field has none`, () => {
    const soles = (amount: number) => ({ amount, currency: 'PEN' });

    assert.deepEqual(read('Mantenimiento: S/ 222', 'S/ 111 Mantenimiento').maintenance, soles(111));
    assert.deepEqual(read('Incluye mantenimiento', 'S/ 111 Mantenimiento').maintenance, soles(111));
    assert.deepEqual(read('Mantenimiento: S/ 222 aprox. (incluye agua)').maintenance, soles(222));
    assert.deepEqual(read('Alquiler S/ 1,500 + mantenimiento S/. 222').maintenance, soles(222));
    assert.equal(read('Precio incluye mantenimiento').maintenance, 'included');
    assert.equal(read('Precio con mantenimiento S/ 1,722').maintenance, null);
    assert.equal(read('Precio alquiler+mantenimiento S/ 1,722').maintenance, null);
    assert.equal(read('Precio alquiler / mantenimiento S/ 1,722').maintenance, null);
    assert.equal(read('Mensualidad + mantenimiento S/ 1,722').maintenance, null);
    assert.equal(read('Precio total + mantenimiento S/ 1,722').maintenance, null);
    assert.equal(read('Alquiler &amp; mantenimiento S/ 1,722').maintenance, null);
    assert.equal(read('Alquiler incl. mantenimiento S/ 1,722').maintenance, null);
    assert.equal(read('Mantenimiento: S/ 222 a S/ 333').maintenance, null);
    assert.equal(read('Mantenimiento: desde S/ 222').maintenance, null);
    assert.equal(read('No incluye mantenimiento').maintenance, null);
    assert.equal(read('Precio sin mantenimiento S/ 1,500').maintenance, null);
  });

  test(`${name}: reads a maintenance amount only when it is known to be the monthly one`, () => {
    const monthly = ['', ' soles', ' mensual', ' al mes', '/mes', ' el mes', ', 90 m2', '<br>90 m2', ' + luz', ' consumo de agua aparte', ' • 90 m2', ' | 90 m2'];
    const unrelated = [', 2 meses de garantía', ', 24 meses de contrato', ', limpieza diaria', ', ideal para 1 persona', ', vigilancia las 24 horas del día'];
    const other = ['por m2', 'x mt2', 'el m2', 'mts2', 'por cada m2', 'c/m2', '/m2', '(por m2)', 'el metro cuadrado'];
    const otherMonths = ['anual', 'al año', 'trimestral', 'aprox. por m2', 'mensual por m2'];

    const afterMark = [', por m2', '- por m2', ', anual', '- anual', '(pago anual)', '(precio por m2)', ', aprox. por m2', ', el metro cuadrado'];
    const otherPeriods = ['más IGV por m2', 'y es anual', '(cada dos meses)', '(semanal)', '. Anual', '\npago anual'];
    const nextSentence = ['. Es anual', '. Se paga anual', '\n(anual)', '. Por año', '. Por m2', '(12 meses)', 'por persona'];

    for (const words of [...monthly, ...unrelated]) {
      assert.deepEqual(read(`Mantenimiento S/ 250${words}`).maintenance, { amount: 250, currency: 'PEN' }, words);
    }
    for (const words of [...other, ...otherMonths, ...afterMark, ...otherPeriods, ...nextSentence]) {
      assert.equal(read(`Mantenimiento S/ 2,400 ${words}`).maintenance, null, words);
    }
  });

  test(`${name}: never stores or logs the description`, () => {
    const log = mock.method(console, 'log', () => {});

    const listing = read('Precio incluye agua. Contacto inventado: 900 000 000');

    const output = JSON.stringify([listing, log.mock.calls.map((call) => call.arguments)]);
    assert.doesNotMatch(output, /Contacto|900 000 000/);
  });
}

test('each posting card site has a parser version', () => {
  for (const { name, domain } of SITES) assert.equal(new PostingCardStrategy(name, domain).version, 2);
});
