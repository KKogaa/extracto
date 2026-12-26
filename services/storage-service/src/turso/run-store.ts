import type { Client, Row } from '@libsql/client';
import type { RunAlert, RunFlag, RunSummary } from '../services/run-verdict';

export interface DistrictRun {
  search: string;
  startedAt: string;
  open: boolean;
  reason: string | null;
  /** Null for a district judged before page counts were kept. */
  pages: { expected: number; failed: number; missing: number } | null;
}

export interface HomeCounts {
  listingsSaved: number;
  newHomes: number;
}

export class TursoRunStore {
  constructor(private readonly client: Client) {}

  // An open district has no counts yet: its recorded pages are counted, and the next one is missing.
  async districtsStartedSince(since: string): Promise<DistrictRun[]> {
    const { rows } = await this.client.execute({
      sql: `SELECT collections.search, collections.started_at, state, reason,
          pages_expected, pages_failed, pages_missing,
          COUNT(collection_pages.page) AS recorded, COUNT(collection_pages.problem) AS problems
        FROM collections LEFT JOIN collection_pages
          ON collection_pages.search = collections.search AND collection_pages.started_at = collections.started_at
        WHERE collections.started_at >= ?
        GROUP BY collections.search, collections.started_at`,
      args: [since],
    });
    return rows.map(readDistrict);
  }

  async summarizedSince(since: string): Promise<{ site: string; startedAt: string }[]> {
    const { rows } = await this.client.execute({
      sql: 'SELECT site, started_at FROM run_summaries WHERE started_at >= ?',
      args: [since],
    });
    return rows.map((row) => ({ site: String(row.site), startedAt: String(row.started_at) }));
  }

  // A home is new to a run of a site when the site's own link is as old as the home.
  async countHomes(site: string, from: string, to: string): Promise<HomeCounts> {
    const { rows } = await this.client.execute({
      sql: `SELECT
          (SELECT COUNT(*) FROM home_sources
            WHERE domain = :site AND last_seen_at >= :from AND last_seen_at < :to) AS listings_saved,
          (SELECT COUNT(*) FROM homes
            WHERE first_seen_at >= :from AND first_seen_at < :to AND EXISTS (
              SELECT 1 FROM home_sources WHERE home_sources.home_id = homes.home_id
                AND domain = :site AND home_sources.first_seen_at = homes.first_seen_at)) AS new_homes`,
      args: { site, from, to },
    });
    return { listingsSaved: Number(rows[0].listings_saved), newHomes: Number(rows[0].new_homes) };
  }

  async newHomesBefore(site: string, startedAt: string): Promise<number[]> {
    const { rows } = await this.client.execute({
      sql: 'SELECT new_homes FROM run_summaries WHERE site = ? AND started_at < ?',
      args: [site, startedAt],
    });
    return rows.map((row) => Number(row.new_homes));
  }

  async save({ site, startedAt, pages, listingsSaved, newHomes }: RunSummary, flags: RunFlag[]): Promise<void> {
    await this.client.execute({
      sql: `INSERT INTO run_summaries (site, started_at, pages_expected, pages_read, pages_failed, pages_missing,
          listings_saved, new_homes, flags)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
      args: [
        site,
        startedAt,
        pages.expected,
        pages.read,
        pages.failed,
        pages.missing,
        listingsSaved,
        newHomes,
        flags.length > 0 ? JSON.stringify(flags) : null,
      ],
    });
  }

  async unsentAlerts(): Promise<RunAlert[]> {
    const { rows } = await this.client.execute(
      'SELECT * FROM run_summaries WHERE flags IS NOT NULL AND alert_sent_at IS NULL ORDER BY started_at, site',
    );
    return rows.map(readAlert);
  }

  async markSent({ site, startedAt }: RunSummary, sentAt: Date): Promise<void> {
    await this.client.execute({
      sql: 'UPDATE run_summaries SET alert_sent_at = ? WHERE site = ? AND started_at = ?',
      args: [sentAt.toISOString(), site, startedAt],
    });
  }
}

function readDistrict(row: Row): DistrictRun {
  const open = row.state === 'open';
  const unfinished = { expected: Number(row.recorded) + 1, failed: Number(row.problems), missing: 1 };
  const judged =
    row.pages_expected === null
      ? null
      : { expected: Number(row.pages_expected), failed: Number(row.pages_failed), missing: Number(row.pages_missing) };
  return {
    search: String(row.search),
    startedAt: String(row.started_at),
    open,
    reason: row.reason === null ? null : String(row.reason),
    pages: open ? unfinished : judged,
  };
}

function readAlert(row: Row): RunAlert {
  return {
    site: String(row.site),
    startedAt: String(row.started_at),
    pages: {
      expected: Number(row.pages_expected),
      read: Number(row.pages_read),
      failed: Number(row.pages_failed),
      missing: Number(row.pages_missing),
    },
    listingsSaved: Number(row.listings_saved),
    newHomes: Number(row.new_homes),
    flags: JSON.parse(String(row.flags)),
  };
}
