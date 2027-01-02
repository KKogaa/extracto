import type { TursoCopyStore } from '../turso/copy-store';
import { HASHED_FILE, lookOf, type PictureLook } from './picture-hash';
import type { R2Bucket } from './r2-bucket';

export interface HashCopiesParts {
  store: Pick<TursoCopyStore, 'copiesWithoutLook' | 'saveLooks'>;
  bucket: Pick<R2Bucket, 'get'>;
  oneAtATime: (work: () => Promise<PictureLook>) => Promise<PictureLook>;
  isStopped: () => boolean;
}

const COPIES_PER_WRITE = 50;

export async function hashStoredCopies(parts: HashCopiesParts, most: number): Promise<void> {
  try {
    const copyIds = await parts.store.copiesWithoutLook(most);
    let hashed = 0;
    for (let from = 0; from < copyIds.length && !parts.isStopped(); from += COPIES_PER_WRITE) {
      hashed += await hashSome(parts, copyIds.slice(from, from + COPIES_PER_WRITE));
    }
    if (hashed > 0) console.log(JSON.stringify({ event: 'picture_hashes', hashed }));
  } catch (error) {
    console.error('Stored copies are hashed again at the next pass:', error instanceof Error ? error.message : error);
  }
}

async function hashSome({ store, bucket, oneAtATime }: HashCopiesParts, copyIds: string[]): Promise<number> {
  const looks = [];
  for (const copyId of copyIds) {
    const file = await bucket.get(`${copyId}/${HASHED_FILE}`);
    looks.push({ copyId, look: await oneAtATime(() => lookOf(file?.bytes)) });
  }
  await store.saveLooks(looks);
  return looks.length;
}
