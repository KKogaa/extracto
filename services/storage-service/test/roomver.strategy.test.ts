import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, mock, test } from 'node:test';
import { RealEstateExtractorService } from '../src/services/real-estate-extractor.service';

const PAGE = readFileSync(join(__dirname, 'fixtures', 'roomver-listing.html'), 'utf-8');
const LINK = 'https://roomver.com/aquilerhabitaciones/cuarto-inventado';
const ADVERTISER = /ficticia|900 ?000 ?000|wa\.me|whatsapp|example\.com|perfil|fotos|\.jpg/i;
const extract = (html = PAGE, url = LINK) => new RealEstateExtractorService().extractListings(html, url);

const logged: string[] = [];
beforeEach(() => {
  logged.length = 0;
  mock.method(console, 'log', (...args: unknown[]) => logged.push(args.join(' ')));
  mock.method(console, 'error', (...args: unknown[]) => logged.push(args.join(' ')));
});

test('reads every fact the page labels', () => {
  const { listings, rejections } = extract(PAGE, `${LINK}?origen=inventado`);

  assert.deepEqual(rejections, []);
  assert.deepEqual(listings, [
    {
      listingId: '1234',
      domain: 'roomver.com',
      url: LINK,
      operation: 'rent',
      propertyType: 'other',
      price: { amount: 600, currency: 'PEN', usdAmount: null },
      maintenance: null,
      areaM2: null,
      bedrooms: null,
      bathrooms: null,
      district: 'Valle Inventado',
      balcony: null,
      parking: null,
      petsAllowed: true,
      furnished: true,
      publishedAt: null,
      rentalUnit: 'private_room',
      roommateOption: true,
      rentalEvidence: { source: 'category', value: 'habitacion privada' },
      bathroomType: 'shared',
      maxOccupants: 3,
      currentHousemates: 1,
      tenantPreference: 'estudiantes',
      billsIncluded: 'some',
      minimumStayMonths: 3,
      visitorsAllowed: false,
      smokingAllowed: false,
      sharedAreas: null,
      addressKey: null,
    },
  ]);
});

test('keeps bedrooms and bathrooms only for a whole home', () => {
  const kindOf = (type: string) => {
    const [listing] = extract(PAGE.replace('Habitación privada', type)).listings;
    const { rentalUnit, roommateOption, propertyType, bedrooms, bathrooms } = listing;
    return [rentalUnit, roommateOption, propertyType, bedrooms, bathrooms];
  };

  assert.deepEqual(kindOf('Habitación compartida'), ['shared_room', true, 'other', null, null]);
  assert.deepEqual(kindOf('Departamento'), ['whole_home', false, 'apartment', 3, 2]);
  assert.deepEqual(kindOf('Casa completa'), ['whole_home', false, 'house', 3, 2]);
  assert.deepEqual(kindOf('Monoambiente'), ['whole_home', false, 'apartment', 0, 2]);
  assert.deepEqual(kindOf('Local comercial'), ['unknown', null, 'other', null, null]);
});

test('rejects a page without an ID line and takes no id from the link', () => {
  const { listings, rejections } = extract(PAGE.replace('ID: 1234', ''), `${LINK}-1234`);

  assert.deepEqual(listings, []);
  assert.deepEqual(rejections, [{ reason: 'no stable id', count: 1 }]);
});

test('rejects a person looking for a room', () => {
  const { listings, metadata } = extract(PAGE.replace('<h1>', '<p>Categoría: Personas buscando habitación</p><h1>'));

  assert.deepEqual(listings, []);
  assert.match(metadata.errors?.join() ?? '', /person looking for a room, not a home/);
});

test('rejects a page that does not say it is in Peru', () => {
  for (const html of [PAGE.replace('<dd>Perú</dd>', '<dd>Chile</dd>'), PAGE.replace('<dt>País</dt>', '')]) {
    const { listings, metadata } = extract(html);

    assert.deepEqual(listings, []);
    assert.match(metadata.errors?.join() ?? '', /does not say it is in Peru/);
  }
});

test('keeps a price with a bare "$" without a currency', () => {
  const [listing] = extract(PAGE.replace('S/ 600 al mes', '$ 600')).listings;

  assert.deepEqual(listing.price, { amount: 600, currency: null, usdAmount: null });
});

test('reads no listing from a search page', () => {
  const { listings, rejections } = extract(PAGE, 'https://roomver.com/pais/peru/lima');

  assert.deepEqual([listings, rejections], [[], []]);
});

test('keeps the advertiser out of the listing, the rejections and the log', () => {
  const results = [extract(PAGE), extract(PAGE.replace('ID: 1234', '')), extract(PAGE.replace('Perú', 'Chile'))];

  const output = [...results.map((result) => JSON.stringify(result)), ...logged];
  assert.doesNotMatch(output.join('\n'), ADVERTISER);
});
