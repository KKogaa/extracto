import type { RawPageStore } from './raw-page-store';

type LimitedStore = Pick<RawPageStore, 'deleteOverLimit' | 'isFull'>;

export async function startSizeCheck(store: LimitedStore, intervalMs: number): Promise<void> {
  await checkSize(store);
  setInterval(() => checkSize(store), intervalMs);
}

export async function checkSize(store: LimitedStore): Promise<void> {
  try {
    const deleted = await store.deleteOverLimit();
    if (deleted > 0) console.log(`Raw pages over the size limit: deleted the ${deleted} oldest processed`);
    if (store.isFull) console.warn('Raw page store is full: only waiting pages are left, and the size limit never deletes those');
  } catch (error) {
    console.error('Raw page size check failed:', error);
  }
}
