import { parseSurveyArgs, surveyUsage } from './address-survey-cli';
import { createRawPageStore, type MongoConfig } from './raw-pages/client';
import type { RawPageStore } from './raw-pages/raw-page-store';
import { createCoordinateSurvey, formatCoordinateSurvey, type SurveySite } from './services/coordinate-survey';
import { idFromLink, POSTING_CARD_SELECTOR } from './services/real-estate-strategies/posting-card.strategy';
import { PROPERATI_CARD_SELECTOR } from './services/real-estate-strategies/properati.strategy';
import { LIST_PATH, LISTING_PATH } from './services/real-estate-strategies/roommates-peru.strategy';
import { COMPARE_ID, DISTRICT_PATH, ROOMVER_CARD_SELECTOR } from './services/real-estate-strategies/roomver.strategy';

interface StoredSite extends SurveySite {
  isSearchPage(url: string): boolean;
}

const POSTING_SITE: StoredSite = {
  cardSelector: POSTING_CARD_SELECTOR,
  advertIds: (card) => [card.attr('data-id'), card.attr('data-to-posting')],
  idInLink: (link) => idFromLink(link.href),
  isSearchPage: () => true,
};

const SITES: ReadonlyMap<string, StoredSite> = new Map<string, StoredSite>([
  ['urbania.pe', POSTING_SITE],
  ['adondevivir.com', POSTING_SITE],
  [
    'properati.com.pe',
    {
      cardSelector: PROPERATI_CARD_SELECTOR,
      advertIds: (card) => [card.attr('data-idanuncio'), card.attr('data-url')],
      idInLink: () => undefined,
      isSearchPage: () => true,
    },
  ],
  [
    'roomver.com',
    {
      cardSelector: ROOMVER_CARD_SELECTOR,
      advertIds: (card) => [
        card.find('a.homey_compare').attr('class')?.match(COMPARE_ID)?.[1],
        card.find('h2.title a').attr('href'),
      ],
      idInLink: () => undefined,
      isSearchPage: (url) => DISTRICT_PATH.test(new URL(url).pathname),
    },
  ],
  [
    'roommatesperu.com',
    {
      cardSelector: 'a.card[href*="/habitacion/"]',
      advertIds: (card) => [card.attr('href')],
      idInLink: ({ pathname }) => pathname.match(LISTING_PATH)?.[2],
      isSearchPage: (url) => LIST_PATH.test(new URL(url).pathname),
    },
  ],
]);

export type CoordinateSurveyStore = Pick<RawPageStore, 'newest' | 'close'>;

const USAGE = surveyUsage('coordinate-survey-cli');

export async function runCoordinateSurveyCli(
  args: string[],
  mongodb: MongoConfig,
  openStore: (config: MongoConfig) => CoordinateSurveyStore = createRawPageStore,
  log: (line: string) => void = console.log,
): Promise<void> {
  const { domain, pages } = parseSurveyArgs(args, USAGE);
  const site = SITES.get(domain);
  if (!site) throw new Error(`Unknown site: ${domain}. Known sites: ${[...SITES.keys()].join(', ')}`);

  const store = openStore(mongodb);
  try {
    const survey = createCoordinateSurvey(site);
    let unreadable = 0;
    let otherPages = 0;

    for await (const page of store.newest(domain, pages)) {
      if (page.kind !== 'readable') unreadable++;
      else if (!site.isSearchPage(page.result.url)) otherPages++;
      else survey.addPage(page.result.html);
    }

    for (const line of formatCoordinateSurvey(domain, survey.report())) log(line);
    if (otherPages > 0) log(`Skipped ${otherPages} pages that aren't search pages.`);
    if (unreadable > 0) log(`Skipped ${unreadable} unreadable pages.`);
  } finally {
    await store.close();
  }
}

async function main(): Promise<void> {
  const { CONFIG } = await import('./config');
  await runCoordinateSurveyCli(process.argv.slice(2), CONFIG.mongodb);
}

if (require.main === module) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
