import { load, type Cheerio, type CheerioAPI } from 'cheerio';
import type { Element } from 'domhandler';
import { countEach, formatPlace, orNone, parseJsonBlock } from './address-survey';
import {
  findCoordinates,
  isLatitude,
  isLongitude,
  safeKey,
  type CoordinateStatement,
  type Pair,
} from './coordinate-finder';
import { isJsonObject, type JsonObject } from './real-estate-strategies/schema-org';

export interface SurveySite {
  cardSelector: string;
  advertIds(card: Cheerio<Element>): (string | undefined)[];
}

export interface PlaceReport {
  place: string;
  stated: number;
  sharingPair: number;
  largestGroup: number;
}

export interface MarkReport {
  mark: string;
  stated: number;
}

export interface CoordinateSurveyReport {
  pages: number;
  adverts: number;
  advertsWithCoordinates: number;
  advertsWithUnusable: number;
  advertPlaces: PlaceReport[];
  otherPlaces: PlaceReport[];
  marks: MarkReport[];
  pagesSayingApproximate: number;
  pagesWithUnreadNumbers: number;
  unreadableJsonLd: number;
}

export interface CoordinateSurvey {
  addPage(html: string): void;
  report(): CoordinateSurveyReport;
}

interface FoundStatement {
  place: string;
  pair: Pair | undefined;
  advert: string | undefined;
  marks: string[];
}

interface Listed {
  advertOfCard: Map<Element, string>;
  advertOfId: Map<string, string>;
}

type PairsByHolder = Map<string, string>;

const JSON_LD_SELECTOR = 'script[type="application/ld+json"]';
const DRAWING_ELEMENTS = 'svg, style';
const UNREAD_ATTRIBUTES = new Set(['class', 'style']);
const ID_KEY = /id$|ur[il]|link|href/i;
const MARK_KEY = /approx|aprox|exact|precis|accura|visibility/i;
const KNOWN_MARK =
  /^(?:true|false|yes|no|s[ií]|exact[ao]?|approx(?:imate)?|aproximad[ao]|hidden|visible|public|private|partial|none)$/i;
const SAYS_APPROXIMATE =
  /(?:ubicaci[oó]n|direcci[oó]n|mapa|location)\s+(?:(?:es|is)\s+)?(?:aprox|referencial|approx)|approximate\s+location/i;
const COORDINATE_NUMBER = /(?<![\d.])-\d{1,2}\.\d{4,}/g;
const ANY_BASE = 'https://site.invalid';

export function createCoordinateSurvey(site: SurveySite): CoordinateSurvey {
  let pages = 0;
  let values = 0;
  let pagesSayingApproximate = 0;
  let pagesWithUnreadNumbers = 0;
  let unreadableJsonLd = 0;
  const adverts = new Set<string>();
  const advertsNaming = new Set<string>();
  const advertsWithCoordinates = new Set<string>();
  const advertPlaces = new Map<string, PairsByHolder>();
  const otherPlaces = new Map<string, PairsByHolder>();
  const marks = new Map<string, Set<string>>();

  function record({ place, pair, advert, marks: found }: FoundStatement): void {
    if (advert) advertsNaming.add(advert);
    if (!pair) return;

    const holder = advert ?? `value ${values++}`;
    const places = advert ? advertPlaces : otherPlaces;
    if (advert) advertsWithCoordinates.add(advert);
    places.set(place, (places.get(place) ?? new Map()).set(holder, pair.join()));
    for (const mark of found) marks.set(mark, (marks.get(mark) ?? new Set()).add(holder));
  }

  return {
    addPage(html: string): void {
      const $ = load(html);
      $(DRAWING_ELEMENTS).remove();
      const listed = readListed($, site, pages++);
      const blocks = $(JSON_LD_SELECTOR)
        .toArray()
        .map((script) => parseJsonBlock($(script).text()));
      const found = [
        ...tieToAdverts(findCoordinates(blocks), 'JSON-LD', listed),
        ...inScripts($, listed),
        ...inElements($, listed),
      ];

      for (const advert of listed.advertOfCard.values()) adverts.add(advert);
      for (const statement of found) record(statement);
      unreadableJsonLd += blocks.filter((block) => block === undefined).length;
      if (hasUnreadNumbers($.html(), found)) pagesWithUnreadNumbers++;
      $('script').remove();
      if (SAYS_APPROXIMATE.test($.root().text())) pagesSayingApproximate++;
    },
    report(): CoordinateSurveyReport {
      return {
        pages,
        adverts: adverts.size,
        advertsWithCoordinates: advertsWithCoordinates.size,
        advertsWithUnusable: [...advertsNaming].filter((advert) => !advertsWithCoordinates.has(advert)).length,
        advertPlaces: toPlaceReports(advertPlaces),
        otherPlaces: toPlaceReports(otherPlaces),
        marks: [...marks]
          .map(([mark, holders]) => ({ mark, stated: holders.size }))
          .sort((a, b) => b.stated - a.stated || a.mark.localeCompare(b.mark)),
        pagesSayingApproximate,
        pagesWithUnreadNumbers,
        unreadableJsonLd,
      };
    },
  };
}

export function formatCoordinateSurvey(site: string, report: CoordinateSurveyReport): string[] {
  const { pages, adverts } = report;
  return [
    `${site}: ${pages} search pages, ${adverts} adverts`,
    `Adverts that state coordinates: ${report.advertsWithCoordinates}/${adverts}`,
    `Adverts that name coordinates without a usable pair: ${report.advertsWithUnusable}`,
    '',
    'Places in adverts:',
    ...orNone(report.advertPlaces.map((found) => formatPlaceReport(found, 'adverts'))),
    '',
    'Places not tied to a listed advert:',
    ...orNone(report.otherPlaces.map((found) => formatPlaceReport(found, 'values'))),
    '',
    'Marks that say exact or approximate:',
    ...orNone(report.marks.map(({ mark, stated }) => `- ${mark} | stated with: ${stated}`)),
    `Pages whose text says the location is approximate: ${report.pagesSayingApproximate}/${pages}`,
    '',
    `Pages with unread numbers that look like coordinates: ${report.pagesWithUnreadNumbers}/${pages}`,
    `Unreadable JSON-LD blocks: ${report.unreadableJsonLd}`,
  ];
}

function formatPlaceReport({ place, stated, sharingPair, largestGroup }: PlaceReport, unit: string): string {
  return `- ${place} | ${unit}: ${stated} | sharing a pair: ${sharingPair} | largest group: ${largestGroup}`;
}

function readListed($: CheerioAPI, site: SurveySite, page: number): Listed {
  const cards = $<Element, string>(site.cardSelector)
    .toArray()
    .map((card, index) => {
      const ids = site.advertIds($(card)).flatMap((id) => toId(id) ?? []);
      return { card, ids, advert: ids[0] ?? `page ${page} card ${index}` };
    });
  return {
    advertOfCard: new Map(cards.map(({ card, advert }) => [card, advert])),
    advertOfId: new Map(cards.flatMap(({ ids, advert }) => ids.map((id) => [id, advert] as const))),
  };
}

function inScripts($: CheerioAPI, listed: Listed): FoundStatement[] {
  return $<Element, string>('script')
    .toArray()
    .filter((script) => !$(script).is(JSON_LD_SELECTOR))
    .flatMap((script) => tieToAdverts(findCoordinates($(script).text()), formatPlace($, script, script), listed));
}

function inElements($: CheerioAPI, listed: Listed): FoundStatement[] {
  return $<Element, string>('*')
    .not('script')
    .toArray()
    .flatMap((element) => {
      const stated = [readAttributes(element), readMicrodata($, element)];
      const statements = stated.flatMap((values) => findCoordinates(values));
      if (statements.length === 0) return [];

      const card = [element, ...$(element).parents().toArray()].find((each) => listed.advertOfCard.has(each));
      if (!card) return tieToAdverts(statements, formatPlace($, element), listed);
      return tieToCard(statements, formatPlace($, element, card), listed.advertOfCard.get(card), cardMarks($, card));
    });
}

function tieToAdverts(statements: CoordinateStatement[], source: string, listed: Listed): FoundStatement[] {
  return statements.map(({ path, pair, ancestors, item }) => {
    const scope = ancestors.find((ancestor) => advertIn(ancestor, listed) !== undefined);
    return {
      place: toPlace(source, path),
      pair,
      advert: scope && advertIn(scope, listed),
      marks: marksIn(scope ?? item, source),
    };
  });
}

function tieToCard(
  statements: CoordinateStatement[],
  source: string,
  advert: string | undefined,
  marks: string[],
): FoundStatement[] {
  return statements.map(({ path, pair, ancestors }) => ({
    place: toPlace(source, path),
    pair,
    advert,
    marks: [...marks, ...marksIn(ancestors[0], 'card')],
  }));
}

function cardMarks($: CheerioAPI, card: Element): string[] {
  return [card, ...$(card).find('*').toArray()].flatMap((element) => marksIn(readAttributes(element), 'card'));
}

function advertIn(node: JsonObject, listed: Listed): string | undefined {
  return Object.entries(node)
    .filter(([key]) => ID_KEY.test(key))
    .flatMap(([, value]) => toId(value) ?? [])
    .map((id) => listed.advertOfId.get(id))
    .find((advert) => advert !== undefined);
}

function toId(value: unknown): string | undefined {
  if (typeof value === 'number') return String(value);
  if (typeof value !== 'string' || value.trim() === '') return undefined;
  if (!value.includes('/')) return value.trim();
  return URL.canParse(value, ANY_BASE) ? new URL(value, ANY_BASE).pathname.replace(/\/$/, '') : undefined;
}

function readAttributes(element: Element): JsonObject {
  return Object.fromEntries(Object.entries(element.attribs).filter(([name]) => !UNREAD_ATTRIBUTES.has(name)));
}

function readMicrodata($: CheerioAPI, element: Element): JsonObject {
  return Object.fromEntries(
    $(element)
      .children('[itemprop]')
      .toArray()
      .map((child) => [child.attribs.itemprop, child.attribs.content ?? $(child).text()]),
  );
}

function marksIn(node: unknown, source: string, path: string[] = []): string[] {
  if (Array.isArray(node)) return node.flatMap((entry) => marksIn(entry, source, path));
  if (!isJsonObject(node)) return [];
  return Object.entries(node).flatMap(([key, value]) => {
    const place = [...path, safeKey(key)];
    if (!MARK_KEY.test(key) || !isScalar(value)) return marksIn(value, source, place);
    return [`${toPlace(source, place.join('.'))} = ${KNOWN_MARK.test(String(value)) ? value : '(other)'}`];
  });
}

function isScalar(value: unknown): value is string | number | boolean {
  return ['string', 'number', 'boolean'].includes(typeof value);
}

function toPlace(source: string, path: string): string {
  return `${source} ${path}`.trim().replace(/\d+/g, 'N');
}

function hasUnreadNumbers(html: string, found: FoundStatement[]): boolean {
  const read = new Set(found.flatMap(({ pair }) => pair ?? []));
  const numbers = [...html.matchAll(COORDINATE_NUMBER)].map(([text]) => Number(text));
  const unread = numbers.filter((value) => !read.has(value));
  return unread.some(isLatitude) && unread.some(isLongitude);
}

function toPlaceReports(places: Map<string, PairsByHolder>): PlaceReport[] {
  return [...places]
    .map(([place, pairs]) => {
      const groups = new Map<string, number>();
      countEach(groups, pairs.values());
      const shared = [...groups.values()].filter((size) => size > 1);
      return {
        place,
        stated: pairs.size,
        sharingPair: shared.reduce((sum, size) => sum + size, 0),
        largestGroup: Math.max(...groups.values()),
      };
    })
    .sort((a, b) => b.stated - a.stated || a.place.localeCompare(b.place));
}
