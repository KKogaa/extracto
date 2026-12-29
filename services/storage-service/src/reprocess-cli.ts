import { ADVERT_PLANS } from './advert-pages/plans';
import { createRawPageStore, type MongoConfig } from './raw-pages/client';
import type { RawPageStore, ReprocessCount } from './raw-pages/raw-page-store';
import { ProductExtractorService } from './services/product-extractor.service';
import { RealEstateExtractorService } from './services/real-estate-extractor.service';

export type ReprocessStore = Pick<RawPageStore, 'previewReprocess' | 'markForReprocess' | 'close'>;

interface ReprocessArgs {
  site: string;
  all: boolean;
  dryRun: boolean;
  advert: boolean;
}

export function knownSiteVersions(): ReadonlyMap<string, number> {
  return new Map([
    ...new RealEstateExtractorService().siteVersions(),
    ...new ProductExtractorService().siteVersions(),
  ]);
}

export function knownAdvertVersions(): ReadonlyMap<string, number> {
  return new Map(ADVERT_PLANS.map((plan) => [plan.domain, plan.reader.version]));
}

export async function runReprocessCli(
  args: string[],
  mongodb: MongoConfig,
  openStore: (config: MongoConfig) => ReprocessStore = createRawPageStore,
  log: (line: string) => void = console.log,
  sites: ReadonlyMap<string, number> = knownSiteVersions(),
  advertSites: ReadonlyMap<string, number> = knownAdvertVersions(),
): Promise<void> {
  const { site, all, dryRun, advert } = parseArgs(args);
  const versions = advert ? advertSites : sites;
  const currentVersion = versions.get(site);
  if (currentVersion === undefined) {
    throw new Error(`Unknown site: ${site}. Known sites: ${[...versions.keys()].sort().join(', ')}`);
  }

  const store = openStore(mongodb);
  try {
    if (dryRun) {
      const counts = await store.previewReprocess(site, currentVersion, all, advert ? { advert: true } : undefined);
      logSummary(site, currentVersion, counts, true, 0, log);
      return;
    }

    const { counts, marked } = await store.markForReprocess(
      site,
      currentVersion,
      all,
      advert ? { advert: true } : undefined,
    );
    logSummary(site, currentVersion, counts, false, marked, log);
  } finally {
    await store.close();
  }
}

function parseArgs(args: string[]): ReprocessArgs {
  let site: string | undefined;
  let all = false;
  let dryRun = false;
  let advert = false;

  for (const arg of args) {
    if (arg === '--all') all = true;
    else if (arg === '--dry-run') dryRun = true;
    else if (arg === '--advert') advert = true;
    else if (arg.startsWith('--')) throw new Error(`Unknown option: ${arg}`);
    else if (site !== undefined) {
      throw new Error('Pass one site at a time: npm run reprocess -- <site> [--all] [--dry-run] [--advert]');
    } else site = arg.toLowerCase();
  }

  if (!site) throw new Error('Usage: npm run reprocess -- <site> [--all] [--dry-run] [--advert]');
  return { site, all, dryRun, advert };
}

function logSummary(
  site: string,
  version: number,
  counts: ReprocessCount[],
  dryRun: boolean,
  marked: number,
  log: (line: string) => void,
): void {
  const mode = dryRun ? ', dry run' : '';
  log(`${site} (current parser version: ${version}${mode})`);
  for (const { state, parserVersion, count } of counts) {
    log(`${state}, parser version ${parserVersion ?? 'none'}: ${count}`);
  }
  const total = counts.reduce((sum, { count }) => sum + count, 0);
  if (dryRun) {
    log(`Total: ${total} pages would be marked for reprocessing (nothing changed).`);
  } else {
    log(`Total: ${marked} pages marked for reprocessing.`);
  }
}

async function main(): Promise<void> {
  const { CONFIG } = await import('./config');
  await runReprocessCli(process.argv.slice(2), CONFIG.mongodb);
}

if (require.main === module) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
