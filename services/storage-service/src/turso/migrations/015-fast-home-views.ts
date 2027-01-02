import type { Migration } from '.';

export const CLEAN_URL = `CASE WHEN length(l.url) <= 2048
  AND NOT (
    (instr(l.url, '@') > 0 OR instr(l.url, '%') > 0 OR instr(l.url, '?') > 0 OR instr(l.url, '&') > 0
      OR instr(l.url, 'a.') > 0 OR instr(l.url, 'A.') > 0 OR instr(l.url, 'p.') > 0 OR instr(l.url, 'P.') > 0
      OR instr(l.url, 't.') > 0 OR instr(l.url, 'T.') > 0 OR instr(l.url, 'o.') > 0 OR instr(l.url, 'O.') > 0)
    AND (
      lower(l.url) || '/' GLOB '*@*'
      OR lower(l.url) || '/' GLOB '*%40*'
      OR lower(l.url) || '/' GLOB '*[?&]phone*=*'
      OR lower(l.url) || '/' GLOB '*[?&]tel*=*'
      OR lower(l.url) || '/' GLOB '*[?&]cel*=*'
      OR lower(l.url) || '/' GLOB '*[?&]whatsapp*=*'
      OR lower(l.url) || '/' GLOB '*[/.]wa.me[/?#:]*'
      OR lower(l.url) || '/' GLOB '*[/.]wa.link[/?#:]*'
      OR lower(l.url) || '/' GLOB '*[/.]whatsapp.com[/?#:]*'
      OR lower(l.url) || '/' GLOB '*[/.]t.me[/?#:]*'
      OR lower(l.url) || '/' GLOB '*[/.]goo.gl[/?#:]*'
    )
  ) THEN l.url END`;

const CLEAN_DISTRICT = `CASE WHEN length(h.district) <= 60 AND h.district NOT GLOB '*[0-9@]*'
  AND instr(h.district, char(65533)) = 0 THEN h.district END`;

const CLEAN_ADDRESS = `CASE WHEN h.address GLOB '*[0-9]*[0-9]*[0-9]*[0-9]*[0-9]*[0-9]*'
  AND replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(h.address, ' ', ''), '.', ''), '-', ''), '(', ''), ')', ''), '/', ''), '_', ''), '*', ''), '+', ''), '|', ''), '·', ''), '•', ''), char(8209), ''), char(8211), ''), char(8212), ''), char(8722), '')
    GLOB '*[0-9][0-9][0-9][0-9][0-9][0-9]*'
  THEN NULL ELSE h.address END`;

const LEAD_LINK = `JOIN home_sources l ON l.rowid = (
  SELECT s.rowid FROM home_sources s
  WHERE s.home_id = h.home_id AND +s.active = 1
  ORDER BY s.first_seen_at, s.domain
  LIMIT 1
)`;

export const ALL_LINKS_PERMITTED = `NOT EXISTS (
  SELECT 1 FROM home_sources s
  WHERE s.home_id = h.home_id AND +s.active = 1
    AND NOT EXISTS (
      SELECT 1 FROM home_source_searches f JOIN search_permissions p USING (search)
      WHERE f.domain = s.domain AND f.listing_id = s.listing_id
        AND date('now') BETWEEN p.starts_on AND p.ends_on
    )
)`;

export const HAS_COMMON_FACT = `(
  round(h.price_amount, 2) > 0
  OR h.maintenance_included <> 0
  OR round(h.maintenance_amount, 2) > 0
  OR round(h.area_m2, 2) > 0
  OR (length(h.district) <= 60 AND h.district NOT GLOB '*[0-9@]*' AND instr(h.district, char(65533)) = 0)
  OR coalesce(h.balcony, h.parking, h.pets_allowed, h.furnished) IS NOT NULL
)`;

const PERMITTED_BOUNDS = `(
  SELECT MAX(s0) FROM (
    SELECT MIN(p.starts_on) AS s0
    FROM home_sources s
      JOIN home_source_searches f USING (domain, listing_id)
      JOIN search_permissions p USING (search)
    WHERE s.home_id = h.code AND +s.active = 1
      AND date('now') BETWEEN p.starts_on AND p.ends_on
    GROUP BY s.domain, s.listing_id
  )
),
(
  SELECT MIN(e0) FROM (
    SELECT MAX(p.ends_on) AS e0
    FROM home_sources s
      JOIN home_source_searches f USING (domain, listing_id)
      JOIN search_permissions p USING (search)
    WHERE s.home_id = h.code AND +s.active = 1
      AND date('now') BETWEEN p.starts_on AND p.ends_on
    GROUP BY s.domain, s.listing_id
  )
)`;

export const HOMES_COLUMNS = `code, url, rent_amount, rent_currency, maintenance_included, maintenance_amount,
  maintenance_currency, bills_included, bills_covered, bills_covered_by, area_m2, bedrooms, district,
  balcony, parking, pets_allowed, furnished, last_seen_at, address, fridge, washing_machine`;

const ROOMS_COLUMNS = `code, url, rental_unit, rent_amount, rent_currency, maintenance_included,
  maintenance_amount, maintenance_currency, bills_included, bills_covered, bills_covered_by, area_m2,
  district, balcony, parking, pets_allowed, furnished, bathroom_type, max_occupants, current_housemates,
  minimum_stay_months, tenant_preference, last_seen_at, address, fridge, washing_machine`;

export const SALES_COLUMNS = `code, url, property_type, sale_price_amount, sale_price_currency,
  maintenance_included, maintenance_amount, maintenance_currency, area_m2, built_area_m2, age_years,
  sale_condition, bedrooms, district, balcony, parking, pets_allowed, furnished, last_seen_at, address`;

function dirtyTriggers(table: string): string[] {
  return ['INSERT', 'UPDATE', 'DELETE'].map(
    (event) => `CREATE TRIGGER encaja_cache_dirty_${table}_${event.toLowerCase()}
AFTER ${event} ON ${table}
WHEN (SELECT writing FROM encaja_cache_state WHERE id = 1) = 0
BEGIN
  UPDATE encaja_cache_state SET dirty = 1 WHERE id = 1 AND dirty = 0;
END`,
  );
}

function cachedView(viewName: string, cacheTable: string, liveView: string, columns: string, ageWindow: string): string {
  return `CREATE VIEW ${viewName} AS
SELECT ${columns}
FROM encaja_cache_state st
  CROSS JOIN ${cacheTable}
WHERE st.id = 1 AND st.dirty = 0
  AND ${cacheTable}.last_seen_at >= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '${ageWindow}')
  AND date('now') BETWEEN ${cacheTable}.permitted_from AND ${cacheTable}.permitted_until
UNION ALL
SELECT ${columns}
FROM encaja_cache_state st
  CROSS JOIN ${liveView} h
WHERE st.id = 1 AND st.dirty = 1`;
}

export const fastHomeViews: Migration = {
  version: 15,
  name: '015-fast-home-views',
  statements: [
    `CREATE INDEX homes_sale_active_seen ON homes (last_seen_at)
      WHERE active = 1 AND operation = 'sale' AND rental_unit = 'whole_home' AND property_type IN ('apartment', 'house')`,
    `CREATE TABLE encaja_cache_state (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  dirty INTEGER NOT NULL CHECK (dirty IN (0, 1)),
  writing INTEGER NOT NULL CHECK (writing IN (0, 1))
) STRICT`,
    'INSERT INTO encaja_cache_state (id, dirty, writing) VALUES (1, 0, 0)',
    `CREATE TABLE encaja_homes_cache (
  code TEXT PRIMARY KEY,
  url TEXT,
  rent_amount REAL,
  rent_currency TEXT,
  maintenance_included INTEGER,
  maintenance_amount REAL,
  maintenance_currency TEXT,
  bills_included TEXT,
  bills_covered TEXT,
  bills_covered_by TEXT,
  area_m2 REAL,
  bedrooms INTEGER,
  district TEXT,
  balcony INTEGER,
  parking INTEGER,
  pets_allowed INTEGER,
  furnished INTEGER,
  last_seen_at TEXT NOT NULL,
  address TEXT,
  fridge INTEGER,
  washing_machine INTEGER,
  permitted_from TEXT NOT NULL,
  permitted_until TEXT NOT NULL
) STRICT`,
    `CREATE TABLE encaja_rooms_cache (
  code TEXT PRIMARY KEY,
  url TEXT,
  rental_unit TEXT NOT NULL,
  rent_amount REAL,
  rent_currency TEXT,
  maintenance_included INTEGER,
  maintenance_amount REAL,
  maintenance_currency TEXT,
  bills_included TEXT,
  bills_covered TEXT,
  bills_covered_by TEXT,
  area_m2 REAL,
  district TEXT,
  balcony INTEGER,
  parking INTEGER,
  pets_allowed INTEGER,
  furnished INTEGER,
  bathroom_type TEXT,
  max_occupants INTEGER,
  current_housemates INTEGER,
  minimum_stay_months INTEGER,
  tenant_preference TEXT,
  last_seen_at TEXT NOT NULL,
  address TEXT,
  fridge INTEGER,
  washing_machine INTEGER,
  permitted_from TEXT NOT NULL,
  permitted_until TEXT NOT NULL
) STRICT`,
    `CREATE TABLE encaja_sales_cache (
  code TEXT PRIMARY KEY,
  url TEXT,
  property_type TEXT NOT NULL,
  sale_price_amount REAL,
  sale_price_currency TEXT,
  maintenance_included INTEGER,
  maintenance_amount REAL,
  maintenance_currency TEXT,
  area_m2 REAL,
  built_area_m2 REAL,
  age_years INTEGER,
  sale_condition TEXT,
  bedrooms INTEGER,
  district TEXT,
  balcony INTEGER,
  parking INTEGER,
  pets_allowed INTEGER,
  furnished INTEGER,
  last_seen_at TEXT NOT NULL,
  address TEXT,
  permitted_from TEXT NOT NULL,
  permitted_until TEXT NOT NULL
) STRICT`,
    `CREATE VIEW encaja_homes_live AS
SELECT
  h.home_id AS code,
  ${CLEAN_URL} AS url,
  CASE WHEN round(h.price_amount, 2) > 0 THEN round(h.price_amount, 2) END AS rent_amount,
  CASE WHEN round(h.price_amount, 2) > 0 THEN h.price_currency END AS rent_currency,
  h.maintenance_included,
  CASE WHEN round(h.maintenance_amount, 2) > 0 THEN round(h.maintenance_amount, 2) END AS maintenance_amount,
  CASE WHEN round(h.maintenance_amount, 2) > 0 THEN h.maintenance_currency END AS maintenance_currency,
  h.bills_included, h.bills_covered, h.bills_covered_by,
  CASE WHEN round(h.area_m2, 2) > 0 THEN round(h.area_m2, 2) END AS area_m2,
  h.bedrooms,
  ${CLEAN_DISTRICT} AS district,
  h.balcony, h.parking, h.pets_allowed, h.furnished, h.last_seen_at,
  ${CLEAN_ADDRESS} AS address,
  h.fridge, h.washing_machine
FROM homes h
  ${LEAD_LINK}
WHERE h.active = 1 AND h.rental_unit = 'whole_home' AND h.operation = 'rent'
  AND h.last_seen_at >= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-7 days')
  AND (${HAS_COMMON_FACT} OR h.bedrooms IS NOT NULL)
  AND ${ALL_LINKS_PERMITTED}`,
    `CREATE VIEW encaja_rooms_live AS
SELECT
  h.home_id AS code,
  ${CLEAN_URL} AS url,
  h.rental_unit,
  CASE WHEN round(h.price_amount, 2) > 0 THEN round(h.price_amount, 2) END AS rent_amount,
  CASE WHEN round(h.price_amount, 2) > 0 THEN h.price_currency END AS rent_currency,
  h.maintenance_included,
  CASE WHEN round(h.maintenance_amount, 2) > 0 THEN round(h.maintenance_amount, 2) END AS maintenance_amount,
  CASE WHEN round(h.maintenance_amount, 2) > 0 THEN h.maintenance_currency END AS maintenance_currency,
  h.bills_included, h.bills_covered, h.bills_covered_by,
  CASE WHEN round(h.area_m2, 2) > 0 THEN round(h.area_m2, 2) END AS area_m2,
  ${CLEAN_DISTRICT} AS district,
  h.balcony, h.parking, h.pets_allowed, h.furnished,
  h.bathroom_type, h.max_occupants, h.current_housemates, h.minimum_stay_months,
  CASE WHEN lower(h.tenant_preference) IN (
    'mujeres', 'solo mujeres', 'hombres', 'solo hombres',
    'estudiantes', 'solo estudiantes', 'indistinto'
  ) THEN lower(h.tenant_preference) END AS tenant_preference,
  h.last_seen_at,
  ${CLEAN_ADDRESS} AS address,
  h.fridge, h.washing_machine
FROM homes h
  ${LEAD_LINK}
WHERE h.active = 1 AND h.operation = 'rent'
  AND (h.rental_unit IN ('private_room', 'shared_room') OR (h.rental_unit = 'unknown' AND h.roommate_option = 1))
  AND h.last_seen_at >= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-7 days')
  AND ${HAS_COMMON_FACT}
  AND ${ALL_LINKS_PERMITTED}`,
    `CREATE VIEW encaja_sales_live AS
SELECT
  h.home_id AS code,
  ${CLEAN_URL} AS url,
  h.property_type,
  CASE WHEN round(h.price_amount, 2) > 0 THEN round(h.price_amount, 2) END AS sale_price_amount,
  CASE WHEN round(h.price_amount, 2) > 0 THEN h.price_currency END AS sale_price_currency,
  h.maintenance_included,
  CASE WHEN round(h.maintenance_amount, 2) > 0 THEN round(h.maintenance_amount, 2) END AS maintenance_amount,
  CASE WHEN round(h.maintenance_amount, 2) > 0 THEN h.maintenance_currency END AS maintenance_currency,
  CASE WHEN round(h.area_m2, 2) > 0 THEN round(h.area_m2, 2) END AS area_m2,
  CASE WHEN round(h.built_area_m2, 2) > 0 THEN round(h.built_area_m2, 2) END AS built_area_m2,
  h.age_years,
  h.sale_condition,
  h.bedrooms,
  ${CLEAN_DISTRICT} AS district,
  h.balcony, h.parking, h.pets_allowed, h.furnished, h.last_seen_at,
  ${CLEAN_ADDRESS} AS address
FROM homes h
  ${LEAD_LINK}
WHERE h.active = 1 AND h.rental_unit = 'whole_home' AND h.operation = 'sale'
  AND h.property_type IN ('apartment', 'house')
  AND h.last_seen_at >= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-10 days')
  AND (
    ${HAS_COMMON_FACT}
    OR h.bedrooms IS NOT NULL
    OR round(h.built_area_m2, 2) > 0
    OR coalesce(h.age_years, h.sale_condition) IS NOT NULL
  )
  AND ${ALL_LINKS_PERMITTED}`,
    `INSERT INTO encaja_homes_cache SELECT ${HOMES_COLUMNS}, ${PERMITTED_BOUNDS} FROM encaja_homes_live h`,
    `INSERT INTO encaja_rooms_cache SELECT ${ROOMS_COLUMNS}, ${PERMITTED_BOUNDS} FROM encaja_rooms_live h`,
    `INSERT INTO encaja_sales_cache SELECT ${SALES_COLUMNS}, ${PERMITTED_BOUNDS} FROM encaja_sales_live h`,
    'DROP VIEW encaja_homes_v1',
    'DROP VIEW encaja_rooms_v1',
    'DROP VIEW encaja_sales_v1',
    cachedView('encaja_homes_v1', 'encaja_homes_cache', 'encaja_homes_live', HOMES_COLUMNS, '-7 days'),
    cachedView('encaja_rooms_v1', 'encaja_rooms_cache', 'encaja_rooms_live', ROOMS_COLUMNS, '-7 days'),
    cachedView('encaja_sales_v1', 'encaja_sales_cache', 'encaja_sales_live', SALES_COLUMNS, '-10 days'),
    ...dirtyTriggers('homes'),
    ...dirtyTriggers('home_sources'),
    ...dirtyTriggers('home_source_searches'),
    ...dirtyTriggers('search_permissions'),
  ],
};
