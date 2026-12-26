import { load, type CheerioAPI } from 'cheerio';
import type { AnyNode, Element } from 'domhandler';

export interface SurveyPage {
  url: string;
  html: string;
}

export interface PlaceStats {
  place: string;
  scope: 'card' | 'page';
  images: number;
  inCount: number;
  totalCount: number;
  min: number;
  median: number;
  max: number;
}

export interface CountEntry {
  value: string;
  count: number;
}

export interface PhotoSurveyReport {
  site: string;
  pages: number;
  cards: number;
  places: PlaceStats[];
  hosts: CountEntry[];
  sizeForms: CountEntry[];
}

interface SurveyCounts {
  cards: number;
  cardPlaces: Map<string, number[]>;
  pagePlaces: Map<string, number[]>;
  hosts: Map<string, number>;
  sizeForms: Map<string, number>;
}

const HIDDEN = '(hidden)';
const JSON_LD_PLACE = 'JSON-LD image';
const SCRIPT_DATA_PLACE = 'script data';
const MAX_ANCESTORS = 3;
const MAX_LABEL_LENGTH = 80;

const IMG_SINGLE_ATTRS = ['src', 'data-src', 'data-lazy', 'data-original'] as const;
const IMG_SRCSET_ATTRS = ['srcset', 'data-srcset'] as const;
const SOURCE_SINGLE_ATTRS = ['src'] as const;
const SOURCE_SRCSET_ATTRS = ['srcset', 'data-srcset'] as const;
const IGNORED_JSON_LD_KEYS = new Set(['logo', 'author', 'seller', 'provider', 'publisher', 'brand']);
const SIZE_QUERY_KEYS = new Set(['w', 'h', 'width', 'height', 'q', 'quality', 'dpr', 's', 'size', 'imwidth', 'resize']);

const SAFE_TAG = /^[a-z][a-z0-9-]*$/;
const SAFE_HOST = /^[a-z0-9.-]+$/;
const UNSAFE_TOKEN = /[@\s"'<>`\u0000-\u001f\u007f-\u009f?=&]|%40|:\/\/|^(?:mailto|tel|data):|^\//i;
const LONG_DIGITS = /\d{6,}/;
const NON_HTTP_SCHEME = /^(?:data|blob|javascript|mailto|tel):/i;
const SRCSET_SEPARATOR = /,(?=\s*(?:https?:\/\/|\/\/|\/|data:|\.{1,2}\/))/i;
const SCRIPT_IMAGE_URL =
  /https?:\/\/[^\s"'`<>\\)]+\.(?:jpe?g|png|webp|avif|gif|svg)(?:\?[^\s"'`<>\\)]*)?(?=["'`<>\\\s),}\]]|$)/gi;

const PATH_DIM_SEGMENT = /(?:^|\/)\d+x\d+(?=\/|$)/i;
const FILE_DIM_SUFFIX = /([-_])\d+x\d+\.(jpe?g|png|webp|avif|gif|svg)(?=$)/i;
const FILE_WIDTH_SUFFIX = /([-_])\d+w\.(jpe?g|png|webp|avif|gif|svg)(?=$)/i;
const FILE_DENSITY_SUFFIX = /@\d+x\.(jpe?g|png|webp|avif|gif|svg)(?=$)/i;
const TRANSFORM_TOKEN = /(?:^|[\/,])(w|h|q|dpr)_\d+(?:\.\d+)?(?=[\/,]|$)/gi;
const NUMERIC_VALUE = /^\d+(?:\.\d+)?$/;
const DIMENSION_VALUE = /^\d+x\d+$/i;

export interface PhotoSurvey {
  addPage(page: SurveyPage): void;
  report(): PhotoSurveyReport;
}

export function createPhotoSurvey(site: string, cardSelector: string | null): PhotoSurvey {
  let pages = 0;
  const counts: SurveyCounts = {
    cards: 0,
    cardPlaces: new Map(),
    pagePlaces: new Map(),
    hosts: new Map(),
    sizeForms: new Map(),
  };

  return {
    addPage(page: SurveyPage): void {
      pages++;
      surveyPage(page, cardSelector, counts);
    },
    report(): PhotoSurveyReport {
      const cardPlaceStats = toPlaceStats(counts.cardPlaces, 'card', counts.cards);
      const pagePlaceStats = toPlaceStats(counts.pagePlaces, 'page', pages);

      return {
        site,
        pages,
        cards: counts.cards,
        places: [...cardPlaceStats, ...pagePlaceStats].sort((a, b) => b.images - a.images || a.place.localeCompare(b.place)),
        hosts: toSortedCounts(counts.hosts),
        sizeForms: toSortedCounts(counts.sizeForms),
      };
    },
  };
}

export function surveyPhotos(site: string, pages: SurveyPage[], cardSelector: string | null): PhotoSurveyReport {
  const survey = createPhotoSurvey(site, cardSelector);
  for (const page of pages) {
    survey.addPage(page);
  }
  return survey.report();
}

export function formatPhotoSurvey(report: PhotoSurveyReport): string[] {
  const placeLines =
    report.places.length === 0 ? ['- (none)'] : report.places.map(formatPlaceLine);
  return [
    `${report.site}: ${report.pages} pages, ${report.cards} cards`,
    '',
    'Places:',
    ...placeLines,
    '',
    ...formatCountSection('Image hosts:', report.hosts),
    '',
    ...formatCountSection('Size forms:', report.sizeForms),
  ];
}

function formatPlaceLine(stat: PlaceStats): string {
  const unit = stat.scope === 'card' ? 'cards' : 'pages';
  return `- ${stat.place} | images: ${stat.images} | in: ${stat.inCount}/${stat.totalCount} ${unit} | min: ${stat.min} | median: ${formatMedian(stat.median)} | max: ${stat.max}`;
}

function formatCountSection(title: string, entries: CountEntry[]): string[] {
  if (entries.length === 0) return [title, '- (none)'];
  return [title, ...entries.map((entry) => `- ${entry.value}: ${entry.count}`)];
}

function surveyPage(page: SurveyPage, cardSelector: string | null, counts: SurveyCounts): void {
  const $ = load(page.html);
  if (cardSelector !== null) {
    const cards = $(cardSelector).toArray().filter(isElement);
    counts.cards += cards.length;
    for (const card of cards) {
      surveyCard($, card, page.url, counts);
    }
  }

  surveyJsonLd($, page.url, counts);
  surveyScripts($, page.url, counts);
}

function surveyCard($: CheerioAPI, card: Element, pageUrl: string, counts: SurveyCounts): void {
  const perPlace = new Map<string, number>();
  const elements = $(card).find('img, picture > source').toArray().filter(isElement);

  for (const element of elements) {
    const urls = extractElementUrls(element, pageUrl);
    if (urls.length === 0) continue;

    const place = formatPlace(element, card);
    increment(perPlace, place, 1);
    recordUrls(urls, counts);
  }

  appendGroupCounts(counts.cardPlaces, perPlace);
}

function surveyJsonLd($: CheerioAPI, pageUrl: string, counts: SurveyCounts): void {
  const blocks = $('script[type="application/ld+json"]')
    .toArray()
    .map((script) => parseJsonBlock($(script).text()));
  const rawUrls = blocks.flatMap((block) => collectJsonLdImageUrls(block));
  const urls = resolveDistinctHttpUrls(rawUrls, pageUrl);
  if (urls.length === 0) return;

  recordUrls(urls, counts);
  appendCount(counts.pagePlaces, JSON_LD_PLACE, urls.length);
}

function surveyScripts($: CheerioAPI, pageUrl: string, counts: SurveyCounts): void {
  const scripts = $('script')
    .toArray()
    .filter((script) => ($(script).attr('type') ?? '').trim().toLowerCase() !== 'application/ld+json');
  const rawUrls = scripts.flatMap((script) => extractScriptImageUrls($(script).text()));
  const urls = resolveDistinctHttpUrls(rawUrls, pageUrl);
  if (urls.length === 0) return;

  recordUrls(urls, counts);
  appendCount(counts.pagePlaces, SCRIPT_DATA_PLACE, urls.length);
}

function extractElementUrls(element: Element, pageUrl: string): URL[] {
  const isSource = element.tagName.toLowerCase() === 'source';
  const singleAttrs = isSource ? SOURCE_SINGLE_ATTRS : IMG_SINGLE_ATTRS;
  const srcsetAttrs = isSource ? SOURCE_SRCSET_ATTRS : IMG_SRCSET_ATTRS;
  const singles = singleAttrs.map((attr) => element.attribs[attr] ?? '');
  const srcsetUrls = srcsetAttrs.flatMap((attr) => extractSrcsetUrls(element.attribs[attr] ?? ''));
  return resolveDistinctHttpUrls([...singles, ...srcsetUrls], pageUrl);
}

function extractSrcsetUrls(value: string): string[] {
  const trimmed = value.trim();
  if (!trimmed) return [];
  return trimmed
    .split(SRCSET_SEPARATOR)
    .map((part) => part.trim().split(/\s+/)[0] ?? '')
    .filter(Boolean);
}

function extractScriptImageUrls(text: string): string[] {
  if (!text) return [];
  const normalized = text.replace(/\\\//g, '/').replace(/\\u002f/gi, '/');
  return [...normalized.matchAll(SCRIPT_IMAGE_URL)].map(([match]) => match);
}

function collectJsonLdImageUrls(node: unknown): string[] {
  if (Array.isArray(node)) return node.flatMap(collectJsonLdImageUrls);
  if (!isPlainObject(node)) return [];

  return Object.entries(node).flatMap(([key, value]) => {
    if (IGNORED_JSON_LD_KEYS.has(key)) return [];
    if (key === 'image') return extractImageObjectUrls(value);
    return collectJsonLdImageUrls(value);
  });
}

function extractImageObjectUrls(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(extractImageObjectUrls);
  if (!isPlainObject(value)) return [];

  const urls: string[] = [];
  if (typeof value.url === 'string') urls.push(value.url);
  if (typeof value.contentUrl === 'string') urls.push(value.contentUrl);
  return urls;
}

function resolveDistinctHttpUrls(candidates: string[], pageUrl: string): URL[] {
  const seen = new Set<string>();
  const resolved: URL[] = [];

  for (const raw of candidates) {
    const parsed = parseHttpUrl(raw, pageUrl);
    if (!parsed || seen.has(parsed.href)) continue;
    seen.add(parsed.href);
    resolved.push(parsed);
  }

  return resolved;
}

function parseHttpUrl(raw: string, pageUrl: string): URL | null {
  const trimmed = raw.trim();
  if (!trimmed || NON_HTTP_SCHEME.test(trimmed)) return null;
  if (!URL.canParse(trimmed, pageUrl)) return null;
  const parsed = new URL(trimmed, pageUrl);
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  return parsed;
}

function recordUrls(urls: URL[], counts: SurveyCounts): void {
  for (const parsed of urls) {
    increment(counts.hosts, sanitizeHost(parsed.hostname), 1);
    recordSizeForms(parsed, counts.sizeForms);
  }
}

function recordSizeForms(parsed: URL, sizeForms: Map<string, number>): void {
  for (const form of extractSizeForms(parsed)) {
    increment(sizeForms, form, 1);
  }
}

function extractSizeForms(parsed: URL): string[] {
  const forms = new Set<string>();
  const pathname = parsed.pathname;

  if (PATH_DIM_SEGMENT.test(pathname)) forms.add('/NxN/');

  const dimSuffix = pathname.match(FILE_DIM_SUFFIX);
  if (dimSuffix) forms.add(`${dimSuffix[1]}NxN.${dimSuffix[2].toLowerCase()}`);

  const widthSuffix = pathname.match(FILE_WIDTH_SUFFIX);
  if (widthSuffix) forms.add(`${widthSuffix[1]}Nw.${widthSuffix[2].toLowerCase()}`);

  const densitySuffix = pathname.match(FILE_DENSITY_SUFFIX);
  if (densitySuffix) forms.add(`@Nx.${densitySuffix[1].toLowerCase()}`);

  for (const match of pathname.matchAll(TRANSFORM_TOKEN)) {
    forms.add(`/${match[1].toLowerCase()}_N/`);
  }

  for (const [key, value] of parsed.searchParams.entries()) {
    const normalizedKey = key.toLowerCase();
    if (!SIZE_QUERY_KEYS.has(normalizedKey)) continue;
    if (NUMERIC_VALUE.test(value)) forms.add(`?${normalizedKey}=N`);
    else if (DIMENSION_VALUE.test(value)) forms.add(`?${normalizedKey}=NxN`);
  }

  return [...forms];
}

function formatPlace(element: Element, card: Element): string {
  const ancestors: Element[] = [];
  let current: AnyNode | null = element.parent;

  for (let depth = 0; current && depth < MAX_ANCESTORS && isElement(current); depth++) {
    ancestors.push(current);
    if (current === card) break;
    current = current.parent;
  }

  return [...ancestors.reverse(), element].map(formatElement).join(' > ');
}

function formatElement(element: Element): string {
  const tag = sanitizeTag(element.tagName);
  const dataQa = element.attribs['data-qa'];
  const dataTest = element.attribs['data-test'];
  const classAttr = element.attribs.class;

  const qaPart = dataQa !== undefined ? `[data-qa="${sanitizeAttrValue(dataQa)}"]` : '';
  const testPart = dataTest !== undefined ? `[data-test="${sanitizeAttrValue(dataTest)}"]` : '';
  const classPart = classAttr ? sanitizeClasses(classAttr) : '';
  return `${tag}${qaPart}${testPart}${classPart}`;
}

function sanitizeTag(tagName: string): string {
  const lower = tagName.toLowerCase();
  return SAFE_TAG.test(lower) ? lower : HIDDEN;
}

function sanitizeAttrValue(raw: string): string {
  const sanitized = sanitizeValue(raw);
  return sanitized.includes('/') ? HIDDEN : sanitized;
}

function sanitizeValue(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (trimmed.length > MAX_LABEL_LENGTH || UNSAFE_TOKEN.test(trimmed) || LONG_DIGITS.test(trimmed)) {
    return HIDDEN;
  }
  return trimmed;
}

function sanitizeClasses(classAttr: string): string {
  const tokens = classAttr.trim().split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return '';
  const sanitized = tokens.map((token) => sanitizeValue(token) || HIDDEN);
  return `.${[...new Set(sanitized)].join('.')}`;
}

function sanitizeHost(hostname: string): string {
  const lower = hostname.toLowerCase();
  if (!lower || !SAFE_HOST.test(lower) || LONG_DIGITS.test(lower)) return HIDDEN;
  return lower;
}

function parseJsonBlock(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function isElement(node: AnyNode): node is Element {
  return node.type === 'tag';
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function increment(map: Map<string, number>, key: string, by: number): void {
  map.set(key, (map.get(key) ?? 0) + by);
}

function appendCount(map: Map<string, number[]>, key: string, value: number): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

function appendGroupCounts(target: Map<string, number[]>, counts: Map<string, number>): void {
  for (const [key, value] of counts.entries()) {
    appendCount(target, key, value);
  }
}

function toPlaceStats(map: Map<string, number[]>, scope: 'card' | 'page', totalCount: number): PlaceStats[] {
  return [...map.entries()].map(([place, values]) => {
    const sorted = [...values].sort((a, b) => a - b);
    const images = sorted.reduce((sum, count) => sum + count, 0);
    return {
      place,
      scope,
      images,
      inCount: sorted.length,
      totalCount,
      min: sorted[0],
      median: computeMedian(sorted),
      max: sorted[sorted.length - 1],
    };
  });
}

function computeMedian(sorted: number[]): number {
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid];
  return (sorted[mid - 1] + sorted[mid]) / 2;
}

function formatMedian(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

function toSortedCounts(map: Map<string, number>): CountEntry[] {
  return [...map.entries()]
    .map(([value, count]) => ({ value, count }))
    .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
}
