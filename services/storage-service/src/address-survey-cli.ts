import { createRawPageStore, type MongoConfig } from './raw-pages/client';
import type { RawPageStore } from './raw-pages/raw-page-store';
import { createAddressSurvey, formatAddressSurvey } from './services/address-survey';
import { PROPERATI_CARD_SELECTOR } from './services/real-estate-strategies/properati.strategy';
import { LIST_PATH, ROOMMATES_PERU_CARD_SELECTOR } from './services/real-estate-strategies/roommates-peru.strategy';

export const DEFAULT_SURVEY_PAGES = 20;

interface SurveySite {
  cardSelector: string;
  isSearchPage(url: string): boolean;
}

const SITES: ReadonlyMap<string, SurveySite> = new Map<string, SurveySite>([
  ['properati.com.pe', { cardSelector: PROPERATI_CARD_SELECTOR, isSearchPage: () => true }],
  [
    'roommatesperu.com',
    { cardSelector: ROOMMATES_PERU_CARD_SELECTOR, isSearchPage: (url) => LIST_PATH.test(new URL(url).pathname) },
  ],
]);

export type AddressSurveyStore = Pick<RawPageStore, 'newest' | 'close'>;

const USAGE = surveyUsage('address-survey-cli');
const POSITIVE_INT = /^[1-9]\d*$/;

export async function runAddressSurveyCli(
  args: string[],
  mongodb: MongoConfig,
  openStore: (config: MongoConfig) => AddressSurveyStore = createRawPageStore,
  log: (line: string) => void = console.log,
): Promise<void> {
  const { domain, pages } = parseSurveyArgs(args, USAGE);
  const site = SITES.get(domain);
  if (!site) throw new Error(`Unknown site: ${domain}. Known sites: ${[...SITES.keys()].join(', ')}`);

  const store = openStore(mongodb);
  try {
    const survey = createAddressSurvey(site.cardSelector);
    let unreadable = 0;
    let otherPages = 0;

    for await (const page of store.newest(domain, pages)) {
      if (page.kind !== 'readable') unreadable++;
      else if (!site.isSearchPage(page.result.url)) otherPages++;
      else survey.addPage(page.result.html);
    }

    for (const line of formatAddressSurvey(domain, survey.report())) log(line);
    if (otherPages > 0) log(`Skipped ${otherPages} pages that aren't search pages.`);
    if (unreadable > 0) log(`Skipped ${unreadable} unreadable pages.`);
  } finally {
    await store.close();
  }
}

export function surveyUsage(cli: string): string {
  return `Usage: node dist/${cli}.js <domain> [--pages N]`;
}

export function parseSurveyArgs(args: string[], usage: string): { domain: string; pages: number } {
  const [domain, option, value, ...rest] = args;
  if (!domain || domain.startsWith('--') || rest.length > 0) throw new Error(usage);
  if (option === undefined) return { domain: domain.toLowerCase(), pages: DEFAULT_SURVEY_PAGES };
  if (option !== '--pages' || !value || !POSITIVE_INT.test(value)) throw new Error(usage);
  return { domain: domain.toLowerCase(), pages: Number(value) };
}

async function main(): Promise<void> {
  const { CONFIG } = await import('./config');
  await runAddressSurveyCli(process.argv.slice(2), CONFIG.mongodb);
}

if (require.main === module) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
