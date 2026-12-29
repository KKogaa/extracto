import { load } from 'cheerio';
import type { AdvertPlan } from './advert-pages/plan';
import { advertPlanOf } from './advert-pages/plans';
import { createRawPageStore, type MongoConfig } from './raw-pages/client';
import type { RawPageStore } from './raw-pages/raw-page-store';
import { formatAdvertSurvey, minMedianMax, surveyAdvertPages, type AdvertSurveyPage } from './services/advert-survey';
import { createTursoClient } from './turso/client';
import { TursoAdvertPageStore } from './turso/advert-page-store';

type Command = 'survey' | 'status' | 'start' | 'stop';
const COMMANDS = new Set<string>(['survey', 'status', 'start', 'stop']);

export interface AdvertCliDeps {
  findPlan(domain: string): AdvertPlan | undefined;
  openRawPages(): Pick<RawPageStore, 'newest' | 'markForReprocess' | 'close'>;
  openAdvertStore(): {
    store: Pick<TursoAdvertPageStore, 'site' | 'ensureSite' | 'setSiteState' | 'stopSite' | 'stats'>;
    close(): void;
  };
  surveyLimit: number;
  now(): Date;
  log(line: string): void;
}

export async function runAdvertPagesCli(args: string[], deps: AdvertCliDeps): Promise<void> {
  const [command, rawDomain] = args;
  if (!command || !COMMANDS.has(command) || !rawDomain || args.length !== 2) {
    throw new Error('Usage: node dist/advert-pages-cli.js <survey|status|start|stop> <domain>');
  }
  const domain = rawDomain.toLowerCase();
  const plan = deps.findPlan(domain);
  if (!plan) throw new Error(`No advert plan for ${domain}`);

  const day = deps.now().toISOString().slice(0, 10);
  if (command === 'survey') {
    await runSurvey(domain, deps);
    return;
  }
  if (command === 'status') {
    await runStatus(plan, day, deps);
    return;
  }
  if (command === 'start') {
    await runStart(plan, day, deps);
    return;
  }
  await runStop(domain, day, deps);
}

async function runSurvey(domain: string, deps: AdvertCliDeps): Promise<void> {
  const rawPages = deps.openRawPages();
  try {
    const pages: AdvertSurveyPage[] = [];
    for await (const entry of rawPages.newest(domain, deps.surveyLimit, { advert: true })) {
      if (entry.kind === 'readable') {
        pages.push({ url: entry.result.url, html: entry.result.html, compressedSize: entry.compressedSize });
      }
    }
    for (const line of formatAdvertSurvey(surveyAdvertPages(domain, pages))) deps.log(line);
  } finally {
    await rawPages.close();
  }
}

async function runStatus(plan: AdvertPlan, day: string, deps: AdvertCliDeps): Promise<void> {
  const { store, close } = deps.openAdvertStore();
  try {
    const site = (await store.site(plan.domain)) ?? (await store.ensureSite(plan.domain, day));
    const stats = await store.stats(plan.domain);
    const openedToday = site.day === day ? site.opened : 0;
    const summary = minMedianMax(stats.photoCounts);
    deps.log(`${plan.domain}: state=${site.state}${site.reason ? ` reason=${site.reason}` : ''}`);
    deps.log(`opened today: ${openedToday} (batch: ${site.openedInBatch})`);
    deps.log(`adverts: read=${stats.read} waiting=${stats.waiting} failed=${stats.failed}`);
    deps.log(
      summary
        ? `photos per advert: min=${summary.min} median=${summary.median} max=${summary.max}`
        : 'photos per advert: (none)'
    );

    if (site.state === 'proving') {
      await logProvingReaderCheck(plan, deps);
    }
  } finally {
    close();
  }
}

async function logProvingReaderCheck(plan: AdvertPlan, deps: AdvertCliDeps): Promise<void> {
  const rawPages = deps.openRawPages();
  try {
    let seen = 0;
    let recognised = 0;
    const counts: number[] = [];
    for await (const entry of rawPages.newest(plan.domain, deps.surveyLimit, { advert: true })) {
      if (entry.kind !== 'readable') continue;
      seen++;
      const facts = plan.reader.read(load(entry.result.html), entry.result.url);
      if (!facts) continue;
      recognised++;
      counts.push(facts.photos.length);
    }
    const summary = minMedianMax(counts);
    deps.log(
      `proving reader v${plan.reader.version}: recognised ${recognised}/${seen}` +
        (summary ? ` (photos: min=${summary.min} median=${summary.median} max=${summary.max})` : '')
    );
  } finally {
    await rawPages.close();
  }
}

async function runStart(plan: AdvertPlan, day: string, deps: AdvertCliDeps): Promise<void> {
  const { store, close } = deps.openAdvertStore();
  try {
    await store.setSiteState(plan.domain, 'running', null, day);
  } finally {
    close();
  }
  const rawPages = deps.openRawPages();
  try {
    const { marked } = await rawPages.markForReprocess(plan.domain, plan.reader.version, true, { advert: true });
    deps.log(`${plan.domain}: state=running, marked ${marked} stored advert pages for reprocessing`);
  } finally {
    await rawPages.close();
  }
}

async function runStop(domain: string, day: string, deps: AdvertCliDeps): Promise<void> {
  const { store, close } = deps.openAdvertStore();
  try {
    await store.stopSite(domain, 'stopped_by_cli', day);
    deps.log(`${domain}: state=stopped`);
  } finally {
    close();
  }
}

async function main(): Promise<void> {
  const { CONFIG } = await import('./config');
  await runAdvertPagesCli(process.argv.slice(2), {
    findPlan: advertPlanOf,
    openRawPages: () => createRawPageStore(CONFIG.mongodb as MongoConfig),
    openAdvertStore: () => {
      const client = createTursoClient(CONFIG.turso);
      return { store: new TursoAdvertPageStore(client), close: () => client.close() };
    },
    surveyLimit: CONFIG.advertPages.surveyLimit,
    now: () => new Date(),
    log: console.log,
  });
}

if (require.main === module) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
