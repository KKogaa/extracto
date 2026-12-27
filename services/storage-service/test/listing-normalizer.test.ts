import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addressKey } from '../src/services/address-key';
import { normalizeListings } from '../src/services/listing-normalizer';
import type { ListingCandidate } from '../src/types/real-estate.types';

const evidence = { source: 'words', value: 'alquilo habitacion' };
const candidate = (facts: ListingCandidate = {}): ListingCandidate => ({
  listingId: '900000001',
  domain: 'urbania.pe',
  url: 'https://urbania.pe/inmueble/invented-900000001',
  price: { amount: 1500, currency: 'PEN' },
  ...facts,
});
const normalize = (facts: ListingCandidate) => normalizeListings([candidate(facts)]).listings[0];

test('leaves every fact that is not stated missing', () => {
  assert.deepEqual(normalizeListings([candidate()]), {
    listings: [
      {
        listingId: '900000001',
        domain: 'urbania.pe',
        url: 'https://urbania.pe/inmueble/invented-900000001',
        operation: 'other',
        propertyType: 'other',
        price: { amount: 1500, currency: 'PEN', usdAmount: null },
        maintenance: null,
        areaM2: null,
        bedrooms: null,
        bathrooms: null,
        district: null,
        balcony: null,
        parking: null,
        petsAllowed: null,
        furnished: null,
        fridge: null,
        washingMachine: null,
        publishedAt: null,
        rentalUnit: 'unknown',
        roommateOption: null,
        rentalEvidence: null,
        bathroomType: null,
        maxOccupants: null,
        currentHousemates: null,
        tenantPreference: null,
        billsIncluded: null,
        billsCovered: null,
        billsCoveredBy: null,
        minimumStayMonths: null,
        visitorsAllowed: null,
        smokingAllowed: null,
        sharedAreas: null,
        address: null,
        addressKey: null,
        builtAreaM2: null,
        ageYears: null,
        saleCondition: null,
      },
    ],
    rejections: [],
    unread: [],
    galleries: [{ listing: ['urbania.pe', '900000001', 'other'], images: [] }],
  });
});

test('keeps every valid fact', () => {
  const stated = {
    operation: 'rent',
    propertyType: 'apartment',
    price: { amount: 1500, currency: 'PEN', usdAmount: 400 },
    maintenance: { amount: 120.5, currency: 'PEN' },
    areaM2: 60.5,
    bedrooms: 2,
    bathrooms: 1,
    district: 'Valle Inventado',
    balcony: true,
    parking: false,
    petsAllowed: true,
    furnished: false,
    fridge: true,
    washingMachine: false,
    publishedAt: '2026-03-04',
    rentalUnit: 'whole_home',
    roommateOption: false,
    rentalEvidence: { source: 'category', value: 'departamento' },
    bathroomType: 'private',
    maxOccupants: 2,
    currentHousemates: 0,
    tenantPreference: 'Solo estudiantes',
    billsIncluded: 'some',
    billsCovered: ['gas', 'water'],
    billsCoveredBy: 'maintenance',
    minimumStayMonths: 6,
    visitorsAllowed: true,
    smokingAllowed: false,
    sharedAreas: ['kitchen', 'patio'],
  };

  assert.deepEqual(normalize(stated), { ...normalize({}), ...stated });
});

test('turns unreadable facts into missing ones', () => {
  const unreadable = {
    operation: 'swap',
    propertyType: 'toString',
    maintenance: { amount: 0, currency: 'PEN' },
    areaM2: 'grande',
    bedrooms: 1.5,
    bathrooms: -1,
    district: 'x'.repeat(61),
    balcony: 'yes',
    parking: 'yes',
    petsAllowed: 1,
    furnished: {},
    fridge: 'yes',
    washingMachine: 1,
    publishedAt: '2026-02-31',
    rentalUnit: 'castle',
    roommateOption: 'yes',
    rentalEvidence: { source: 'guess', value: 'x' },
    bathroomType: 'big',
    maxOccupants: 0,
    currentHousemates: Number.NaN,
    tenantPreference: 'x'.repeat(41),
    billsIncluded: true,
    billsCovered: ['water'],
    billsCoveredBy: 'rent',
    minimumStayMonths: 0,
    visitorsAllowed: 'no',
    smokingAllowed: null,
    sharedAreas: ['roof'],
    addressKey: 'Calle Imaginaria 123',
  };

  assert.deepEqual(normalize(unreadable), normalize({}));
});

test('keeps the readable address and drops texts and contacts', () => {
  const extra = {
    address: '  Calle   Imaginaria 123, piso 4  ',
    category: 'departamentos',
    title: 'Aviso inventado',
    description: 'Texto inventado',
    contact: { name: 'Persona Inventada' },
  };

  assert.deepEqual(normalize(extra), {
    ...normalize({}),
    address: 'Calle Imaginaria 123, piso 4',
    rentalUnit: 'whole_home',
    rentalEvidence: { source: 'category', value: 'departamentos' },
  });
});

test('hands the photos over beside the listing, from the last card that has some', () => {
  const images = (name: string) => [{ sizes: [{ url: `https://images.example.test/${name}.jpg` }] }];
  const { listings, galleries } = normalizeListings([
    candidate({ photos: images('first') }),
    candidate({ photos: images('last') }),
    candidate({ photos: [] }),
    candidate({ listingId: '900000002', price: undefined, photos: images('rejected') }),
  ]);

  assert.deepEqual(galleries, [{ listing: ['urbania.pe', '900000001', 'other'], images: images('last') }]);
  assert.deepEqual(listings, [normalize({})]);
});

test('an advert offered both ways on one page is two listings that share no price or photo', () => {
  const photos = [{ sizes: [{ url: 'https://images.example.test/rental.jpg' }] }];
  const { listings, galleries } = normalizeListings([
    candidate({ operation: 'rent', price: { amount: 1500, currency: 'PEN' }, photos }),
    candidate({ operation: 'sale', price: undefined, areaM2: 60 }),
    candidate({ operation: undefined, price: { amount: 900, currency: 'PEN' } }),
  ]);

  assert.deepEqual(
    listings.map(({ operation, price }) => [operation, price?.amount]),
    [['rent', 1500], ['sale', undefined], ['other', 900]],
  );
  assert.deepEqual(galleries.map(({ images }) => images), [photos, [], []]);
});

test('keeps the address for rooms and unknown kinds without creating an address key', () => {
  const room = normalize({ address: 'Av. Ejemplo 123', rentalUnit: 'private_room', rentalEvidence: { source: 'category', value: 'habitacion' } });
  const unknown = normalize({ address: 'Av. Ejemplo 456' });

  assert.deepEqual([room.address, room.addressKey], ['Av. Ejemplo 123', null]);
  assert.deepEqual([unknown.address, unknown.addressKey], ['Av. Ejemplo 456', null]);
});

test('leaves the address null when absent, blank, non-text, over 300 chars or containing contact details', () => {
  for (const address of [
    undefined,
    '',
    '   ',
    12345,
    'A'.repeat(301),
    'Av. Ejemplo 123 https://example.test',
    'Av. Ejemplo 123 foo@example.test',
    'Av. Ejemplo 123, tel 987 654 321',
    'Calle Uno 987-654',
    'Av. Ejemplo 987/654/321',
    'Av. Ejemplo 987654321',
    'Av. Ejemplo 123, tel 987_654_321',
    'Av. Ejemplo 123, tel 987\u2013654\u2013321',
    'Av. Ejemplo 123, tel +51*987*654*321',
  ]) {
    assert.equal(normalize({ address }).address, null, String(address));
  }

  assert.equal(normalize({ address: 'A'.repeat(300) }).address, 'A'.repeat(300));
  assert.equal(normalize({ address: 'Av. Ejemplo 1234, Dpto 502' }).address, 'Av. Ejemplo 1234, Dpto 502');
  assert.equal(normalize({ address: 'Av. Ejemplo 1234, 15074' }).address, 'Av. Ejemplo 1234, 15074');
});

test('still computes addressKey from the unfiltered address when the readable address is dropped', () => {
  const input = {
    address: 'Av.Arequipa 1234 Dpto 502',
    district: 'Valle Inventado',
    category: 'departamentos',
    title: 'Aviso inventado',
  };
  const listing = normalize(input);

  assert.equal(listing.address, null);
  assert.equal(listing.addressKey, addressKey(input.address, input.district));
});

test('gives a whole home the fingerprint of its address and keeps the cleaned address', () => {
  const home = { address: 'Av. Imaginaria 123, Dpto. 502', district: 'Valle Inventado', category: 'departamentos' };
  const listing = normalize({ ...home, title: 'Aviso inventado' });

  assert.equal(listing.addressKey, addressKey(home.address, home.district));
  assert.match(listing.addressKey ?? '', /^[0-9a-f]{64}$/);
  assert.equal(listing.address, home.address);
});

test('reads the fingerprint after joining the same id', () => {
  const [listing] = normalizeListings([
    candidate({ address: 'Av. Imaginaria 123, Dpto. 502', rentalUnit: 'whole_home' }),
    candidate({ district: 'Valle Inventado' }),
  ]).listings;

  assert.equal(listing.addressKey, addressKey('Av. Imaginaria 123, Dpto. 502', 'Valle Inventado'));
});

test('gives no fingerprint to a room or an offer of unknown kind', () => {
  const home = { address: 'Av. Imaginaria 123, Dpto. 502', district: 'Valle Inventado' };
  const offers: ListingCandidate[] = [
    { rentalUnit: 'private_room' },
    { rentalUnit: 'shared_room' },
    { rentalUnit: 'unknown' },
    { category: 'departamentos', title: 'Alquilo habitación' },
  ];

  for (const offer of offers) assert.equal(normalize({ ...home, ...offer }).addressKey, null);
});

test('reads a room from the words of the advert and keeps only the matched ones', () => {
  const room = {
    category: 'alquiler de departamentos',
    title: 'Aviso inventado',
    description: 'Alquilo habitación en casa ficticia, escribir a a@example.test',
    bedrooms: 3,
    areaM2: 90,
  };

  assert.deepEqual(normalize(room), {
    ...normalize({}),
    rentalUnit: 'private_room',
    roommateOption: true,
    rentalEvidence: evidence,
  });
});

test('leaves what the candidate already states about the rental', () => {
  const words = { category: 'departamentos', title: 'Alquilo habitación' };
  const category = { source: 'category', value: 'departamento' };
  const statements: ListingCandidate[] = [
    { rentalUnit: 'whole_home', roommateOption: false, rentalEvidence: category },
    { rentalUnit: 'shared_room', roommateOption: true, rentalEvidence: evidence },
    { rentalUnit: 'unknown' },
    { roommateOption: true, rentalEvidence: evidence },
  ];

  for (const stated of statements) {
    assert.deepEqual(normalize({ ...words, ...stated }), normalize(stated));
    assert.deepEqual(normalizeListings([candidate(stated), candidate(words)]).listings, [normalize(stated)]);
  }
});

test('finds a room in any advert with the same id', () => {
  const adverts = [
    { title: 'Alquilo habitación' },
    { title: 'Habitación en Valle Inventado' },
    { title: 'Aviso inventado', description: 'Alquilo habitación' },
  ].map((texts) => candidate({ category: 'departamentos', ...texts }));
  const withoutRoom = candidate({ category: 'departamentos', title: 'Aviso inventado', description: 'Texto inventado' });

  const orders = adverts.flatMap((advert) => [[advert, withoutRoom], [withoutRoom, advert]]);
  for (const repeated of orders) assert.equal(normalizeListings(repeated).listings[0].rentalUnit, 'private_room');
});

test('reads prices without guessing', () => {
  const cases: [unknown, unknown][] = [
    [{ amount: '1,500', currency: 'USD' }, { amount: 1500, currency: 'USD', usdAmount: null }],
    [{ amount: 1500, currency: 'EUR' }, { amount: 1500, currency: null, usdAmount: null }],
    [{ amount: 1500 }, { amount: 1500, currency: null, usdAmount: null }],
    [{ amount: ['900', '900'], currency: 'PEN' }, { amount: 900, currency: 'PEN', usdAmount: null }],
    [{ amount: ['900', '1,200'], currency: 'PEN' }, null],
    [{ amount: [900, undefined], currency: 'PEN' }, null],
    [{ amount: [], currency: 'PEN' }, null],
    [{ amount: '1.500', currency: 'PEN' }, null],
    [{ amount: 0, currency: 'PEN' }, null],
    [undefined, null],
  ];

  for (const [price, expected] of cases) assert.deepEqual(normalize({ price, areaM2: 50 }).price, expected);
});

test('keeps an unknown maintenance currency missing and accepts included maintenance', () => {
  assert.deepEqual(normalize({ maintenance: { amount: 100 } }).maintenance, { amount: 100, currency: null });
  assert.equal(normalize({ maintenance: 'included' }).maintenance, 'included');
});

test('keeps a studio at 0 bedrooms', () => {
  assert.equal(normalize({ bedrooms: 0 }).bedrooms, 0);
});

test('turns a parking count into yes, no or missing', () => {
  assert.deepEqual(
    [2, '1', 0, undefined].map((parking) => normalize({ parking }).parking),
    [true, true, false, null],
  );
});

test('rejects what has no id, no link or no main fact, and counts each reason', () => {
  const { listings, rejections } = normalizeListings([
    candidate({ listingId: undefined }),
    candidate({ listingId: ' ' }),
    candidate({ url: undefined }),
    candidate({ url: 'javascript:void(0)' }),
    candidate({ url: '/inmueble/900000001' }),
    candidate({ price: undefined, district: 'Valle Inventado' }),
  ]);

  assert.deepEqual(listings, []);
  assert.deepEqual(rejections, [
    { reason: 'no stable id', count: 2 },
    { reason: 'no link of its own', count: 3 },
    { reason: 'no price, area or bedrooms', count: 1 },
  ]);
});

test('joins the same id into one listing, the later one first', () => {
  const { listings, rejections } = normalizeListings([
    candidate({ price: { amount: 1000, currency: 'PEN' }, district: 'Valle Inventado', operation: 'rent' }),
    candidate({ price: { amount: 1100, currency: 'PEN' }, bedrooms: 2 }),
  ]);

  assert.equal(listings.length, 1);
  assert.deepEqual(rejections, []);
  assert.deepEqual(listings[0], {
    ...normalize({ bedrooms: 2, district: 'Valle Inventado', operation: 'rent' }),
    price: { amount: 1100, currency: 'PEN', usdAmount: null },
  });
});

test('applies the room rule after joining the same id', () => {
  const [listing] = normalizeListings([
    candidate({ rentalUnit: 'private_room', roommateOption: true, rentalEvidence: evidence }),
    candidate({ bedrooms: 3, areaM2: 90 }),
  ]).listings;

  assert.deepEqual(
    [listing.rentalUnit, listing.roommateOption, listing.rentalEvidence, listing.bedrooms, listing.areaM2],
    ['private_room', true, evidence, null, null],
  );
});

test('takes what is rented, the flag and the evidence from the same advert', () => {
  const category = { source: 'category', value: 'departamento' };
  const [listing] = normalizeListings([
    candidate({ roommateOption: true, rentalEvidence: evidence }),
    candidate({ rentalUnit: 'whole_home', rentalEvidence: category }),
  ]).listings;

  assert.deepEqual(
    [listing.rentalUnit, listing.roommateOption, listing.rentalEvidence],
    ['whole_home', null, category],
  );
});

test('lists the covered utilities once and in order, and none when they are paid separately', () => {
  const bills = (facts: ListingCandidate) => {
    const { billsIncluded, billsCovered, billsCoveredBy } = normalize(facts);
    return [billsIncluded, billsCovered, billsCoveredBy];
  };
  const stated = { billsCovered: ['water', 'cable', 'electricity', 'water'], billsCoveredBy: 'rent' };

  assert.deepEqual(bills({ ...stated, billsIncluded: 'all' }), ['all', ['electricity', 'water'], 'rent']);
  assert.deepEqual(bills({ ...stated, billsIncluded: 'none' }), ['none', null, null]);
  assert.deepEqual(bills({ billsIncluded: 'some', billsCovered: ['cable'], billsCoveredBy: 'deposit' }), ['some', null, null]);
});

test('takes the utilities, the list and who covers them from the same advert', () => {
  const covered = { billsIncluded: 'some', billsCovered: ['water'], billsCoveredBy: 'maintenance' };
  const bills = (...adverts: ListingCandidate[]) => {
    const [{ billsIncluded, billsCovered, billsCoveredBy }] = normalizeListings(adverts.map(candidate)).listings;
    return { billsIncluded, billsCovered, billsCoveredBy };
  };

  assert.deepEqual(bills(covered, {}), covered);
  assert.deepEqual(bills(covered, { billsIncluded: 'none' }), {
    billsIncluded: 'none',
    billsCovered: null,
    billsCoveredBy: null,
  });
});

test("drops the home's facts from a room-like offer and keeps the room's own area", () => {
  const home = { bedrooms: 3, bathrooms: 2, areaM2: 90 };
  const roomLike = [
    { rentalUnit: 'private_room' },
    { rentalUnit: 'shared_room' },
    { roommateOption: true, rentalEvidence: evidence },
  ];
  const facts = (offer: ListingCandidate) => {
    const { bedrooms, bathrooms, areaM2, price } = normalize({ ...home, ...offer });
    return [bedrooms, bathrooms, areaM2, price?.amount];
  };

  for (const offer of roomLike) {
    assert.deepEqual(facts(offer), [null, null, null, 1500]);
    assert.deepEqual(facts({ ...offer, roomAreaM2: 12 }), [null, null, 12, 1500]);
  }
  assert.deepEqual(facts({ rentalUnit: 'whole_home', roomAreaM2: 12 }), [3, 2, 90, 1500]);
  assert.deepEqual(facts({}), [3, 2, 90, 1500]);
});

test('rejects a room left with no main fact after the room rule', () => {
  const room = candidate({ price: undefined, rentalUnit: 'private_room', bedrooms: 3 });

  assert.deepEqual(normalizeListings([room]), {
    listings: [],
    rejections: [{ reason: 'no price, area or bedrooms', count: 1 }],
    unread: [['urbania.pe', '900000001', 'other']],
    galleries: [],
  });
  assert.equal(normalizeListings([{ ...room, roomAreaM2: 12 }]).listings[0].areaM2, 12);
});

test('drops a flag without evidence', () => {
  const listing = normalize({ roommateOption: true, bedrooms: 3 });

  assert.deepEqual([listing.roommateOption, listing.bedrooms], [null, 3]);
});

test('drops out-of-range sale and rent prices in dollars and soles', () => {
  const cases: [operation: ListingCandidate['operation'], price: ListingCandidate['price'], expected: unknown][] = [
    ['sale', { amount: 9999, currency: 'USD' }, null],
    ['sale', { amount: 10000, currency: 'USD' }, { amount: 10000, currency: 'USD', usdAmount: null }],
    ['sale', { amount: 36999, currency: 'PEN' }, null],
    ['sale', { amount: 37000, currency: 'PEN' }, { amount: 37000, currency: 'PEN', usdAmount: null }],
    ['sale', { amount: 40000, currency: 'PEN', usdAmount: 9999 }, null],
    ['rent', { amount: 20001, currency: 'USD' }, null],
    ['rent', { amount: 20000, currency: 'USD' }, { amount: 20000, currency: 'USD', usdAmount: null }],
    ['rent', { amount: 74001, currency: 'PEN' }, null],
    ['rent', { amount: 74000, currency: 'PEN' }, { amount: 74000, currency: 'PEN', usdAmount: null }],
    ['rent', { amount: 70000, currency: 'PEN', usdAmount: 20001 }, null],
    ['sale', { amount: 9999, currency: null }, null],
    ['sale', { amount: 10000, currency: null }, { amount: 10000, currency: null, usdAmount: null }],
    ['rent', { amount: 74001, currency: null }, null],
    ['rent', { amount: 74000, currency: null }, { amount: 74000, currency: null, usdAmount: null }],
  ];

  for (const [operation, price, expected] of cases) {
    assert.deepEqual(normalize({ operation, price, areaM2: 60 }).price, expected, JSON.stringify([operation, price]));
  }
});

test('applies sale and rent price bounds after joining cards of the same offer', () => {
  const { listings } = normalizeListings([
    candidate({ operation: 'other', price: { amount: 500, currency: 'USD' }, areaM2: 60 }),
    candidate({ operation: 'sale', price: undefined }),
  ]);

  assert.equal(listings[0].operation, 'sale');
  assert.equal(listings[0].price, null);
});

test('never saves a sale listing as a room because of its text', () => {
  const texts = [
    'Ideal para alquilar por habitaciones',
    'Excelente para alquiler de habitaciones',
    'Ideal para roomies o coliving',
  ];

  for (const description of texts) {
    const listing = normalize({
      operation: 'sale',
      price: { amount: 120000, currency: 'USD' },
      category: 'venta de departamentos',
      bedrooms: 3,
      bathrooms: 2,
      areaM2: 85,
      title: 'Departamento en venta',
      description,
    });

    assert.deepEqual([listing.rentalUnit, listing.roommateOption], ['whole_home', null], description);
    assert.deepEqual([listing.bedrooms, listing.bathrooms, listing.areaM2], [3, 2, 85], description);
  }
});

test('drops a tenant preference that may hold a contact', () => {
  const contacts = ['Damas 900 000 000', 'Damas a@example.test', 'Damas https://x.test', 'Damas www.x', 'Ver example.test/a'];

  for (const tenantPreference of contacts) assert.equal(normalize({ tenantPreference }).tenantPreference, null);
  assert.equal(normalize({ tenantPreference: 'Damas de 18 a 30' }).tenantPreference, 'Damas de 18 a 30');
});

test('normalizes built area, age in years, and sale condition', () => {
  const valid = normalize({ builtAreaM2: '72.5', ageYears: 0, saleCondition: 'new', areaM2: 90 });
  assert.deepEqual([valid.areaM2, valid.builtAreaM2, valid.ageYears, valid.saleCondition], [90, 72.5, 0, 'new']);

  const resale = normalize({ builtAreaM2: 0, ageYears: '8', saleCondition: 'resale' });
  assert.deepEqual([resale.builtAreaM2, resale.ageYears, resale.saleCondition], [null, 8, 'resale']);

  const invalid = normalize({ builtAreaM2: -10, ageYears: -1, saleCondition: 'used' });
  assert.deepEqual([invalid.builtAreaM2, invalid.ageYears, invalid.saleCondition], [null, null, null]);

  const fractionalAge = normalize({ ageYears: 2.5 });
  assert.equal(fractionalAge.ageYears, null);
});

test('keeps a listing whose only main fact is built area', () => {
  const { listings, unread } = normalizeListings([
    candidate({ price: undefined, areaM2: undefined, bedrooms: undefined, builtAreaM2: 45 }),
  ]);

  assert.equal(listings.length, 1);
  assert.deepEqual([listings[0].areaM2, listings[0].builtAreaM2], [null, 45]);
  assert.deepEqual(unread, []);
});
