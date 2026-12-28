import sharp from 'sharp';
import type { ImageRules } from './make-copies';
import type { R2Bucket } from './r2-bucket';

export type BatchResult = 'passed' | 'failed';

export interface BatchToCheck {
  target: number;
  copyIds: string[];
  hadSiteRefusal: boolean;
}

export interface BatchCheckRules {
  images: Pick<ImageRules, 'sizes'>;
  minShare: number;
  ratioTolerance: number;
}

const FULL = 'full';
const WEBP = 'webp';

export async function checkBatch(
  bucket: Pick<R2Bucket, 'get'>,
  batch: BatchToCheck,
  rules: BatchCheckRules,
): Promise<BatchResult> {
  if (batch.hadSiteRefusal || batch.target <= 0) return 'failed';
  if (batch.copyIds.length / batch.target < rules.minShare) return 'failed';

  for (const copyId of batch.copyIds) {
    if (!(await checkCopy(bucket, copyId, rules))) return 'failed';
  }
  return 'passed';
}

async function checkCopy(
  bucket: Pick<R2Bucket, 'get'>,
  copyId: string,
  { images: { sizes }, ratioTolerance }: BatchCheckRules,
): Promise<boolean> {
  const full = await bucket.get(`${copyId}/${FULL}`);
  if (!full) return false;
  const fullSize = await readDimensions(full.bytes);
  if (!fullSize) return false;

  const fullRatio = fullSize.width / fullSize.height;
  for (const size of sizes) {
    const file = await bucket.get(`${copyId}/${size.width}.webp`);
    if (!file || file.bytes.length > size.maxBytes || !isWebpBytes(file.bytes)) return false;

    const dimensions = await readDimensions(file.bytes, WEBP);
    if (!dimensions) return false;
    if (dimensions.width > size.width || dimensions.width > fullSize.width) return false;

    const ratio = dimensions.width / dimensions.height;
    if (Math.abs(ratio - fullRatio) / fullRatio > ratioTolerance) return false;
  }
  return true;
}

async function readDimensions(
  bytes: Buffer,
  expectedFormat?: string,
): Promise<{ width: number; height: number } | undefined> {
  try {
    const { width, height, format } = await sharp(bytes, { limitInputPixels: false }).metadata();
    if (!width || !height || (expectedFormat && format !== expectedFormat)) return undefined;
    return { width, height };
  } catch {
    return undefined;
  }
}

function isWebpBytes(bytes: Buffer): boolean {
  return bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP';
}
