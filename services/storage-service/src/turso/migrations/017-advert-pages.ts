import type { Migration } from '.';

export const advertPages: Migration = {
  version: 17,
  name: '017-advert-pages',
  statements: [
    `CREATE TABLE advert_pages (
  domain TEXT NOT NULL,
  advert_id TEXT NOT NULL,
  card_hash TEXT NOT NULL,
  card_version INTEGER NOT NULL,
  due_at TEXT,
  requested_at TEXT,
  answered_at TEXT,
  read_at TEXT,
  tries INTEGER NOT NULL DEFAULT 0,
  problem TEXT CHECK (problem IN ('failed', 'gone', 'not_an_advert', 'no_photos', 'no_answer')),
  photos INTEGER,
  UNIQUE (domain, advert_id)
) STRICT`,
    'CREATE INDEX advert_pages_due ON advert_pages (domain, due_at)',
    `CREATE TABLE advert_sites (
  domain TEXT PRIMARY KEY,
  state TEXT NOT NULL CHECK (state IN ('proving', 'running', 'stopped')),
  reason TEXT,
  day TEXT NOT NULL,
  opened INTEGER NOT NULL,
  opened_in_batch INTEGER NOT NULL,
  last_requested_at TEXT,
  wait_until TEXT
) STRICT`,
    'ALTER TABLE listing_photos ADD COLUMN from_advert INTEGER NOT NULL DEFAULT 0 CHECK (from_advert IN (0, 1))',
  ],
};
