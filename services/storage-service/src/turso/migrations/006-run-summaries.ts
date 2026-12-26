import type { Migration } from '.';

export const runSummaries: Migration = {
  version: 6,
  name: '006-run-summaries',
  statements: [
    `CREATE TABLE run_summaries (
  site TEXT NOT NULL, started_at TEXT NOT NULL,
  pages_expected INTEGER NOT NULL CHECK (pages_expected >= 0),
  pages_read INTEGER NOT NULL CHECK (pages_read >= 0),
  pages_failed INTEGER NOT NULL CHECK (pages_failed >= 0),
  pages_missing INTEGER NOT NULL CHECK (pages_missing >= 0),
  listings_saved INTEGER NOT NULL CHECK (listings_saved >= 0),
  new_homes INTEGER NOT NULL CHECK (new_homes >= 0),
  flags TEXT, alert_sent_at TEXT,
  UNIQUE (site, started_at)
) STRICT`,
    'CREATE INDEX collections_started_at ON collections (started_at, search)',
  ],
};
