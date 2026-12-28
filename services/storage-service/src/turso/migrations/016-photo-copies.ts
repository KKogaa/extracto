import type { Migration } from '.';

export const photoCopies: Migration = {
  version: 16,
  name: '016-photo-copies',
  statements: [
    'ALTER TABLE listing_photos ADD COLUMN added_at TEXT',
    `CREATE TABLE photo_copy_permissions (
  search TEXT NOT NULL,
  starts_on TEXT NOT NULL,
  ends_on TEXT NOT NULL,
  UNIQUE (search, starts_on, ends_on),
  CHECK (starts_on IS date(starts_on) AND ends_on IS date(ends_on))
) STRICT`,
    `CREATE TABLE photo_copies (
  copy_id TEXT PRIMARY KEY,
  domain TEXT NOT NULL,
  photo_key TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('uploading', 'copied', 'deleting')),
  bytes INTEGER NOT NULL DEFAULT 0,
  changed_at TEXT NOT NULL
) STRICT`,
    "CREATE UNIQUE INDEX photo_copies_shown ON photo_copies (domain, photo_key) WHERE state = 'copied'",
    `CREATE TABLE photo_copy_failures (
  domain TEXT NOT NULL,
  photo_key TEXT NOT NULL,
  tries INTEGER NOT NULL,
  reason TEXT NOT NULL,
  next_try_at TEXT NOT NULL,
  PRIMARY KEY (domain, photo_key)
) STRICT`,
    `CREATE TABLE photo_copy_sites (
  domain TEXT PRIMARY KEY,
  day TEXT NOT NULL,
  downloads INTEGER NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('running', 'waiting', 'stopped')),
  retry_at TEXT,
  batch_done_at TEXT,
  batch_result TEXT CHECK (batch_result IN ('passed', 'failed'))
) STRICT`,
    'DROP VIEW encaja_home_photos_v1',
    `CREATE VIEW encaja_home_photos_v1 AS
SELECT
  h.home_id AS code,
  ROW_NUMBER() OVER (PARTITION BY h.home_id ORDER BY p.position) AS position,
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
FROM homes h
  JOIN home_sources c ON c.rowid = (
    SELECT s.rowid FROM home_sources s
    WHERE s.home_id = h.home_id AND +s.active = 1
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
          SELECT 1 FROM home_sources o JOIN photo_takedowns t USING (domain, listing_id)
          WHERE o.home_id = s.home_id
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
WHERE h.active = 1
  AND (
    (
      h.operation = 'rent'
      AND (h.rental_unit <> 'unknown' OR h.roommate_option = 1)
      AND h.last_seen_at >= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-7 days')
    )
    OR (
      h.operation = 'sale' AND h.rental_unit = 'whole_home' AND h.property_type IN ('apartment', 'house')
      AND h.last_seen_at >= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-10 days')
    )
  )
  AND (
    round(h.price_amount, 2) > 0
    OR h.maintenance_included <> 0
    OR round(h.maintenance_amount, 2) > 0
    OR round(h.area_m2, 2) > 0
    OR coalesce(h.balcony, h.parking, h.pets_allowed, h.furnished) IS NOT NULL
    OR (length(h.district) <= 60 AND h.district NOT GLOB '*[0-9@]*' AND instr(h.district, char(65533)) = 0)
    OR (h.rental_unit = 'whole_home' AND h.bedrooms IS NOT NULL)
    OR (
      h.operation = 'sale'
      AND (round(h.built_area_m2, 2) > 0 OR coalesce(h.age_years, h.sale_condition) IS NOT NULL)
    )
  )
  AND NOT EXISTS (
    SELECT 1 FROM home_sources l
    WHERE l.home_id = h.home_id AND +l.active = 1
      AND NOT EXISTS (
        SELECT 1 FROM home_source_searches f JOIN search_permissions a USING (search)
        WHERE f.domain = l.domain AND f.listing_id = l.listing_id
          AND date('now') BETWEEN a.starts_on AND a.ends_on
      )
  )
  AND NOT EXISTS (
    SELECT 1 FROM photo_takedowns t
    WHERE t.domain = p.domain AND t.listing_id = p.listing_id AND t.photo_key IN ('', p.photo_key)
  )`,
  ],
};
