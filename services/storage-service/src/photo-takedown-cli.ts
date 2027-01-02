import { createTursoClient, type TursoConfig } from './turso/client';
import { TursoPhotoStore, type HomePhotos } from './turso/photo-store';
import { TursoProjectPhotoStore } from './turso/project-photo-store';

export type TakedownStore = Pick<TursoPhotoStore, 'photosOfHome' | 'takeDownHome' | 'takeDownPhoto'>;

interface OpenStore {
  store: TakedownStore;
  close: () => void;
}

interface TakedownArgs {
  code: string;
  position: number | null;
  dryRun: boolean;
}

const USAGE = 'Usage: node dist/photo-takedown-cli.js <home or project code> [position] [--dry-run]';
const POSITION = /^[1-9]\d*$/;
const COPIES_FOLLOW = 'The photo copier deletes any stored copies within an hour.';

export async function runPhotoTakedownCli(
  args: string[],
  turso: TursoConfig,
  openStore: (config: TursoConfig, code: string) => OpenStore = openTursoStore,
  log: (line: string) => void = console.log,
): Promise<void> {
  const { code, position, dryRun } = parseArgs(args);
  const { store, close } = openStore(turso, code);
  try {
    const photos = await store.photosOfHome(code);
    if (!photos) throw new Error(`Unknown ${kindOf(code)}: ${code}`);

    if (position === null) await takeDownHome(store, code, photos, dryRun, log);
    else await takeDownPhoto(store, code, position, photos, dryRun, log);
  } finally {
    close();
  }
}

async function takeDownHome(
  store: TakedownStore,
  code: string,
  { stored }: HomePhotos,
  dryRun: boolean,
  log: (line: string) => void,
): Promise<void> {
  if (dryRun) {
    stored.forEach(({ source, url }) => log(`${source} ${url}`));
    log(`Total: ${stored.length} photos would be taken down (nothing changed).`);
    return;
  }
  await store.takeDownHome(code, new Date());
  log(`Every photo of the ${kindOf(code)} was taken down: ${stored.length} addresses deleted.`);
  log(COPIES_FOLLOW);
}

async function takeDownPhoto(
  store: TakedownStore,
  code: string,
  position: number,
  { shown }: HomePhotos,
  dryRun: boolean,
  log: (line: string) => void,
): Promise<void> {
  const photo = shown.find((each) => each.position === position);
  if (!photo) throw new Error(`The ${kindOf(code)} shows no photo at position ${position}: it shows ${shown.length}`);

  if (dryRun) {
    log(`${photo.source} ${photo.url}`);
    log('Total: 1 photo would be taken down (nothing changed).');
    return;
  }
  const deleted = await store.takeDownPhoto(code, photo.url, new Date());
  if (deleted === 0) {
    throw new Error(`Nothing was taken down: the photos of the ${kindOf(code)} just changed. Do the dry run again`);
  }
  log(`The photo at position ${position} was taken down. The next photo has that position now.`);
  log(COPIES_FOLLOW);
}

function parseArgs(args: string[]): TakedownArgs {
  const unknown = args.find((arg) => arg.startsWith('--') && arg !== '--dry-run');
  if (unknown) throw new Error(`Unknown option: ${unknown}`);

  const [code, position, ...rest] = args.filter((arg) => arg !== '--dry-run');
  if (!code || rest.length > 0) throw new Error(USAGE);
  if (position !== undefined && !POSITION.test(position)) throw new Error(`Not a position: ${position}. ${USAGE}`);
  return { code, position: position === undefined ? null : Number(position), dryRun: args.includes('--dry-run') };
}

function kindOf(code: string): 'home' | 'project' {
  return code.includes(':') ? 'project' : 'home';
}

function openTursoStore(config: TursoConfig, code: string): OpenStore {
  const client = createTursoClient(config);
  const close = () => client.close();
  if (kindOf(code) === 'home') return { store: new TursoPhotoStore(client), close };

  const projects = new TursoProjectPhotoStore(client);
  const store: TakedownStore = {
    photosOfHome: (project) => projects.photosOfProject(project),
    takeDownHome: (project, takenDownAt) => projects.takeDownProject(project, takenDownAt),
    takeDownPhoto: (project, url, takenDownAt) => projects.takeDownPhoto(project, url, takenDownAt),
  };
  return { store, close };
}

async function main(): Promise<void> {
  const { CONFIG } = await import('./config');
  await runPhotoTakedownCli(process.argv.slice(2), CONFIG.turso);
}

if (require.main === module) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
