import type { PictureHash } from '../copies/picture-hash';
import { FILE_ON_HOST, homesOfPictures, type HomesById, type PictureHomes, type PictureUse } from './match-homes';
import { findNear, type NearPictures } from './picture-distance';

export const SAME_LOOK_BITS = 6;
export const MEASURED_BITS = 12;

export interface LookUse extends PictureUse {
  hash: PictureHash | null;
}

export type HashedUse = PictureUse & { hash: PictureHash };

export interface SamePictures {
  pictures: PictureHomes[];
  near: NearPictures[];
  usesByLook: HashedUse[][];
  pictureOf: (use: PictureUse) => string;
}

export function findSamePictures(files: PictureUse[], looks: LookUse[], homesById: HomesById): SamePictures {
  const plain = new Set(looks.filter(({ hash }) => !hash).map(FILE_ON_HOST));
  const uses = [...files, ...looks].filter((use) => !plain.has(FILE_ON_HOST(use)));
  const hashed = looks.filter((use): use is HashedUse => use.hash !== null && !plain.has(FILE_ON_HOST(use)));
  const usesByLook = groupBy(hashed, lookKey);
  const near = findNear(usesByLook.map(([{ hash }]) => hash), MEASURED_BITS);

  const same = new SameThings();
  for (const use of hashed) same.unite(FILE_ON_HOST(use), lookKey(use));
  for (const { a, b, distance } of near) {
    if (distance <= SAME_LOOK_BITS) same.unite(lookKey(usesByLook[a][0]), lookKey(usesByLook[b][0]));
  }

  const identityOf = (use: PictureUse) => same.nameOf(FILE_ON_HOST(use));
  const pictureOf = (use: PictureUse) => `${use.offer} ${identityOf(use)}`;
  return { pictures: homesOfPictures(uses, homesById, identityOf), near, usesByLook, pictureOf };
}

export function groupBy<Item>(items: Item[], keyOf: (item: Item) => string): Item[][] {
  const groups = new Map<string, Item[]>();
  for (const item of items) {
    const group = groups.get(keyOf(item));
    if (group) group.push(item);
    else groups.set(keyOf(item), [item]);
  }
  return [...groups.values()];
}

function lookKey({ hash: { phash, dhash } }: HashedUse): string {
  return `look ${phash} ${dhash}`;
}

class SameThings {
  private readonly parents = new Map<string, string>();

  nameOf(thing: string): string {
    let name = thing;
    for (let parent = this.parents.get(name); parent !== undefined; parent = this.parents.get(name)) name = parent;
    return name;
  }

  unite(one: string, other: string): void {
    const [a, b] = [this.nameOf(one), this.nameOf(other)];
    if (a !== b) this.parents.set(a, b);
  }
}
