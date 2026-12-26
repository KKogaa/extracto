import { createRawPageStore, type MongoConfig } from './raw-pages/client';
import type { RawPageStore } from './raw-pages/raw-page-store';
import { formatPhotoSurvey, surveyPhotos, type SurveyPage } from './services/photo-survey';
import { POSTING_CARD_SELECTOR } from './services/real-estate-strategies/posting-card.strategy';
import { PROPERATI_CARD_SELECTOR } from './services/real-estate-strategies/properati.strategy';
import { ROOMMATES_PERU_CARD_SELECTOR } from './services/real-estate-strategies/roommates-peru.strategy';
import { ROOMVER_CARD_SELECTOR } from './services/real-estate-strategies/roomver.strategy';

export const DEFAULT_SURVEY_PAGES = 20;

export const SURVEY_CARD_SELECTORS: ReadonlyMap<string, string | null> = new Map([
  ['urbania.pe', POSTING_CARD_SELECTOR],
  ['adondevivir.com', POSTING_CARD_SELECTOR],
  ['properati.com.pe', PROPERATI_CARD_SELECTOR],
  ['roommatesperu.com', ROOMMATES_PERU_CARD_SELECTOR],
  ['roomver.com', ROOMVER_CARD_SELECTOR],
  ['nexoinmobiliario.pe', null],
]);

export type PhotoSurveyStore = Pick<RawPageStore, 'newest' | 'close'>;

interface PhotoSurveyArgs {
  site: string;
  pages: number;
}

const POSITIVE_INT = /^[1-9]\d*$/;

export async function runPhotoSurveyCli(
  args: string[],
  mongodb: MongoConfig,
  openStore: (config: MongoConfig) => PhotoSurveyStore = createRawPageStore,
  log: (line: string) => void = console.log,
  selectors: ReadonlyMap<string, string | null> = SURVEY_CARD_SELECTORS,
): Promise<void> {
  const { site, pages } = parseArgs(args);
  if (!selectors.has(site)) {
    throw new Error(`Unknown site: ${site}. Known sites: ${[...selectors.keys()].sort().join(', ')}`);
  }

  const cardSelector = selectors.get(site) ?? null;
  const store = openStore(mongodb);
  try {
    const stored = await store.newest(site, pages);
    const readable: SurveyPage[] = [];
    let unreadable = 0;

    for (const page of stored) {
      if (page.kind === 'readable') readable.push({ url: page.result.url, html: page.result.html });
      else unreadable++;
    }

    const report = surveyPhotos(site, readable, cardSelector);
    for (const line of formatPhotoSurvey(report)) {
      log(line);
    }
    if (unreadable > 0) log(`Skipped ${unreadable} unreadable pages.`);
  } finally {
    await store.close();
  }
}

function parseArgs(args: string[]): PhotoSurveyArgs {
  let site: string | undefined;
  let pages = DEFAULT_SURVEY_PAGES;

  for (let index = 0; index < args.length; index++) {
    const arg = args[index];
    if (arg === '--pages') {
      const value = args[index + 1];
      if (!value || !POSITIVE_INT.test(value)) {
        throw new Error('Option --pages expects a positive integer.');
      }
      pages = Number(value);
      index++;
    } else if (arg.startsWith('--')) {
      throw new Error(`Unknown option: ${arg}`);
    } else if (site !== undefined) {
      throw new Error('Pass one site at a time: node dist/photo-survey-cli.js <domain> [--pages N]');
    } else {
      site = arg.toLowerCase();
    }
  }

  if (!site) throw new Error('Usage: node dist/photo-survey-cli.js <domain> [--pages N]');
  return { site, pages };
}

async function main(): Promise<void> {
  const { CONFIG } = await import('./config');
  await runPhotoSurveyCli(process.argv.slice(2), CONFIG.mongodb);
}

if (require.main === module) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
