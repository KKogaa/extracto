import type { Client, InStatement, Row } from '@libsql/client';
import type { PictureLook } from '../copies/picture-hash';
import type { CopySite, CopySnapshot, PhotoFailure, PhotoId, PhotoToCopy, StoredCopy } from '../copies/plan-pass';

const PROJECT_PREFIX = 'project:';

const IS_ACTIVE_PROJECT = `r.last_seen_at >= strftime(
    '%Y-%m-%dT%H:%M:%fZ', (SELECT max(o.last_seen_at) FROM projects o WHERE o.domain = r.domain), '-15 days')`;

const WITH_SITES = `WITH sites (domain) AS MATERIALIZED (SELECT domain FROM photo_copies
  UNION SELECT hss.domain FROM photo_copy_permissions perm
    CROSS JOIN home_source_searches hss ON hss.search = perm.search
    WHERE :today BETWEEN perm.starts_on AND perm.ends_on
  UNION SELECT ps.domain FROM photo_copy_permissions perm
    CROSS JOIN project_searches ps ON ps.search = perm.search
    WHERE :today BETWEEN perm.starts_on AND perm.ends_on)`;

const ACTIVE_PHOTOS = `${WITH_SITES}
  SELECT p.domain, p.listing_id, h.code AS home_id, p.photo_key, p.url, p.position, p.added_at, h.last_seen_at
  FROM listing_photos p
  CROSS JOIN home_sources s ON s.domain = p.domain AND s.listing_id = p.listing_id
  CROSS JOIN homes h ON h.home_id = s.home_id
  WHERE p.domain IN sites AND s.active = 1 AND h.active = 1
  UNION ALL
  SELECT p.domain, '${PROJECT_PREFIX}' || p.project_id, r.domain || ':' || r.project_id, p.photo_key, p.url, p.position,
    p.added_at, r.last_seen_at
  FROM projects r
  CROSS JOIN project_photos p ON p.domain = r.domain AND p.project_id = r.project_id
  WHERE r.domain IN sites AND ${IS_ACTIVE_PROJECT}`;

const SEARCHES = `${WITH_SITES}
  SELECT domain, listing_id, search FROM home_source_searches WHERE domain IN sites
  UNION ALL SELECT domain, '${PROJECT_PREFIX}' || project_id, search FROM project_searches WHERE domain IN sites`;

const TAKEDOWNS = `${WITH_SITES}
  SELECT domain, listing_id, photo_key FROM photo_takedowns WHERE domain IN sites
  UNION ALL SELECT domain, '${PROJECT_PREFIX}' || project_id, photo_key FROM project_photo_takedowns
    WHERE domain IN sites`;

const IS_WANTED_OF_HOME = `SELECT 1 FROM listing_photos p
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

const IS_WANTED_OF_PROJECT = `SELECT 1 FROM project_photos p
  JOIN projects r USING (domain, project_id)
  WHERE p.domain = :site AND p.project_id = :listingId AND p.photo_key = :key AND ${IS_ACTIVE_PROJECT}
    AND EXISTS (
      SELECT 1 FROM project_searches f JOIN json_each(:searches) allowed ON allowed.value = f.search
      WHERE f.domain = p.domain AND f.project_id = p.project_id
    )
    AND NOT EXISTS (
      SELECT 1 FROM project_photo_takedowns t
      WHERE t.domain = p.domain AND t.project_id = p.project_id AND t.photo_key IN (p.photo_key, '')
    )
    AND NOT EXISTS (
      SELECT 1 FROM photo_copies k WHERE k.domain = p.domain AND k.photo_key = p.photo_key AND k.state = 'copied'
    )`;

const SAVE_LOOKS = `UPDATE photo_copies
  SET phash = look.value ->> 'phash', dhash = look.value ->> 'dhash', hash_state = look.value ->> 'state'
  FROM json_each(?) look WHERE photo_copies.copy_id = look.value ->> 'copyId'`;

export interface CopyLook {
  copyId: string;
  look: PictureLook;
}

export type StartSiteResult = 'already-running' | 'resumed' | 'batch-reset' | 'missing';

export class TursoCopyStore {
  constructor(private readonly client: Client) {}

  async snapshot(today: string): Promise<CopySnapshot> {
    const [photos, searches, takedowns, copies, failures, sites, stored] = await this.client.batch(
      [
        { sql: ACTIVE_PHOTOS, args: { today } },
        { sql: SEARCHES, args: { today } },
        { sql: TAKEDOWNS, args: { today } },
        "SELECT copy_id, domain, photo_key, state, bytes FROM photo_copies WHERE state IN ('copied', 'deleting')",
        'SELECT domain, photo_key, tries, reason, next_try_at FROM photo_copy_failures',
        'SELECT domain, day, downloads, state, retry_at, batch_done_at, batch_result FROM photo_copy_sites',
        'SELECT coalesce(sum(bytes), 0) AS bytes FROM photo_copies',
      ],
      'read',
    );
    return {
      photos: photos.rows.map(readPhotoToCopy),
      searches: searches.rows.map((row) => ({
        site: String(row.domain),
        listingId: String(row.listing_id),
        search: String(row.search),
      })),
      takenDown: takedowns.rows.map(readListedPhoto),
      copies: copies.rows.map(readStoredCopy),
      failures: failures.rows.map(readFailure),
      sites: sites.rows.map(readSite),
      storedBytes: Number(stored.rows[0].bytes),
    };
  }

  async isStillWanted({ site, listingId, key }: PhotoToCopy, searches: string[]): Promise<boolean> {
    const isProject = listingId.startsWith(PROJECT_PREFIX);
    const { rows } = await this.client.execute({
      sql: isProject ? IS_WANTED_OF_PROJECT : IS_WANTED_OF_HOME,
      args: {
        site,
        listingId: isProject ? listingId.slice(PROJECT_PREFIX.length) : listingId,
        key,
        searches: JSON.stringify(searches),
      },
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

  async finishCopy(copyId: string, { site, key }: PhotoId, look: PictureLook, now: Date): Promise<void> {
    await this.client.batch(
      [
        saveLooks([{ copyId, look }]),
        {
          sql: "UPDATE photo_copies SET state = 'copied', changed_at = ? WHERE copy_id = ?",
          args: [now.toISOString(), copyId],
        },
        { sql: 'DELETE FROM photo_copy_failures WHERE domain = ? AND photo_key = ?', args: [site, key] },
      ],
      'write',
    );
  }

  async copiesWithoutLook(most: number): Promise<string[]> {
    const { rows } = await this.client.execute({
      sql: "SELECT copy_id FROM photo_copies WHERE state = 'copied' AND hash_state IS NULL LIMIT ?",
      args: [most],
    });
    return rows.map(({ copy_id }) => String(copy_id));
  }

  async saveLooks(looks: CopyLook[]): Promise<void> {
    await this.client.execute(saveLooks(looks));
  }

  async abandonUploads(startedBefore: Date, now: Date): Promise<void> {
    await this.client.execute({
      sql: "UPDATE photo_copies SET state = 'deleting', changed_at = ? WHERE state = 'uploading' AND changed_at < ?",
      args: [now.toISOString(), startedBefore.toISOString()],
    });
  }

  async markDeleting(copyIds: string[], now: Date): Promise<void> {
    await this.client.execute({
      sql: `UPDATE photo_copies SET state = 'deleting', changed_at = ?
        WHERE state = 'copied' AND copy_id IN (SELECT value FROM json_each(?))`,
      args: [now.toISOString(), JSON.stringify(copyIds)],
    });
  }

  async forget(copyId: string): Promise<void> {
    await this.client.execute({
      sql: "DELETE FROM photo_copies WHERE copy_id = ? AND state = 'deleting'",
      args: [copyId],
    });
  }

  async copyIds(): Promise<string[]> {
    const { rows } = await this.client.execute('SELECT copy_id FROM photo_copies');
    return rows.map(({ copy_id }) => String(copy_id));
  }

  async saveFailure({ site, key }: PhotoId, reason: string, nextTryAt: Date): Promise<void> {
    await this.client.execute({
      sql: `INSERT INTO photo_copy_failures (domain, photo_key, tries, reason, next_try_at) VALUES (?, ?, 1, ?, ?)
        ON CONFLICT (domain, photo_key) DO UPDATE
        SET tries = tries + 1, reason = excluded.reason, next_try_at = excluded.next_try_at`,
      args: [site, key, reason, nextTryAt.toISOString()],
    });
  }

  async recordDownload(site: string, today: string): Promise<void> {
    await this.client.execute({
      sql: `INSERT INTO photo_copy_sites (domain, day, downloads, state) VALUES (?, ?, 1, 'running')
        ON CONFLICT (domain) DO UPDATE SET
          downloads = CASE WHEN day = excluded.day THEN downloads + 1 ELSE 1 END,
          day = excluded.day`,
      args: [site, today],
    });
  }

  async pauseSite(site: string, today: string, retryAt: Date): Promise<void> {
    await this.client.execute({
      sql: `INSERT INTO photo_copy_sites (domain, day, downloads, state, retry_at) VALUES (?, ?, 0, 'waiting', ?)
        ON CONFLICT (domain) DO UPDATE SET state = excluded.state, retry_at = excluded.retry_at`,
      args: [site, today, retryAt.toISOString()],
    });
  }

  async stopSite(site: string, today: string): Promise<void> {
    await this.client.execute({
      sql: `INSERT INTO photo_copy_sites (domain, day, downloads, state, retry_at) VALUES (?, ?, 0, 'stopped', NULL)
        ON CONFLICT (domain) DO UPDATE SET state = 'stopped', retry_at = NULL`,
      args: [site, today],
    });
  }

  async resumeSite(site: string): Promise<void> {
    await this.client.execute({
      sql: "UPDATE photo_copy_sites SET state = 'running', retry_at = NULL WHERE domain = ?",
      args: [site],
    });
  }

  async finishBatch(
    site: string,
    today: string,
    result: 'passed' | 'failed',
    now: Date,
    pauseUntil?: Date,
  ): Promise<void> {
    const state = pauseUntil ? 'waiting' : 'running';
    const retryAt = pauseUntil ? pauseUntil.toISOString() : null;
    await this.client.execute({
      sql: `INSERT INTO photo_copy_sites (domain, day, downloads, state, retry_at, batch_done_at, batch_result)
        VALUES (?, ?, 0, ?, ?, ?, ?)
        ON CONFLICT (domain) DO UPDATE SET
          state = CASE WHEN ? AND state <> 'stopped' THEN 'waiting' ELSE state END,
          retry_at = CASE WHEN ? AND state <> 'stopped' THEN excluded.retry_at ELSE retry_at END,
          batch_done_at = excluded.batch_done_at,
          batch_result = excluded.batch_result`,
      args: [site, today, state, retryAt, now.toISOString(), result, pauseUntil ? 1 : 0, pauseUntil ? 1 : 0],
    });
  }

  async forgetSite(site: string): Promise<void> {
    await this.client.execute({
      sql: 'DELETE FROM photo_copy_sites WHERE domain = ? AND NOT EXISTS (SELECT 1 FROM photo_copies WHERE domain = ?)',
      args: [site, site],
    });
  }

  async startSite(site: string, today: string): Promise<StartSiteResult> {
    const { rows } = await this.client.execute({
      sql: 'SELECT day, downloads, state, batch_result FROM photo_copy_sites WHERE domain = ?',
      args: [site],
    });
    if (rows.length === 0) return 'missing';
    const row = rows[0];
    if (row.batch_result === 'passed') {
      if (row.state === 'running') return 'already-running';
      await this.resumeSite(site);
      return 'resumed';
    }
    const keepToday = String(row.day) === today && Number(row.downloads) > 0;
    await this.client.execute(
      keepToday
        ? {
            sql: "UPDATE photo_copy_sites SET state = 'running', retry_at = NULL, batch_done_at = NULL, batch_result = NULL WHERE domain = ?",
            args: [site],
          }
        : { sql: 'DELETE FROM photo_copy_sites WHERE domain = ?', args: [site] },
    );
    return 'batch-reset';
  }
}

function saveLooks(looks: CopyLook[]): InStatement {
  const rows = looks.map(({ copyId, look }) =>
    typeof look === 'string' ? { copyId, state: look } : { copyId, state: 'made', ...look },
  );
  return { sql: SAVE_LOOKS, args: [JSON.stringify(rows)] };
}

function readPhotoId(row: Row): PhotoId {
  return { site: String(row.domain), key: String(row.photo_key) };
}

function readPhotoToCopy(row: Row): PhotoToCopy {
  return {
    ...readListedPhoto(row),
    homeId: String(row.home_id),
    url: String(row.url),
    position: Number(row.position),
    addedAt: row.added_at === null ? null : String(row.added_at),
    lastSeenAt: String(row.last_seen_at),
  };
}

function readStoredCopy(row: Row): StoredCopy {
  const state = row.state === 'deleting' ? 'deleting' : 'copied';
  return { ...readPhotoId(row), copyId: String(row.copy_id), state, bytes: Number(row.bytes) };
}

function readListedPhoto(row: Row): PhotoId & { listingId: string } {
  return { ...readPhotoId(row), listingId: String(row.listing_id) };
}

function readFailure(row: Row): PhotoFailure {
  return {
    ...readPhotoId(row),
    tries: Number(row.tries),
    reason: String(row.reason),
    nextTryAt: String(row.next_try_at),
  };
}

function readSite(row: Row): CopySite {
  const state = row.state === 'waiting' || row.state === 'stopped' ? row.state : 'running';
  const batchResult = row.batch_result === 'passed' || row.batch_result === 'failed' ? row.batch_result : null;
  return {
    site: String(row.domain),
    day: String(row.day),
    downloads: Number(row.downloads),
    state,
    retryAt: row.retry_at === null ? null : String(row.retry_at),
    batchDoneAt: row.batch_done_at === null ? null : String(row.batch_done_at),
    batchResult,
  };
}
