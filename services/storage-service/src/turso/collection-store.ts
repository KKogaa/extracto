import type { Client, InStatement, Row } from '@libsql/client';
import { whyIncomplete, type PageRecord } from '../services/collection-completeness';
import type { CollectionPage } from '../types';
import type { ListingKey } from '../types/real-estate.types';

const COLLECTIONS_BEFORE_DELISTING = 3;

const LISTED_KEYS = '(domain, listing_id) IN (SELECT value ->> 0, value ->> 1 FROM json_each(?))';

const THIRD_LATEST_COMPLETE_START = `(SELECT started_at FROM collections WHERE search = :search AND state = 'complete'
  ORDER BY started_at DESC LIMIT 1 OFFSET ${COLLECTIONS_BEFORE_DELISTING - 1})`;

export interface PageReading extends Omit<PageRecord, 'page'> {
  unread: ListingKey[];
}

type CollectionKey = Pick<CollectionPage, 'search' | 'startedAt'>;

export class TursoCollectionStore {
  constructor(private readonly client: Client) {}

  async recordPage(page: CollectionPage, reading: PageReading, observedAt: Date): Promise<void> {
    await this.client.batch(pageWrites(page, reading, observedAt.toISOString()), 'write');

    const pages = await this.readPagesToJudge(page);
    if (pages.length > 0) await this.close(page, whyIncomplete(pages));
  }

  private async readPagesToJudge({ search, startedAt }: CollectionKey): Promise<PageRecord[]> {
    const { rows } = await this.client.execute({
      sql: `SELECT page, problem, listings, has_next_page
        FROM collection_pages JOIN collections USING (search, started_at)
        WHERE search = ? AND started_at = ? AND state = 'open'
          AND pages = (SELECT COUNT(*) FROM collection_pages WHERE search = ? AND started_at = ?)
        ORDER BY page`,
      args: [search, startedAt, search, startedAt],
    });
    return rows.map(readPage);
  }

  private async close(collection: CollectionKey, reason: string | null): Promise<void> {
    const { search, startedAt } = collection;
    const label = `Collection of ${search} started at ${startedAt}`;

    if (reason !== null) {
      await this.client.batch([setState(collection, reason), deletePages(collection)], 'write');
      console.log(`${label} is incomplete, nothing is marked inactive: ${reason}`);
      return;
    }

    const [, links] = await this.client.batch(
      [setState(collection, null), ...delist(search, new Date().toISOString()), deletePages(collection)],
      'write',
    );
    console.log(`${label} is complete: ${links.rowsAffected} listings marked inactive`);
  }
}

function pageWrites(
  { search, startedAt, page, pages }: CollectionPage,
  { problem, listings, unread, hasNextPage }: PageReading,
  observedAt: string,
): InStatement[] {
  const listed = JSON.stringify(listings);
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
    {
      sql: `INSERT INTO home_source_searches (domain, listing_id, search)
        SELECT domain, listing_id, ? FROM home_sources WHERE ${LISTED_KEYS}
        ON CONFLICT DO NOTHING`,
      args: [search, listed],
    },
    {
      sql: `UPDATE home_sources SET last_seen_at = ? WHERE last_seen_at < ? AND ${LISTED_KEYS}`,
      args: [observedAt, observedAt, JSON.stringify(unread)],
    },
  ];
}

function setState({ search, startedAt }: CollectionKey, reason: string | null): InStatement {
  return {
    sql: `UPDATE collections SET state = ?, reason = ? WHERE search = ? AND started_at = ? AND state = 'open'`,
    args: [reason === null ? 'complete' : 'incomplete', reason, search, startedAt],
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
