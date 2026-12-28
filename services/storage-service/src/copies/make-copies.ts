import sharp from 'sharp';
import { isBareOriginal } from './bare-original';
import type { DownloadedPhoto, Refusal } from './download-photo';

export interface CopyFile {
  name: string;
  bytes: Buffer;
  type: string;
}

interface SmallSize {
  width: number;
  maxBytes: number;
}

export interface ImageRules {
  maxSide: number;
  maxPixels: number;
  sizes: readonly SmallSize[];
  qualities: readonly number[];
  fullQuality: number;
}

const WEBP = 'image/webp';
const FULL = 'full';

sharp.concurrency(1);
sharp.cache(false);

export function copyFileNames({ sizes }: Pick<ImageRules, 'sizes'>): string[] {
  return [...sizes.map(smallName), FULL];
}

export async function makeCopies(photo: DownloadedPhoto, rules: ImageRules): Promise<CopyFile[] | Refusal> {
  try {
    const { width, height } = await sharp(photo.bytes, { limitInputPixels: false }).metadata();
    if (Math.max(width, height) > rules.maxSide || width * height > rules.maxPixels) return { refused: 'pixels' };

    const small = await makeSmallSizes(photo.bytes, rules);
    return small ? [...small, await makeFullSize(photo, rules.fullQuality)] : { refused: 'weight' };
  } catch {
    return { refused: 'unreadable' };
  }
}

async function makeSmallSizes(bytes: Buffer, { sizes, qualities }: ImageRules): Promise<CopyFile[] | undefined> {
  const files: CopyFile[] = [];
  for (const size of sizes) {
    const small = await makeSmallSize(bytes, size, qualities);
    if (!small) return undefined;
    files.push({ name: smallName(size), bytes: small, type: WEBP });
  }
  return files;
}

async function makeSmallSize(
  bytes: Buffer,
  { width, maxBytes }: SmallSize,
  qualities: readonly number[],
): Promise<Buffer | undefined> {
  for (const quality of qualities) {
    const small = await sharp(bytes)
      .autoOrient()
      .resize({ width, withoutEnlargement: true })
      .webp({ quality })
      .toBuffer();
    if (small.length <= maxBytes) return small;
  }
  return undefined;
}

async function makeFullSize({ bytes, type }: DownloadedPhoto, quality: number): Promise<CopyFile> {
  const compressed = await sharp(bytes).autoOrient().webp({ quality }).toBuffer();
  if (bytes.length < compressed.length && isBareOriginal(bytes, type)) return { name: FULL, bytes, type };
  return { name: FULL, bytes: compressed, type: WEBP };
}

function smallName({ width }: Pick<SmallSize, 'width'>): string {
  return `${width}.webp`;
}
