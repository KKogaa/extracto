import type { Client, InStatement, Row } from '@libsql/client';
import {
  countPages,
  endsRun,
  whyIncomplete,
  type PageCounts,
  type PageRecord,
} from '../services/collection-completeness';
import { hasConfirmedNextLinks } from '../services/next-page';
import type { PagePhotoCounts } from '../services/photo-counts';
import type { CollectionPage } from '../types';
import type { ListingKey } from '../types/real-estate.types';
import { refreshEncajaCacheBySelectStatements, wrapEncajaCacheWrite } from './encaja-cache';
import { LISTED_OFFERS, UNREAD_OFFERS } from './listed-offers';

const COLLECTIONS_BEFORE_DELISTING = 3;

const THIRD_LATEST_COMPLETE_START = `(SELECT started_at FROM collections WHERE search = :search AND state = 'complete'
  ORDER BY started_at DESC LIMIT 1 OFFSET ${COLLECTIONS_BEFORE_DELISTING - 1})`;

export interface PageReading extends Omit<PageRecord, 'page'> {
  unread: ListingKey[];
}

export interface RunDecisionInput {
  hasNextPages: boolean;
  isRefused: boolean;
}

type CollectionKey = Pick<CollectionPage, 'search' | 'startedAt'>;

interface OpenCollection {
  expectedPages: number;
  rows: PageRecord[];
}

export interface CollectionSettings {
  abandonedAfterMs: number;
  minFailedInARow: number;
  confirmedNextLinkHosts: readonly string[];
}

export class TursoCollectionStore {
  constructor(
    private readonly client: Client,
    private readonly settings: CollectionSettings,
  ) {}

  async recordPage(
    page: CollectionPage,
    reading: PageReading,
    observedAt: Date,
    run: RunDecisionInput,
  ): Promise<boolean> {
    await this.client.batch(pageWrites(page, reading, observedAt.toISOString()), 'write');

    const open = await this.readOpenCollection(page);
    if (!open || open.rows.length === 0) return false;
    if (run.hasNextPages && open.rows.some((row) => row.page > page.page)) return false;

    const shouldClose = run.hasNextPages
      ? endsRun(open.rows, run.isRefused, this.settings.minFailedInARow)
      : open.rows.length === open.expectedPages;
    if (!shouldClose) return run.hasNextPages;

    const reason = whyIncomplete(open.rows, hasConfirmedNextLinks(page.search, this.settings.confirmedNextLinkHosts));
    await this.close(page, reason, countPages(open.rows));
    return false;
  }

  async recordPhotoCounts({ search, startedAt, page }: CollectionPage, counts: PagePhotoCounts): Promise<void> {
    await this.client.execute({
      sql: `UPDATE collections SET photo_counts = json_set(COALESCE(photo_counts, '{}'), '$."' || ? || '"', json(?))
        WHERE search = ? AND started_at = ?`,
      args: [String(page), JSON.stringify(counts), search, startedAt],
    });
  }

  async closeUnaccepted(page: CollectionPage, reason: string): Promise<void> {
    const open = await this.readOpenCollection(page);
    if (!open) return;

    await this.close(page, reason, countPages(open.rows, 1));
  }

  async closeAbandoned(now: Date): Promise<number> {
    const cutoff = new Date(now.getTime() - this.settings.abandonedAfterMs).toISOString();
    const hours = Math.round(this.settings.abandonedAfterMs / (60 * 60 * 1000));
    const prefix = `the run did not finish within ${hours} hours; last page recorded: `;
    const [closed] = await this.client.batch(
      [
        {
          sql: `UPDATE collections
            SET state = 'incomplete',
                reason = ? || COALESCE(
                  (SELECT CAST(MAX(page) AS TEXT) FROM collection_pages
                    WHERE collection_pages.search = collections.search
                      AND collection_pages.started_at = collections.started_at),
                  'none'
                ),
                pages_expected = (SELECT COUNT(*) FROM collection_pages
                  WHERE collection_pages.search = collections.search
                    AND collection_pages.started_at = collections.started_at) + 1,
                pages_failed = (SELECT COUNT(*) FROM collection_pages
                  WHERE collection_pages.search = collections.search
                    AND collection_pages.started_at = collections.started_at
                    AND problem IS NOT NULL),
                pages_missing = 1
            WHERE state = 'open' AND started_at < ?`,
          args: [prefix, cutoff],
        },
        {
          sql: `DELETE FROM collection_pages
            WHERE (search, started_at) IN (SELECT search, started_at FROM collections WHERE state <> 'open')`,
          args: [],
        },
      ],
      'write',
    );
    return closed.rowsAffected;
  }

  private async readOpenCollection({ search, startedAt }: CollectionKey): Promise<OpenCollection | null> {
    const collection = await this.client.execute({
      sql: `SELECT pages FROM collections WHERE search = ? AND started_at = ? AND state = 'open'`,
      args: [search, startedAt],
    });
    if (collection.rows.length === 0) return null;

    const { rows } = await this.client.execute({
      sql: `SELECT page, problem, listings, has_next_page
        FROM collection_pages
        WHERE search = ? AND started_at = ?
        ORDER BY page`,
      args: [search, startedAt],
    });
    return { expectedPages: Number(collection.rows[0].pages), rows: rows.map(readPage) };
  }

  private async close(collection: CollectionKey, reason: string | null, counts: PageCounts): Promise<void> {
    const { search, startedAt } = collection;
    const label = `Collection of ${search} started at ${startedAt}`;

    if (reason !== null) {
      await this.client.batch([setState(collection, reason, counts), deletePages(collection)], 'write');
      console.log(`${label} is incomplete, nothing is marked inactive: ${reason}`);
      return;
    }

    const delistedAt = new Date().toISOString();
    const results = await this.client.batch(
      [
        setState(collection, null, counts),
        ...wrapEncajaCacheWrite(
          delist(search, delistedAt),
          refreshEncajaCacheBySelectStatements(DELISTED_HOME_IDS, { search, delistedAt }),
        ),
        deletePages(collection),
      ],
      'write',
    );
    console.log(`${label} is complete: ${results[2].rowsAffected} listings marked inactive`);
  }
}

const LISTED_HOME_IDS = `SELECT DISTINCT home_id FROM home_sources WHERE ${LISTED_OFFERS}`;
const DELISTED_HOME_IDS = `SELECT DISTINCT s.home_id
  FROM home_source_searches f JOIN home_sources s USING (domain, listing_id)
  WHERE f.search = :search AND s.delisted_at = :delistedAt`;

function pageWrites(
  { search, startedAt, page, pages }: CollectionPage,
  { problem, listings, unread, hasNextPage }: PageReading,
  observedAt: string,
): InStatement[] {
  const listed = JSON.stringify(listings);
  const linkWrites: InStatement[] = [];
  if (listings.length > 0) {
    linkWrites.push({
      sql: `INSERT INTO home_source_searches (domain, listing_id, search)
        SELECT domain, listing_id, ? FROM home_sources WHERE ${LISTED_OFFERS}
        ON CONFLICT DO NOTHING`,
      args: [search, listed],
    });
  }
  if (unread.length > 0) {
    linkWrites.push({
      sql: `UPDATE home_sources SET last_seen_at = ? WHERE last_seen_at < ? AND ${UNREAD_OFFERS}`,
      args: [observedAt, observedAt, JSON.stringify(unread), search],
    });
  }
  const cacheRefresh = listings.length > 0 ? refreshEncajaCacheBySelectStatements(LISTED_HOME_IDS, [listed]) : [];
  return [
    {
      sql: `INSERT INTO collections (search, started_at, pages, state) VALUES (?, ?, ?, 'open') ON CONFLICT DO NOTHING`,
      args: [search, startedAt, pages],
    },
    {
      sql: `INSERT INTO collection_pages (search, started_at, page, problem, listings, has_next_page)
        SELECT search, started_at, ?, ?, ?, ? FROM collections
          WHERE search = ? AND started_at = ? AND state = 'open'
        ON CONFLICT DO NOTHING`,
      args: [page, problem, listed, hasNextPage, search, startedAt],
    },
    ...(linkWrites.length > 0 ? wrapEncajaCacheWrite(linkWrites, cacheRefresh) : []),
  ];
}

function setState({ search, startedAt }: CollectionKey, reason: string | null, counts: PageCounts): InStatement {
  return {
    sql: `UPDATE collections
      SET state = ?, reason = ?, pages_expected = ?, pages_failed = ?, pages_missing = ?
      WHERE search = ? AND started_at = ? AND state = 'open'`,
    args: [
      reason === null ? 'complete' : 'incomplete',
      reason,
      counts.expected,
      counts.failed,
      counts.missing,
      search,
      startedAt,
    ],
  };
}

function delist(search: string, delistedAt: string): InStatement[] {
  return [
    {
      sql: `UPDATE home_sources SET active = 0, delisted_at = :delistedAt WHERE active = 1
        AND (domain, listing_id) IN (SELECT domain, listing_id FROM home_source_searches WHERE search = :search)
        AND last_seen_at < ${THIRD_LATEST_COMPLETE_START}
        AND (domain, listing_id) NOT IN (
          SELECT domain, listing_id FROM home_source_searches JOIN collections USING (search)
            WHERE search <> :search AND state <> 'complete' AND started_at >= ${THIRD_LATEST_COMPLETE_START})`,
      args: { delistedAt, search },
    },
    {
      sql: `UPDATE homes SET active = 0, delisted_at = ? WHERE active = 1
        AND home_id NOT IN (SELECT home_id FROM home_sources WHERE active = 1)`,
      args: [delistedAt],
    },
  ];
}

function deletePages({ search, startedAt }: CollectionKey): InStatement {
  return { sql: 'DELETE FROM collection_pages WHERE search = ? AND started_at <= ?', args: [search, startedAt] };
}

function readPage(row: Row): PageRecord {
  return {
    page: Number(row.page),
    problem: row.problem === null ? null : String(row.problem),
    listings: JSON.parse(String(row.listings)),
    hasNextPage: row.has_next_page === 1,
  };
}
