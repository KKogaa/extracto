import type { Client, InStatement, Row } from '@libsql/client';
import type { PermittedDates } from '../permissions/permitted-dates';
import { rebuildEncajaCacheStatements, wrapEncajaCacheWrite } from './encaja-cache';

const KNOWN_SEARCHES = `WITH RECURSIVE known (search) AS (
  SELECT MIN(search) FROM collections
  UNION ALL
  SELECT (SELECT MIN(search) FROM collections WHERE search > known.search) FROM known WHERE search IS NOT NULL
) SELECT search FROM known WHERE search IS NOT NULL`;

export class TursoPermissionStore {
  constructor(private readonly client: Client) {}

  async read(): Promise<{
    searches: string[];
    dates: PermittedDates[];
    photoDates: PermittedDates[];
    copyDates: PermittedDates[];
    cacheDirty: boolean;
    today: string;
  }> {
    const [searches, dates, photoDates, copyDates, state] = await this.client.batch(
      [
        KNOWN_SEARCHES,
        'SELECT search, starts_on, ends_on FROM search_permissions',
        'SELECT search, starts_on, ends_on FROM photo_permissions',
        'SELECT search, starts_on, ends_on FROM photo_copy_permissions',
        "SELECT dirty, date('now') AS today FROM encaja_cache_state WHERE id = 1",
      ],
      'read',
    );
    return {
      searches: searches.rows.map(({ search }) => String(search)),
      dates: dates.rows.map(readDates),
      photoDates: photoDates.rows.map(readDates),
      copyDates: copyDates.rows.map(readDates),
      cacheDirty: state.rows[0]?.dirty === 1,
      today: String(state.rows[0].today),
    };
  }

  async replace(dates: PermittedDates[], photoDates: PermittedDates[], copyDates: PermittedDates[]): Promise<void> {
    await this.client.batch(
      wrapEncajaCacheWrite(
        [
          ...refill('search_permissions', dates),
          ...refill('photo_permissions', photoDates),
          ...refill('photo_copy_permissions', copyDates),
        ],
        rebuildEncajaCacheStatements(),
      ),
      'write',
    );
  }

  async rebuildCache(): Promise<void> {
    await this.client.batch(wrapEncajaCacheWrite([], rebuildEncajaCacheStatements()), 'write');
  }
}

type DatesTable = 'search_permissions' | 'photo_permissions' | 'photo_copy_permissions';

function refill(table: DatesTable, dates: PermittedDates[]): InStatement[] {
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
