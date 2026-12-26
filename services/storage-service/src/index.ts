import { setTimeout as sleep } from 'node:timers/promises';
import type { Client } from '@libsql/client';
import { CONFIG } from './config';
import { startPermissionCheck } from './permissions/permission-check';
import { JobOutcomeService } from './services/job-outcome.service';
import { QueueListenerService } from './services/queue-listener.service';
import { createTursoClient } from './turso/client';
import { TursoCollectionStore } from './turso/collection-store';
import { TursoHomeStore } from './turso/home-store';
import { assertMigrated } from './turso/migrate';
import { MIGRATIONS } from './turso/migrations';
import { TursoPermissionStore } from './turso/permission-store';
import { TursoProductStore } from './turso/product-store';

const SHUTDOWN_WAIT_MS = 10_000;
const STATS_INTERVAL_MS = 60 * 60 * 1000;

async function main() {
  console.log('Starting Extracto Storage Service...');
  console.log(`Environment: ${CONFIG.nodeEnv}`);
  console.log(`Redis: ${CONFIG.redis.host}:${CONFIG.redis.port}`);

  const client = createTursoClient(CONFIG.turso);
  let queueListener: QueueListenerService | undefined;
  let stopping = false;

  const shutdown = async (signal: NodeJS.Signals) => {
    stopping = true;
    console.log(`${signal} received, shutting down...`);
    await cleanup(client, queueListener);
    process.exit(0);
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);

  try {
    await assertMigrated(client, MIGRATIONS);
    void startPermissionCheck(
      new TursoPermissionStore(client),
      CONFIG.permissionRecordsPath,
      CONFIG.permissionCheckIntervalMs,
    );

    const productStore = new TursoProductStore(client);
    const homeStore = new TursoHomeStore(client);
    const outcomes = new JobOutcomeService(productStore, homeStore, new TursoCollectionStore(client));
    queueListener = new QueueListenerService(outcomes);
    await queueListener.start();
    if (stopping) return;

    setInterval(async () => {
      try {
        await queueListener?.getQueueStats();
      } catch (error) {
        console.error('Failed to get queue stats:', error);
      }
    }, 30000);

    const logStoreStats = async () => {
      try {
        console.log('Turso Stats (Products):', await productStore.getStats());
        console.log('Turso Stats (Homes):', await homeStore.getStats());
      } catch (error) {
        console.error('Failed to get Turso stats:', error);
      }
    };
    await logStoreStats();
    setInterval(logStoreStats, STATS_INTERVAL_MS);

    console.log('Extracto Storage Service is running');
  } catch (error) {
    console.error('Fatal error:', error);
    await cleanup(client, queueListener);
    process.exit(1);
  }
}

async function cleanup(client: Client, queueListener?: QueueListenerService): Promise<void> {
  try {
    await Promise.race([queueListener?.close(), sleep(SHUTDOWN_WAIT_MS)]);
  } catch (error) {
    console.error('Error during cleanup:', error);
  } finally {
    client.close();
    console.log('Database client closed');
  }
}

main().catch((error) => {
  console.error('Unhandled error:', error);
  process.exit(1);
});
