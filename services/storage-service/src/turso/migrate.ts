import type { Client } from '@libsql/client';
import type { Migration } from './migrations';

const CREATE_VERSIONS_TABLE = `CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL
) STRICT`;

export async function migrate(client: Client, migrations: Migration[]): Promise<number[]> {
  const applied: number[] = [];

  for (const migration of await pendingMigrations(client, migrations)) {
    await apply(client, migration);
    applied.push(migration.version);
  }

  return applied;
}

export async function assertMigrated(client: Client, migrations: Migration[]): Promise<void> {
  const pending = await pendingMigrations(client, migrations);
  if (pending.length === 0) return;

  const names = pending.map(({ name }) => name).join(', ');
  throw new Error(`The database is missing migrations: ${names}. Run "npm run migrate".`);
}

async function pendingMigrations(client: Client, migrations: Migration[]): Promise<Migration[]> {
  const versions = await appliedVersions(client);
  return migrations.filter(({ version }) => !versions.has(version));
}

async function appliedVersions(client: Client): Promise<Set<number>> {
  const table = await client.execute("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'schema_migrations'");
  if (table.rows.length === 0) return new Set();

  const { rows } = await client.execute('SELECT version FROM schema_migrations');
  return new Set(rows.map(({ version }) => Number(version)));
}

async function apply(client: Client, { version, name, statements }: Migration): Promise<void> {
  const record = {
    sql: 'INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)',
    args: [version, name, new Date().toISOString()],
  };

  try {
    await client.batch([CREATE_VERSIONS_TABLE, ...statements, record], 'write');
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(`Migration ${name} failed: ${reason}`, { cause: error });
  }
}
