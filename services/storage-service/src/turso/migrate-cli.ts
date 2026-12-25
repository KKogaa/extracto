import { createTursoClient, isLocalUrl, TursoConfig } from './client';
import { migrate } from './migrate';
import { MIGRATIONS } from './migrations';

const REMOTE_FLAG = '--remote';

export async function runMigrateCli(
  args: string[],
  config: TursoConfig,
  createClient: typeof createTursoClient = createTursoClient,
  log: (line: string) => void = console.log,
): Promise<void> {
  const { url } = config;
  if (url && !isLocalUrl(url) && !args.includes(REMOTE_FLAG)) {
    throw new Error(`TURSO_DATABASE_URL is a remote database. Pass ${REMOTE_FLAG} to migrate it: nothing was changed.`);
  }

  const client = createClient(config);
  try {
    const applied = await migrate(client, MIGRATIONS);
    log(`Database ${hostOf(url)}: applied versions: ${applied.join(', ') || 'none, already up to date'}`);
  } finally {
    client.close();
  }
}

function hostOf(url: string): string {
  return isLocalUrl(url) ? 'local' : new URL(url).host;
}

async function main(): Promise<void> {
  const { CONFIG } = await import('../config');
  await runMigrateCli(process.argv.slice(2), CONFIG.turso);
}

if (require.main === module) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
