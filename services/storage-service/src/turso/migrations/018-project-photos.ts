import type { Migration } from '.';

export const projectPhotos: Migration = {
  version: 18,
  name: '018-project-photos',
  statements: [
    `CREATE TABLE project_photos (
  domain TEXT NOT NULL,
  project_id TEXT NOT NULL,
  position INTEGER NOT NULL CHECK (position BETWEEN 1 AND 50),
  photo_key TEXT NOT NULL,
  url TEXT NOT NULL,
  added_at TEXT NOT NULL,
  UNIQUE (domain, project_id, position),
  UNIQUE (domain, project_id, photo_key),
  FOREIGN KEY (domain, project_id) REFERENCES projects (domain, project_id)
) STRICT`,
    `CREATE TABLE project_photo_takedowns (
  domain TEXT NOT NULL,
  project_id TEXT NOT NULL,
  photo_key TEXT NOT NULL,
  taken_down_at TEXT NOT NULL,
  UNIQUE (domain, project_id, photo_key),
  FOREIGN KEY (domain, project_id) REFERENCES projects (domain, project_id)
) STRICT`,
    "CREATE INDEX projects_code ON projects (domain || ':' || project_id)",
    'CREATE INDEX projects_seen ON projects (domain, last_seen_at)',
    'CREATE INDEX project_searches_search ON project_searches (search, domain)',
    `CREATE VIEW encaja_project_photos_v1 AS
SELECT
  v.code,
  ROW_NUMBER() OVER (PARTITION BY v.code ORDER BY h.position) AS position,
  h.url,
  h.domain AS source,
  (
    SELECT k.copy_id FROM photo_copies k
    WHERE k.domain = h.domain AND k.photo_key = h.photo_key AND k.state = 'copied'
      AND EXISTS (
        SELECT 1 FROM project_searches f JOIN photo_copy_permissions a USING (search)
        WHERE f.domain = h.domain AND f.project_id = h.project_id
          AND date('now') BETWEEN a.starts_on AND a.ends_on
      )
  ) AS copy_id
FROM encaja_projects_v1 v
  CROSS JOIN projects p ON p.domain || ':' || p.project_id = v.code
  CROSS JOIN project_photos h ON h.domain = p.domain AND h.project_id = p.project_id
WHERE EXISTS (
    SELECT 1 FROM project_searches f JOIN photo_permissions a USING (search)
    WHERE f.domain = p.domain AND f.project_id = p.project_id
      AND date('now') BETWEEN a.starts_on AND a.ends_on
  )
  AND NOT EXISTS (
    SELECT 1 FROM project_photo_takedowns t
    WHERE t.domain = h.domain AND t.project_id = h.project_id AND t.photo_key IN ('', h.photo_key)
  )`,
  ],
};
