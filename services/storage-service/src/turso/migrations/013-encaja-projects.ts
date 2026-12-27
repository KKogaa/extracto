import type { Migration } from '.';

export const encajaProjects: Migration = {
  version: 13,
  name: '013-encaja-projects',
  statements: [
    `CREATE TABLE projects (
  domain TEXT NOT NULL, project_id TEXT NOT NULL, url TEXT NOT NULL,
  price_from_amount REAL CHECK (price_from_amount > 0),
  price_from_currency TEXT CHECK (price_from_currency IN ('PEN', 'USD')),
  area_min_m2 REAL CHECK (area_min_m2 > 0), area_max_m2 REAL CHECK (area_max_m2 > 0),
  bedrooms_min INTEGER CHECK (bedrooms_min >= 0), bedrooms_max INTEGER CHECK (bedrooms_max >= 0),
  district TEXT, stage TEXT CHECK (stage IN ('planning', 'construction', 'ready')),
  first_seen_at TEXT NOT NULL, last_seen_at TEXT NOT NULL,
  UNIQUE (domain, project_id),
  CHECK (area_min_m2 <= area_max_m2), CHECK (bedrooms_min <= bedrooms_max)
) STRICT`,
    `CREATE TABLE project_searches (
  domain TEXT NOT NULL, project_id TEXT NOT NULL, search TEXT NOT NULL,
  UNIQUE (domain, project_id, search),
  FOREIGN KEY (domain, project_id) REFERENCES projects (domain, project_id)
) STRICT`,
    `CREATE VIEW encaja_projects_v1 AS
WITH contact_links (pattern) AS (
  VALUES ('*@*'), ('*%40*'),
    ('*[?&]phone*=*'), ('*[?&]tel*=*'), ('*[?&]cel*=*'), ('*[?&]whatsapp*=*'),
    ('*[/.]wa.me[/?#:]*'), ('*[/.]wa.link[/?#:]*'), ('*[/.]whatsapp.com[/?#:]*'),
    ('*[/.]t.me[/?#:]*'), ('*[/.]goo.gl[/?#:]*')
), facts AS (
  SELECT p.domain || ':' || p.project_id AS code,
    CASE WHEN length(p.url) <= 2048
      AND NOT EXISTS (SELECT 1 FROM contact_links WHERE lower(p.url) || '/' GLOB pattern) THEN p.url END AS url,
    CASE WHEN round(p.price_from_amount, 2) > 0 THEN round(p.price_from_amount, 2) END AS price_from_amount,
    CASE WHEN round(p.price_from_amount, 2) > 0 THEN p.price_from_currency END AS price_from_currency,
    CASE WHEN round(p.area_min_m2, 2) > 0 THEN round(p.area_min_m2, 2) END AS area_min_m2,
    CASE WHEN round(p.area_max_m2, 2) > 0 THEN round(p.area_max_m2, 2) END AS area_max_m2,
    p.bedrooms_min, p.bedrooms_max,
    CASE WHEN length(p.district) <= 60 AND p.district NOT GLOB '*[0-9@]*'
      AND instr(p.district, char(65533)) = 0 THEN p.district END AS district,
    p.stage, p.last_seen_at
  FROM projects p
  WHERE p.last_seen_at >= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-15 days')
    AND EXISTS (
      SELECT 1 FROM project_searches f JOIN search_permissions s USING (search)
      WHERE f.domain = p.domain AND f.project_id = p.project_id
        AND date('now') BETWEEN s.starts_on AND s.ends_on
    )
)
SELECT code, url, price_from_amount, price_from_currency, area_min_m2, area_max_m2,
  bedrooms_min, bedrooms_max, district, stage, last_seen_at
FROM facts
WHERE coalesce(price_from_amount, area_min_m2, area_max_m2, bedrooms_min, bedrooms_max,
  district, stage) IS NOT NULL`,
  ],
};
