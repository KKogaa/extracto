import type { Client, InStatement, Row } from '@libsql/client';
import { hasPhotos } from '../services/photo-counts';
import type { ListingPhotos, Photo } from '../types/listing-photos.types';
import type { ListingKey } from '../types/real-estate.types';

export interface StoredPhoto {
  source: string;
  url: string;
}

export interface HomePhotos {
  stored: StoredPhoto[];
  shown: (StoredPhoto & { position: number })[];
}

const WHOLE_LISTING = '';

const LISTED_KEYS = '(domain, listing_id) IN (SELECT value ->> 0, value ->> 1 FROM json_each(?))';

const LINKS_OF_HOME = '(domain, listing_id) IN (SELECT domain, listing_id FROM home_sources WHERE home_id = :code)';

const KEY_OF_PHOTO = `SELECT photo_key FROM listing_photos WHERE url = :url AND ${LINKS_OF_HOME}`;

const TAKE_DOWN_PHOTO = `WITH
  taken AS (
    ${KEY_OF_PHOTO}
    UNION SELECT photo_key FROM photo_takedowns WHERE photo_key <> '${WHOLE_LISTING}' AND ${LINKS_OF_HOME}
  ),
  links AS (
    SELECT domain, listing_id FROM listing_photos WHERE photo_key IN (${KEY_OF_PHOTO}) AND ${LINKS_OF_HOME}
    UNION SELECT domain, listing_id FROM photo_takedowns WHERE ${LINKS_OF_HOME}
  )
  INSERT INTO photo_takedowns (domain, listing_id, photo_key, taken_down_at)
  SELECT domain, listing_id, photo_key, :takenDownAt FROM links CROSS JOIN taken WHERE true
  ON CONFLICT DO NOTHING`;

const DELETE_TAKEN_DOWN = `DELETE FROM listing_photos WHERE ${LINKS_OF_HOME}
  AND (domain, listing_id, photo_key) IN (SELECT domain, listing_id, photo_key FROM photo_takedowns)`;

const PHOTOS_WITHOUT_PERMISSION = `DELETE FROM listing_photos WHERE NOT EXISTS (
  SELECT 1 FROM home_source_searches f JOIN photo_permissions p USING (search)
  WHERE f.domain = listing_photos.domain AND f.listing_id = listing_photos.listing_id
    AND ? BETWEEN p.starts_on AND p.ends_on)`;

export class TursoPhotoStore {
  private lastWrite: Promise<unknown> = Promise.resolve();

  constructor(private readonly client: Client) {}

  save(photosOfPage: ListingPhotos[], observedAt: Date, isAllowed: () => boolean): Promise<boolean> {
    return this.inOrder(async () => {
      if (!isAllowed()) return false;
      if (photosOfPage.some(hasPhotos)) await this.write(photosOfPage, observedAt.toISOString());
      return true;
    });
  }

  purge(today: string): Promise<number> {
    return this.inOrder(async () => {
      const { rowsAffected } = await this.client.execute({ sql: PHOTOS_WITHOUT_PERMISSION, args: [today] });
      return rowsAffected;
    });
  }

  async photosOfHome(code: string): Promise<HomePhotos | null> {
    const [homes, stored, shown] = await this.client.batch(
      [
        { sql: 'SELECT 1 FROM homes WHERE home_id = ?', args: [code] },
        {
          sql: `SELECT domain AS source, url FROM listing_photos WHERE ${LINKS_OF_HOME}
            ORDER BY domain, listing_id, position`,
          args: { code },
        },
        { sql: 'SELECT position, source, url FROM encaja_home_photos_v1 WHERE code = ? ORDER BY position', args: [code] },
      ],
      'read',
    );
    if (homes.rows.length === 0) return null;
    return {
      stored: stored.rows.map(readStoredPhoto),
      shown: shown.rows.map((row) => ({ ...readStoredPhoto(row), position: Number(row.position) })),
    };
  }

  takeDownHome(code: string, takenDownAt: Date): Promise<void> {
    return this.inOrder(async () => {
      await this.client.batch(
        [
          {
            sql: `INSERT INTO photo_takedowns (domain, listing_id, photo_key, taken_down_at)
              SELECT domain, listing_id, ?, ? FROM home_sources WHERE home_id = ? ON CONFLICT DO NOTHING`,
            args: [WHOLE_LISTING, takenDownAt.toISOString(), code],
          },
          { sql: `DELETE FROM listing_photos WHERE ${LINKS_OF_HOME}`, args: { code } },
        ],
        'write',
      );
    });
  }

  takeDownPhoto(code: string, url: string, takenDownAt: Date): Promise<number> {
    return this.inOrder(async () => {
      const [, deleted] = await this.client.batch(
        [
          { sql: TAKE_DOWN_PHOTO, args: { code, url, takenDownAt: takenDownAt.toISOString() } },
          { sql: DELETE_TAKEN_DOWN, args: { code } },
        ],
        'write',
      );
      return deleted.rowsAffected;
    });
  }

  private inOrder<Result>(work: () => Promise<Result>): Promise<Result> {
    const result = this.lastWrite.then(work);
    this.lastWrite = result.catch(() => undefined);
    return result;
  }

  private async write(photosOfPage: ListingPhotos[], observedAt: string): Promise<void> {
    const listed = JSON.stringify(photosOfPage.map(({ listing }) => listing));
    const [stored, takedowns] = await this.client.batch(
      [
        {
          sql: `SELECT domain, listing_id, photo_key, listing_photos.url
            FROM home_sources LEFT JOIN listing_photos USING (domain, listing_id)
            WHERE last_seen_at = ? AND ${LISTED_KEYS} ORDER BY position`,
          args: [observedAt, listed],
        },
        { sql: `SELECT domain, listing_id, photo_key FROM photo_takedowns WHERE ${LISTED_KEYS}`, args: [listed] },
      ],
      'read',
    );
    const storedPhotos = groupPhotos(stored.rows);
    const takenDown = new Set(takedowns.rows.map((row) => keyOf(listingOf(row), String(row.photo_key))));

    const changed = photosOfPage
      .map(({ listing, photos }) => ({ listing, photos: withoutTakenDown(listing, photos, takenDown) }))
      .filter(({ listing, photos }) => {
        const before = storedPhotos.get(keyOf(listing));
        return before !== undefined && !areSamePhotos(before, photos);
      });
    if (changed.length > 0) await this.client.batch(replacePhotos(changed), 'write');
  }
}

function replacePhotos(changed: ListingPhotos[]): InStatement[] {
  const rows = changed.flatMap(({ listing, photos }) =>
    photos.map(({ key, url }, index) => [...listing, index + 1, key, url]),
  );
  return [
    {
      sql: `DELETE FROM listing_photos WHERE ${LISTED_KEYS}`,
      args: [JSON.stringify(changed.map(({ listing }) => listing))],
    },
    {
      sql: `INSERT INTO listing_photos (domain, listing_id, position, photo_key, url)
        SELECT value ->> 0, value ->> 1, value ->> 2, value ->> 3, value ->> 4 FROM json_each(?)
        WHERE (value ->> 0, value ->> 1, value ->> 3) NOT IN (SELECT domain, listing_id, photo_key FROM photo_takedowns)
          AND (value ->> 0, value ->> 1, ?) NOT IN (SELECT domain, listing_id, photo_key FROM photo_takedowns)`,
      args: [JSON.stringify(rows), WHOLE_LISTING],
    },
  ];
}

function withoutTakenDown(listing: ListingKey, photos: Photo[], takenDown: Set<string>): Photo[] {
  if (takenDown.has(keyOf(listing, WHOLE_LISTING))) return [];
  return photos.filter(({ key }) => !takenDown.has(keyOf(listing, key)));
}

function groupPhotos(rows: Row[]): Map<string, Photo[]> {
  const photos = new Map<string, Photo[]>();
  for (const row of rows) {
    const key = keyOf(listingOf(row));
    const photo = row.photo_key === null ? [] : [{ key: String(row.photo_key), url: String(row.url) }];
    photos.set(key, [...(photos.get(key) ?? []), ...photo]);
  }
  return photos;
}

function areSamePhotos(some: Photo[], others: Photo[]): boolean {
  return (
    some.length === others.length &&
    some.every(({ key, url }, index) => key === others[index].key && url === others[index].url)
  );
}

function listingOf(row: Row): ListingKey {
  return [String(row.domain), String(row.listing_id)];
}

function readStoredPhoto(row: Row): StoredPhoto {
  return { source: String(row.source), url: String(row.url) };
}

function keyOf(...parts: unknown[]): string {
  return JSON.stringify(parts);
}
