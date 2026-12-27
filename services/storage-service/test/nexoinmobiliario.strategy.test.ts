import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, mock, test } from 'node:test';
import { RealEstateExtractorService } from '../src/services/real-estate-extractor.service';

const PAGE = readFileSync(join(__dirname, 'fixtures', 'nexoinmobiliario-projects.html'), 'utf-8');
const LINK = 'https://nexoinmobiliario.pe/departamentos/valle-inventado';
const PROJECT = { '@type': 'ApartmentComplex', identifier: 7, url: '/proyecto/invented', numberOfBedrooms: 2 };

const jsonLd = (data: unknown) => `<script type="application/ld+json">${JSON.stringify(data)}</script>`;
const extract = (html: string) => new RealEstateExtractorService().extractProjects(html, LINK);
const read = (facts: object) => extract(jsonLd({ ...PROJECT, ...facts })).projects[0];

beforeEach(() => {
  mock.method(console, 'log', () => {});
});

test('reads a project with its "from" price, ranges, district and stage', () => {
  assert.deepEqual(extract(PAGE), {
    projects: [
      {
        projectId: 'INV-1',
        domain: 'nexoinmobiliario.pe',
        url: 'https://nexoinmobiliario.pe/proyecto/invented-111',
        priceFrom: { amount: 345678, currency: 'PEN' },
        areaMinM2: 41.5,
        areaMaxM2: 98,
        bedroomsMin: 1,
        bedroomsMax: 3,
        district: 'Valle Inventado',
        stage: 'construction',
      },
    ],
    rejections: [{ reason: 'no stable id', count: 1 }],
    parserVersion: 7,
  });
});

test('leaves what the page does not state unknown', () => {
  assert.deepEqual(read({}), {
    projectId: '7',
    domain: 'nexoinmobiliario.pe',
    url: 'https://nexoinmobiliario.pe/proyecto/invented',
    priceFrom: null,
    areaMinM2: null,
    areaMaxM2: null,
    bedroomsMin: 2,
    bedroomsMax: 2,
    district: null,
    stage: null,
  });
});

test('takes a "from" price only when one offer states it', () => {
  const priceOf = (offers: unknown) => read({ offers }).priceFrom;

  assert.deepEqual(priceOf([{ price: 210000, priceCurrency: 'USD' }]), { amount: 210000, currency: 'USD' });
  assert.equal(priceOf({ '@type': 'AggregateOffer', highPrice: 500000, priceCurrency: 'PEN' }), null);
  assert.equal(priceOf([{ price: 210000 }, { price: 320000 }]), null);
  assert.equal(priceOf({ price: 'Consultar', priceCurrency: 'PEN' }), null);
});

test('reads one end of a range without guessing the other', () => {
  const project = read({ floorSize: { minValue: 40, unitText: 'm2' }, numberOfBedrooms: { maxValue: 3 } });

  assert.deepEqual(
    [project.areaMinM2, project.areaMaxM2, project.bedroomsMin, project.bedroomsMax],
    [40, null, null, 3],
  );
});

test('reads no area in another unit', () => {
  const project = read({ floorSize: { minValue: 400, maxValue: 900, unitCode: 'FTK' } });

  assert.deepEqual([project.areaMinM2, project.areaMaxM2], [null, null]);
});

test('reads the stage only from a property that names it', () => {
  const stageOf = (name: string, value: string) => read({ additionalProperty: { name, value } }).stage;

  assert.equal(stageOf('Etapa', 'En planos'), 'planning');
  assert.equal(stageOf('Estado del proyecto', 'En construccion'), 'construction');
  assert.equal(stageOf('Fase', 'Entrega inmediata'), 'ready');
  assert.equal(stageOf('Etapa', 'Otra'), null);
  assert.equal(stageOf('Acabados', 'En planos'), null);
});

test('reads the locality under a city', () => {
  const project = read({ contentLocation: { name: 'Lima' }, address: { addressLocality: 'Valle Inventado' } });

  assert.equal(project.district, 'Valle Inventado');
});

test('reads projects in a graph, in a list and as the main entity of a page', () => {
  const list = { '@type': 'ItemList', itemListElement: [{ '@type': 'ListItem', item: PROJECT }] };
  const { url, ...entity } = PROJECT;

  for (const data of [
    { '@graph': [{ '@type': 'Organization', identifier: 'ORG-1' }, PROJECT] },
    { '@type': 'RealEstateListing', mainEntity: list },
    { '@type': 'RealEstateListing', url, mainEntity: entity },
    { '@type': 'RealEstateListing', url, mainEntity: [PROJECT] },
  ]) {
    assert.deepEqual(extract(jsonLd(data)).projects.map(({ projectId }) => projectId), ['7']);
  }
});

test('rejects a project without one identifier and takes none from the link', () => {
  for (const identifier of [undefined, ['INV-1', 'INV-2']]) {
    const { projects, rejections } = extract(jsonLd({ ...PROJECT, identifier, url: '/proyecto/900000001' }));

    assert.deepEqual([projects, rejections], [[], [{ reason: 'no stable id', count: 1 }]]);
  }
});

test('counts a block that is not valid JSON next to readable projects', () => {
  const { projects, rejections } = extract(`${PAGE}<script type="application/ld+json">{ not json</script>`);

  assert.equal(projects.length, 1);
  assert.deepEqual(rejections, [{ reason: 'no stable id', count: 2 }]);
});

test('finds no project on a page without structured projects', () => {
  for (const html of ['<p>Proyecto en venta</p>', jsonLd({ '@type': 'Organization' })]) {
    assert.deepEqual(extract(html), { projects: [], rejections: [], parserVersion: 7 });
  }
});

test('an entry that its link or name says is for rent never gives a "from" price', () => {
  const offers = { price: 12000, priceCurrency: 'USD' };

  for (const facts of [
    { url: '/alquiler/invented' },
    { name: 'Departamento ficticio en alquiler' },
    { url: '/venta/invented', name: 'Torre ficticia en alquiler' },
    { name: 'Venta y alquiler Torre Ficticia' },
    { name: 'Se alquila torre ficticia' },
  ]) {
    assert.deepEqual(extract(jsonLd({ ...PROJECT, offers, ...facts })), {
      projects: [],
      rejections: [{ reason: 'not for sale', count: 1 }],
      parserVersion: 7,
    });
  }
  assert.equal(read({ offers, url: '/venta/invented', name: 'Torre Rentable Ficticia' }).priceFrom?.amount, 12000);
});

test('never keeps or logs the name or the description', () => {
  const log = mock.method(console, 'log', () => {});

  const result = extract(jsonLd({ ...PROJECT, name: 'Titulillo', description: 'Textillo inventado' }));

  assert.equal(result.projects.length, 1);
  assert.doesNotMatch(JSON.stringify([result, log.mock.calls.map((call) => call.arguments)]), /Titulillo|Textillo/);
});

const INLINE_PAGE = readFileSync(join(__dirname, 'fixtures', 'nexoinmobiliario-search-data.html'), 'utf-8');
const ENTRY = { project_id: '7', url: 'https://nexoinmobiliario.pe/proyecto/7-invented', room_min: '2' };
const inline = (entries: unknown) => `<script>var search_data=${JSON.stringify(entries)};</script>`;

test('reads the projects of the inline list once each, past brackets and quotes in its strings', () => {
  const shared = { domain: 'nexoinmobiliario.pe', district: 'Valle Inventado' };

  assert.deepEqual(extract(INLINE_PAGE), {
    projects: [
      {
        ...shared,
        projectId: '9001',
        url: 'https://nexoinmobiliario.pe/proyecto/9001-torre-ficticia',
        priceFrom: { amount: 345678.9, currency: 'PEN' },
        areaMinM2: 64,
        areaMaxM2: 98.5,
        bedroomsMin: 2,
        bedroomsMax: 3,
        stage: 'planning',
      },
      {
        ...shared,
        projectId: '9002',
        url: 'https://nexoinmobiliario.pe/proyecto/9002-mirador-inventado',
        priceFrom: { amount: 123456, currency: 'USD' },
        areaMinM2: 30,
        areaMaxM2: 30,
        bedroomsMin: 0,
        bedroomsMax: 1,
        stage: 'ready',
      },
    ],
    rejections: [],
    parserVersion: 7,
  });
});

test('takes the stage from the phase number and no currency it does not know', () => {
  const [project] = extract(inline([{ ...ENTRY, project_phase: '2', coin: '?', min_price: '345678' }])).projects;

  assert.deepEqual([project.stage, project.priceFrom?.currency], ['construction', null]);
});

test('never keeps or logs a contact field, also of a list it cannot read', () => {
  const log = mock.method(console, 'log', () => {});
  const error = mock.method(console, 'error', () => {});
  const broken = INLINE_PAGE.replaceAll('"project_id":', 'project_id:');

  const results = [extract(INLINE_PAGE), extract(broken)];

  const seen = JSON.stringify([results, [...log.mock.calls, ...error.mock.calls].map((call) => call.arguments)]);
  assert.doesNotMatch(seen, /Contacto|example\.test|000111|000333|000555/);
});

test('counts an inline list it cannot read instead of finding nothing', () => {
  mock.method(console, 'error', () => {});

  for (const script of ['var search_data=[{project_id: 1}];', 'var search_data=[{"project_id":"1"}', 'var search_data=["']) {
    assert.deepEqual(extract(`<script>${script}</script>`), {
      projects: [],
      rejections: [{ reason: 'no stable id', count: 1 }],
      parserVersion: 7,
    });
  }
});
