import type { CheerioAPI } from 'cheerio';
import type { PhotoCandidate, PhotoSize } from '../types/listing-photos.types';

type Selection = ReturnType<CheerioAPI>;
type Attributes = Record<string, string | undefined>;

const LAZY_ATTRIBUTES = ['data-src', 'data-lazy', 'data-original'];
const SRCSET_ENTRY = /([^\s,]\S*[^\s,])(?:\s+([^,]*))?(?:,|$)/g;
const WIDTH = /(?:^|\s)(\d+)w(?:\s|$)/;
const DENSITY = /(?:^|\s)(\d+(?:\.\d+)?)x(?:\s|$)/;
const PLACEHOLDER = /^data:/i;

export function readGallery($: CheerioAPI, images: Selection, pageUrl: string): PhotoCandidate[] {
  return images.toArray().flatMap((element) => {
    const image = $(element);
    const sources = image.parent('picture').children('source').toArray();
    const written = [element, ...sources].flatMap((each) => readElement($(each).attr() ?? {}));
    return toCandidate(written, pageUrl);
  });
}

export function readStructuredImages(image: unknown, pageUrl: string): PhotoCandidate[] {
  return [image].flat().flatMap((each) => {
    const address = addressOf(each);
    return typeof address === 'string' ? toCandidate([{ url: address }], pageUrl) : [];
  });
}

function addressOf(image: unknown): unknown {
  if (typeof image !== 'object' || image === null) return image;
  const { contentUrl, url } = image as Record<string, unknown>;
  return contentUrl ?? url;
}

function readElement(attributes: Attributes): PhotoSize[] {
  const lazy = LAZY_ATTRIBUTES.flatMap((name) => attributes[name] ?? []);
  const addresses = lazy.length > 0 ? lazy : [attributes.src ?? ''];
  return [
    ...readSrcset(attributes['data-srcset'] ?? attributes.srcset ?? ''),
    ...addresses.map((url) => ({ url })),
  ];
}

function readSrcset(srcset: string): PhotoSize[] {
  return [...srcset.matchAll(SRCSET_ENTRY)].map(([, url, descriptor = '']) => {
    const width = descriptor.match(WIDTH)?.[1];
    const density = descriptor.match(DENSITY)?.[1];
    return { url, ...(width && { width: Number(width) }), ...(density && { density: Number(density) }) };
  });
}

function toCandidate(written: PhotoSize[], pageUrl: string): PhotoCandidate[] {
  const sizes = written
    .map((size) => ({ ...size, url: size.url.trim() }))
    .filter(({ url }) => url !== '' && !PLACEHOLDER.test(url))
    .map((size) => ({ ...size, url: URL.canParse(size.url, pageUrl) ? new URL(size.url, pageUrl).href : size.url }));
  return sizes.length > 0 ? [{ sizes }] : [];
}
