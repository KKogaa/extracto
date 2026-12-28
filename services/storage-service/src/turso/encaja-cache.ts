import type { InArgs, InStatement } from '@libsql/client';

const BEGIN_CACHE_WRITE = 'UPDATE encaja_cache_state SET writing = 1 WHERE id = 1';
const END_CACHE_WRITE = 'UPDATE encaja_cache_state SET writing = 0 WHERE id = 1';
const CLEAR_DIRTY = 'UPDATE encaja_cache_state SET dirty = 0 WHERE id = 1';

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

interface CacheTarget {
  table: string;
  liveView: string;
  columns: string;
}

const CACHE_TARGETS: readonly CacheTarget[] = [
  {
    table: 'encaja_homes_cache',
    liveView: 'encaja_homes_live',
    columns: `code, url, rent_amount, rent_currency, maintenance_included, maintenance_amount,
      maintenance_currency, bills_included, bills_covered, bills_covered_by, area_m2, bedrooms, district,
      balcony, parking, pets_allowed, furnished, last_seen_at, address, fridge, washing_machine`,
  },
  {
    table: 'encaja_rooms_cache',
    liveView: 'encaja_rooms_live',
    columns: `code, url, rental_unit, rent_amount, rent_currency, maintenance_included,
      maintenance_amount, maintenance_currency, bills_included, bills_covered, bills_covered_by, area_m2,
      district, balcony, parking, pets_allowed, furnished, bathroom_type, max_occupants, current_housemates,
      minimum_stay_months, tenant_preference, last_seen_at, address, fridge, washing_machine`,
  },
  {
    table: 'encaja_sales_cache',
    liveView: 'encaja_sales_live',
    columns: `code, url, property_type, sale_price_amount, sale_price_currency,
      maintenance_included, maintenance_amount, maintenance_currency, area_m2, built_area_m2, age_years,
      sale_condition, bedrooms, district, balcony, parking, pets_allowed, furnished, last_seen_at, address`,
  },
];

export function wrapEncajaCacheWrite(writes: InStatement[], refresh: InStatement[]): InStatement[] {
  return [BEGIN_CACHE_WRITE, ...writes, ...refresh, END_CACHE_WRITE];
}

export function rebuildEncajaCacheStatements(): InStatement[] {
  return [
    ...CACHE_TARGETS.flatMap(({ table, liveView, columns }) => [
      `DELETE FROM ${table}`,
      `INSERT INTO ${table} SELECT ${columns}, ${PERMITTED_BOUNDS} FROM ${liveView} h`,
    ]),
    CLEAR_DIRTY,
  ];
}

export function refreshEncajaCacheForHomesStatements(homeIds: readonly string[]): InStatement[] {
  const uniqueIds = [...new Set(homeIds)];
  if (uniqueIds.length === 0) return [];
  const args: InArgs = [JSON.stringify(uniqueIds)];
  return CACHE_TARGETS.flatMap(({ table, liveView, columns }) => [
    {
      sql: `DELETE FROM ${table} WHERE code IN (SELECT value FROM json_each(?))`,
      args,
    },
    {
      sql: `INSERT INTO ${table}
        SELECT ${qualify(columns, 'h')}, ${PERMITTED_BOUNDS}
        FROM json_each(?) j
          JOIN ${liveView} h ON h.code = j.value`,
      args,
    },
  ]);
}

export function refreshEncajaCacheBySelectStatements(homeIdSelectSql: string, args: InArgs): InStatement[] {
  return CACHE_TARGETS.flatMap(({ table, liveView, columns }) => [
    {
      sql: `DELETE FROM ${table} WHERE code IN (${homeIdSelectSql})`,
      args,
    },
    {
      sql: `INSERT INTO ${table}
        SELECT ${qualify(columns, 'h')}, ${PERMITTED_BOUNDS}
        FROM (SELECT DISTINCT home_id FROM (${homeIdSelectSql})) j
          JOIN ${liveView} h ON h.code = j.home_id`,
      args,
    },
  ]);
}

function qualify(columns: string, alias: string): string {
  return columns
    .split(',')
    .map((column) => `${alias}.${column.trim()}`)
    .join(', ');
}
