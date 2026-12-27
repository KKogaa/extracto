import { load } from 'cheerio';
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
const STAGE_NAME = /^(?:etapa|fase|estado)\b/i;
const STAGE_WORDS: WordTable<NonNullable<RealEstateProject['stage']>> = [
  [/\ben planos\b/i, 'planning'],
  [/\ben construcci[oó]n\b/i, 'construction'],
  [/\bentrega inmediata\b/i, 'ready'],
];

export class NexoinmobiliarioStrategy {
  readonly name = 'Nexoinmobiliario';
  readonly domain = 'nexoinmobiliario.pe';
  readonly version = 6;

  extract(html: string, url: string): ProjectCandidate[] {
    const $ = load(html);
    const blocks = $('script[type="application/ld+json"]')
      .toArray()
      .map((script) => parseJson($(script).text(), this.name));
    const unreadable = blocks.filter((block) => block === undefined).map(() => ({}));
    return [...blocks.flatMap(findProjects).map((entity) => this.readProject(entity, url)), ...unreadable];
  }

  private readProject(entity: JsonObject, pageUrl: string): ProjectCandidate {
    const area = isSquareMetres(entity.floorSize) ? readRange(entity.floorSize) : undefined;
    const bedrooms = readRange(entity.numberOfBedrooms);
    const url = readLink(entity.url, pageUrl);
    const name = typeof entity.name === 'string' ? entity.name : undefined;

    return {
      projectId: readIdentifier(entity.identifier),
      domain: this.domain,
      url,
      operation: RENTAL_WORDS.test([url, name].join(' ')) ? 'rent' : undefined,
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
