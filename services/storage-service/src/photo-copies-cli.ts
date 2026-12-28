import { formatBytes, summarizeSites } from './copies/copy-status';
import type { PlanRules } from './copies/plan-pass';
import { includesDay, photoCopyDates, readPermissionRecords } from './permissions/permitted-dates';
import { createTursoClient, type TursoConfig } from './turso/client';
import { TursoCopyStore } from './turso/copy-store';

export type CopiesCliStore = Pick<TursoCopyStore, 'snapshot' | 'startSite'>;

interface OpenStore {
  store: CopiesCliStore;
  close: () => void;
}

export interface CopiesCliOptions {
  recordsPath: string;
  rules: PlanRules;
  now?: () => Date;
  openStore?: (config: TursoConfig) => OpenStore;
  log?: (line: string) => void;
}

const USAGE = 'Usage: node dist/photo-copies-cli.js <status | start <site>>';

export async function runPhotoCopiesCli(
  args: string[],
  turso: TursoConfig,
  options: CopiesCliOptions,
): Promise<void> {
  const command = parseCommand(args);
  const openStore = options.openStore ?? openTursoStore;
  const log = options.log ?? console.log;
  const now = (options.now ?? (() => new Date()))();
  const today = now.toISOString().slice(0, 10);
  const { store, close } = openStore(turso);
  try {
    if (command.action === 'status') return await printStatus(store, options, now, today, log);
    await startSite(store, command.site, today, log);
  } finally {
    close();
  }
}

async function printStatus(
  store: CopiesCliStore,
  options: CopiesCliOptions,
  now: Date,
  today: string,
  log: (line: string) => void,
): Promise<void> {
  const snapshot = await store.snapshot(today);
  const permitted = readPermitted(options.recordsPath, snapshot.searches.map(({ search }) => search), today);
  const statuses = summarizeSites(snapshot, permitted, now, options.rules);

  log(`Photo copies: ${formatBytes(snapshot.storedBytes)} stored`);
  if (!permitted) log('Note: the permission file cannot be used');
  if (statuses.length === 0) {
    log('No site has copies, a copy permission or a status row.');
    return;
  }
  for (const status of statuses) {
    const hold = status.held ? `  held=${status.held}` : '';
    log(
      `${status.site}  state=${status.state}  batch=${status.batch}  copied=${status.copied}` +
        `  waiting=${status.waiting}  leftOut=${status.leftOut}  deleting=${status.deleting}` +
        `  space=${formatBytes(status.storedBytes)}${hold}`,
    );
  }
}

async function startSite(
  store: CopiesCliStore,
  site: string,
  today: string,
  log: (line: string) => void,
): Promise<void> {
  const result = await store.startSite(site, today);
  if (result === 'missing') throw new Error(`Unknown site: ${site}`);
  if (result === 'already-running') {
    log(`${site} is already running.`);
    return;
  }
  if (result === 'resumed') {
    log(`Started ${site}: copying will resume at the next pass.`);
    return;
  }
  log(`Started ${site}: its batch will run again at the next pass.`);
}

function readPermitted(recordsPath: string, searches: string[], today: string): Set<string> | undefined {
  if (!recordsPath) return undefined;
  const { records, problem } = readPermissionRecords(recordsPath);
  if (problem !== undefined) return undefined;
  const open = photoCopyDates(records, [...new Set(searches)]).filter((range) => includesDay(range, today));
  return new Set(open.map(({ search }) => search));
}

function parseCommand(args: string[]): { action: 'status' } | { action: 'start'; site: string } {
  const [action, site, ...rest] = args;
  if (action === 'status' && site === undefined) return { action: 'status' };
  if (action === 'start' && site && rest.length === 0) return { action: 'start', site };
  throw new Error(USAGE);
}

function openTursoStore(config: TursoConfig): OpenStore {
  const client = createTursoClient(config);
  return { store: new TursoCopyStore(client), close: () => client.close() };
}

async function main(): Promise<void> {
  const { CONFIG } = await import('./config');
  await runPhotoCopiesCli(process.argv.slice(2), CONFIG.turso, {
    recordsPath: CONFIG.permissionRecordsPath,
    rules: CONFIG.photoCopies,
  });
}

if (require.main === module) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
