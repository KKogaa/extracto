import { load, type Cheerio, type CheerioAPI } from 'cheerio';
import type { Element } from 'domhandler';
import { countEach, formatPlace, orNone, parseJsonBlock } from './address-survey';
import { findStatements, isLatitude, isLongitude, type Pair, type Statement } from './coordinate-finder';
import { hideUnknownWords } from './known-words';
import { isJsonObject, type JsonObject } from './real-estate-strategies/schema-org';

export interface SurveySite {
  cardSelector: string;
  advertIds(card: Cheerio<Element>): (string | undefined)[];
  idInLink(link: URL): string | undefined;
}

export interface PlaceReport {
  place: string;
  stated: number;
  sharingPair: number;
  largestGroup: number;
}

export interface MarkReport {
  mark: string;
  adverts: number;
  withCoordinates: number;
  untied: number;
}

export interface CoordinateSurveyReport {
  pages: number;
  adverts: number;
  advertsWithCoordinates: number;
  advertsWithUnusable: number;
  untiedUnusable: number;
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
  advert: string | undefined;
  pair?: Pair;
  mark?: string;
}

interface Listed {
  advertOfCard: Map<Element, string>;
  advertOfId: Map<string, string>;
  idsIn(value: unknown): string[];
}

type PairsByHolder = Map<string, string>;

const JSON_LD_SELECTOR = 'script[type="application/ld+json"]';
const DRAWING_ELEMENTS = 'svg, style';
const UNREAD_ATTRIBUTES = new Set(['class', 'style']);
const ID_KEY = /^id|id$|ur[il]|link|href/i;
const KNOWN_MARK =
  /^(?:true|false|yes|no|s[ií]|exact[ao]?|approx(?:imate)?|aproximad[ao]|hidden|visible|public|private|partial|none)$/i;
const SAYS_APPROXIMATE =
  /(?:ubicaci[oó]n|direcci[oó]n|mapa|location)\s+(?:(?:es|is)\s+)?(?:aprox|referencial|approx)|approximate\s+location/i;
const COORDINATE_NUMBER = /(?<![\d.])-\d{1,2}\.\d{3,}/g;
const ANY_BASE = 'https://site.invalid';

export function createCoordinateSurvey(site: SurveySite): CoordinateSurvey {
  let pages = 0;
  let untiedUnusable = 0;
  let pagesSayingApproximate = 0;
  let pagesWithUnreadNumbers = 0;
  let unreadableJsonLd = 0;
  const adverts = new Set<string>();
  const advertsNaming = new Set<string>();
  const advertsWithCoordinates = new Set<string>();
  const advertPlaces = new Map<string, PairsByHolder>();
  const otherPlaces = new Map<string, PairsByHolder>();
  const advertMarks = new Map<string, Set<string>>();
  const otherMarks = new Map<string, number>();

  function recordMark(name: string, advert: string | undefined): void {
    if (advert) advertMarks.set(name, (advertMarks.get(name) ?? new Set()).add(advert));
    else countEach(otherMarks, [name]);
  }

  function recordPair(place: string, pair: Pair, advert: string | undefined, seenOnPage: Map<string, number>): void {
    const value = pair.join();
    if (advert) {
      advertsWithCoordinates.add(advert);
      advertPlaces.set(place, (advertPlaces.get(place) ?? new Map()).set(advert, value));
      return;
    }
    const copy = `${place} ${value}`;
    countEach(seenOnPage, [copy]);
    otherPlaces.set(place, (otherPlaces.get(place) ?? new Map()).set(`${copy} ${seenOnPage.get(copy)}`, value));
  }

  function record({ place, pair, mark, advert }: FoundStatement, seenOnPage: Map<string, number>): void {
    if (mark !== undefined) return recordMark(`${place} = ${KNOWN_MARK.test(mark) ? mark : '(other)'}`, advert);
    if (advert) advertsNaming.add(advert);
    if (pair) recordPair(place, pair, advert, seenOnPage);
    else if (!advert) untiedUnusable++;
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
        ...tieToAdverts(findStatements(blocks), 'JSON-LD', listed),
        ...inScripts($, listed),
        ...inElements($, listed),
      ];

      for (const advert of listed.advertOfCard.values()) adverts.add(advert);
      const seenOnPage = new Map<string, number>();
      for (const statement of found) record(statement, seenOnPage);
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
        untiedUnusable,
        advertPlaces: toPlaceReports(advertPlaces),
        otherPlaces: toPlaceReports(otherPlaces),
        marks: [...new Set([...advertMarks.keys(), ...otherMarks.keys()])].sort().map((mark) => {
          const stating = [...(advertMarks.get(mark) ?? [])];
          return {
            mark,
            adverts: stating.length,
            withCoordinates: stating.filter((advert) => advertsWithCoordinates.has(advert)).length,
            untied: otherMarks.get(mark) ?? 0,
          };
        }),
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
    `Values not tied to a listed advert without a usable pair: ${report.untiedUnusable}`,
    '',
    'Places in adverts:',
    ...orNone(report.advertPlaces.map((found) => formatPlaceReport(found, 'adverts'))),
    '',
    'Places not tied to a listed advert:',
    ...orNone(report.otherPlaces.map((found) => formatPlaceReport(found, 'values'))),
    '',
    'Marks that say exact or approximate:',
    ...orNone(report.marks.map(formatMarkReport)),
    `Pages whose text says the location is approximate: ${report.pagesSayingApproximate}/${pages}`,
    '',
    `Pages with unread numbers that look like coordinates: ${report.pagesWithUnreadNumbers}/${pages}`,
    `Unreadable JSON-LD blocks: ${report.unreadableJsonLd}`,
  ];
}

function formatPlaceReport({ place, stated, sharingPair, largestGroup }: PlaceReport, unit: string): string {
  return `- ${place} | ${unit}: ${stated} | sharing a pair: ${sharingPair} | largest group: ${largestGroup}`;
}

function formatMarkReport({ mark, adverts, withCoordinates, untied }: MarkReport): string {
  return `- ${mark} | adverts: ${adverts} | of them with coordinates: ${withCoordinates} | not tied: ${untied}`;
}

function readListed($: CheerioAPI, site: SurveySite, page: number): Listed {
  const idsIn = (value: unknown) => readIds(value, site);
  const cards = $<Element, string>(site.cardSelector)
    .toArray()
    .map((card, index) => {
      const ids = site.advertIds($(card)).flatMap(idsIn);
      return { card, ids, advert: ids[0] ?? `page ${page} card ${index}` };
    });
  return {
    advertOfCard: new Map(cards.map(({ card, advert }) => [card, advert])),
    advertOfId: new Map(cards.flatMap(({ ids, advert }) => ids.map((id) => [id, advert] as const))),
    idsIn,
  };
}

function inScripts($: CheerioAPI, listed: Listed): FoundStatement[] {
  return $<Element, string>('script')
    .toArray()
    .filter((script) => !$(script).is(JSON_LD_SELECTOR))
    .flatMap((script) => tieToAdverts(findStatements($(script).text()), formatPlace($, script, script), listed));
}

function inElements($: CheerioAPI, listed: Listed): FoundStatement[] {
  return $<Element, string>('*')
    .not('script')
    .toArray()
    .flatMap((element) => {
      const stated = [readAttributes(element), readMicrodata($, element)];
      const statements = stated.flatMap((values) => findStatements(values));
      if (statements.length === 0) return [];

      const card = [element, ...$(element).parents().toArray()].find((each) => listed.advertOfCard.has(each));
      if (!card) return tieToAdverts(statements, formatPlace($, element), listed);
      return tieToCard(statements, formatPlace($, element, card), listed.advertOfCard.get(card));
    });
}

function tieToAdverts(statements: Statement[], source: string, listed: Listed): FoundStatement[] {
  return statements.map(({ path, ancestors, pair, mark }) => ({
    place: toPlace(source, path),
    advert: ancestors.map((ancestor) => advertIn(ancestor, listed)).find((advert) => advert !== undefined),
    pair,
    mark,
  }));
}

function tieToCard(statements: Statement[], source: string, advert: string | undefined): FoundStatement[] {
  return statements.map(({ path, pair, mark }) => ({ place: toPlace(source, path), advert, pair, mark }));
}

function advertIn(node: JsonObject, listed: Listed): string | undefined {
  return Object.entries(node)
    .filter(([key]) => ID_KEY.test(key))
    .flatMap(([, value]) => listed.idsIn(value))
    .map((id) => listed.advertOfId.get(id))
    .find((advert) => advert !== undefined);
}

function readIds(value: unknown, site: SurveySite): string[] {
  if (typeof value === 'number') return [String(value)];
  if (typeof value !== 'string' || value.trim() === '') return [];
  if (!value.includes('/')) return [value.trim()];
  if (!URL.canParse(value, ANY_BASE)) return [];

  const link = new URL(value, ANY_BASE);
  return [site.idInLink(link) ?? [], link.pathname.replace(/\/$/, '')].flat();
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

function toPlace(source: string, path: string): string {
  return hideUnknownWords(`${source} ${path}`.trim());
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
