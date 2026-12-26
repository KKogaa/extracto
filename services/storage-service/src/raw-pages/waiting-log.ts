import type { RawPageStore } from './raw-page-store';

const DAY_MS = 24 * 60 * 60 * 1000;

export async function logPagesWaitingOverADay(store: Pick<RawPageStore, 'countWaiting'>): Promise<void> {
  try {
    const count = await store.countWaiting(new Date(Date.now() - DAY_MS));
    console.log(`Raw pages waiting for more than a day: ${count}`);
  } catch (error) {
    console.error('Failed to count the waiting raw pages:', error);
  }
}
