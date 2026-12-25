import type { Client, Row, Value } from '@libsql/client';
import { groupBy } from '../services/group-by';
import type { Money, RealEstateListing } from '../types/real-estate.types';

export interface ExportLink {
  url: string;
  searches: string[];
}

export interface ExportHome {
  homeId: string;
  rentalUnit: RealEstateListing['rentalUnit'];
  operation: RealEstateListing['operation'];
  price: Money | null;
  maintenance: Money | 'included' | null;
  areaM2: number | null;
  bedrooms: number | null;
  district: string | null;
  balcony: boolean | null;
  parking: boolean | null;
  petsAllowed: boolean | null;
  furnished: boolean | null;
  links: ExportLink[];
}

export interface LatestCollection {
  search: string;
  state: 'open' | 'complete' | 'incomplete';
  reason: string | null;
  startedAt: string;
}

export interface ExportSnapshot {
  homes: ExportHome[];
  collections: LatestCollection[];
}

export async function readExportSnapshot(client: Client): Promise<ExportSnapshot> {
  const [homes, links, searches, collections] = await client.batch(
    [
      'SELECT * FROM homes WHERE active = 1 ORDER BY home_id',
      'SELECT home_id, domain, listing_id, url FROM home_sources WHERE active = 1 ORDER BY first_seen_at, domain',
      'SELECT domain, listing_id, search FROM home_source_searches ORDER BY search',
      'SELECT search, state, reason, MAX(started_at) AS started_at FROM collections GROUP BY search ORDER BY search',
    ],
    'read',
  );

  const searchesByListing = groupBy(searches.rows, listingOf);
  const linksByHome = groupBy(links.rows, (row) => String(row.home_id));
  const toLink = (row: Row): ExportLink => ({
    url: String(row.url),
    searches: (searchesByListing.get(listingOf(row)) ?? []).map(({ search }) => String(search)),
  });

  return {
    homes: homes.rows.map((row) => readHome(row, (linksByHome.get(String(row.home_id)) ?? []).map(toLink))),
    collections: collections.rows.map((row) => ({
      search: String(row.search),
      state: String(row.state) as LatestCollection['state'],
      reason: readText(row.reason),
      startedAt: String(row.started_at),
    })),
  };
}

function listingOf({ domain, listing_id }: Row): string {
  return JSON.stringify([domain, listing_id]);
}

function readHome(row: Row, links: ExportLink[]): ExportHome {
  return {
    homeId: String(row.home_id),
    rentalUnit: String(row.rental_unit) as ExportHome['rentalUnit'],
    operation: String(row.operation) as ExportHome['operation'],
    price: readMoney(row.price_amount, row.price_currency),
    maintenance:
      row.maintenance_included === 1 ? 'included' : readMoney(row.maintenance_amount, row.maintenance_currency),
    areaM2: readNumber(row.area_m2),
    bedrooms: readNumber(row.bedrooms),
    district: readText(row.district),
    balcony: readYesNo(row.balcony),
    parking: readYesNo(row.parking),
    petsAllowed: readYesNo(row.pets_allowed),
    furnished: readYesNo(row.furnished),
    links,
  };
}

function readMoney(amount: Value, currency: Value): Money | null {
  return amount === null ? null : { amount: Number(amount), currency: readText(currency) as Money['currency'] };
}

function readText(value: Value): string | null {
  return value === null ? null : String(value);
}

function readNumber(value: Value): number | null {
  return value === null ? null : Number(value);
}

function readYesNo(value: Value): boolean | null {
  return value === null ? null : value === 1;
}
