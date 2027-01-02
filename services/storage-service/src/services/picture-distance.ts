import type { PictureHash } from '../copies/picture-hash';

export interface NearPictures {
  a: number;
  b: number;
  distance: number;
}

const WORDS = 4;

export function distanceBetween(a: PictureHash, b: PictureHash): number {
  return distanceAt(wordsOf([a, b]), 0, 1);
}

export function findNear(hashes: PictureHash[], most: number): NearPictures[] {
  const words = wordsOf(hashes);
  return hashes.flatMap((_, a) => findNearAfter(words, a, most));
}

function findNearAfter(words: Uint32Array, a: number, most: number): NearPictures[] {
  const near: NearPictures[] = [];
  const firstWord = words[a * WORDS];
  for (let b = a + 1; b < words.length / WORDS; b += 1) {
    if (differentBits(firstWord, words[b * WORDS]) > most) continue;
    const distance = distanceAt(words, a, b);
    if (distance <= most) near.push({ a, b, distance });
  }
  return near;
}

function wordsOf(hashes: PictureHash[]): Uint32Array {
  return Uint32Array.from(
    hashes.flatMap(({ phash, dhash }) => [phash, dhash].flatMap((hash) => [hash.slice(0, 8), hash.slice(8)])),
    (half) => parseInt(half, 16),
  );
}

function distanceAt(words: Uint32Array, a: number, b: number): number {
  const [i, j] = [a * WORDS, b * WORDS];
  return Math.max(
    differentBits(words[i], words[j]) + differentBits(words[i + 1], words[j + 1]),
    differentBits(words[i + 2], words[j + 2]) + differentBits(words[i + 3], words[j + 3]),
  );
}

function differentBits(a: number, b: number): number {
  let bits = a ^ b;
  bits -= (bits >>> 1) & 0x55555555;
  bits = (bits & 0x33333333) + ((bits >>> 2) & 0x33333333);
  return Math.imul((bits + (bits >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24;
}
