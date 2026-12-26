import type { Migration } from '.';

export const homePhotos: Migration = {
  version: 8,
  name: '008-home-photos',
  statements: [
    `CREATE TABLE photo_permissions (
      search TEXT NOT NULL,
      starts_on TEXT NOT NULL,
      ends_on TEXT NOT NULL,
      UNIQUE (search, starts_on, ends_on),
      CHECK (starts_on IS date(starts_on) AND ends_on IS date(ends_on))
    ) STRICT`,
    `CREATE TABLE listing_photos (
      domain TEXT NOT NULL,
      listing_id TEXT NOT NULL,
      position INTEGER NOT NULL CHECK (position BETWEEN 1 AND 50),
      photo_key TEXT NOT NULL,
      url TEXT NOT NULL,
      UNIQUE (domain, listing_id, position),
      UNIQUE (domain, listing_id, photo_key),
      FOREIGN KEY (domain, listing_id) REFERENCES home_sources (domain, listing_id)
    ) STRICT`,
    `CREATE TABLE photo_takedowns (
      domain TEXT NOT NULL,
      listing_id TEXT NOT NULL,
      photo_key TEXT NOT NULL,
      taken_down_at TEXT NOT NULL,
      UNIQUE (domain, listing_id, photo_key),
      FOREIGN KEY (domain, listing_id) REFERENCES home_sources (domain, listing_id)
    ) STRICT`,
    'ALTER TABLE collections ADD COLUMN photo_counts TEXT CHECK (photo_counts IS NULL OR json_valid(photo_counts))',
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
      FROM encaja_homes_v1 h
        JOIN choices c ON c.home_id = h.code AND c.choice = 1
        JOIN shown p ON p.domain = c.domain AND p.listing_id = c.listing_id`,
  ],
};
