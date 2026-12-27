import { load } from 'cheerio';
import type { ExtractionStrategy, ListingCandidate } from '../../types/real-estate.types';
import { readStructuredImages } from '../photo-candidates';
import {
  findWord,
  OPERATION_WORDS,
  ownDistrict,
  parseJson,
  PROPERTY_TYPE_WORDS,
  readAgeYears,
  readOffer,
  readSaleCondition,
} from './posting-card.strategy';
import { amenityLabels, isJsonObject, readSchemaOrgListing, type JsonObject } from './schema-org';
import { readStatedEquipment } from './stated-equipment';

const LISTING_TYPES = new Set([
  'RealEstateListing',
  'Accommodation',
  'Apartment',
  'House',
  'SingleFamilyResidence',
  'Residence',
]);
const CONTAINERS = ['@graph', 'mainEntity', 'itemListElement', 'item'];
const MAINTENANCE_NAME = /mantenimiento/i;
const INCLUDED = /^inclu[ií]d[oa]$/i;

export class SchemaOrgStrategy implements ExtractionStrategy {
  constructor(
    readonly name: string,
    readonly domain: string,
  ) {}

  readonly version = 5;

  extract(html: string, url: string): ListingCandidate[] {
    const $ = load(html);
    const blocks = $('script[type="application/ld+json"]')
      .toArray()
      .map((script) => parseJson($(script).text(), this.name));
    const entities = blocks.flatMap(findListings);
    if (entities.length === 0) throw new Error('no reader matches the page');

    const unreadable = blocks.filter((block) => block === undefined).map(() => ({}));
    return [...entities.map((entity) => this.readEntity(entity, url)), ...unreadable];
  }

  private readEntity(entity: JsonObject, pageUrl: string): ListingCandidate {
    const link = readLink(entity.url, pageUrl);
    const type = typesOf(entity).join(' ');
    const title = typeof entity.name === 'string' ? entity.name : undefined;

    const structured = readSchemaOrgListing(entity);
    const operation = findWord(OPERATION_WORDS, [link, title]);
    const equipment = { labels: amenityLabels(entity.amenityFeature), title, description: entity.description };
    const stated = operation === 'rent' ? readStatedEquipment(equipment) : undefined;

    return {
      ...structured,
      listingId: readIdentifier(entity.identifier),
      domain: this.domain,
      url: link,
      operation,
      propertyType: findWord(PROPERTY_TYPE_WORDS, [type.replace('SingleFamilyResidence', 'House'), title, link]),
      price: readOffer(onlyOne(entity.offers)),
      maintenance: readMaintenance(entity.additionalProperty),
      furnished: operation === 'rent' ? stated?.furnished : structured.furnished,
      ageYears: readAgeYears(equipment.labels),
      saleCondition: readSaleCondition(equipment.labels),
      fridge: stated?.fridge,
      washingMachine: stated?.washingMachine,
      district: readDistrict(entity),
      category: type,
      title,
      description: entity.description,
      photos: readStructuredImages(entity.image, pageUrl),
    };
  }
}

function findListings(node: unknown): JsonObject[] {
  if (Array.isArray(node)) return node.flatMap(findListings);
  if (!isJsonObject(node)) return [];

  const types = typesOf(node);
  if (types.includes('RealEstateListing') && node.mainEntity) {
    const { mainEntity, ...page } = node;
    if (isJsonObject(mainEntity) && mainEntity.itemListElement) return findListings(mainEntity);
    if (isJsonObject(mainEntity)) return [{ ...page, ...mainEntity }];
    return [mainEntity].flat().filter(isJsonObject);
  }
  if (types.some((type) => LISTING_TYPES.has(type))) return [node];
  return CONTAINERS.flatMap((key) => findListings(node[key]));
}

function typesOf(entity: JsonObject): string[] {
  return [entity['@type']].flat().filter((type) => typeof type === 'string');
}

function readLink(href: unknown, pageUrl: string): string | undefined {
  return typeof href === 'string' && href !== '' && URL.canParse(href, pageUrl) ? new URL(href, pageUrl).href : undefined;
}

function readIdentifier(identifier: unknown): unknown {
  const stated = [identifier].flat().map((each) => (isJsonObject(each) ? each.value : each));
  return new Set(stated.map(String)).size === 1 ? stated[0] : undefined;
}

function readDistrict({ contentLocation, address }: JsonObject): string | undefined {
  const place = isJsonObject(contentLocation) ? contentLocation.name : undefined;
  const locality = isJsonObject(address) ? address.addressLocality : undefined;
  return [place, locality]
    .filter((location) => typeof location === 'string')
    .map((location) => ownDistrict(location, []))
    .find((district) => district !== undefined);
}

function onlyOne(value: unknown): unknown {
  return Array.isArray(value) && value.length === 1 ? value[0] : value;
}

function readMaintenance(properties: unknown): unknown {
  const property = [properties]
    .flat()
    .filter(isJsonObject)
    .find(({ name }) => typeof name === 'string' && MAINTENANCE_NAME.test(name));
  if (!property) return undefined;

  const { value, unitCode, unitText } = property;
  if (typeof value === 'string' && INCLUDED.test(value.trim())) return 'included';
  return { amount: value, currency: unitCode ?? unitText };
}
