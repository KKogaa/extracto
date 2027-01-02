import type { Migration } from '.';
import { ALL_LINKS_PERMITTED, HAS_COMMON_FACT } from './015-fast-home-views';

const IS_SHOWN = `h.active = 1
  AND (
    (
      h.operation = 'rent'
      AND (h.rental_unit <> 'unknown' OR h.roommate_option = 1)
      AND h.last_seen_at >= ${since('-7 days')}
    )
    OR (
      h.operation = 'sale' AND h.rental_unit = 'whole_home' AND h.property_type IN ('apartment', 'house')
      AND h.last_seen_at >= ${since('-10 days')}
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
    WHERE ${isUsableCopy('p')}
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
    ORDER BY EXISTS (
      SELECT 1 FROM listing_photos n JOIN photo_copies k ON ${isUsableCopy('n')}
      WHERE n.domain = s.domain AND n.listing_id = s.listing_id AND ${isNotTakenDown('n')}
    ) DESC, (
      SELECT COUNT(*) FROM listing_photos n
      WHERE n.domain = s.domain AND n.listing_id = s.listing_id AND ${isNotTakenDown('n')}
    ) DESC, s.first_seen_at, s.domain, s.listing_id
    LIMIT 1
  )
  JOIN listing_photos p ON p.domain = c.domain AND p.listing_id = c.listing_id
WHERE ${isNotTakenDown('p')}`;

function since(ageWindow: string): string {
  return `strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '${ageWindow}')`;
}

function isUsableCopy(photo: string): string {
  return `k.domain = ${photo}.domain AND k.photo_key = ${photo}.photo_key AND k.state = 'copied'
      AND EXISTS (
        SELECT 1 FROM home_source_searches f JOIN photo_copy_permissions a USING (search)
        WHERE f.domain = ${photo}.domain AND f.listing_id = ${photo}.listing_id
          AND date('now') BETWEEN a.starts_on AND a.ends_on
      )`;
}

function isNotTakenDown(photo: string): string {
  return `NOT EXISTS (
    SELECT 1 FROM photo_takedowns t
    WHERE t.domain = ${photo}.domain AND t.listing_id = ${photo}.listing_id AND t.photo_key IN ('', ${photo}.photo_key)
  )`;
}

export const copiedHomePhotos: Migration = {
  version: 21,
  name: '021-copied-home-photos',
  statements: ['DROP VIEW encaja_home_photos_v1', HOME_PHOTOS],
};
