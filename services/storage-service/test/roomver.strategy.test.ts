import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, mock, test } from 'node:test';
import { RealEstateExtractorService } from '../src/services/real-estate-extractor.service';
import { RoomverStrategy } from '../src/services/real-estate-strategies/roomver.strategy';

const PAGE = readFileSync(join(__dirname, 'fixtures', 'roomver-listing.html'), 'utf-8');
const DISTRICT_PAGE = readFileSync(join(__dirname, 'fixtures', 'roomver-district.html'), 'utf-8');
const DISTRICT = 'https://www.roomver.com/distrito/valle-inventado/page/2/';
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
      builtAreaM2: null,
      ageYears: null,
      saleCondition: null,
      bedrooms: null,
      bathrooms: null,
      district: 'Valle Inventado',
      balcony: null,
      parking: null,
      petsAllowed: true,
      furnished: true,
      fridge: null,
      washingMachine: null,
      publishedAt: null,
      rentalUnit: 'private_room',
      roommateOption: true,
      rentalEvidence: { source: 'category', value: 'habitacion privada' },
      bathroomType: 'shared',
      maxOccupants: 3,
      currentHousemates: 1,
      tenantPreference: 'estudiantes',
      billsIncluded: 'some',
      billsCovered: null,
      billsCoveredBy: null,
      minimumStayMonths: 3,
      visitorsAllowed: false,
      smokingAllowed: false,
      sharedAreas: null,
      address: null,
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

test('reads the cards of a district page', () => {
  const { listings, rejections } = extract(DISTRICT_PAGE, DISTRICT);
  const facts = listings.map((listing) => [listing.url, listing.operation, listing.price?.amount, listing.price?.currency]);

  assert.deepEqual(rejections, []);
  assert.deepEqual(facts, [
    ['https://roomver.com/aquilerhabitaciones/cuarto-inventado/', 'rent', 600, 'PEN'],
    ['https://www.roomver.com/aquilerhabitaciones/espacio-inventado/', 'rent', 1200, 'PEN'],
  ]);
});

test('takes the district and address from the district page', () => {
  const { listings } = extract(DISTRICT_PAGE, DISTRICT);

  assert.deepEqual(listings.map(({ district }) => district), ['Válle Inventado', 'Valle Inventado']);
  assert.deepEqual(
    listings.map(({ address }) => address),
    ['Calle Imaginaria 123, Válle Inventado, Lima', 'Calle Imaginaria 456'],
  );
});

test('spells a district with its accents when the address does not name it', () => {
  const districtOn = (slug: string) => extract(DISTRICT_PAGE, `https://www.roomver.com/distrito/${slug}/`).listings[1].district;

  assert.equal(districtOn('san-martin-de-porres'), 'San Martín de Porres');
  assert.equal(districtOn('villa-maria-del-triunfo'), 'Villa María del Triunfo');
});

test('only words that offer a room say what a card rents, not its place in an apartment', () => {
  const { listings } = extract(DISTRICT_PAGE, DISTRICT);

  assert.deepEqual(
    listings.map(({ rentalUnit, roommateOption }) => [rentalUnit, roommateOption]),
    [['private_room', true], ['unknown', null]],
  );
});

test('a listing has the same id on a district page and on its own page', () => {
  const [card] = extract(DISTRICT_PAGE, DISTRICT).listings;
  const [listing] = extract().listings;

  assert.deepEqual([card.listingId, listing.listingId], ['1234', '1234']);
});

test('takes no id from the link', () => {
  const pages = [
    extract(PAGE.replace('ID: 1234', ''), `${LINK}-1234`),
    extract(DISTRICT_PAGE.replace('compare-1234', ''), DISTRICT),
  ];

  for (const { rejections } of pages) assert.deepEqual(rejections, [{ reason: 'no stable id', count: 1 }]);
});

test('skips a card of someone looking for a room', () => {
  for (const title of ['Busco habitación inventada', 'Estudiante buscando cuarto inventado']) {
    const { listings, unread } = extract(DISTRICT_PAGE.replace('Habitación amoblada inventada', title), DISTRICT);

    assert.deepEqual(listings.map(({ listingId }) => listingId), ['1235'], title);
    assert.deepEqual(unread, [['roomver.com', '1234', 'other']], title);
  }
});

test('leaves out a card whose price is not in soles a month', () => {
  for (const [stated, other] of [['<sup>S/</sup>600', '<sup>$</sup>600'], ['600<sub>/Mes</sub>', '600<sub>/Noche</sub>']]) {
    const { listings, unread } = extract(DISTRICT_PAGE.replace(stated, other), DISTRICT);

    assert.deepEqual(listings.map(({ listingId }) => listingId), ['1235']);
    assert.deepEqual(unread, [['roomver.com', '1234', 'rent']]);
  }
});

test('rejects a card that does not link to a listing', () => {
  for (const link of ['https://roomver.com/perfil/inventado', 'https://[broken']) {
    const { rejections } = extract(DISTRICT_PAGE.replace(`${LINK}/`, link), DISTRICT);

    assert.deepEqual(rejections, [{ reason: 'no link of its own', count: 1 }], link);
  }
});

test('a district page without cards has no listings and no error', () => {
  const { listings, rejections, metadata } = extract('<main><p>Sin resultados</p></main>', DISTRICT);

  assert.deepEqual([listings, rejections, metadata.errors], [[], [], undefined]);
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
  const results = [extract(PAGE), extract(DISTRICT_PAGE, DISTRICT), extract(PAGE.replace('Perú', 'Chile'))];

  const output = [...results.map((result) => JSON.stringify(result)), ...logged];
  assert.doesNotMatch(output.join('\n'), ADVERTISER);
});

test('the parser has a version', () => {
  assert.equal(new RoomverStrategy().version, 4);
});

test('takes the photo of the home, lazy or not, and never the advertiser', () => {
  const face = '<img class="img-responsive img-circle" src="/fotos/anunciante.jpg">';
  const withPhotos = DISTRICT_PAGE.replace(
    '<span class="item-price">',
    `<div class="media-left"><div class="item-media item-media-thumb"><a class="hover-effect"><img class="img-responsive wp-post-image" src="/fotos/1.jpg"></a><a class="hover-effect"><img src="data:image/gif;base64,AA" data-src="/fotos/2.jpg"></a><div class="item-user-image">${face}</div></div></div><div class="media-body"><div class="item-user-image list-item-hidden">${face}</div></div>$&`,
  );
  const { galleries } = extract(withPhotos, DISTRICT);

  assert.deepEqual(
    galleries.map(({ images }) => images),
    [[1, 2].map((photo) => ({ sizes: [{ url: `https://www.roomver.com/fotos/${photo}.jpg` }] })), []],
  );
});
