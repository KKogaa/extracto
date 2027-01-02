import { createHash } from 'node:crypto';
import type {
  ListingGallery,
  Photo,
  PhotoCandidate,
  PhotoReading,
  PhotoSize,
} from '../types/listing-photos.types';

export interface PhotoRules {
  hosts: readonly string[];
  maxPerListing: number;
  maxUrlLength: number;
}

interface MeasuredPhoto extends Photo {
  width: number;
  density: number;
}

const CONTACT_FIELD = /^(?:phone|tel|cel|whatsapp)/i;
const CONTACT = /@(?![23]x(?![a-z0-9]))|\+\d{8}|(?:^|[^a-z0-9-])(?:wa\.me|wa\.link|whatsapp\.com|t\.me|goo\.gl)(?![a-z0-9-])/i;
const NOT_A_PHOTO = /\.(?:svg|gif)$/i;
const PHOTO_FILE = /\.(?:jpe?g|png|webp|avif)$/i;
const WILDCARD = '*.';

const SIZE_FOLDER = /\/(\d+)x\d+(?=\/)/;
const SIZE_SUFFIX = /[-_](\d+)x\d+(?=\.[a-z0-9]+$)/i;
const DENSITY_SUFFIX = /@(\d)x(?=\.[a-z0-9]+$)/i;
const WIDTH_FIELDS = ['w', 'width'];
const SIZE_FIELDS = new Set([...WIDTH_FIELDS, 'h', 'height', 'q', 'quality', 'fit', 'dpr']);

export function normalizePhotos(galleries: ListingGallery[], rules: PhotoRules): PhotoReading {
  const read = galleries.map(({ listing, images }) => ({ listing, ...normalizeGallery(images, rules) }));
  return {
    listings: read.map(({ listing, photos }) => ({ listing, photos })),
    dropped: countReasons(read.flatMap(({ dropped }) => dropped)),
  };
}

function normalizeGallery(images: PhotoCandidate[], rules: PhotoRules): { photos: Photo[]; dropped: string[] } {
  const photosByKey = new Map<string, MeasuredPhoto>();
  const reasonsByKey = new Map<string, string>();

  for (const { sizes, sizelessUrl } of images) {
    const passing = sizes
      .filter(({ url }) => whyDropped(url, rules) === null)
      .map((size) => measure(size, sizelessUrl));
    if (passing.length === 0) {
      const [{ url }] = sizes;
      reasonsByKey.set(photoKey(sizelessUrl ?? url), whyDropped(url, rules) ?? '');
      continue;
    }
    const photo = passing.reduce(largest);
    const earlier = photosByKey.get(photo.key);
    photosByKey.set(photo.key, earlier ? largest(earlier, photo) : photo);
  }

  const photos = [...photosByKey.values()].map(({ key, url }) => ({ key, url }));
  return {
    photos: photos.slice(0, rules.maxPerListing),
    dropped: [
      ...[...reasonsByKey].filter(([key]) => !photosByKey.has(key)).map(([, reason]) => reason),
      ...photos.slice(rules.maxPerListing).map(() => `over ${rules.maxPerListing}`),
    ],
  };
}

function whyDropped(address: string, { hosts, maxUrlLength }: PhotoRules): string | null {
  if (!URL.canParse(address)) return 'not https';
  const url = new URL(address);
  if (url.protocol !== 'https:') return 'not https';
  if (address.length > maxUrlLength) return 'too long';
  if (holdsContact(url)) return 'login or contact';
  if (NOT_A_PHOTO.test(url.pathname)) return 'not a photo file';
  return url.port === '' && hosts.some((host) => isHost(url.hostname, host)) ? null : 'host not expected';
}

function holdsContact(url: URL): boolean {
  if (url.username || url.password) return true;
  if ([...url.searchParams.keys()].some((field) => CONTACT_FIELD.test(field))) return true;
  return CONTACT.test(decodeAscii(url.href));
}

function decodeAscii(address: string): string {
  return address.replace(/%([2-7][0-9a-f])/gi, (_, code) => String.fromCharCode(parseInt(code, 16)));
}

function isHost(hostname: string, expected: string): boolean {
  if (!expected.startsWith(WILDCARD)) return hostname === expected;
  const [, ...parent] = hostname.split('.');
  return parent.join('.') === expected.slice(WILDCARD.length);
}

function measure({ url, width, density }: PhotoSize, sizelessUrl = url): MeasuredPhoto {
  const { pathname, searchParams } = new URL(url);
  const stated =
    width ??
    pathname.match(SIZE_SUFFIX)?.[1] ??
    pathname.match(SIZE_FOLDER)?.[1] ??
    WIDTH_FIELDS.map((field) => searchParams.get(field)).find((value) => value !== null);
  return {
    key: photoKey(sizelessUrl),
    url,
    width: Number(stated) || 0,
    density: density ?? Number(pathname.match(DENSITY_SUFFIX)?.[1] ?? 1),
  };
}

function largest(first: MeasuredPhoto, other: MeasuredPhoto): MeasuredPhoto {
  const isLarger = other.width === first.width ? other.density > first.density : other.width > first.width;
  return isLarger ? other : first;
}

function photoKey(address: string): string {
  return createHash('sha256').update(withoutSize(address)).digest('hex');
}

function withoutSize(address: string): string {
  if (!URL.canParse(address)) return address;
  const { pathname, searchParams } = new URL(address);
  const path = pathname.replace(SIZE_FOLDER, '').replace(SIZE_SUFFIX, '').replace(DENSITY_SUFFIX, '');
  if (PHOTO_FILE.test(path)) return path;

  const fields = [...searchParams].filter(([field]) => !SIZE_FIELDS.has(field.toLowerCase()));
  return `${path}?${new URLSearchParams(fields)}`;
}

function countReasons(reasons: string[]): { reason: string; count: number }[] {
  const counts = new Map<string, number>();
  for (const reason of reasons) counts.set(reason, (counts.get(reason) ?? 0) + 1);
  return [...counts].map(([reason, count]) => ({ reason, count }));
}
