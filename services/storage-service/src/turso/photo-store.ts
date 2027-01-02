import type { Client, InStatement, Row } from '@libsql/client';
import { hasPhotos } from '../services/photo-counts';
import type { ListingPhotos, Photo } from '../types/listing-photos.types';
import { LISTED_OFFERS } from './listed-offers';

export interface StoredPhoto {
  source: string;
  url: string;
}

export interface HomePhotos {
  stored: StoredPhoto[];
  shown: (StoredPhoto & { position: number })[];
}

export interface DatedPhoto extends Photo {
  addedAt: string | null;
}

export interface StoredGallery {
  domain: string;
  storedId: string;
  photos: DatedPhoto[];
}

interface StoredOffer extends StoredGallery {
  fromAdvert: boolean;
}

export const WHOLE_LISTING = '';

const LINKS_OF_HOME = `(domain, listing_id) IN (
  SELECT offer.domain, offer.listing_id FROM home_sources link JOIN home_sources offer USING (domain, advert_id)
  WHERE link.home_id IN (
    SELECT member.home_id FROM homes given JOIN homes member ON member.code = given.code WHERE given.home_id = :code
  ))`;

const TAKEN_DOWN = 'SELECT domain, listing_id, photo_key FROM photo_takedowns';

const KEY_OF_PHOTO = `SELECT photo_key FROM listing_photos WHERE url = :url AND ${LINKS_OF_HOME}`;

const TAKE_DOWN_PHOTO = `WITH
  taken AS (
    ${KEY_OF_PHOTO}
    UNION SELECT photo_key FROM photo_takedowns WHERE photo_key <> '${WHOLE_LISTING}' AND ${LINKS_OF_HOME}
  ),
  links AS (
    SELECT domain, listing_id FROM listing_photos WHERE photo_key IN (${KEY_OF_PHOTO}) AND ${LINKS_OF_HOME}
    UNION SELECT domain, listing_id FROM photo_takedowns WHERE ${LINKS_OF_HOME}
  ),
  adverts AS (SELECT DISTINCT domain, advert_id FROM links JOIN home_sources USING (domain, listing_id))
  INSERT INTO photo_takedowns (domain, listing_id, photo_key, taken_down_at)
  SELECT domain, listing_id, photo_key, :takenDownAt
  FROM adverts JOIN home_sources USING (domain, advert_id) CROSS JOIN taken WHERE true
  ON CONFLICT DO NOTHING`;

const DELETE_TAKEN_DOWN = `DELETE FROM listing_photos WHERE ${LINKS_OF_HOME}
  AND (domain, listing_id, photo_key) IN (${TAKEN_DOWN})`;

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

  saveAdvert(
    domain: string,
    advertId: string,
    photos: Photo[],
    readAt: Date,
    isAllowed: () => boolean
  ): Promise<boolean> {
    return this.inOrder(async () => {
      if (!isAllowed()) return false;
      if (photos.length === 0) return true;
      await this.writeAdvert(domain, advertId, photos, readAt.toISOString());
      return true;
    });
  }

  purge(today: string): Promise<number> {
    return this.inOrder(async () => {
      const { rowsAffected } = await this.client.execute({ sql: PHOTOS_WITHOUT_PERMISSION, args: [today] });
      return rowsAffected;
    });
  }

  purgeAdvert(domain: string): Promise<number> {
    return this.inOrder(async () => {
      const { rowsAffected } = await this.client.execute({
        sql: 'DELETE FROM listing_photos WHERE domain = ? AND from_advert = 1',
        args: [domain],
      });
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
        {
          sql: `SELECT position, source, url FROM encaja_home_photos_v1
            WHERE code = (SELECT code FROM homes WHERE home_id = ?) ORDER BY position`,
          args: [code],
        },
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
              SELECT domain, listing_id, :wholeListing, :takenDownAt FROM home_sources WHERE ${LINKS_OF_HOME}
              ON CONFLICT DO NOTHING`,
            args: { wholeListing: WHOLE_LISTING, takenDownAt: takenDownAt.toISOString(), code },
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
          sql: `SELECT domain, listing_id, advert_id, operation, photo_key, listing_photos.url, added_at, from_advert
            FROM home_sources JOIN homes USING (home_id) LEFT JOIN listing_photos USING (domain, listing_id)
            WHERE home_sources.last_seen_at = ? AND ${LISTED_OFFERS} ORDER BY position`,
          args: [observedAt, listed],
        },
        { sql: `${TAKEN_DOWN} WHERE ${LISTED_OFFERS}`, args: [listed] },
      ],
      'read',
    );
    const offers = groupPhotos(stored.rows);
    const takenDown = new Set(takedowns.rows.map((row) => keyOf(row.domain, row.listing_id, row.photo_key)));

    const changed = photosOfPage.flatMap(({ listing, photos }) => {
      const offer = offers.get(keyOf(...listing));
      if (!offer || offer.fromAdvert) return [];
      const kept = withoutTakenDown(offer, photos, takenDown);
      return areSamePhotos(offer.photos, kept) ? [] : [{ ...offer, photos: withDates(kept, offer, observedAt) }];
    });
    if (changed.length > 0) await this.client.batch(replacePhotos(changed, 0), 'write');
  }

  private async writeAdvert(domain: string, advertId: string, photos: Photo[], readAt: string): Promise<void> {
    const [lastRead, stored, takedowns] = await this.client.batch(
      [
        {
          sql: 'SELECT read_at FROM advert_pages WHERE domain = ? AND advert_id = ?',
          args: [domain, advertId],
        },
        {
          sql: `SELECT domain, listing_id, advert_id, operation, photo_key, listing_photos.url, added_at, from_advert
            FROM home_sources JOIN homes USING (home_id) LEFT JOIN listing_photos USING (domain, listing_id)
            WHERE domain = ? AND advert_id = ? ORDER BY position`,
          args: [domain, advertId],
        },
        {
          sql: `SELECT domain, listing_id, photo_key FROM photo_takedowns
            WHERE (domain, listing_id) IN (SELECT domain, listing_id FROM home_sources WHERE domain = ? AND advert_id = ?)`,
          args: [domain, advertId],
        },
      ],
      'read',
    );
    const previousReadAt = lastRead.rows[0]?.read_at;
    if (previousReadAt != null && readAt < String(previousReadAt)) return;

    const offers = groupPhotos(stored.rows);
    const takenDown = new Set(takedowns.rows.map((row) => keyOf(row.domain, row.listing_id, row.photo_key)));
    const changed = [...offers.values()].flatMap((offer) => {
      const kept = withoutTakenDown(offer, photos, takenDown);
      return offer.fromAdvert && areSamePhotos(offer.photos, kept)
        ? []
        : [{ ...offer, photos: withDates(kept, offer, readAt) }];
    });
    if (changed.length > 0) await this.client.batch(replacePhotos(changed, 1), 'write');
  }
}

function replacePhotos(changed: StoredOffer[], fromAdvert: 0 | 1): InStatement[] {
  const rows = changed.flatMap(({ domain, storedId, photos }) =>
    photos.map(({ key, url, addedAt }, index) => [domain, storedId, index + 1, key, url, addedAt, fromAdvert]),
  );
  return [
    {
      sql: `DELETE FROM listing_photos
        WHERE (domain, listing_id) IN (SELECT value ->> 0, value ->> 1 FROM json_each(?))`,
      args: [JSON.stringify(changed.map(({ domain, storedId }) => [domain, storedId]))],
    },
    {
      sql: `INSERT INTO listing_photos (domain, listing_id, position, photo_key, url, added_at, from_advert)
        SELECT value ->> 0, value ->> 1, value ->> 2, value ->> 3, value ->> 4, value ->> 5, value ->> 6 FROM json_each(?)
        WHERE (value ->> 0, value ->> 1, value ->> 3) NOT IN (${TAKEN_DOWN})
          AND (value ->> 0, value ->> 1, ?) NOT IN (${TAKEN_DOWN})`,
      args: [JSON.stringify(rows), WHOLE_LISTING],
    },
  ];
}

export function withoutTakenDown({ domain, storedId }: StoredGallery, photos: Photo[], takenDown: Set<string>): Photo[] {
  if (takenDown.has(keyOf(domain, storedId, WHOLE_LISTING))) return [];
  return photos.filter(({ key }) => !takenDown.has(keyOf(domain, storedId, key)));
}

export function withDates(photos: Photo[], { photos: stored }: StoredGallery, observedAt: string): DatedPhoto[] {
  const dates = new Map(stored.map(({ key, addedAt }) => [key, { addedAt }]));
  return photos.map((photo) => ({ ...photo, addedAt: observedAt, ...dates.get(photo.key) }));
}

function groupPhotos(rows: Row[]): Map<string, StoredOffer> {
  const offers = new Map<string, StoredOffer>();
  for (const row of rows) {
    const key = keyOf(row.domain, row.advert_id, row.operation);
    const addedAt = row.added_at === null ? null : String(row.added_at);
    const photo = row.photo_key === null ? [] : [{ key: String(row.photo_key), url: String(row.url), addedAt }];
    const current = offers.get(key);
    const photos = [...(current?.photos ?? []), ...photo];
    const fromAdvert = Boolean(current?.fromAdvert) || Number(row.from_advert) === 1;
    offers.set(key, { domain: String(row.domain), storedId: String(row.listing_id), photos, fromAdvert });
  }
  return offers;
}

export function areSamePhotos(some: Photo[], others: Photo[]): boolean {
  return (
    some.length === others.length &&
    some.every(({ key, url }, index) => key === others[index].key && url === others[index].url)
  );
}

export function readStoredPhoto(row: Row): StoredPhoto {
  return { source: String(row.source), url: String(row.url) };
}

export function keyOf(...parts: unknown[]): string {
  return JSON.stringify(parts);
}
