import type { Client, Row } from '@libsql/client';
import type { CopySnapshot, PhotoId, PhotoToCopy } from '../copies/plan-pass';

const PERMITTED_PHOTOS = `SELECT DISTINCT domain, listing_id, photo_key, listing_photos.url, position
  FROM home_source_searches
  JOIN home_sources USING (domain, listing_id)
  JOIN homes USING (home_id)
  JOIN listing_photos USING (domain, listing_id)
  WHERE search IN (SELECT value FROM json_each(?)) AND home_sources.active = 1 AND homes.active = 1`;

const IS_WANTED = `SELECT 1 FROM listing_photos p
  JOIN home_sources s USING (domain, listing_id)
  JOIN homes h USING (home_id)
  WHERE p.domain = :site AND p.listing_id = :listingId AND p.photo_key = :key AND s.active = 1 AND h.active = 1
    AND EXISTS (
      SELECT 1 FROM home_source_searches f JOIN json_each(:searches) allowed ON allowed.value = f.search
      WHERE f.domain = p.domain AND f.listing_id = p.listing_id
    )
    AND NOT EXISTS (
      SELECT 1 FROM photo_takedowns t
      WHERE t.domain = p.domain AND t.listing_id = p.listing_id AND t.photo_key IN (p.photo_key, '')
    )
    AND NOT EXISTS (
      SELECT 1 FROM photo_copies k WHERE k.domain = p.domain AND k.photo_key = p.photo_key AND k.state = 'copied'
    )`;

export class TursoCopyStore {
  constructor(private readonly client: Client) {}

  async permittedSearches(today: string): Promise<string[]> {
    const { rows } = await this.client.execute({
      sql: 'SELECT DISTINCT search FROM photo_copy_permissions WHERE ? BETWEEN starts_on AND ends_on',
      args: [today],
    });
    return rows.map(({ search }) => String(search));
  }

  async snapshot(searches: string[]): Promise<CopySnapshot> {
    const [photos, takedowns, copied, failures, paused, stored] = await this.client.batch(
      [
        { sql: PERMITTED_PHOTOS, args: [JSON.stringify(searches)] },
        'SELECT domain, listing_id, photo_key FROM photo_takedowns',
        "SELECT domain, photo_key FROM photo_copies WHERE state = 'copied'",
        'SELECT domain, photo_key, next_try_at FROM photo_copy_failures',
        "SELECT domain, retry_at FROM photo_copy_sites WHERE state = 'waiting'",
        'SELECT coalesce(sum(bytes), 0) AS bytes FROM photo_copies',
      ],
      'read',
    );
    return {
      photos: photos.rows.map((row) => ({ ...readListedPhoto(row), url: String(row.url), position: Number(row.position) })),
      takenDown: takedowns.rows.map(readListedPhoto),
      copied: copied.rows.map(readPhotoId),
      failures: failures.rows.map((row) => ({ ...readPhotoId(row), nextTryAt: String(row.next_try_at) })),
      pausedSites: paused.rows.map((row) => ({ site: String(row.domain), retryAt: String(row.retry_at) })),
      storedBytes: Number(stored.rows[0].bytes),
    };
  }

  async isStillWanted({ site, listingId, key }: PhotoToCopy, searches: string[]): Promise<boolean> {
    const { rows } = await this.client.execute({
      sql: IS_WANTED,
      args: { site, listingId, key, searches: JSON.stringify(searches) },
    });
    return rows.length > 0;
  }

  async startCopy(copyId: string, { site, key }: PhotoId, bytes: number, now: Date): Promise<void> {
    await this.client.execute({
      sql: `INSERT INTO photo_copies (copy_id, domain, photo_key, state, bytes, changed_at)
        VALUES (?, ?, ?, 'uploading', ?, ?)`,
      args: [copyId, site, key, bytes, now.toISOString()],
    });
  }

  async finishCopy(copyId: string, { site, key }: PhotoId, now: Date): Promise<void> {
    await this.client.batch(
      [
        {
          sql: "UPDATE photo_copies SET state = 'copied', changed_at = ? WHERE copy_id = ?",
          args: [now.toISOString(), copyId],
        },
        { sql: 'DELETE FROM photo_copy_failures WHERE domain = ? AND photo_key = ?', args: [site, key] },
      ],
      'write',
    );
  }

  async abandonUploads(startedBefore: Date, now: Date): Promise<void> {
    await this.client.execute({
      sql: "UPDATE photo_copies SET state = 'deleting', changed_at = ? WHERE state = 'uploading' AND changed_at < ?",
      args: [now.toISOString(), startedBefore.toISOString()],
    });
  }

  async saveFailure({ site, key }: PhotoId, reason: string, nextTryAt: Date): Promise<void> {
    await this.client.execute({
      sql: `INSERT INTO photo_copy_failures (domain, photo_key, tries, reason, next_try_at) VALUES (?, ?, 1, ?, ?)
        ON CONFLICT (domain, photo_key) DO UPDATE
        SET tries = tries + 1, reason = excluded.reason, next_try_at = excluded.next_try_at`,
      args: [site, key, reason, nextTryAt.toISOString()],
    });
  }

  async pauseSite(site: string, today: string, retryAt: Date): Promise<void> {
    await this.client.execute({
      sql: `INSERT INTO photo_copy_sites (domain, day, downloads, state, retry_at) VALUES (?, ?, 0, 'waiting', ?)
        ON CONFLICT (domain) DO UPDATE SET state = excluded.state, retry_at = excluded.retry_at`,
      args: [site, today, retryAt.toISOString()],
    });
  }
}

function readPhotoId(row: Row): PhotoId {
  return { site: String(row.domain), key: String(row.photo_key) };
}

function readListedPhoto(row: Row): PhotoId & { listingId: string } {
  return { ...readPhotoId(row), listingId: String(row.listing_id) };
}
