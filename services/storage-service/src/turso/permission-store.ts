import type { Client, InStatement, Row } from '@libsql/client';
import type { PermittedDates } from '../permissions/permitted-dates';

const KNOWN_SEARCHES = `WITH RECURSIVE known (search) AS (
  SELECT MIN(search) FROM collections
  UNION ALL
  SELECT (SELECT MIN(search) FROM collections WHERE search > known.search) FROM known WHERE search IS NOT NULL
) SELECT search FROM known WHERE search IS NOT NULL`;

export class TursoPermissionStore {
  constructor(private readonly client: Client) {}

  async read(): Promise<{ searches: string[]; dates: PermittedDates[]; photoDates: PermittedDates[] }> {
    const [searches, dates, photoDates] = await this.client.batch(
      [
        KNOWN_SEARCHES,
        'SELECT search, starts_on, ends_on FROM search_permissions',
        'SELECT search, starts_on, ends_on FROM photo_permissions',
      ],
      'read',
    );
    return {
      searches: searches.rows.map(({ search }) => String(search)),
      dates: dates.rows.map(readDates),
      photoDates: photoDates.rows.map(readDates),
    };
  }

  async replace(dates: PermittedDates[], photoDates: PermittedDates[]): Promise<void> {
    await this.client.batch(
      [...refill('search_permissions', dates), ...refill('photo_permissions', photoDates)],
      'write',
    );
  }
}

function refill(table: 'search_permissions' | 'photo_permissions', dates: PermittedDates[]): InStatement[] {
  const rows = dates.map(({ search, startsOn, endsOn }) => [search, startsOn, endsOn]);
  return [
    `DELETE FROM ${table}`,
    {
      sql: `INSERT INTO ${table} (search, starts_on, ends_on)
        SELECT value ->> 0, value ->> 1, value ->> 2 FROM json_each(?)`,
      args: [JSON.stringify(rows)],
    },
  ];
}

function readDates(row: Row): PermittedDates {
  return { search: String(row.search), startsOn: String(row.starts_on), endsOn: String(row.ends_on) };
}
