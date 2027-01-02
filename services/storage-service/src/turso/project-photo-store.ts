import type { Client, InStatement, Row } from '@libsql/client';
import { hasPhotos } from '../services/photo-counts';
import type { ListingPhotos } from '../types/listing-photos.types';
import {
  areSamePhotos,
  keyOf,
  readStoredPhoto,
  WHOLE_LISTING,
  withDates,
  withoutTakenDown,
  type HomePhotos,
  type StoredGallery,
} from './photo-store';

const LISTED_PROJECTS = '(domain, project_id) IN (SELECT value ->> 0, value ->> 1 FROM json_each(?))';

const PROJECT_OF_CODE = "(domain, project_id) IN (SELECT domain, project_id FROM projects WHERE domain || ':' || project_id = :code)";

const TAKEN_DOWN = 'SELECT domain, project_id, photo_key FROM project_photo_takedowns';

const PHOTOS_WITHOUT_PERMISSION = `DELETE FROM project_photos WHERE NOT EXISTS (
  SELECT 1 FROM project_searches f JOIN photo_permissions p USING (search)
  WHERE f.domain = project_photos.domain AND f.project_id = project_photos.project_id
    AND ? BETWEEN p.starts_on AND p.ends_on)`;

export class TursoProjectPhotoStore {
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

  async photosOfProject(code: string): Promise<HomePhotos | null> {
    const [projects, stored, shown] = await this.client.batch(
      [
        { sql: `SELECT 1 FROM projects WHERE ${PROJECT_OF_CODE}`, args: { code } },
        {
          sql: `SELECT domain AS source, url FROM project_photos WHERE ${PROJECT_OF_CODE} ORDER BY position`,
          args: { code },
        },
        {
          sql: 'SELECT position, source, url FROM encaja_project_photos_v1 WHERE code = ? ORDER BY position',
          args: [code],
        },
      ],
      'read',
    );
    if (projects.rows.length === 0) return null;
    return {
      stored: stored.rows.map(readStoredPhoto),
      shown: shown.rows.map((row) => ({ ...readStoredPhoto(row), position: Number(row.position) })),
    };
  }

  takeDownProject(code: string, takenDownAt: Date): Promise<void> {
    return this.inOrder(async () => {
      await this.client.batch(
        [
          {
            sql: `INSERT INTO project_photo_takedowns (domain, project_id, photo_key, taken_down_at)
              SELECT domain, project_id, :wholeListing, :takenDownAt FROM projects WHERE ${PROJECT_OF_CODE}
              ON CONFLICT DO NOTHING`,
            args: { wholeListing: WHOLE_LISTING, takenDownAt: takenDownAt.toISOString(), code },
          },
          { sql: `DELETE FROM project_photos WHERE ${PROJECT_OF_CODE}`, args: { code } },
        ],
        'write',
      );
    });
  }

  takeDownPhoto(code: string, url: string, takenDownAt: Date): Promise<number> {
    return this.inOrder(async () => {
      const [, deleted] = await this.client.batch(
        [
          {
            sql: `INSERT INTO project_photo_takedowns (domain, project_id, photo_key, taken_down_at)
              SELECT domain, project_id, photo_key, :takenDownAt FROM project_photos
              WHERE url = :url AND ${PROJECT_OF_CODE}
              ON CONFLICT DO NOTHING`,
            args: { takenDownAt: takenDownAt.toISOString(), url, code },
          },
          { sql: `DELETE FROM project_photos WHERE url = :url AND ${PROJECT_OF_CODE}`, args: { url, code } },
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
          sql: `SELECT domain, project_id, photo_key, project_photos.url, added_at
            FROM projects LEFT JOIN project_photos USING (domain, project_id)
            WHERE projects.last_seen_at = ? AND ${LISTED_PROJECTS} ORDER BY position`,
          args: [observedAt, listed],
        },
        { sql: `${TAKEN_DOWN} WHERE ${LISTED_PROJECTS}`, args: [listed] },
      ],
      'read',
    );
    const projects = groupByProject(stored.rows);
    const takenDown = new Set(takedowns.rows.map((row) => keyOf(row.domain, row.project_id, row.photo_key)));

    const changed = photosOfPage.flatMap(({ listing: [domain, projectId], photos }) => {
      const project = projects.get(keyOf(domain, projectId));
      if (!project) return [];
      const kept = withoutTakenDown(project, photos, takenDown);
      return areSamePhotos(project.photos, kept) ? [] : [{ ...project, photos: withDates(kept, project, observedAt) }];
    });
    if (changed.length > 0) await this.client.batch(replacePhotos(changed), 'write');
  }
}

function replacePhotos(changed: StoredGallery[]): InStatement[] {
  const rows = changed.flatMap(({ domain, storedId, photos }) =>
    photos.map(({ key, url, addedAt }, index) => [domain, storedId, index + 1, key, url, addedAt]),
  );
  return [
    {
      sql: `DELETE FROM project_photos WHERE ${LISTED_PROJECTS}`,
      args: [JSON.stringify(changed.map(({ domain, storedId }) => [domain, storedId]))],
    },
    {
      sql: `INSERT INTO project_photos (domain, project_id, position, photo_key, url, added_at)
        SELECT value ->> 0, value ->> 1, value ->> 2, value ->> 3, value ->> 4, value ->> 5 FROM json_each(?)
        WHERE (value ->> 0, value ->> 1, value ->> 3) NOT IN (${TAKEN_DOWN})
          AND (value ->> 0, value ->> 1, ?) NOT IN (${TAKEN_DOWN})`,
      args: [JSON.stringify(rows), WHOLE_LISTING],
    },
  ];
}

function groupByProject(rows: Row[]): Map<string, StoredGallery> {
  const projects = new Map<string, StoredGallery>();
  for (const row of rows) {
    const key = keyOf(row.domain, row.project_id);
    const photo =
      row.photo_key === null
        ? []
        : [{ key: String(row.photo_key), url: String(row.url), addedAt: String(row.added_at) }];
    const photos = [...(projects.get(key)?.photos ?? []), ...photo];
    projects.set(key, { domain: String(row.domain), storedId: String(row.project_id), photos });
  }
  return projects;
}
