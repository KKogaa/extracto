import type { Client, Row } from '@libsql/client';
import { MATCH_OFFERS, type MatchHome, type MatchOffer, type PictureUse } from '../services/match-homes';
import { readNumber, readText, readWord, readYesNo } from './home-store';

export interface StoredMatches {
  homes: MatchHome[];
  pictures: PictureUse[];
}

const HOMES_PER_READ = 500;

const HOME_IDS = `SELECT home_id FROM homes
  WHERE active = 1 AND operation IN (SELECT value FROM json_each(?))`;

const FACTS = `SELECT home_id, operation, property_type, price_amount, price_currency, area_m2, bedrooms, bathrooms,
    district, address_key, balcony, parking, first_seen_at
  FROM homes WHERE home_id IN (SELECT value FROM json_each(?)) AND rental_unit = 'whole_home'`;

const ADVERTS = `SELECT home_id, domain, url FROM home_sources
  WHERE home_id IN (SELECT value FROM json_each(?)) AND +active = 1 ORDER BY first_seen_at, domain`;

const PICTURES = `SELECT s.home_id, h.operation, s.domain, p.photo_key,
    substr(p.url, 9, instr(substr(p.url, 9) || '/', '/') - 1) AS host
  FROM homes h JOIN home_sources s USING (home_id) JOIN listing_photos p USING (domain, listing_id)
  WHERE s.home_id IN (SELECT value FROM json_each(?)) AND +s.active = 1`;

export class TursoMatchStore {
  constructor(private readonly client: Client) {}

  async read(): Promise<StoredMatches> {
    const { rows } = await this.client.execute({ sql: HOME_IDS, args: [JSON.stringify(MATCH_OFFERS)] });
    const homes: MatchHome[] = [];
    const usesByKey = new Map<string, PictureUse[]>();

    for (const ids of inParts(rows.map(({ home_id }) => String(home_id)))) {
      const part = await this.readPart(ids);
      homes.push(...part.homes);
      addByKey(usesByKey, part.pictures);
    }
    return { homes, pictures: [...usesByKey.values()].filter(areOfSeveralHomes).flat() };
  }

  private async readPart(homeIds: string[]): Promise<StoredMatches> {
    const args = [JSON.stringify(homeIds)];
    const [facts, links, pictures] = await this.client.batch(
      [FACTS, ADVERTS, PICTURES].map((sql) => ({ sql, args })),
      'read',
    );
    const homes = facts.rows.map(readHome);
    const homesById = new Map(homes.map((home) => [home.homeId, home]));
    for (const { home_id, domain, url } of links.rows) {
      homesById.get(String(home_id))?.adverts.push({ site: String(domain), url: String(url) });
    }
    return { homes, pictures: pictures.rows.map(readPictureUse) };
  }
}

function inParts(homeIds: string[]): string[][] {
  const parts = Math.ceil(homeIds.length / HOMES_PER_READ);
  return Array.from({ length: parts }, (_, part) => homeIds.slice(part * HOMES_PER_READ, (part + 1) * HOMES_PER_READ));
}

function addByKey(usesByKey: Map<string, PictureUse[]>, uses: PictureUse[]): void {
  for (const use of uses) {
    const earlier = usesByKey.get(use.key);
    if (earlier) earlier.push(use);
    else usesByKey.set(use.key, [use]);
  }
}

function areOfSeveralHomes([first, ...others]: PictureUse[]): boolean {
  return others.some(({ homeId }) => homeId !== first.homeId);
}

function readHome(row: Row): MatchHome {
  const amount = readNumber(row.price_amount);
  return {
    homeId: String(row.home_id),
    operation: String(row.operation) as MatchOffer,
    propertyType: String(row.property_type) as MatchHome['propertyType'],
    price: amount === null ? null : { amount, currency: readWord(row.price_currency) },
    areaM2: readNumber(row.area_m2),
    bedrooms: readNumber(row.bedrooms),
    bathrooms: readNumber(row.bathrooms),
    district: readText(row.district),
    addressKey: readText(row.address_key),
    balcony: readYesNo(row.balcony),
    parking: readYesNo(row.parking),
    firstSeenAt: String(row.first_seen_at),
    adverts: [],
  };
}

function readPictureUse(row: Row): PictureUse {
  return {
    homeId: String(row.home_id),
    offer: String(row.operation) as MatchOffer,
    site: String(row.domain),
    host: String(row.host),
    key: String(row.photo_key),
  };
}
