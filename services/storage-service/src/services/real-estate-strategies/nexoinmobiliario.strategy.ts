import { load } from 'cheerio';
import type { PhotoCandidate } from '../../types/listing-photos.types';
import type { ProjectCandidate, RealEstateProject } from '../../types/project.types';
import { findWord, ownDistrict, parseJson, type WordTable } from './posting-card.strategy';
import { isJsonObject, isSquareMetres, type JsonObject } from './schema-org';

const RENTAL_WORDS = /alquil|arriend|vacacional|\btempora(?:l|da)\b|\brent(?:as?|als?)?\b/i;
const PROJECT_TYPES = new Set([
  'RealEstateListing',
  'Accommodation',
  'Apartment',
  'ApartmentComplex',
  'House',
  'SingleFamilyResidence',
  'Residence',
]);
const CONTAINERS = ['@graph', 'mainEntity', 'itemListElement', 'item'];
const INLINE_PROJECTS = /\bvar\s+search_data\s*=\s*(?=\[)/;
const CURRENCIES: Record<string, string> = { 'S/.': 'PEN', $: 'USD' };
const PHASES: Record<string, RealEstateProject['stage']> = { 1: 'planning', 2: 'construction', 3: 'ready' };
const IMAGE_ROOT = 'https://e.nexoinmobiliario.pe/customers/';
const GALLERIES = ['gallery_big', 'gallery', 'gallery_xm'];
const SIZE_SUFFIX = /_[a-z]{1,2}(?=\.[a-z]+$)/i;
const STAGE_NAME = /^(?:etapa|fase|estado)\b/i;
const STAGE_WORDS: WordTable<NonNullable<RealEstateProject['stage']>> = [
  [/\ben planos\b/i, 'planning'],
  [/\ben construcci[oó]n\b/i, 'construction'],
  [/\bentrega inmediata\b/i, 'ready'],
];

export class NexoinmobiliarioStrategy {
  readonly name = 'Nexoinmobiliario';
  readonly domain = 'nexoinmobiliario.pe';
  readonly version = 8;

  extract(html: string, url: string): ProjectCandidate[] {
    const $ = load(html);
    const blocks = $('script[type="application/ld+json"]')
      .toArray()
      .map((script) => parseJson($(script).text(), this.name));
    const unreadable = blocks.filter((block) => block === undefined).map(() => ({}));
    const inline = $('script:not([type="application/ld+json"])')
      .toArray()
      .flatMap((script) => readInlineProjects($(script).text(), this.name))
      .map((entry) => this.readInlineProject(entry, url));
    return [...blocks.flatMap(findProjects).map((entity) => this.readProject(entity, url)), ...inline, ...unreadable];
  }

  private readInlineProject(entry: unknown, pageUrl: string): ProjectCandidate {
    if (!isJsonObject(entry)) return {};
    const url = readLink(entry.url, pageUrl);

    return {
      projectId: entry.project_id,
      domain: this.domain,
      url,
      operation: readOperation(url, entry.name),
      priceFrom: { amount: entry.min_price, currency: CURRENCIES[String(entry.coin)] },
      areaMinM2: entry.area_min,
      areaMaxM2: entry.area_max,
      bedroomsMin: entry.room_min,
      bedroomsMax: entry.room_max,
      district: typeof entry.distrito === 'string' ? ownDistrict(entry.distrito, []) : undefined,
      stage: PHASES[String(entry.project_phase)],
      images: readImages(entry),
    };
  }

  private readProject(entity: JsonObject, pageUrl: string): ProjectCandidate {
    const area = isSquareMetres(entity.floorSize) ? readRange(entity.floorSize) : undefined;
    const bedrooms = readRange(entity.numberOfBedrooms);
    const url = readLink(entity.url, pageUrl);

    return {
      projectId: readIdentifier(entity.identifier),
      domain: this.domain,
      url,
      operation: readOperation(url, entity.name),
      priceFrom: readPriceFrom(entity.offers),
      areaMinM2: area?.min,
      areaMaxM2: area?.max,
      bedroomsMin: bedrooms.min,
      bedroomsMax: bedrooms.max,
      district: readDistrict(entity),
      stage: readStage(entity.additionalProperty),
    };
  }
}

function readOperation(url: string | undefined, name: unknown): 'rent' | undefined {
  return RENTAL_WORDS.test([url, typeof name === 'string' ? name : undefined].join(' ')) ? 'rent' : undefined;
}

function readImages(entry: JsonObject): PhotoCandidate[] {
  const [main] = readPaths(entry.image);
  const gallery = GALLERIES.map((field) => readPaths(entry[field])).find((paths) => paths.length > 0) ?? [];
  const photos = (main === undefined ? gallery : [main, ...gallery]).map((path): [string, string] => [
    path.replace(SIZE_SUFFIX, ''),
    path,
  ]);
  const gallerySizeInFirstPlace = new Map(photos);
  return [...gallerySizeInFirstPlace].map(([sizeless, path]) => ({
    sizes: [{ url: `${IMAGE_ROOT}${path}` }],
    sizelessUrl: `${IMAGE_ROOT}${sizeless}`,
  }));
}

function readPaths(list: unknown): string[] {
  if (typeof list !== 'string') return [];
  return list
    .split(',')
    .map((path) => path.trim())
    .filter((path) => path !== '');
}

function readInlineProjects(script: string, site: string): unknown[] {
  const found = INLINE_PROJECTS.exec(script);
  if (!found) return [];

  const start = found.index + found[0].length;
  try {
    return JSON.parse(script.slice(start, endOfArray(script, start))) as unknown[];
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    // The parser's message quotes the page, which holds contact details
    console.error(`${site}: the list of projects on the page is not valid JSON`);
    return [{}];
  }
}

function endOfArray(text: string, start: number): number {
  const tokens = /"(?:[^"\\]|\\.)*"|[[\]]/g;
  tokens.lastIndex = start;
  let depth = 0;
  for (let token = tokens.exec(text); token; token = tokens.exec(text)) {
    if (token[0] === '[') depth++;
    if (token[0] === ']' && --depth === 0) return tokens.lastIndex;
  }
  return start;
}

function findProjects(node: unknown): JsonObject[] {
  if (Array.isArray(node)) return node.flatMap(findProjects);
  if (!isJsonObject(node)) return [];

  const types = [node['@type']].flat();
  if (types.includes('RealEstateListing') && node.mainEntity) {
    const { mainEntity, ...page } = node;
    if (isJsonObject(mainEntity) && mainEntity.itemListElement) return findProjects(mainEntity);
    if (isJsonObject(mainEntity)) return [{ ...page, ...mainEntity }];
    return [mainEntity].flat().filter(isJsonObject);
  }
  if (types.some((type) => typeof type === 'string' && PROJECT_TYPES.has(type))) return [node];
  return CONTAINERS.flatMap((key) => findProjects(node[key]));
}

function readLink(href: unknown, pageUrl: string): string | undefined {
  return typeof href === 'string' && href !== '' && URL.canParse(href, pageUrl) ? new URL(href, pageUrl).href : undefined;
}

function readIdentifier(identifier: unknown): unknown {
  const stated = [identifier].flat().map((each) => (isJsonObject(each) ? each.value : each));
  return new Set(stated.map(String)).size === 1 ? stated[0] : undefined;
}

function readPriceFrom(offers: unknown): unknown {
  const [offer, ...others] = [offers].flat();
  if (!isJsonObject(offer) || others.length > 0) return undefined;
  const amount = offer['@type'] === 'AggregateOffer' ? offer.lowPrice : offer.price;
  return { amount, currency: offer.priceCurrency };
}

function readRange(quantity: unknown): { min: unknown; max: unknown } {
  if (!isJsonObject(quantity)) return { min: quantity, max: quantity };
  const { value, minValue = value, maxValue = value } = quantity;
  return { min: minValue, max: maxValue };
}

function readDistrict({ contentLocation, address }: JsonObject): string | undefined {
  const place = isJsonObject(contentLocation) ? contentLocation.name : undefined;
  const locality = isJsonObject(address) ? address.addressLocality : undefined;
  return [place, locality]
    .filter((location) => typeof location === 'string')
    .map((location) => ownDistrict(location, []))
    .find((district) => district !== undefined);
}

function readStage(properties: unknown): RealEstateProject['stage'] | undefined {
  const stated = [properties]
    .flat()
    .filter(isJsonObject)
    .filter(({ name }) => typeof name === 'string' && STAGE_NAME.test(name))
    .map(({ value }) => String(value));
  return findWord(STAGE_WORDS, [stated.join('\n')]);
}
