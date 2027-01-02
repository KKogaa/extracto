import { load, type CheerioAPI } from 'cheerio';
import type { Element } from 'domhandler';

export interface AddressSurveyReport {
  pages: number;
  cards: number;
  cardsWithStreet: number;
  cardPlaces: PlaceCount[];
  jsonLdKeys: KeyCount[];
  streetAddressesFilled: number;
  unreadableJsonLd: number;
}

export interface PlaceCount {
  place: string;
  cards: number;
}

export interface KeyCount {
  key: string;
  values: number;
  pages: number;
}

export interface AddressSurvey {
  addPage(html: string): void;
  report(): AddressSurveyReport;
}

interface SurveyCounts {
  pages: number;
  cards: number;
  cardsWithStreet: number;
  cardPlaces: Map<string, number>;
  jsonLdValues: Map<string, number>;
  jsonLdPages: Map<string, number>;
  streetAddressesFilled: number;
  unreadableJsonLd: number;
}

interface JsonLdText {
  key: string;
  name: string;
  text: string;
}

const ABBREVIATED_STREET = /(?<![\p{L}\p{N}])(?:av|avda|jr|psje|pje|mz|mza)(?![\p{L}\p{N}])\.?\s*[\p{L}\p{N}]/iu;
const STREET_WORD =
  /(?<![\p{L}\p{N}])(?:[Aa]venida|AVENIDA|[Cc]alle|CALLE|[Jj]ir[oó]n|JIR[OÓ]N|[Pp]asaje|PASAJE|[Aa]lameda|ALAMEDA|[Mm]alec[oó]n|MALEC[OÓ]N|[Mm]anzana|MANZANA|[Cc]a\.)\s+(?:(?:de|del|la|las|los)\s+)*[\p{Lu}\p{N}]/u;
const SAFE_NAME = /^@?[A-Za-z][A-Za-z0-9_:-]{0,60}$/;
const LONG_DIGITS = /\d{6,}/;
const HIDDEN = '(hidden)';
const STREET_ADDRESS_KEY = 'streetAddress';
const UNREAD_ATTRIBUTES = new Set(['class', 'style', 'href', 'src', 'srcset']);
const UNREAD_ELEMENTS = 'script, style, template';
const MAX_ANCESTORS = 3;

export function isStreetLike(text: string): boolean {
  return ABBREVIATED_STREET.test(text) || STREET_WORD.test(text);
}

export function createAddressSurvey(cardSelector: string): AddressSurvey {
  const counts: SurveyCounts = {
    pages: 0,
    cards: 0,
    cardsWithStreet: 0,
    cardPlaces: new Map(),
    jsonLdValues: new Map(),
    jsonLdPages: new Map(),
    streetAddressesFilled: 0,
    unreadableJsonLd: 0,
  };

  return {
    addPage(html: string): void {
      const $ = load(html);
      counts.pages++;
      surveyJsonLd($, counts);
      $(UNREAD_ELEMENTS).remove();
      $('br').replaceWith(' ');
      for (const card of $<Element, string>(cardSelector).toArray()) surveyCard($, card, counts);
    },
    report(): AddressSurveyReport {
      const { pages, cards, cardsWithStreet, streetAddressesFilled, unreadableJsonLd } = counts;
      return {
        pages,
        cards,
        cardsWithStreet,
        cardPlaces: sortByCount(counts.cardPlaces).map(([place, found]) => ({ place, cards: found })),
        jsonLdKeys: sortByCount(counts.jsonLdValues).map(([key, values]) => ({
          key,
          values,
          pages: counts.jsonLdPages.get(key) ?? 0,
        })),
        streetAddressesFilled,
        unreadableJsonLd,
      };
    },
  };
}

export function formatAddressSurvey(site: string, report: AddressSurveyReport): string[] {
  const { pages, cards, cardsWithStreet, cardPlaces, jsonLdKeys, streetAddressesFilled, unreadableJsonLd } = report;
  return [
    `${site}: ${pages} search pages, ${cards} cards`,
    `Cards with street-like text: ${cardsWithStreet}/${cards}`,
    '',
    'Card places:',
    ...orNone(cardPlaces.map((found) => `- ${found.place} | cards: ${found.cards}/${cards}`)),
    '',
    'JSON-LD keys:',
    ...orNone(jsonLdKeys.map(({ key, values, pages: found }) => `- ${key} | values: ${values} | pages: ${found}/${pages}`)),
    '',
    `JSON-LD streetAddress values filled, street-like or not: ${streetAddressesFilled}`,
    `Unreadable JSON-LD blocks: ${unreadableJsonLd}`,
  ];
}

function surveyCard($: CheerioAPI, card: Element, counts: SurveyCounts): void {
  const elements = [card, ...$(card).find('*').toArray()];
  const places = new Set(elements.flatMap((element) => streetPlaces($, element, card)));

  counts.cards++;
  if (places.size > 0) counts.cardsWithStreet++;
  countEach(counts.cardPlaces, places);
}

function streetPlaces($: CheerioAPI, element: Element, card: Element): string[] {
  const place = formatPlace($, element, card);
  const inAttributes = streetAttributes(element).map((name) => `${place} @${safeName(name)}`);
  return holdsStreetText($, element) ? [...inAttributes, place] : inAttributes;
}

function streetAttributes(element: Element): string[] {
  return Object.entries(element.attribs)
    .filter(([name, value]) => !UNREAD_ATTRIBUTES.has(name) && isStreetLike(value))
    .map(([name]) => name);
}

function holdsStreetText($: CheerioAPI, element: Element): boolean {
  const isMatch = (node: Element) => isStreetLike($(node).text().replace(/\s+/g, ' '));
  return isMatch(element) && !$(element).children().toArray().some(isMatch);
}

function surveyJsonLd($: CheerioAPI, counts: SurveyCounts): void {
  const blocks = $('script[type="application/ld+json"]')
    .toArray()
    .map((script) => parseJsonBlock($(script).text()));
  const texts = blocks.flatMap((block) => collectTexts(block, [], ''));
  const keys = texts.filter(({ text }) => isStreetLike(text)).map(({ key }) => key);

  countEach(counts.jsonLdValues, keys);
  countEach(counts.jsonLdPages, new Set(keys));
  counts.unreadableJsonLd += blocks.filter((block) => block === undefined).length;
  counts.streetAddressesFilled += texts.filter(
    ({ name, text }) => name === STREET_ADDRESS_KEY && text.trim() !== '',
  ).length;
}

function collectTexts(node: unknown, path: string[], name: string): JsonLdText[] {
  if (typeof node === 'string') return [{ key: path.join('.') || HIDDEN, name, text: node }];
  if (Array.isArray(node)) return node.flatMap((item) => collectTexts(item, path, name));
  if (typeof node !== 'object' || node === null) return [];
  return Object.entries(node).flatMap(([key, value]) => collectTexts(value, [...path, safeName(key)], key));
}

export function formatPlace($: CheerioAPI, element: Element, card?: Element): string {
  const ancestors = element === card ? [] : $(element).parentsUntil(card).toArray().slice(0, MAX_ANCESTORS).reverse();
  return [...ancestors, element].map(formatElement).join(' > ');
}

function formatElement(element: Element): string {
  const dataTest = element.attribs['data-test'];
  const testPart = dataTest === undefined ? '' : `[data-test="${safeName(dataTest)}"]`;
  const classes = (element.attribs.class ?? '').split(/\s+/).filter(Boolean).map(safeName);
  const classPart = [...new Set(classes)].map((name) => `.${name}`).join('');
  return `${safeName(element.tagName)}${testPart}${classPart}`;
}

function safeName(raw: string): string {
  return SAFE_NAME.test(raw) && !LONG_DIGITS.test(raw) ? raw : HIDDEN;
}

export function parseJsonBlock(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

export function countEach(map: Map<string, number>, keys: Iterable<string>): void {
  for (const key of keys) map.set(key, (map.get(key) ?? 0) + 1);
}

function sortByCount(map: Map<string, number>): [string, number][] {
  return [...map.entries()].sort(([a, countA], [b, countB]) => countB - countA || a.localeCompare(b));
}

export function orNone(lines: string[]): string[] {
  return lines.length === 0 ? ['- (none)'] : lines;
}
