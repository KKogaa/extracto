import type { Migration } from '.';

export const encajaSales: Migration = {
  version: 12,
  name: '012-encaja-sales',
  statements: [
    'ALTER TABLE homes ADD COLUMN built_area_m2 REAL CHECK (built_area_m2 > 0)',
    'ALTER TABLE homes ADD COLUMN age_years INTEGER CHECK (age_years >= 0)',
    "ALTER TABLE homes ADD COLUMN sale_condition TEXT CHECK (sale_condition IN ('new', 'resale'))",
    `CREATE VIEW encaja_sales_v1 AS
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
    CASE WHEN length(h.district) <= 60 AND h.district NOT GLOB '*[0-9@]*'
      AND instr(h.district, char(65533)) = 0 THEN h.district END AS district,
    h.balcony, h.parking, h.pets_allowed, h.furnished, h.last_seen_at,
    CASE WHEN replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(h.address, ' ', ''), '.', ''), '-', ''), '(', ''), ')', ''), '/', ''), '_', ''), '*', ''), '+', ''), '|', ''), '·', ''), '•', ''), char(8209), ''), char(8211), ''), char(8212), ''), char(8722), '')
      NOT GLOB '*[0-9][0-9][0-9][0-9][0-9][0-9]*' THEN h.address END AS address
  FROM homes h JOIN links l ON l.home_id = h.home_id AND l.position = 1
  WHERE h.active = 1 AND h.rental_unit = 'whole_home' AND h.operation = 'sale'
    AND h.property_type IN ('apartment', 'house')
    AND h.last_seen_at >= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-10 days')
    AND NOT EXISTS (SELECT 1 FROM links n WHERE n.home_id = h.home_id AND NOT n.permitted)
)
SELECT code, url, property_type, sale_price_amount, sale_price_currency,
  maintenance_included, maintenance_amount, maintenance_currency,
  area_m2, built_area_m2, age_years, sale_condition, bedrooms, district,
  balcony, parking, pets_allowed, furnished, last_seen_at, address
FROM facts
WHERE coalesce(sale_price_amount, nullif(maintenance_included, 0), maintenance_amount,
  area_m2, built_area_m2, age_years, sale_condition, bedrooms,
  district, balcony, parking, pets_allowed, furnished) IS NOT NULL`,
    'DROP VIEW encaja_home_photos_v1',
    `CREATE VIEW encaja_home_photos_v1 AS
      WITH shown AS (
        SELECT p.domain, p.listing_id, p.position, p.url
        FROM listing_photos p
        WHERE NOT EXISTS (
          SELECT 1 FROM photo_takedowns t
          WHERE t.domain = p.domain AND t.listing_id = p.listing_id AND t.photo_key IN ('', p.photo_key)
        )
      ),
      choices AS (
        SELECT s.home_id, s.domain, s.listing_id,
          ROW_NUMBER() OVER (
            PARTITION BY s.home_id ORDER BY COUNT(*) DESC, s.first_seen_at, s.domain, s.listing_id
          ) AS choice
        FROM home_sources s JOIN shown USING (domain, listing_id)
        WHERE s.active = 1
          AND EXISTS (
            SELECT 1 FROM home_source_searches f JOIN photo_permissions p USING (search)
            WHERE f.domain = s.domain AND f.listing_id = s.listing_id
              AND date('now') BETWEEN p.starts_on AND p.ends_on
          )
          AND (
            EXISTS (
              SELECT 1 FROM photo_takedowns t WHERE t.domain = s.domain AND t.listing_id = s.listing_id
            )
            OR NOT EXISTS (
              SELECT 1 FROM home_sources o JOIN photo_takedowns t USING (domain, listing_id)
              WHERE o.home_id = s.home_id
            )
          )
        GROUP BY s.home_id, s.domain, s.listing_id
      )
      SELECT
        h.code,
        ROW_NUMBER() OVER (PARTITION BY h.code ORDER BY p.position) AS position,
        p.url,
        p.domain AS source
      FROM (
        SELECT code FROM encaja_homes_v1
        UNION ALL SELECT code FROM encaja_rooms_v1
        UNION ALL SELECT code FROM encaja_sales_v1
      ) h
        JOIN choices c ON c.home_id = h.code AND c.choice = 1
        JOIN shown p ON p.domain = c.domain AND p.listing_id = c.listing_id`,
  ],
};
