import { setTimeout as sleep } from 'node:timers/promises';
import type { Client } from '@libsql/client';
import { AdvertPageLoop } from './advert-pages/advert-page-loop';
import { AdvertPageService } from './advert-pages/advert-page.service';
import { advertPrefixUrl } from './advert-pages/plan';
import { ADVERT_PLANS, advertPlanOf } from './advert-pages/plans';
import { CONFIG } from './config';
import { PermissionCheck } from './permissions/permission-check';
import { arePhotosAllowed, readPermissionRecords } from './permissions/permitted-dates';
import { createRawPageStore } from './raw-pages/client';
import type { RawPageStore } from './raw-pages/raw-page-store';
import { logPagesWaitingOverADay } from './raw-pages/waiting-log';
import { createAlertChannel } from './services/alert-channel';
import { JobOutcomeService } from './services/job-outcome.service';
import { ListingPhotosService } from './services/listing-photos.service';
import { MatchPass } from './services/match-pass';
import { PageProcessor } from './services/page-processor';
import { PageRequester } from './services/page-requester';
import { normalizePhotos } from './services/photo-normalizer';
import { QueueListenerService } from './services/queue-listener.service';
import { RealEstateExtractorService } from './services/real-estate-extractor.service';
import { RunCheck } from './services/run-check';
import { startLoops } from './start-loops';
import { cardHashesOf, TursoAdvertPageStore } from './turso/advert-page-store';
import { createTursoClient } from './turso/client';
import { TursoCollectionStore } from './turso/collection-store';
import { TursoHomeStore } from './turso/home-store';
import { TursoMatchStore } from './turso/match-store';
import { assertMigrated } from './turso/migrate';
import { MIGRATIONS } from './turso/migrations';
import { TursoPermissionStore } from './turso/permission-store';
import { TursoPhotoStore } from './turso/photo-store';
import { TursoProductStore } from './turso/product-store';
import { TursoProjectPhotoStore } from './turso/project-photo-store';
import { TursoProjectStore } from './turso/project-store';
import { TursoRunStore } from './turso/run-store';

const SHUTDOWN_WAIT_MS = 10_000;
const STATS_INTERVAL_MS = 60 * 60 * 1000;

interface Running {
  permissionCheck?: PermissionCheck;
  rawPages?: RawPageStore;
  processor?: PageProcessor;
  queueListener?: QueueListenerService;
  advertPageLoop?: AdvertPageLoop;
  runCheck?: RunCheck;
  matchPass?: MatchPass;
}

async function main() {
  console.log('Starting Extracto Storage Service...');
  console.log(`Environment: ${CONFIG.nodeEnv}`);
  console.log(`Redis: ${CONFIG.redis.host}:${CONFIG.redis.port}`);

  const client = createTursoClient(CONFIG.turso);
  const running: Running = {};
  let stopping = false;

  const shutdown = async (signal: NodeJS.Signals) => {
    stopping = true;
    console.log(`${signal} received, shutting down...`);
    await cleanup(client, running);
    process.exit(0);
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);

  try {
    const rawPages = createRawPageStore(CONFIG.mongodb);
    running.rawPages = rawPages;
    await assertMigrated(client, MIGRATIONS);
    const photoStore = new TursoPhotoStore(client);
    const projectPhotoStore = new TursoProjectPhotoStore(client);
    const advertPageStore = new TursoAdvertPageStore(client);
    running.permissionCheck = new PermissionCheck(
      new TursoPermissionStore(client),
      [photoStore, projectPhotoStore],
      CONFIG.permissionRecordsPath,
      undefined,
      {
        plans: ADVERT_PLANS,
        advertPages: advertPageStore,
        purgeAdvert: (domain) => photoStore.purgeAdvert(domain),
      },
    );
    running.permissionCheck.start();

    const productStore = new TursoProductStore(client);
    const homeStore = new TursoHomeStore(client);
    const collectionStore = new TursoCollectionStore(client, CONFIG.collections);
    const pageRequester = new PageRequester(rawPages, CONFIG.fetchApi);
    const galleriesTo = (store: Pick<TursoPhotoStore, 'save'>) =>
      new ListingPhotosService(store, collectionStore, CONFIG.photos, CONFIG.permissionRecordsPath);
    const outcomes = new JobOutcomeService(
      productStore,
      homeStore,
      collectionStore,
      pageRequester,
      galleriesTo(photoStore),
      new TursoProjectStore(client),
      galleriesTo(projectPhotoStore),
      async (site, listings, galleries, parserVersion, observedAt) => {
        const plan = advertPlanOf(site);
        if (!plan) return;
        const { records, problem } = readPermissionRecords(CONFIG.permissionRecordsPath);
        const advertUrl = advertPrefixUrl(plan);
        const allowed = [observedAt, new Date()].every((moment) =>
          arePhotosAllowed(records, advertUrl, moment.toISOString().slice(0, 10))
        );
        if (problem !== undefined || !allowed) return;
        const normalized = normalizePhotos(galleries, {
          ...CONFIG.photos,
          hosts: CONFIG.photos.hosts[site] ?? [],
        });
        await advertPageStore.recordCards(cardHashesOf(listings, normalized.listings, parserVersion), observedAt);
      },
    );
    const advertOutcomes = new AdvertPageService(
      ADVERT_PLANS,
      advertPageStore,
      photoStore,
      CONFIG.photos,
      CONFIG.permissionRecordsPath,
      CONFIG.advertPages,
    );
    const processor = new PageProcessor(
      rawPages,
      outcomes,
      () => client.execute('SELECT 1'),
      advertOutcomes,
    );
    const queueListener = new QueueListenerService(
      outcomes,
      rawPages,
      () => processor.request(),
      advertOutcomes,
    );
    running.processor = processor;
    running.queueListener = queueListener;
    await startLoops(rawPages, CONFIG.mongodb.sizeCheckIntervalMs, processor, queueListener);
    if (stopping) return;

    running.advertPageLoop = new AdvertPageLoop(
      ADVERT_PLANS,
      advertPageStore,
      rawPages,
      pageRequester,
      CONFIG.permissionRecordsPath,
      CONFIG.advertPages,
    );
    running.advertPageLoop.start();

    setInterval(async () => {
      try {
        await queueListener.getQueueStats();
      } catch (error) {
        console.error('Failed to get queue stats:', error);
      }
    }, 30000);

    const logStoreStats = async () => {
      await logPagesWaitingOverADay(rawPages);
      try {
        console.log('Turso Stats (Products):', await productStore.getStats());
        console.log('Turso Stats (Homes):', await homeStore.getStats());
      } catch (error) {
        console.error('Failed to get Turso stats:', error);
      }
    };
    await logStoreStats();
    setInterval(logStoreStats, STATS_INTERVAL_MS);

    const closeAbandoned = async () => {
      try {
        const closed = await collectionStore.closeAbandoned(new Date());
        console.log(`Closed ${closed} abandoned collections`);
      } catch (error) {
        console.error('Failed to close abandoned collections:', error);
      }
    };
    await closeAbandoned();
    setInterval(closeAbandoned, CONFIG.collections.abandonedCheckIntervalMs);

    const sites = new RealEstateExtractorService();
    running.runCheck = new RunCheck(
      new TursoRunStore(client),
      createAlertChannel(CONFIG.telegramAlert),
      (search) => sites.realEstateSiteOf(search),
      CONFIG.runCheck,
    );
    running.runCheck.start();

    running.matchPass = new MatchPass(new TursoMatchStore(client), CONFIG.homeMatching);
    running.matchPass.start();

    console.log('Extracto Storage Service is running');
  } catch (error) {
    console.error('Fatal error:', error);
    await cleanup(client, running);
    process.exit(1);
  }
}

async function cleanup(client: Client, running: Running): Promise<void> {
  try {
    await Promise.race([stop(running), sleep(SHUTDOWN_WAIT_MS)]);
  } catch (error) {
    console.error('Error during cleanup:', error);
  } finally {
    client.close();
    console.log('Database client closed');
  }
}

async function stop({
  permissionCheck,
  rawPages,
  processor,
  queueListener,
  advertPageLoop,
  runCheck,
  matchPass,
}: Running): Promise<void> {
  await Promise.all([
    queueListener?.close(),
    processor?.stop(),
    advertPageLoop?.stop(),
    permissionCheck?.stop(),
    runCheck?.stop(),
    matchPass?.stop(),
  ]);
  await rawPages?.close();
}

main().catch((error) => {
  console.error('Unhandled error:', error);
  process.exit(1);
});
