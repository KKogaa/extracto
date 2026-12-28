import type { OperatorNotice } from '../services/alert-channel';
import type { TursoCopyStore } from '../turso/copy-store';
import type { StoredCopy } from './plan-pass';
import type { R2Bucket } from './r2-bucket';
import { tellOperator } from './tell-operator';

export interface CopyDeleterSettings {
  deletesAtOnce: number;
  orphanAgeMs: number;
  maxOrphans: number;
}

export interface CopyDeleterParts {
  store: Pick<TursoCopyStore, 'markDeleting' | 'forget' | 'copyIds'>;
  bucket: Pick<R2Bucket, 'delete' | 'list'>;
  notice: OperatorNotice;
  fileNames: string[];
  isStopped: () => boolean;
}

export class CopyDeleter {
  constructor(
    private readonly parts: CopyDeleterParts,
    private readonly settings: CopyDeleterSettings,
  ) {}

  async deleteCopies(copies: StoredCopy[], now: Date): Promise<number> {
    if (copies.length === 0) return 0;

    await this.parts.store.markDeleting(copies.map(({ copyId }) => copyId), now);
    const deleted = await this.deleteEach('photo_copy_deletions', copies, this.parts.fileNames.length, (copy) =>
      this.deleteCopy(copy),
    );
    return deleted.reduce((total, { bytes }) => total + bytes, 0);
  }

  async deleteOrphans(now: Date): Promise<void> {
    const { store, bucket, notice } = this.parts;
    const { orphanAgeMs, maxOrphans } = this.settings;
    const files = await bucket.list();
    const copyIds = new Set(await store.copyIds());
    const orphans = files.filter(
      ({ name, storedAt }) => storedAt.getTime() < now.getTime() - orphanAgeMs && !copyIds.has(name.split('/')[0]),
    );
    if (orphans.length > maxOrphans) {
      const found = `${orphans.length} files in the photo bucket belong to no copy in the database`;
      return tellOperator(notice, `Extracto deleted none of them: ${found}. Check that it uses the right database`);
    }
    await this.deleteEach('photo_orphan_deletions', orphans, 1, ({ name }) => bucket.delete(name));
  }

  private async deleteCopy({ copyId }: StoredCopy): Promise<void> {
    for (const name of this.parts.fileNames) await this.parts.bucket.delete(`${copyId}/${name}`);
    await this.parts.store.forget(copyId);
  }

  private async deleteEach<Item>(
    event: string,
    items: Item[],
    filesOfEach: number,
    remove: (item: Item) => Promise<void>,
  ): Promise<Item[]> {
    const queue = items.values();
    const deleted: Item[] = [];
    const lanes = await Promise.allSettled(
      Array.from({ length: this.settings.deletesAtOnce }, () => this.deleteInTurn(queue, remove, deleted)),
    );
    const waitingFiles = (items.length - deleted.length) * filesOfEach;
    console.log(JSON.stringify({ event, deletedFiles: deleted.length * filesOfEach, waitingFiles }));

    const failed = lanes.find((lane) => lane.status === 'rejected');
    if (failed) throw failed.reason;
    return deleted;
  }

  private async deleteInTurn<Item>(
    queue: Iterable<Item>,
    remove: (item: Item) => Promise<void>,
    deleted: Item[],
  ): Promise<void> {
    for (const item of queue) {
      if (this.parts.isStopped()) return;
      await remove(item);
      deleted.push(item);
    }
  }
}
