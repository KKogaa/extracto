import { createHash } from 'node:crypto';
import type { Client, Row } from '@libsql/client';
import type { ListingPhotos } from '../types/listing-photos.types';
import type { RealEstateListing } from '../types/real-estate.types';

export type AdvertSiteState = 'proving' | 'running' | 'stopped';
export type AdvertProblem = 'failed' | 'gone' | 'not_an_advert' | 'no_photos' | 'no_answer';

export interface AdvertCardSnapshot {
  domain: string;
  advertId: string;
  cardHash: string;
  cardVersion: number;
}

export interface AdvertSite {
  domain: string;
  state: AdvertSiteState;
  reason: string | null;
  day: string;
  opened: number;
  openedInBatch: number;
  lastRequestedAt: string | null;
  waitUntil: string | null;
}

export interface DueAdvert {
  advertId: string;
  url: string;
}

export interface AdvertSiteStats {
  read: number;
  waiting: number;
  failed: number;
  photoCounts: number[];
}
export interface AdvertAnswer {
  answeredAt: string;
  readAt?: string | null;
  problem: AdvertProblem | null;
  photos: number | null;
  retryAt: string | null;
  maxTries: number;
}

const UPSERT_CARD = `INSERT INTO advert_pages (domain, advert_id, card_hash, card_version, due_at, tries)
VALUES (?, ?, ?, ?, ?, 0)
ON CONFLICT (domain, advert_id) DO UPDATE SET
  due_at = CASE
    WHEN advert_pages.card_version = excluded.card_version AND advert_pages.card_hash <> excluded.card_hash
    THEN excluded.due_at
    ELSE advert_pages.due_at
  END,
  tries = CASE
    WHEN advert_pages.card_version = excluded.card_version AND advert_pages.card_hash <> excluded.card_hash
    THEN 0
    ELSE advert_pages.tries
  END,
  problem = CASE
    WHEN advert_pages.card_version = excluded.card_version AND advert_pages.card_hash <> excluded.card_hash
    THEN NULL
    ELSE advert_pages.problem
  END,
  card_hash = excluded.card_hash,
  card_version = excluded.card_version
WHERE advert_pages.card_version <> excluded.card_version OR advert_pages.card_hash <> excluded.card_hash`;

export function cardHashesOf(
  listings: RealEstateListing[],
  photoLists: ListingPhotos[],
  cardVersion: number
): AdvertCardSnapshot[] {
  const photosByListing = new Map(
    photoLists.map(({ listing, photos }) => [JSON.stringify(listing), photos.map(({ key }) => key)])
  );
  const byAdvert = new Map<string, { domain: string; advertId: string; offers: unknown[][] }>();

  for (const listing of listings) {
    const advertKey = JSON.stringify([listing.domain, listing.listingId]);
    const photoKeys = photosByListing.get(JSON.stringify([listing.domain, listing.listingId, listing.operation])) ?? [];
    const offer = [
      listing.operation,
      listing.price?.amount ?? null,
      listing.price?.currency ?? null,
      listing.areaM2,
      listing.bedrooms,
      listing.bathrooms,
      listing.address,
      photoKeys,
    ];
    const current = byAdvert.get(advertKey) ?? { domain: listing.domain, advertId: listing.listingId, offers: [] };
    current.offers.push(offer);
    byAdvert.set(advertKey, current);
  }

  return [...byAdvert.values()].map(({ domain, advertId, offers }) => {
    offers.sort((a, b) => String(a[0]).localeCompare(String(b[0])));
    const cardHash = createHash('sha256').update(JSON.stringify(offers)).digest('hex');
    return { domain, advertId, cardHash, cardVersion };
  });
}

export class TursoAdvertPageStore {
  constructor(private readonly client: Client) {}

  async recordCards(cards: AdvertCardSnapshot[], now: Date): Promise<void> {
    if (cards.length === 0) return;
    const dueAt = now.toISOString();
    await this.client.batch(
      cards.map((card) => ({
        sql: UPSERT_CARD,
        args: [card.domain, card.advertId, card.cardHash, card.cardVersion, dueAt],
      })),
      'write'
    );
  }

  async site(domain: string): Promise<AdvertSite | null> {
    const { rows } = await this.client.execute({
      sql: 'SELECT * FROM advert_sites WHERE domain = ?',
      args: [domain],
    });
    return rows.length > 0 ? readSite(rows[0]) : null;
  }

  async ensureSite(domain: string, day: string): Promise<AdvertSite> {
    await this.client.execute({
      sql: `INSERT INTO advert_sites (domain, state, reason, day, opened, opened_in_batch)
        VALUES (?, 'proving', NULL, ?, 0, 0)
        ON CONFLICT (domain) DO NOTHING`,
      args: [domain, day],
    });
    return (await this.site(domain))!;
  }

  async setSiteState(domain: string, state: AdvertSiteState, reason: string | null, day: string): Promise<void> {
    await this.client.execute({
      sql: `INSERT INTO advert_sites (domain, state, reason, day, opened, opened_in_batch, wait_until)
        VALUES (?, ?, ?, ?, 0, 0, NULL)
        ON CONFLICT (domain) DO UPDATE SET
          state = excluded.state,
          reason = excluded.reason,
          wait_until = CASE WHEN excluded.state = 'running' THEN NULL ELSE advert_sites.wait_until END`,
      args: [domain, state, reason, day],
    });
  }

  async stopSite(domain: string, reason: string, day: string): Promise<void> {
    await this.setSiteState(domain, 'stopped', reason, day);
  }

  async hasUnanswered(domain: string): Promise<boolean> {
    const { rows } = await this.client.execute({
      sql: `SELECT 1 FROM advert_pages
        WHERE domain = ? AND requested_at IS NOT NULL AND (answered_at IS NULL OR answered_at < requested_at)
        LIMIT 1`,
      args: [domain],
    });
    return rows.length > 0;
  }

  async markUnanswered(
    domain: string,
    before: string,
    answeredAt: string,
    nextDayStart: string,
    retryAt: string,
    maxTries: number
  ): Promise<number> {
    const [, updated] = await this.client.batch(
      [
        {
          sql: `UPDATE advert_sites
            SET wait_until = ?
            WHERE domain = ?
              AND EXISTS (
                SELECT 1 FROM advert_pages
                WHERE domain = ?
                  AND requested_at IS NOT NULL
                  AND (answered_at IS NULL OR answered_at < requested_at)
                  AND requested_at <= ?
              )`,
          args: [nextDayStart, domain, domain, before],
        },
        {
          sql: `UPDATE advert_pages
            SET answered_at = ?,
                problem = 'no_answer',
                tries = tries + 1,
                due_at = CASE WHEN tries + 1 < ? THEN ? ELSE NULL END
            WHERE domain = ?
              AND requested_at IS NOT NULL
              AND (answered_at IS NULL OR answered_at < requested_at)
              AND requested_at <= ?`,
          args: [answeredAt, maxTries, retryAt, domain, before],
        },
      ],
      'write'
    );
    return updated.rowsAffected;
  }

  async nextDue(domain: string, nowIso: string): Promise<DueAdvert | null> {
    const { rows } = await this.client.execute({
      sql: `SELECT p.advert_id, (
          SELECT s.url FROM home_sources s
          WHERE s.domain = p.domain AND s.advert_id = p.advert_id AND s.active = 1
          ORDER BY s.last_seen_at DESC LIMIT 1
        ) AS url
        FROM advert_pages p
        WHERE p.domain = ?
          AND p.due_at IS NOT NULL AND p.due_at <= ?
          AND EXISTS (
            SELECT 1 FROM home_sources s
            WHERE s.domain = p.domain AND s.advert_id = p.advert_id AND s.active = 1
          )
        ORDER BY p.due_at, p.advert_id
        LIMIT 1`,
      args: [domain, nowIso],
    });
    if (rows.length === 0) return null;
    return { advertId: String(rows[0].advert_id), url: String(rows[0].url) };
  }

  async recordRequest(domain: string, advertId: string, requestedAt: string, day: string): Promise<void> {
    await this.client.batch(
      [
        {
          sql: `UPDATE advert_sites
            SET opened = CASE WHEN day = ? THEN opened + 1 ELSE 1 END,
                day = ?,
                opened_in_batch = opened_in_batch + 1,
                last_requested_at = ?,
                wait_until = NULL
            WHERE domain = ?`,
          args: [day, day, requestedAt, domain],
        },
        {
          sql: 'UPDATE advert_pages SET requested_at = ?, due_at = NULL WHERE domain = ? AND advert_id = ?',
          args: [requestedAt, domain, advertId],
        },
      ],
      'write'
    );
  }

  async recordAnswer(domain: string, advertId: string, answer: AdvertAnswer): Promise<void> {
    if (answer.problem === null) {
      await this.client.execute({
        sql: `UPDATE advert_pages
          SET answered_at = ?,
              read_at = ?,
              problem = NULL,
              photos = ?,
              tries = 0,
              due_at = NULL
          WHERE domain = ? AND advert_id = ?
            AND (read_at IS NULL OR read_at <= ?)`,
        args: [
          answer.answeredAt,
          answer.readAt ?? answer.answeredAt,
          answer.photos,
          domain,
          advertId,
          answer.readAt ?? answer.answeredAt,
        ],
      });
      return;
    }

    const canRetry = answer.problem !== 'gone' && answer.retryAt !== null;
    await this.client.execute({
      sql: `UPDATE advert_pages
        SET answered_at = ?,
            problem = ?,
            tries = tries + 1,
            due_at = CASE WHEN ? = 1 AND tries + 1 < ? THEN ? ELSE NULL END
        WHERE domain = ? AND advert_id = ?`,
      args: [answer.answeredAt, answer.problem, canRetry ? 1 : 0, answer.maxTries, answer.retryAt, domain, advertId],
    });
  }

  async purgeSite(domain: string): Promise<number> {
    const { rowsAffected } = await this.client.execute({
      sql: 'DELETE FROM advert_pages WHERE domain = ?',
      args: [domain],
    });
    return rowsAffected;
  }

  async stats(domain: string): Promise<AdvertSiteStats> {
    const [counts, photoRows] = await this.client.batch(
      [
        {
          sql: `SELECT
              SUM(CASE WHEN read_at IS NOT NULL THEN 1 ELSE 0 END) AS read_count,
              SUM(CASE WHEN due_at IS NOT NULL THEN 1 ELSE 0 END) AS waiting_count,
              SUM(CASE WHEN problem IS NOT NULL THEN 1 ELSE 0 END) AS failed_count
            FROM advert_pages
            WHERE domain = ?`,
          args: [domain],
        },
        {
          sql: 'SELECT photos FROM advert_pages WHERE domain = ? AND photos IS NOT NULL ORDER BY photos',
          args: [domain],
        },
      ],
      'read'
    );
    const row = counts.rows[0];
    return {
      read: Number(row?.read_count ?? 0),
      waiting: Number(row?.waiting_count ?? 0),
      failed: Number(row?.failed_count ?? 0),
      photoCounts: photoRows.rows.map((entry) => Number(entry.photos)),
    };
  }
}

function readSite(row: Row): AdvertSite {
  return {
    domain: String(row.domain),
    state: String(row.state) as AdvertSiteState,
    reason: row.reason === null ? null : String(row.reason),
    day: String(row.day),
    opened: Number(row.opened),
    openedInBatch: Number(row.opened_in_batch),
    lastRequestedAt: row.last_requested_at === null ? null : String(row.last_requested_at),
    waitUntil: row.wait_until === null ? null : String(row.wait_until),
  };
}
