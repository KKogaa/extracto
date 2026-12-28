const END_OF_IMAGE = 0xd9;
const START_OF_SCAN = 0xda;
const JFIF_WITHOUT_THUMBNAIL = 16;
const ADOBE_COLORS = 14;
const WEBP_HEADER = 12;
const CHUNK_HEADER = 8;

const DRAWING_MARKERS = new Set([
  0xc0, 0xc1, 0xc2, 0xc3, 0xc4, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcc, 0xcd, 0xce, 0xcf, 0xda, 0xdb, 0xdd,
]);

interface Segment {
  marker: number;
  content: Buffer;
  end: number;
}

export function isBareOriginal(bytes: Buffer, type: string): boolean {
  if (type === 'image/jpeg') return isBareJpeg(bytes);
  return type === 'image/webp' && isBareWebp(bytes);
}

function isBareJpeg(bytes: Buffer): boolean {
  for (let segment = segmentAt(bytes, 2); segment; segment = segmentAt(bytes, segment.end)) {
    if (segment.marker === END_OF_IMAGE) return segment.end === bytes.length;
    if (!isForDrawing(segment)) return false;
  }
  return false;
}

function segmentAt(bytes: Buffer, at: number): Segment | undefined {
  if (at + 2 > bytes.length || bytes[at] !== 0xff) return undefined;
  const marker = bytes[at + 1];
  if (marker === END_OF_IMAGE) return { marker, content: Buffer.alloc(0), end: at + 2 };
  if (at + 4 > bytes.length) return undefined;

  const end = at + 2 + bytes.readUInt16BE(at + 2);
  const content = bytes.subarray(at + 4, end);
  return { marker, content, end: marker === START_OF_SCAN ? endOfScan(bytes, end) : end };
}

function endOfScan(bytes: Buffer, from: number): number {
  for (let at = bytes.indexOf(0xff, from); at !== -1; at = bytes.indexOf(0xff, at + 1)) {
    if (!isInsideScan(bytes[at + 1])) return at;
  }
  return bytes.length;
}

function isInsideScan(next: number): boolean {
  return next === 0x00 || (next >= 0xd0 && next <= 0xd7);
}

function isForDrawing({ marker, content }: Segment): boolean {
  if (marker === 0xe0) return content.toString('latin1', 0, 5) === 'JFIF\0' && content.length === JFIF_WITHOUT_THUMBNAIL - 2;
  if (marker === 0xee) return content.toString('latin1', 0, 5) === 'Adobe' && content.length === ADOBE_COLORS - 2;
  return DRAWING_MARKERS.has(marker);
}

function isBareWebp(bytes: Buffer): boolean {
  if (bytes.length < WEBP_HEADER + CHUNK_HEADER) return false;
  const chunk = bytes.toString('latin1', WEBP_HEADER, WEBP_HEADER + 4);
  const size = bytes.readUInt32LE(WEBP_HEADER + 4);
  const end = WEBP_HEADER + CHUNK_HEADER + size + (size % 2);
  return ['VP8 ', 'VP8L'].includes(chunk) && end === bytes.length && bytes.readUInt32LE(4) === bytes.length - CHUNK_HEADER;
}