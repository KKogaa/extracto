import { setTimeout as sleep } from 'node:timers/promises';
import type { Client } from '@libsql/client';
import { CONFIG } from './config';
import { CopyPass } from './copies/copy-pass';
import { downloadPhoto } from './copies/download-photo';
import { missingR2Settings, R2Bucket } from './copies/r2-bucket';
import { createOperatorNotice } from './services/alert-channel';
import { createTursoClient } from './turso/client';
import { TursoCopyStore } from './turso/copy-store';
import { assertMigrated } from './turso/migrate';
import { MIGRATIONS } from './turso/migrations';

const { r2, download, ...settings } = CONFIG.photoCopies;

async function main() {
  const missing = missingR2Settings(r2);
  if (missing.length > 0) return stayOff(missing);

  const client = createTursoClient(CONFIG.turso);
  const copyPass = new CopyPass(
    {
      store: new TursoCopyStore(client),
      bucket: new R2Bucket(r2),
      download: (url, site) => downloadPhoto(url, CONFIG.photos.hosts[site] ?? [], download),
      notice: createOperatorNotice(CONFIG.telegramAlert),
      recordsPath: CONFIG.permissionRecordsPath,
    },
    settings,
  );
  onShutdown(() => cleanup(client, copyPass));

  await assertMigrated(client, MIGRATIONS);
  copyPass.start();
  console.log('Photo copies are on');
}

function stayOff(missing: string[]): void {
  const log = () => console.log(`Photo copies are off, not set: ${missing.join(', ')}`);
  onShutdown(async () => {});
  setInterval(log, settings.passIntervalMs);
  log();
}

function onShutdown(finish: () => Promise<void>): void {
  const shutdown = async (signal: NodeJS.Signals) => {
    console.log(`${signal} received, shutting down...`);
    await finish();
    process.exit(0);
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

async function cleanup(client: Client, copyPass: CopyPass): Promise<void> {
  await Promise.race([copyPass.stop(), sleep(settings.shutdownWaitMs)]);
  client.close();
}

main().catch((error) => {
  console.error('Photo copier error:', error);
  process.exit(1);
});
