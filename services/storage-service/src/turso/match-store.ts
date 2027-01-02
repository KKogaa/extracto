import type { Client, InStatement, Row } from '@libsql/client';
import {
  MATCH_OFFERS,
  planMatches,
  type Join,
  type MatchHome,
  type MatchOffer,
  type MatchPlan,
  type MatchRule,
  type Pair,
  type PictureUse,
} from '../services/match-homes';
import type { LookUse } from '../services/same-pictures';
import { wrapEncajaCacheWrite } from './encaja-cache';
import { readNumber, readText, readWord, readYesNo } from './home-store';

interface ComparedHomes {
  homes: MatchHome[];
  pictures: PictureUse[];
}

export interface StoredLooks {
  looks: LookUse[];
  waiting: number;
}

export interface StoredMatches extends ComparedHomes {
  joins: Join[];
  keptApart: Pair[];
}

export type Undo = 'all' | { run: string } | { pair: [string, string] };

const HOMES_PER_READ = 500;
const ROWS_PER_WRITE = 200;
const UNDO_RUN = 'undo';

const HOME_IDS = `SELECT home_id FROM homes
  WHERE operation IN (SELECT value FROM json_each(?))
    AND (active = 1 OR home_id IN (SELECT home_a FROM home_joins UNION SELECT home_b FROM home_joins))`;

const FACTS = `SELECT home_id, operation, property_type, price_amount, price_currency, area_m2, bedrooms, bathrooms,
    district, address_key, balcony, parking, first_seen_at
  FROM homes WHERE home_id IN (SELECT value FROM json_each(?)) AND rental_unit = 'whole_home'`;

const ADVERTS = `SELECT home_id, domain, url FROM home_sources
  WHERE home_id IN (SELECT value FROM json_each(?)) AND +active = 1 ORDER BY first_seen_at, domain`;

const PICTURE_USE = `s.home_id, h.operation, s.domain, p.photo_key,
    substr(p.url, 9, instr(substr(p.url, 9) || '/', '/') - 1) AS host`;

const PICTURES_OF_HOMES = `homes h JOIN home_sources s USING (home_id)
  JOIN listing_photos p USING (domain, listing_id)`;

const PICTURES = `SELECT ${PICTURE_USE} FROM ${PICTURES_OF_HOMES}
  WHERE s.home_id IN (SELECT value FROM json_each(?)) AND +s.active = 1`;

const LOOKS = `SELECT ${PICTURE_USE}, k.phash, k.dhash
  FROM ${PICTURES_OF_HOMES}
  JOIN photo_copies k ON k.domain = p.domain AND k.photo_key = p.photo_key AND k.state = 'copied'
  WHERE s.home_id IN (SELECT value FROM json_each(?)) AND +s.active = 1 AND k.hash_state IN ('made', 'plain')`;

const WAITING_FOR_HASH = `SELECT count(*) AS copies FROM photo_copies WHERE state = 'copied' AND hash_state IS NULL`;

const SEPARATE = `DELETE FROM home_joins
  WHERE (home_a, home_b) IN (SELECT value ->> 'homeA', value ->> 'homeB' FROM json_each(?))`;

const JOIN = `INSERT INTO home_joins (home_a, home_b, rule, pictures, run_id, joined_at)
  SELECT value ->> 'homeA', value ->> 'homeB', value ->> 'rule', value ->> 'pictures', ?, ?
  FROM json_each(?) WHERE true
  ON CONFLICT DO NOTHING`;

const SHOW_AS = `UPDATE homes SET shown_as = change.value ->> 1
  FROM json_each(?) change WHERE homes.home_id = change.value ->> 0`;

export class TursoMatchStore {
  constructor(private readonly client: Client) {}

  async read(): Promise<StoredMatches> {
    const [{ rows }, joins, keptApart] = await this.client.batch(
      [
        { sql: HOME_IDS, args: [JSON.stringify(MATCH_OFFERS)] },
        'SELECT home_a, home_b, rule, pictures FROM home_joins',
        'SELECT home_a, home_b FROM homes_kept_apart',
      ],
      'read',
    );
    const homes: MatchHome[] = [];
    const usesByKey = new Map<string, PictureUse[]>();

    for (const ids of inParts(rows.map(({ home_id }) => String(home_id)), HOMES_PER_READ)) {
      const part = await this.readPart(ids);
      homes.push(...part.homes);
      addByKey(usesByKey, part.pictures);
    }
    return {
      homes,
      pictures: [...usesByKey.values()].filter(areOfSeveralHomes).flat(),
      joins: joins.rows.map(readJoin),
      keptApart: keptApart.rows.map(readPair),
    };
  }

  async readLooks(): Promise<StoredLooks> {
    const [{ rows }, waiting] = await this.client.batch(
      [{ sql: HOME_IDS, args: [JSON.stringify(MATCH_OFFERS)] }, WAITING_FOR_HASH],
      'read',
    );
    const looks: LookUse[] = [];
    for (const ids of inParts(rows.map(({ home_id }) => String(home_id)), HOMES_PER_READ)) {
      const part = await this.client.execute({ sql: LOOKS, args: [JSON.stringify(ids)] });
      looks.push(...part.rows.map(readLookUse));
    }
    return { looks, waiting: Number(waiting.rows[0].copies) };
  }

  async applyPlan(plan: Omit<MatchPlan, 'report'>, runId: string): Promise<void> {
    const { rows } = await this.client.execute('SELECT home_id, shown_as FROM homes WHERE shown_as IS NOT NULL');
    const stored = new Map(rows.map(({ home_id, shown_as }) => [String(home_id), String(shown_as)]));
    const noLonger = [...stored.keys()].filter((homeId) => !plan.shownAs.has(homeId));
    const shownAs = [
      ...noLonger.map((homeId) => [homeId, null]),
      ...[...plan.shownAs].filter(([homeId, code]) => stored.get(homeId) !== code),
    ];
    const joinedAt = new Date().toISOString();
    const writes = [
      ...inParts(plan.separate, ROWS_PER_WRITE).map((pairs) => ({ sql: SEPARATE, args: [JSON.stringify(pairs)] })),
      ...inParts(plan.join, ROWS_PER_WRITE).map((joins) => ({ sql: JOIN, args: [runId, joinedAt, JSON.stringify(joins)] })),
      ...inParts(shownAs, ROWS_PER_WRITE).map((changes) => ({ sql: SHOW_AS, args: [JSON.stringify(changes)] })),
    ];
    for (const write of writes) await this.client.batch(wrapEncajaCacheWrite([write], []), 'write');
  }

  async undo(what: Undo): Promise<number> {
    if (typeof what === 'object' && 'pair' in what) await this.assertStored(what.pair);
    const [{ rowsAffected }] = await this.client.batch(undoStatements(what), 'write');
    const { homes, joins, keptApart } = await this.read();
    await this.applyPlan(planMatches(homes, [], joins, keptApart, []), UNDO_RUN);
    return rowsAffected;
  }

  private async assertStored(pair: [string, string]): Promise<void> {
    const { rows } = await this.client.execute({
      sql: 'SELECT home_id FROM homes WHERE home_id IN (SELECT value FROM json_each(?))',
      args: [JSON.stringify(pair)],
    });
    if (rows.length !== pair.length) throw new Error('Give the codes of two different stored homes');
  }

  private async readPart(homeIds: string[]): Promise<ComparedHomes> {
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

function undoStatements(what: Undo): InStatement[] {
  if (what === 'all') return ['DELETE FROM home_joins'];
  if ('run' in what) return [{ sql: 'DELETE FROM home_joins WHERE run_id = ?', args: [what.run] }];
  const pair = [...what.pair].sort();
  return [
    { sql: 'DELETE FROM home_joins WHERE home_a = ? AND home_b = ?', args: pair },
    {
      sql: `INSERT INTO homes_kept_apart (home_a, home_b, decided_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING`,
      args: [...pair, new Date().toISOString()],
    },
  ];
}

function inParts<Item>(items: Item[], size: number): Item[][] {
  const parts = Math.ceil(items.length / size);
  return Array.from({ length: parts }, (_, part) => items.slice(part * size, (part + 1) * size));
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

function readPair(row: Row): Pair {
  return { homeA: String(row.home_a), homeB: String(row.home_b) };
}

function readJoin(row: Row): Join {
  return { ...readPair(row), rule: String(row.rule) as MatchRule, pictures: Number(row.pictures) };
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

function readLookUse(row: Row): LookUse {
  const hash = row.phash === null ? null : { phash: String(row.phash), dhash: String(row.dhash) };
  return { ...readPictureUse(row), hash };
}
