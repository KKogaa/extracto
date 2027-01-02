import type { Migration } from '.';
import {
  ALL_LINKS_PERMITTED,
  CLEAN_URL,
  HAS_COMMON_FACT,
  HOMES_COLUMNS,
  SALES_COLUMNS,
} from './015-fast-home-views';

interface GroupedView {
  view: string;
  cache: string;
  live: string;
  columns: string;
  price: string;
  ageWindow: string;
}

const RENT_WINDOW = '-7 days';
const SALE_WINDOW = '-10 days';

const IS_SHOWN = `h.active = 1
  AND (
    (
      h.operation = 'rent'
      AND (h.rental_unit <> 'unknown' OR h.roommate_option = 1)
      AND h.last_seen_at >= ${since(RENT_WINDOW)}
    )
    OR (
      h.operation = 'sale' AND h.rental_unit = 'whole_home' AND h.property_type IN ('apartment', 'house')
      AND h.last_seen_at >= ${since(SALE_WINDOW)}
    )
  )
  AND (
    ${HAS_COMMON_FACT}
    OR (h.rental_unit = 'whole_home' AND h.bedrooms IS NOT NULL)
    OR (
      h.operation = 'sale'
      AND (round(h.built_area_m2, 2) > 0 OR coalesce(h.age_years, h.sale_condition) IS NOT NULL)
    )
  )
  AND ${ALL_LINKS_PERMITTED}`;

const HOME_PHOTOS = `CREATE VIEW encaja_home_photos_v1 AS
SELECT
  g.code AS code,
  ROW_NUMBER() OVER (PARTITION BY g.code ORDER BY p.position) AS position,
  p.url,
  p.domain AS source,
  (
    SELECT k.copy_id FROM photo_copies k
    WHERE k.domain = p.domain AND k.photo_key = p.photo_key AND k.state = 'copied'
      AND EXISTS (
        SELECT 1 FROM home_source_searches f JOIN photo_copy_permissions a USING (search)
        WHERE f.domain = p.domain AND f.listing_id = p.listing_id
          AND date('now') BETWEEN a.starts_on AND a.ends_on
      )
  ) AS copy_id
FROM homes g
  JOIN home_sources c ON c.home_id = g.home_id AND c.rowid = (
    SELECT s.rowid FROM homes h JOIN home_sources s ON s.home_id = h.home_id
    WHERE h.code = g.code AND +s.active = 1
      AND ${IS_SHOWN}
      AND EXISTS (
        SELECT 1 FROM home_source_searches f JOIN photo_permissions a USING (search)
        WHERE f.domain = s.domain AND f.listing_id = s.listing_id
          AND date('now') BETWEEN a.starts_on AND a.ends_on
      )
      AND (
        EXISTS (
          SELECT 1 FROM photo_takedowns t WHERE t.domain = s.domain AND t.listing_id = s.listing_id
        )
        OR NOT EXISTS (
          SELECT 1 FROM homes m
            JOIN home_sources o ON o.home_id = m.home_id
            JOIN photo_takedowns t ON t.domain = o.domain AND t.listing_id = o.listing_id
          WHERE m.code = g.code
        )
      )
    ORDER BY (
      SELECT COUNT(*) FROM listing_photos n
      WHERE n.domain = s.domain AND n.listing_id = s.listing_id
        AND NOT EXISTS (
          SELECT 1 FROM photo_takedowns t
          WHERE t.domain = n.domain AND t.listing_id = n.listing_id AND t.photo_key IN ('', n.photo_key)
        )
    ) DESC, s.first_seen_at, s.domain, s.listing_id
    LIMIT 1
  )
  JOIN listing_photos p ON p.domain = c.domain AND p.listing_id = c.listing_id
WHERE NOT EXISTS (
  SELECT 1 FROM photo_takedowns t
  WHERE t.domain = p.domain AND t.listing_id = p.listing_id AND t.photo_key IN ('', p.photo_key)
)`;

const HOME_ADVERTS = `CREATE VIEW encaja_home_adverts_v1 AS
SELECT
  h.code AS code,
  l.domain AS site,
  l.url AS url,
  CASE WHEN round(l.price_amount, 2) > 0 THEN round(l.price_amount, 2) END AS price_amount,
  CASE WHEN round(l.price_amount, 2) > 0 THEN l.price_currency END AS price_currency,
  l.last_seen_at AS last_seen_at
FROM homes h
  JOIN home_sources l ON l.home_id = h.home_id
WHERE +l.active = 1
  AND l.last_seen_at >= CASE h.operation
    WHEN 'sale' THEN ${since(SALE_WINDOW)}
    ELSE ${since(RENT_WINDOW)}
  END
  AND ${CLEAN_URL} IS NOT NULL
  AND ${IS_SHOWN}`;

function since(ageWindow: string): string {
  return `strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '${ageWindow}')`;
}

function groupedView({ view, cache, live, columns, price, ageWindow }: GroupedView): string {
  const isCurrent = (row: string) => `${row}.last_seen_at >= ${since(ageWindow)}
    AND date('now') BETWEEN ${row}.permitted_from AND ${row}.permitted_until`;
  const missingFacts = (row: string) =>
    ['area_m2', 'bedrooms', 'address', price].map((fact) => `(${row}.${fact} IS NULL)`).join(' + ');
  const shownColumns = (row: string) =>
    columns
      .split(',')
      .map((column) => column.trim())
      .map((column) => (column === 'code' ? `coalesce(home.code, ${row}.code) AS code` : `${row}.${column}`))
      .join(', ');
  const isBestOfGroup = (row: string, table: string, isCandidate: string) => `NOT EXISTS (
    SELECT 1 FROM homes other CROSS JOIN ${table} o ON o.code = other.home_id
    WHERE other.code = home.code AND other.home_id <> home.home_id AND ${isCandidate}
      AND (${missingFacts('o')}, other.first_seen_at, other.home_id)
        < (${missingFacts(row)}, home.first_seen_at, home.home_id)
  )`;

  return `CREATE VIEW ${view} AS
SELECT ${shownColumns(cache)}
FROM encaja_cache_state st
  CROSS JOIN ${cache}
  LEFT JOIN homes home ON home.home_id = ${cache}.code
WHERE st.id = 1 AND st.dirty = 0
  AND ${isCurrent(cache)}
  AND ${isBestOfGroup(cache, cache, isCurrent('o'))}
UNION ALL
SELECT ${shownColumns('h')}
FROM encaja_cache_state st
  CROSS JOIN ${live} h
  LEFT JOIN homes home ON home.home_id = h.code
WHERE st.id = 1 AND st.dirty = 1
  AND ${isBestOfGroup('h', live, 'true')}`;
}

export const homeGroups: Migration = {
  version: 19,
  name: '019-home-groups',
  statements: [
    'ALTER TABLE homes ADD COLUMN shown_as TEXT REFERENCES homes (home_id)',
    'ALTER TABLE homes ADD COLUMN code TEXT GENERATED ALWAYS AS (COALESCE(shown_as, home_id)) VIRTUAL',
    'CREATE INDEX homes_code ON homes (code)',
    `CREATE TABLE home_joins (
  home_a TEXT NOT NULL,
  home_b TEXT NOT NULL,
  rule TEXT NOT NULL,
  pictures INTEGER NOT NULL,
  run_id TEXT NOT NULL,
  joined_at TEXT NOT NULL,
  PRIMARY KEY (home_a, home_b),
  CHECK (home_a < home_b)
) STRICT`,
    `CREATE TABLE homes_kept_apart (
  home_a TEXT NOT NULL,
  home_b TEXT NOT NULL,
  decided_at TEXT NOT NULL,
  PRIMARY KEY (home_a, home_b),
  CHECK (home_a < home_b)
) STRICT`,
    'DROP VIEW encaja_homes_v1',
    'DROP VIEW encaja_sales_v1',
    'DROP VIEW encaja_home_photos_v1',
    groupedView({
      view: 'encaja_homes_v1',
      cache: 'encaja_homes_cache',
      live: 'encaja_homes_live',
      columns: HOMES_COLUMNS,
      price: 'rent_amount',
      ageWindow: RENT_WINDOW,
    }),
    groupedView({
      view: 'encaja_sales_v1',
      cache: 'encaja_sales_cache',
      live: 'encaja_sales_live',
      columns: SALES_COLUMNS,
      price: 'sale_price_amount',
      ageWindow: SALE_WINDOW,
    }),
    HOME_PHOTOS,
    HOME_ADVERTS,
    `CREATE VIEW encaja_home_codes_v1 AS
SELECT home_id AS code, code AS current_code FROM homes WHERE shown_as IS NOT NULL`,
  ],
};
