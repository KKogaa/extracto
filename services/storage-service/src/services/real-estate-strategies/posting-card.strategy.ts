import { load, type CheerioAPI } from 'cheerio';
import type { ExtractionStrategy, ListingCandidate, RealEstateListing } from '../../types/real-estate.types';
import { readGallery, readStructuredImages } from '../photo-candidates';
import { readFeatureLabels } from './feature-labels';
import { amenityLabels, isJsonObject, readSchemaOrgListing, type JsonObject } from './schema-org';
import { readStatedCosts } from './stated-costs';
import { readStatedEquipment } from './stated-equipment';
type Card = ReturnType<CheerioAPI>;
export type WordTable<T> = [words: RegExp, value: T][];

interface Search {
  pageUrl: string;
  category: string;
  widerPlaces: string[];
}

const NUMBER = String.raw`\d(?:(?:[\d.,]|\s(?=\d{3}(?!\d)))*\d)?`;
const SOLES = String.raw`S\/\.?`;
const DOLLARS = String.raw`(?<![A-Z])(?:USD|US\$|U\$S|\$)`;
const NO_SIGN = '';
export const OPEN_ENDED_PRICE = /desde|hasta|a partir de/i;

export const TOTAL_AREA = /^([1-9](?:[\d.,]*\d)?)\s*m[²2](?!\s*(?:cub|tech|const))/i;
export const BUILT_AREA = /^([1-9](?:[\d.,]*\d)?)\s*m[²2]\s*(?:cub|tech|const)/i;
const BRAND_NEW_LABEL = /^(?:a\s+)?estren(?:ar|o)$/i;
const AGE_YEARS_LABEL = /^(?:antig[üu]edad\s*:?\s*)?(\d{1,3})\s*a[ñn]os?(?:\s+de\s+antig[üu]edad)?$/i;
const SALE_CONDITION_WORDS: WordTable<NonNullable<RealEstateListing['saleCondition']>> = [
  [/^(?:(?:a\s+)?estren(?:ar|o)|nuev[oa]|en\s+(?:construcci[oó]n|planos)|pre[\s-]?venta)$/i, 'new'],
  [/^(?:reventa|usad[oa]|segunda\s+mano)$/i, 'resale'],
];
const BEDROOMS = /^(\d+)\s*(?:dorm|hab)/i;
const STUDIO = /^(?:monoambiente|studio)$/i;
export const BATHROOMS = /^(\d+)\s*ba[ñn]o/i;
const PARKING = /^(\d+)\s*(?:estac|coch|garage|parking)/i;

const MANY_HOMES = 'DEVELOPMENT';
export const POSTING_CARD_SELECTOR = 'div[data-to-posting]';
const GALLERY_SELECTOR = '[data-qa="POSTING_CARD_GALLERY"] img, .multimediaGallery img';
const GALLERY_CONTROL_SELECTOR = 'button img';

const PLACE_SEPARATOR = /-en-(?!alquiler\b|venta\b)/;
const ANY_PROPERTY = /\bpropiedades\b/;
const SEVERAL_TYPES = / de \S+(?: o \S+)+$/;
const HOME_LINK = /\/[a-z]+-((?:alquiler|venta)-de-(?:departamento|casa))-en-[^/]*$/;

const REGIONS_AND_CITIES = [
  'Perú',
  'Amazonas',
  'Áncash',
  'Apurímac',
  'Arequipa',
  'Ayacucho',
  'Cajamarca',
  'Callao',
  'Cusco',
  'Huancavelica',
  'Huánuco',
  'Ica',
  'Junín',
  'La Libertad',
  'Lambayeque',
  'Lima',
  'Loreto',
  'Madre de Dios',
  'Moquegua',
  'Pasco',
  'Piura',
  'Puno',
  'San Martín',
  'Tacna',
  'Tumbes',
  'Ucayali',
  'Chachapoyas',
  'Huaraz',
  'Abancay',
  'Trujillo',
  'Huancayo',
  'Chiclayo',
  'Iquitos',
  'Puerto Maldonado',
  'Cerro de Pasco',
  'Moyobamba',
  'Tarapoto',
  'Pucallpa',
];

export const OPERATION_WORDS: WordTable<RealEstateListing['operation']> = [
  [/vacacional|\btemporal\b|\btemporada\b/i, 'vacation_rental'],
  [/^(?!.*(?:vacacional|\btemporal\b|\btemporada\b)).*(?:alquiler|\brent)/i, 'rent'],
  [/\bventas?\b|\bsale\b/i, 'sale'],
];
export const PROPERTY_TYPE_WORDS: WordTable<RealEstateListing['propertyType']> = [
  [/departamento|apartment/i, 'apartment'],
  [/\bcasas?\b|\bhouse\b/i, 'house'],
  [/terreno|\blotes?\b|\bland\b/i, 'land'],
  [/oficina|office/i, 'office'],
  [/\blocal(?:es)?[ -]comercial|\btiendas?\b/i, 'commercial'],
];

const PRICE_LABEL = /\b(?:alquiler|venta|rent|sale|vacacional|temporal|temporada)\b/gi;

export class PostingCardStrategy implements ExtractionStrategy {
  constructor(
    readonly name: string,
    readonly domain: string,
  ) {}

  readonly version = 8;

  extract(html: string, url: string): ListingCandidate[] {
    const $ = load(html);
    const search = readSearch(url);
    const { entities, unreadable } = readEntities($, this.name);
    const cards = $(POSTING_CARD_SELECTOR).toArray();
    console.log(`Found ${cards.length} ${this.name} posting cards and ${entities.length} structured listings`);

    if (cards.length === 0 && entities.length === 0 && unreadable > 0) {
      throw new Error(`${unreadable} structured data blocks are not valid JSON`);
    }
    if (cards.length === 0) {
      return [...entities.map((entity) => this.readEntity(entity, search)), ...Array(unreadable).fill({})];
    }

    const entitiesById = new Map(entities.map((entity) => [idFromLink(this.linkOf(entity.url)), entity]));
    return cards.map((element) => this.readCard($, $(element), search, entitiesById));
  }

  private readCard(
    $: CheerioAPI,
    card: Card,
    search: Search,
    entitiesById: Map<string | undefined, JsonObject>,
  ): ListingCandidate {
    const textOf = (selector: string) => card.find(selector).first().text().replace(/\s+/g, ' ').trim();
    const labels = card
      .find('[data-qa="POSTING_CARD_FEATURES"] span')
      .toArray()
      .map((label) => $(label).text().trim());
    const url = this.linkOf(card.attr('data-to-posting'));
    const listingId = card.attr('data-id') || idFromLink(url);
    if (card.attr('data-posting-type') === MANY_HOMES) return { listingId, domain: this.domain, url };

    const entity = listingId ? entitiesById.get(listingId) : undefined;

    const structured = entity ? readSchemaOrgListing(entity) : {};
    const features = readFeatureLabels(labels);
    const description = card.find('[data-qa="POSTING_CARD_DESCRIPTION"]').first().clone();
    description.find('br').replaceWith('\n');
    const { maintenance: statedMaintenance, ...bills } = readStatedCosts(description.text());
    const operation = findWord(OPERATION_WORDS, [search.category, url]);
    const equipment = {
      labels: [...labels, ...amenityLabels(entity?.amenityFeature)],
      title: entity?.name,
      description: description.text(),
    };
    const stated = operation === 'rent' ? readStatedEquipment(equipment) : undefined;

    return {
      listingId,
      domain: this.domain,
      url,
      operation,
      propertyType: findWord(PROPERTY_TYPE_WORDS, [
        search.category,
        url,
        typeof entity?.name === 'string' ? entity.name : undefined,
      ]),
      price: readMoney(textOf('[data-qa="POSTING_CARD_PRICE"]'), operation),
      maintenance: readMaintenance(textOf('[data-qa="expensas"]')) ?? readMaintenance(statedMaintenance ?? ''),
      ...bills,
      areaM2: readLabel(labels, TOTAL_AREA) ?? structured.areaM2,
      builtAreaM2: readLabel(labels, BUILT_AREA),
      ageYears: readAgeYears(equipment.labels),
      saleCondition: readSaleCondition(equipment.labels),
      bedrooms:
        readLabel(labels, BEDROOMS) ?? (labels.some((label) => STUDIO.test(label)) ? 0 : structured.bedrooms),
      bathrooms: readLabel(labels, BATHROOMS) ?? structured.bathrooms,
      parking: readLabel(labels, PARKING) ?? features.parking ?? structured.parking,
      balcony: features.balcony ?? structured.balcony,
      petsAllowed: features.petsAllowed ?? structured.petsAllowed,
      furnished: operation === 'rent' ? stated?.furnished : (features.furnished ?? structured.furnished),
      fridge: stated?.fridge,
      washingMachine: stated?.washingMachine,
      district: ownDistrict(textOf('[data-qa="POSTING_CARD_LOCATION"]'), search.widerPlaces),
      publishedAt: isoDate(entity?.datePosted) ?? structured.publishedAt,
      address: textOf('[class*="location-address"]') || structured.address,
      category: categoryOf(search, url),
      title: entity?.name,
      description: textOf('[data-qa="POSTING_CARD_DESCRIPTION"]'),
      photos: [
        ...readGallery($, card.find(GALLERY_SELECTOR).not(GALLERY_CONTROL_SELECTOR), search.pageUrl),
        ...readStructuredImages(entity?.image, search.pageUrl),
      ],
    };
  }

  private readEntity(entity: JsonObject, search: Search): ListingCandidate {
    const url = this.linkOf(entity.url);
    const name = typeof entity.name === 'string' ? entity.name : undefined;
    const location = isJsonObject(entity.contentLocation) ? entity.contentLocation.name : undefined;

    const structured = readSchemaOrgListing(entity);
    const operation = findWord(OPERATION_WORDS, [search.category, url]);
    const equipment = { labels: amenityLabels(entity.amenityFeature), title: name, description: entity.description };
    const stated = operation === 'rent' ? readStatedEquipment(equipment) : undefined;

    return {
      ...structured,
      listingId: idFromLink(url),
      domain: this.domain,
      url,
      operation,
      propertyType: findWord(PROPERTY_TYPE_WORDS, [search.category, url, name]),
      furnished: operation === 'rent' ? stated?.furnished : structured.furnished,
      ageYears: readAgeYears(equipment.labels),
      saleCondition: readSaleCondition(equipment.labels),
      fridge: stated?.fridge,
      washingMachine: stated?.washingMachine,
      price: readOffer(entity.offers),
      district: typeof location === 'string' ? ownDistrict(location, search.widerPlaces) : undefined,
      publishedAt: isoDate(entity.datePosted) ?? structured.publishedAt,
      category: categoryOf(search, url),
      title: name,
      description: entity.description,
      photos: readStructuredImages(entity.image, search.pageUrl),
    };
  }

  private linkOf(href: unknown): string | undefined {
    const site = `https://${this.domain}`;
    return typeof href === 'string' && href !== '' && URL.canParse(href, site) ? new URL(href, site).href : undefined;
  }
}

function readSearch(url: string): Search {
  const slug = new URL(url).pathname.split('/').filter(Boolean).pop() ?? '';
  const [category, ...place] = slug.split(PLACE_SEPARATOR);
  return {
    pageUrl: url,
    category: category.replace(/-/g, ' ').replace(SEVERAL_TYPES, ' de propiedades'),
    widerPlaces: place.join('-en-').split('--').slice(1),
  };
}

function categoryOf(search: Search, link: string | undefined): string {
  if (!link || !ANY_PROPERTY.test(search.category)) return search.category;

  const [, statedHome = search.category] = new URL(link).pathname.match(HOME_LINK) ?? [];
  return statedHome.replace(/-/g, ' ');
}

function readEntities($: CheerioAPI, site: string): { entities: JsonObject[]; unreadable: number } {
  const blocks = $('script[type="application/ld+json"]')
    .toArray()
    .map((script) => parseJson($(script).text(), site));
  const entities = blocks
    .filter(isJsonObject)
    .filter((block) => block['@type'] === 'RealEstateListing')
    .flatMap((block) => (Array.isArray(block.mainEntity) ? block.mainEntity.filter(isJsonObject) : [block]));
  return { entities, unreadable: blocks.filter((block) => block === undefined).length };
}

export function parseJson(text: string, site: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    console.log(`⚠️  ${site}: skipped a structured data block that is not valid JSON`);
    return undefined;
  }
}

export function idFromLink(link: string | undefined): string | undefined {
  return link ? new URL(link).pathname.match(/(\d+)(?:\.html)?\/?$/)?.[1] : undefined;
}

export function findWord<T>(table: WordTable<T>, texts: (string | undefined)[]): T | undefined {
  return texts.map((text) => onlyMatch(table, text ?? '')).find((value) => value !== undefined);
}

function onlyMatch<T>(table: WordTable<T>, text: string): T | undefined {
  const matches = table.filter(([words]) => words.test(text));
  return matches.length === 1 ? matches[0][1] : undefined;
}

export function readMoney(
  text: string,
  operation?: RealEstateListing['operation'],
): { amount: string[]; currency?: string; usdAmount?: string[] } | undefined {
  if (OPEN_ENDED_PRICE.test(text)) return undefined;
  const labelled = readLabelledMoney(text, operation);
  if (labelled !== NOT_LABELLED) return labelled;
  return readMoneyAmounts(text);
}

const NOT_LABELLED = Symbol('not labelled');

function readLabelledMoney(
  text: string,
  operation: RealEstateListing['operation'] | undefined,
): ReturnType<typeof readMoney> | typeof NOT_LABELLED {
  const labels = [...text.matchAll(PRICE_LABEL)];
  if (labels.length === 0) return NOT_LABELLED;
  if (!operation || operation === 'other') return undefined;

  const prefix = text.slice(0, labels[0].index);
  if (/\d/.test(prefix)) return undefined;

  const slices = labels.map((match, index) => {
    const start = (match.index ?? 0) + match[0].length;
    const end = labels[index + 1]?.index ?? text.length;
    return { operation: findWord(OPERATION_WORDS, [match[0]]), text: text.slice(start, end) };
  });
  if (slices.some((slice) => !/\d/.test(slice.text))) return undefined;

  const matching = slices.filter((slice) => slice.operation === operation);
  return matching.length === 1 ? readMoneyAmounts(matching[0].text) : undefined;
}

function readMoneyAmounts(text: string): { amount: string[]; currency?: string; usdAmount?: string[] } {
  const soles = amountsAfter(SOLES, text);
  const dollars = amountsAfter(DOLLARS, text);
  if (soles.length > 0) return { amount: soles, currency: 'PEN', usdAmount: dollars };
  if (dollars.length > 0) return { amount: dollars, currency: 'USD' };
  return { amount: amountsAfter(NO_SIGN, text) };
}

function amountsAfter(sign: string, text: string): string[] {
  const amountOrRange = new RegExp(`${sign}\\s*(${NUMBER})(?:\\s*(?:-|–|a)\\s*(${NUMBER}))?`, 'gi');
  return [...text.matchAll(amountOrRange)].flatMap(([, low, high]) => (high ? [low, high] : [low]));
}

function readMaintenance(text: string): unknown {
  const money = readMoney(text);
  if (money && money.amount.length > 0) return money;
  return /inclu[ií]d[oa]/i.test(text) && !/\bno\b/i.test(text) ? 'included' : undefined;
}

export function readOffer(offers: unknown): unknown {
  if (!isJsonObject(offers)) return undefined;
  const amount = offers['@type'] === 'AggregateOffer' ? [offers.lowPrice, offers.highPrice] : offers.price;
  return { amount, currency: offers.priceCurrency };
}

export function readLabel(labels: string[], pattern: RegExp): string | undefined {
  return labels.map((label) => label.match(pattern)?.[1]).find((value) => value !== undefined);
}

export function readAgeYears(labels: string[]): number | undefined {
  const values = labels
    .map((label) => {
      const text = label.replace(/\s+/g, ' ').trim();
      if (BRAND_NEW_LABEL.test(text)) return 0;
      const match = text.match(AGE_YEARS_LABEL);
      return match ? Number(match[1]) : undefined;
    })
    .filter((value) => value !== undefined);
  return new Set(values).size === 1 ? values[0] : undefined;
}

export function readSaleCondition(labels: string[]): NonNullable<RealEstateListing['saleCondition']> | undefined {
  const values = labels
    .map((label) => onlyMatch(SALE_CONDITION_WORDS, label.replace(/\s+/g, ' ').trim()))
    .filter((value) => value !== undefined);
  return new Set(values).size === 1 ? values[0] : undefined;
}

export function ownDistrict(location: string, widerPlaces: string[]): string | undefined {
  const parts = location.split(',').map((part) => part.trim()).filter(Boolean);
  const wider = new Set([...REGIONS_AND_CITIES, ...widerPlaces].map(plain));
  const narrower = parts.filter((part) => !wider.has(plain(part)));
  const endsInUnknownCity = narrower.length === parts.length && parts.length >= 3;
  return narrower.at(endsInUnknownCity ? -2 : -1);
}

export function plain(place: string): string {
  return place.normalize('NFD').replace(/\p{M}/gu, '').replace(/-/g, ' ').trim().toLowerCase();
}

function isoDate(usDate: unknown): string | undefined {
  const [, month, day, year] = (typeof usDate === 'string' && usDate.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/)) || [];
  return year && `${year.padStart(4, '20')}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
}
