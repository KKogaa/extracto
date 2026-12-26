import type { Migration } from '.';

export const encajaRooms: Migration = {
  version: 9,
  name: '009-encaja-rooms',
  statements: [
    'DROP VIEW encaja_home_photos_v1',
    `CREATE VIEW encaja_rooms_v1 AS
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
    h.rental_unit,
    CASE WHEN round(h.price_amount, 2) > 0 THEN round(h.price_amount, 2) END AS rent_amount,
    CASE WHEN round(h.price_amount, 2) > 0 THEN h.price_currency END AS rent_currency,
    h.maintenance_included,
    CASE WHEN round(h.maintenance_amount, 2) > 0 THEN round(h.maintenance_amount, 2) END AS maintenance_amount,
    CASE WHEN round(h.maintenance_amount, 2) > 0 THEN h.maintenance_currency END AS maintenance_currency,
    h.bills_included, h.bills_covered, h.bills_covered_by,
    CASE WHEN round(h.area_m2, 2) > 0 THEN round(h.area_m2, 2) END AS area_m2,
    CASE WHEN length(h.district) <= 60 AND h.district NOT GLOB '*[0-9@]*'
      AND instr(h.district, char(65533)) = 0 THEN h.district END AS district,
    h.balcony, h.parking, h.pets_allowed, h.furnished,
    h.bathroom_type, h.max_occupants, h.current_housemates, h.minimum_stay_months,
    CASE WHEN lower(h.tenant_preference) IN (
      'mujeres', 'solo mujeres', 'hombres', 'solo hombres',
      'estudiantes', 'solo estudiantes', 'indistinto'
    ) THEN lower(h.tenant_preference) END AS tenant_preference,
    h.last_seen_at,
    CASE WHEN replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(replace(h.address, ' ', ''), '.', ''), '-', ''), '(', ''), ')', ''), '/', ''), '_', ''), '*', ''), '+', ''), '|', ''), '·', ''), '•', ''), char(8209), ''), char(8211), ''), char(8212), ''), char(8722), '')
      NOT GLOB '*[0-9][0-9][0-9][0-9][0-9][0-9]*' THEN h.address END AS address
  FROM homes h JOIN links l ON l.home_id = h.home_id AND l.position = 1
  WHERE h.active = 1 AND h.operation = 'rent'
    AND (h.rental_unit IN ('private_room', 'shared_room') OR (h.rental_unit = 'unknown' AND h.roommate_option = 1))
    AND h.last_seen_at >= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-7 days')
    AND NOT EXISTS (SELECT 1 FROM links n WHERE n.home_id = h.home_id AND NOT n.permitted)
)
SELECT code, url, rental_unit, rent_amount, rent_currency, maintenance_included, maintenance_amount, maintenance_currency,
  bills_included, bills_covered, bills_covered_by, area_m2, district, balcony, parking, pets_allowed, furnished,
  bathroom_type, max_occupants, current_housemates, minimum_stay_months, tenant_preference, last_seen_at, address
FROM facts
WHERE coalesce(rent_amount, nullif(maintenance_included, 0), maintenance_amount, area_m2,
  district, balcony, parking, pets_allowed, furnished) IS NOT NULL`,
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
      FROM (SELECT code FROM encaja_homes_v1 UNION ALL SELECT code FROM encaja_rooms_v1) h
        JOIN choices c ON c.home_id = h.code AND c.choice = 1
        JOIN shown p ON p.domain = c.domain AND p.listing_id = c.listing_id`,
  ],
};
