import sharp from 'sharp';

export const HASHED_FILE = '320.webp';

export interface PictureHash {
  phash: string;
  dhash: string;
}

export type PictureLook = PictureHash | 'plain' | 'unreadable';

const SIDE = 32;
const LOW_SIDE = 8;
const MIN_DEVIATION = 8;

const WAVES = Array.from({ length: LOW_SIDE }, (_, wave) =>
  Array.from({ length: SIDE }, (_, place) => Math.cos(((2 * place + 1) * wave * Math.PI) / (2 * SIDE))),
);

export async function lookOf(bytes: Buffer | undefined): Promise<PictureLook> {
  if (!bytes) return 'unreadable';
  try {
    return (await hashPicture(bytes)) ?? 'plain';
  } catch {
    return 'unreadable';
  }
}

export async function hashPicture(bytes: Buffer): Promise<PictureHash | undefined> {
  const grey = await sharp(bytes)
    .flatten({ background: 'white' })
    .greyscale()
    .resize(SIDE, SIDE, { fit: 'fill' })
    .raw()
    .toBuffer();
  if (deviation(grey) < MIN_DEVIATION) return undefined;
  return { phash: phashOf(grey), dhash: await dhashOf(grey) };
}

function phashOf(grey: Buffer): string {
  const rows = WAVES.map((wave) =>
    Array.from({ length: SIDE }, (_, x) => sum(wave, (cosine, y) => cosine * grey[y * SIDE + x])),
  );
  const waves = rows.flatMap((row) => WAVES.map((wave) => sum(wave, (cosine, x) => cosine * row[x])));
  const middle = [...waves].sort((a, b) => a - b)[waves.length / 2];
  return toHex(waves.map((strength) => strength > middle));
}

async function dhashOf(grey: Buffer): Promise<string> {
  const width = LOW_SIDE + 1;
  const small = await sharp(grey, { raw: { width: SIDE, height: SIDE, channels: 1 } })
    .resize(width, LOW_SIDE, { fit: 'fill' })
    .greyscale()
    .raw()
    .toBuffer();
  const places = Array.from(
    { length: LOW_SIDE * LOW_SIDE },
    (_, place) => Math.floor(place / LOW_SIDE) * width + (place % LOW_SIDE),
  );
  return toHex(places.map((place) => small[place + 1] > small[place]));
}

function deviation(grey: Buffer): number {
  const values = [...grey];
  const mean = sum(values, (value) => value) / values.length;
  return Math.sqrt(sum(values, (value) => (value - mean) ** 2) / values.length);
}

function sum(values: number[], of: (value: number, index: number) => number): number {
  return values.reduce((total, value, index) => total + of(value, index), 0);
}

function toHex(bits: boolean[]): string {
  const digits = bits.map((bit) => (bit ? '1' : '0')).join('');
  return BigInt(`0b${digits}`).toString(16).padStart(bits.length / 4, '0');
}
