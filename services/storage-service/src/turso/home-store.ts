import { randomInt } from 'node:crypto';
import type { Client, InStatement, InValue, Row, Value } from '@libsql/client';
import type { RealEstateListing } from '../types/real-estate.types';
import { refreshEncajaCacheForHomesStatements, wrapEncajaCacheWrite } from './encaja-cache';
import {
  planHomeCorrections,
  planHomeWrites,
  type Home,
  type HomeCorrections,
  type HomeLink,
  type HomeWrites,
  type InHome,
  type OfferFacts,
  type PricePoint,
} from './plan-home-writes';

type Columns = Record<string, InValue>;

const LETTERS = 'abcdefghijklmnopqrstuvwxyz';
const HOME_ID_LENGTH = 24;
const BILLS_SEPARATOR = ',';

const PAGE_HOMES = `WITH page_homes AS (
    SELECT home_id FROM home_sources
      WHERE (domain, advert_id) IN (SELECT value ->> 0, value ->> 1 FROM json_each(?))
    UNION SELECT home_id FROM homes WHERE address_key IN (SELECT value FROM json_each(?)))`;

export class TursoHomeStore {
  private lastWrite: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly client: Client,
    private readonly newHomeId: () => string = randomHomeId,
  ) {}

  saveListings(listings: RealEstateListing[], observedAt: Date): Promise<number> {
    return this.inOrder(() => this.write(listings, observedAt.toISOString()));
  }

  correctListings(listings: RealEstateListing[], observedAt: Date): Promise<number> {
    return this.inOrder(() => this.writeCorrections(listings, observedAt.toISOString()));
  }

  async getStats(): Promise<{ activeHomes: number; delistedHomes: number }> {
    const { rows } = await this.client.execute(
      'SELECT COUNT(*) FILTER (WHERE active = 1) AS active, COUNT(*) FILTER (WHERE active = 0) AS delisted FROM homes',
    );
    return { activeHomes: Number(rows[0].active), delistedHomes: Number(rows[0].delisted) };
  }

  private inOrder<Result>(work: () => Promise<Result>): Promise<Result> {
    const result = this.lastWrite.then(work);
    this.lastWrite = result.catch(() => undefined);
    return result;
  }

  private async write(listings: RealEstateListing[], observedAt: string): Promise<number> {
    const homes = await this.readHomes(listings, true);
    const writes = planHomeWrites({ listings, homes, observedAt, newHomeId: this.newHomeId });
    const statements = toStatements(writes);
    const touchedIds = touchedHomeIds(homes, writes);

    if (statements.length > 0) {
      await this.client.batch(
        wrapEncajaCacheWrite(statements, refreshEncajaCacheForHomesStatements(touchedIds)),
        'write',
      );
    }
    return writes.newLinks.length + writes.changedLinks.length;
  }

  private async writeCorrections(listings: RealEstateListing[], observedAt: string): Promise<number> {
    const homes = await this.readHomes(listings, false);
    const writes = planHomeCorrections({ listings, homes, observedAt, newHomeId: this.newHomeId });
    const statements = toCorrectionStatements(writes);
    const touchedIds = touchedHomeIds(homes, writes);

    if (statements.length > 0) {
      await this.client.batch(
        wrapEncajaCacheWrite(statements, refreshEncajaCacheForHomesStatements(touchedIds)),
        'write',
      );
    }
    const touched = new Set([
      ...writes.newHomes.map(({ homeId }) => homeId),
      ...writes.changedHomes.map(({ homeId }) => homeId),
      ...writes.changedLinks.map(({ homeId }) => homeId),
      ...writes.changedPrices.map(({ homeId }) => homeId),
      ...writes.removedPrices.map(({ homeId }) => homeId),
    ]);
    return touched.size;
  }

  private async readHomes(listings: RealEstateListing[], byAddressKey: boolean): Promise<Home[]> {
    const ids = listings.map(({ domain, listingId }) => [domain, listingId]);
    const addressKeys = byAddressKey
      ? listings.map(({ addressKey }) => addressKey).filter((key) => key !== null)
      : [];
    const args = [JSON.stringify(ids), JSON.stringify(addressKeys)];
    const [homes, links, prices] = await this.client.batch(
      [
        { sql: `${PAGE_HOMES} SELECT * FROM homes WHERE home_id IN page_homes`, args },
        { sql: `${PAGE_HOMES} SELECT * FROM home_sources WHERE home_id IN page_homes`, args },
        {
          sql: `${PAGE_HOMES} SELECT home_id, amount AS price_amount, currency AS price_currency,
              usd_amount AS price_usd_amount, MAX(observed_at) AS observed_at
            FROM home_prices WHERE home_id IN page_homes GROUP BY home_id`,
          args,
        },
      ],
      'read',
    );

    const pricesByHome = new Map(prices.rows.map((row) => [row.home_id, readPricePoint(row)]));
    return homes.rows.map((row) => ({
      ...readFacts(row),
      ...readSighting(row),
      homeId: String(row.home_id),
      links: links.rows.filter(({ home_id }) => home_id === row.home_id).map(readLink),
      lastPrice: pricesByHome.get(row.home_id) ?? null,
    }));
  }
}

function touchedHomeIds(homes: Home[], writes: HomeWrites): string[] {
  return [...homes.map(({ homeId }) => homeId), ...writes.newHomes.map(({ homeId }) => homeId)];
}

function randomHomeId(): string {
  return Array.from({ length: HOME_ID_LENGTH }, () => LETTERS[randomInt(LETTERS.length)]).join('');
}

function toStatements({ newHomes, changedHomes, newLinks, changedLinks, newPrices }: HomeWrites): InStatement[] {
  return [
    ...newHomes.map((home) => insert('homes', { home_id: home.homeId, ...homeColumns(home) })),
    ...changedHomes.map((home) => update('homes', homeColumns(home), { home_id: home.homeId })),
    ...newLinks.flatMap(insertLink),
    ...changedLinks.map((link) => update('home_sources', linkColumns(link), linkKey(link))),
    ...newPrices.map(({ homeId, observedAt, amount, currency, usdAmount }) =>
      insert('home_prices', { home_id: homeId, observed_at: observedAt, amount, currency, usd_amount: usdAmount }),
    ),
  ];
}

function toCorrectionStatements({
  newHomes,
  changedHomes,
  newLinks,
  changedLinks,
  newPrices,
  changedPrices,
  removedPrices,
}: HomeCorrections): InStatement[] {
  return [
    ...newHomes.map((home) => insert('homes', { home_id: home.homeId, ...homeColumns(home) })),
    ...changedHomes.map((home) => update('homes', correctionHomeColumns(home), { home_id: home.homeId })),
    ...newLinks.flatMap(insertLink),
    ...changedLinks.map((link) =>
      update('home_sources', { url: link.url, ...priceColumns(link.price) }, linkKey(link)),
    ),
    ...newPrices.map(({ homeId, observedAt, amount, currency, usdAmount }) =>
      insert('home_prices', { home_id: homeId, observed_at: observedAt, amount, currency, usd_amount: usdAmount }),
    ),
    ...changedPrices.map(({ homeId, observedAt, amount, currency, usdAmount }) =>
      update(
        'home_prices',
        { amount, currency, usd_amount: usdAmount },
        { home_id: homeId, observed_at: observedAt },
      ),
    ),
    ...removedPrices.map(({ homeId, observedAt }) => ({
      sql: 'DELETE FROM home_prices WHERE home_id = ? AND observed_at = ?',
      args: [homeId, observedAt],
    })),
  ];
}

function insertLink(link: InHome<HomeLink>): InStatement[] {
  const row = insert('home_sources', { ...linkKey(link), ...linkColumns(link) });
  return link.storedId === link.listingId ? [row] : [row, copyTakedowns(link)];
}

function copyTakedowns({ domain, listingId, storedId }: HomeLink): InStatement {
  return {
    sql: `INSERT INTO photo_takedowns (domain, listing_id, photo_key, taken_down_at)
      SELECT domain, ?, photo_key, taken_down_at
      FROM home_sources JOIN photo_takedowns USING (domain, listing_id) WHERE domain = ? AND advert_id = ?
      ON CONFLICT DO NOTHING`,
    args: [storedId, domain, listingId],
  };
}

function insert(table: string, columns: Columns): InStatement {
  const names = Object.keys(columns);
  return {
    sql: `INSERT INTO ${table} (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`,
    args: Object.values(columns),
  };
}

function update(table: string, columns: Columns, key: Columns): InStatement {
  const equals = (names: Columns) => Object.keys(names).map((name) => `${name} = ?`);
  return {
    sql: `UPDATE ${table} SET ${equals(columns).join(', ')} WHERE ${equals(key).join(' AND ')}`,
    args: [...Object.values(columns), ...Object.values(key)],
  };
}

function homeColumns(home: Home): Columns {
  return {
    operation: home.operation,
    property_type: home.propertyType,
    ...priceColumns(home.price),
    ...maintenanceColumns(home.maintenance),
    area_m2: home.areaM2,
    built_area_m2: home.builtAreaM2,
    age_years: home.ageYears,
    sale_condition: home.saleCondition,
    bedrooms: home.bedrooms,
    bathrooms: home.bathrooms,
    district: home.district,
    address: home.address,
    address_key: home.addressKey,
    balcony: home.balcony,
    parking: home.parking,
    pets_allowed: home.petsAllowed,
    furnished: home.furnished,
    fridge: home.fridge,
    washing_machine: home.washingMachine,
    published_at: home.publishedAt,
    rental_unit: home.rentalUnit,
    roommate_option: home.roommateOption,
    rental_evidence_source: home.rentalEvidence?.source ?? null,
    rental_evidence: home.rentalEvidence?.value ?? null,
    bathroom_type: home.bathroomType,
    max_occupants: home.maxOccupants,
    current_housemates: home.currentHousemates,
    tenant_preference: home.tenantPreference,
    bills_included: home.billsIncluded,
    bills_covered: home.billsCovered?.join(BILLS_SEPARATOR) ?? null,
    bills_covered_by: home.billsCoveredBy,
    minimum_stay_months: home.minimumStayMonths,
    visitors_allowed: home.visitorsAllowed,
    smoking_allowed: home.smokingAllowed,
    shared_areas: home.sharedAreas && JSON.stringify(home.sharedAreas),
    ...sightingColumns(home),
  };
}

function correctionHomeColumns(home: Home): Columns {
  const { address_key, active, delisted_at, first_seen_at, last_seen_at, ...facts } = homeColumns(home);
  return facts;
}

function linkKey({ domain, storedId }: HomeLink): Columns {
  return { domain, listing_id: storedId };
}

function linkColumns(link: InHome<HomeLink>): Columns {
  return { home_id: link.homeId, url: link.url, ...priceColumns(link.price), ...sightingColumns(link) };
}

function priceColumns(price: OfferFacts['price']): Columns {
  return {
    price_amount: price?.amount ?? null,
    price_currency: price?.currency ?? null,
    price_usd_amount: price?.usdAmount ?? null,
  };
}

function maintenanceColumns(maintenance: OfferFacts['maintenance']): Columns {
  const money = maintenance === 'included' ? null : maintenance;
  return {
    maintenance_included: maintenance && maintenance === 'included',
    maintenance_amount: money?.amount ?? null,
    maintenance_currency: money?.currency ?? null,
  };
}

function sightingColumns({ active, delistedAt, firstSeenAt, lastSeenAt }: HomeLink | Home): Columns {
  return { active, delisted_at: delistedAt, first_seen_at: firstSeenAt, last_seen_at: lastSeenAt };
}

function readFacts(row: Row): OfferFacts {
  const evidence = readText(row.rental_evidence);
  return {
    operation: readWord<OfferFacts['operation']>(row.operation) ?? 'other',
    propertyType: readWord<OfferFacts['propertyType']>(row.property_type) ?? 'other',
    price: readPrice(row),
    maintenance: readMaintenance(row),
    areaM2: readNumber(row.area_m2),
    builtAreaM2: readNumber(row.built_area_m2),
    ageYears: readNumber(row.age_years),
    saleCondition: readWord(row.sale_condition),
    bedrooms: readNumber(row.bedrooms),
    bathrooms: readNumber(row.bathrooms),
    district: readText(row.district),
    address: readText(row.address),
    addressKey: readText(row.address_key),
    balcony: readYesNo(row.balcony),
    parking: readYesNo(row.parking),
    petsAllowed: readYesNo(row.pets_allowed),
    furnished: readYesNo(row.furnished),
    fridge: readYesNo(row.fridge),
    washingMachine: readYesNo(row.washing_machine),
    publishedAt: readText(row.published_at),
    rentalUnit: readWord<OfferFacts['rentalUnit']>(row.rental_unit) ?? 'unknown',
    roommateOption: readYesNo(row.roommate_option),
    rentalEvidence:
      evidence === null
        ? null
        : { source: row.rental_evidence_source === 'category' ? 'category' : 'words', value: evidence },
    bathroomType: readWord(row.bathroom_type),
    maxOccupants: readNumber(row.max_occupants),
    currentHousemates: readNumber(row.current_housemates),
    tenantPreference: readText(row.tenant_preference),
    billsIncluded: readWord(row.bills_included),
    billsCovered: readBillsCovered(row.bills_covered),
    billsCoveredBy: readWord(row.bills_covered_by),
    minimumStayMonths: readNumber(row.minimum_stay_months),
    visitorsAllowed: readYesNo(row.visitors_allowed),
    smokingAllowed: readYesNo(row.smoking_allowed),
    sharedAreas: row.shared_areas === null ? null : JSON.parse(String(row.shared_areas)),
  };
}

function readLink(row: Row): HomeLink {
  return {
    domain: String(row.domain),
    listingId: String(row.advert_id),
    storedId: String(row.listing_id),
    url: String(row.url),
    price: readPrice(row),
    ...readSighting(row),
  };
}

function readSighting(row: Row): Pick<HomeLink, 'active' | 'delistedAt' | 'firstSeenAt' | 'lastSeenAt'> {
  return {
    active: row.active === 1,
    delistedAt: readText(row.delisted_at),
    firstSeenAt: String(row.first_seen_at),
    lastSeenAt: String(row.last_seen_at),
  };
}

function readPricePoint(row: Row): PricePoint | null {
  const price = readPrice(row);
  return price && { ...price, observedAt: String(row.observed_at) };
}

function readPrice(row: Row): OfferFacts['price'] {
  const amount = readNumber(row.price_amount);
  if (amount === null) return null;
  return { amount, currency: readWord(row.price_currency), usdAmount: readNumber(row.price_usd_amount) };
}

function readMaintenance(row: Row): OfferFacts['maintenance'] {
  if (row.maintenance_included === 1) return 'included';
  const amount = readNumber(row.maintenance_amount);
  return amount === null ? null : { amount, currency: readWord(row.maintenance_currency) };
}

function readBillsCovered(value: Value): OfferFacts['billsCovered'] {
  return value === null ? null : (String(value).split(BILLS_SEPARATOR) as OfferFacts['billsCovered']);
}

export function readWord<Word extends string>(value: Value): Word | null {
  return value === null ? null : (String(value) as Word);
}

export function readText(value: Value): string | null {
  return value === null ? null : String(value);
}

export function readNumber(value: Value): number | null {
  return value === null ? null : Number(value);
}

export function readYesNo(value: Value): boolean | null {
  return value === null ? null : value === 1;
}
