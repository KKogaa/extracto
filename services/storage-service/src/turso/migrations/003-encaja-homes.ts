import type { Migration } from '.';

export const encajaHomes: Migration = {
  version: 3,
  name: '003-encaja-homes',
  statements: [
    `CREATE TABLE search_permissions (
  search TEXT NOT NULL, starts_on TEXT NOT NULL, ends_on TEXT NOT NULL,
  UNIQUE (search, starts_on, ends_on),
  CHECK (starts_on IS date(starts_on) AND ends_on IS date(ends_on))
) STRICT`,
    `ALTER TABLE homes ADD COLUMN bills_covered TEXT`,
    `ALTER TABLE homes ADD COLUMN bills_covered_by TEXT CHECK (bills_covered_by IN ('rent', 'maintenance'))`,
    `CREATE INDEX home_source_searches_listing ON home_source_searches (domain, listing_id, search)`,
    `CREATE VIEW encaja_homes_v1 AS
WITH contact_links (pattern) AS (
  VALUES ('*@*'), ('*%40*'),
    ('*[?&]phone*=*'), ('*[?&]tel*=*'), ('*[?&]cel*=*'), ('*[?&]whatsapp*=*'),
    ('*[/.]wa.me[/?#:]*'), ('*[/.]wa.link[/?#:]*'), ('*[/.]whatsapp.com[/?#:]*'),
    ('*[/.]t.me[/?#:]*'), ('*[/.]goo.gl[/?#:]*')
), links AS (
  SELECT s.home_id, s.url,
    ROW_NUMBER() OVER (PARTITION BY s.home_id ORDER BY s.first_seen_at, s.domain) AS position,
    EXISTS (
      SELECT 1 FROM home_source_searches f JOIN search_permissions p USING (search)
      WHERE f.domain = s.domain AND f.listing_id = s.listing_id
        AND date('now') BETWEEN p.starts_on AND p.ends_on
    ) AS permitted
  FROM home_sources s WHERE s.active = 1
), facts AS (
  SELECT h.home_id AS code,
    CASE WHEN length(l.url) <= 2048
      AND NOT EXISTS (SELECT 1 FROM contact_links WHERE lower(l.url) || '/' GLOB pattern) THEN l.url END AS url,
    CASE WHEN round(h.price_amount, 2) > 0 THEN round(h.price_amount, 2) END AS rent_amount,
    CASE WHEN round(h.price_amount, 2) > 0 THEN h.price_currency END AS rent_currency,
    h.maintenance_included,
    CASE WHEN round(h.maintenance_amount, 2) > 0 THEN round(h.maintenance_amount, 2) END AS maintenance_amount,
    CASE WHEN round(h.maintenance_amount, 2) > 0 THEN h.maintenance_currency END AS maintenance_currency,
    h.bills_included, h.bills_covered, h.bills_covered_by,
    CASE WHEN round(h.area_m2, 2) > 0 THEN round(h.area_m2, 2) END AS area_m2,
    h.bedrooms,
    CASE WHEN length(h.district) <= 60 AND h.district NOT GLOB '*[0-9@]*'
      AND instr(h.district, char(65533)) = 0 THEN h.district END AS district,
    h.balcony, h.parking, h.pets_allowed, h.furnished, h.last_seen_at
  FROM homes h JOIN links l ON l.home_id = h.home_id AND l.position = 1
  WHERE h.active = 1 AND h.rental_unit = 'whole_home' AND h.operation = 'rent'
    AND h.last_seen_at >= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-7 days')
    AND NOT EXISTS (SELECT 1 FROM links n WHERE n.home_id = h.home_id AND NOT n.permitted)
)
SELECT code, url, rent_amount, rent_currency, maintenance_included, maintenance_amount, maintenance_currency,
  bills_included, bills_covered, bills_covered_by, area_m2, bedrooms, district, balcony, parking, pets_allowed, furnished, last_seen_at
FROM facts
WHERE coalesce(rent_amount, nullif(maintenance_included, 0), maintenance_amount, area_m2, bedrooms,
  district, balcony, parking, pets_allowed, furnished) IS NOT NULL`,
  ],
};
