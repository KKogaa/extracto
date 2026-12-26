import type { Client } from '@libsql/client';
import type { PermittedDates } from '../permissions/permitted-dates';

const KNOWN_SEARCHES = `WITH RECURSIVE known (search) AS (
  SELECT MIN(search) FROM collections
  UNION ALL
  SELECT (SELECT MIN(search) FROM collections WHERE search > known.search) FROM known WHERE search IS NOT NULL
) SELECT search FROM known WHERE search IS NOT NULL`;

export class TursoPermissionStore {
  constructor(private readonly client: Client) {}

  async read(): Promise<{ searches: string[]; dates: PermittedDates[] }> {
    const [searches, dates] = await this.client.batch(
      [KNOWN_SEARCHES, 'SELECT search, starts_on, ends_on FROM search_permissions'],
      'read',
    );
    return {
      searches: searches.rows.map(({ search }) => String(search)),
      dates: dates.rows.map((row) => ({
        search: String(row.search),
        startsOn: String(row.starts_on),
        endsOn: String(row.ends_on),
      })),
    };
  }

  async replace(dates: PermittedDates[]): Promise<void> {
    const rows = dates.map(({ search, startsOn, endsOn }) => [search, startsOn, endsOn]);
    await this.client.batch(
      [
        'DELETE FROM search_permissions',
        {
          sql: `INSERT INTO search_permissions (search, starts_on, ends_on)
            SELECT value ->> 0, value ->> 1, value ->> 2 FROM json_each(?)`,
          args: [JSON.stringify(rows)],
        },
      ],
      'write',
    );
  }
}
