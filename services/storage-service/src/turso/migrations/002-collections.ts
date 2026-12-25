import type { Migration } from '.';

export const collections: Migration = {
  version: 2,
  name: '002-collections',
  statements: [
    `CREATE TABLE collections (
  search TEXT NOT NULL, started_at TEXT NOT NULL, pages INTEGER NOT NULL CHECK (pages > 0),
  state TEXT NOT NULL CHECK (state IN ('open', 'complete', 'incomplete')), reason TEXT,
  UNIQUE (search, started_at),
  CHECK ((state = 'incomplete') = (reason IS NOT NULL))
) STRICT`,
    `CREATE TABLE collection_pages (
  search TEXT NOT NULL, started_at TEXT NOT NULL, page INTEGER NOT NULL, problem TEXT,
  listings TEXT NOT NULL, has_next_page INTEGER NOT NULL CHECK (has_next_page IN (0, 1)),
  UNIQUE (search, started_at, page),
  FOREIGN KEY (search, started_at) REFERENCES collections (search, started_at)
) STRICT`,
    `CREATE TABLE home_source_searches (
  domain TEXT NOT NULL, listing_id TEXT NOT NULL, search TEXT NOT NULL,
  UNIQUE (search, domain, listing_id),
  FOREIGN KEY (domain, listing_id) REFERENCES home_sources (domain, listing_id)
) STRICT`,
  ],
};
