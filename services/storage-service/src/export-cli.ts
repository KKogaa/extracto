import { rename, writeFile } from 'node:fs/promises';
import { permissionRefusal } from './permissions/permission-records';
import { planEncajaExport } from './services/encaja-export';
import { createTursoClient, TursoConfig } from './turso/client';
import { readExportSnapshot } from './turso/export-store';
import { assertMigrated } from './turso/migrate';
import { MIGRATIONS } from './turso/migrations';

export interface ExportConfig {
  turso: TursoConfig;
  permissionRecordsPath: string;
}

export async function runExportCli(
  [path]: string[],
  { turso, permissionRecordsPath }: ExportConfig,
  log: (line: string) => void = console.log,
): Promise<boolean> {
  if (!path) throw new Error('Name the file to write: npm run export -- <file.csv>');
  if (!permissionRecordsPath) {
    throw new Error('No file written: PERMISSION_RECORDS_PATH is not set, so no source can be checked');
  }

  const client = createTursoClient(turso);
  try {
    await assertMigrated(client, MIGRATIONS);
    const result = planEncajaExport(await readExportSnapshot(client), (search) =>
      permissionRefusal(permissionRecordsPath, [search]),
    );
    result.notes.forEach(log);

    if (result.status === 'no_file') {
      log(`No file written: ${result.reason}`);
      return false;
    }
    await writeFile(`${path}.part`, result.csv);
    await rename(`${path}.part`, path);
    log(`Homes written to ${path}: ${result.homes}`);
    log('Importing it in encaja updates these homes only. A home this file leaves out stays there as it was.');
    return true;
  } finally {
    client.close();
  }
}

async function main(): Promise<void> {
  const { CONFIG } = await import('./config');
  const written = await runExportCli(process.argv.slice(2), CONFIG);
  if (!written) process.exitCode = 1;
}

if (require.main === module) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
