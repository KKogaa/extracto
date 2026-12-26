import type { RawPageStore } from './raw-pages/raw-page-store';
import { startSizeCheck } from './raw-pages/size-check';
import type { PageProcessor } from './services/page-processor';
import type { QueueListenerService } from './services/queue-listener.service';

export async function startLoops(
  rawPages: Pick<RawPageStore, 'prepare' | 'deleteOverLimit' | 'isFull'>,
  sizeCheckIntervalMs: number,
  processor: Pick<PageProcessor, 'start'>,
  queueListener: Pick<QueueListenerService, 'start'>
): Promise<void> {
  await rawPages.prepare();
  await startSizeCheck(rawPages, sizeCheckIntervalMs);
  processor.start();
  await queueListener.start();
}
