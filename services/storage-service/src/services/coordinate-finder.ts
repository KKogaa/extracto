import { parseJsonBlock } from './address-survey';
import { isJsonObject, type JsonObject } from './real-estate-strategies/schema-org';

export type Pair = readonly [latitude: number, longitude: number];

export interface Statement {
  path: string;
  ancestors: JsonObject[];
  pair?: Pair;
  mark?: string;
}

interface Position {
  path: string[];
  ancestors: JsonObject[];
}

const START: Position = { path: [], ancestors: [] };
const PERU = { south: -18.4, north: 0, west: -81.4, east: -68.6 };
const LATITUDE_WORDS = new Set(['lat', 'latitude', 'latitud']);
const LONGITUDE_WORDS = new Set(['lng', 'lon', 'long', 'longitude', 'longitud']);
const DECIMAL = /^-?\d+(?:\.\d+)?$/;
const TEXT_PAIR = /(-\d{1,2}\.\d{3,})(?:(?:\s|%20|\+)*(?:[,;]|%2C)(?:\s|%20|\+)*|!4d|!3d)(-\d{1,2}\.\d{3,})/gi;
const MARK_KEY = /approx|aprox|exact|precis|accura|visibility/i;
const MAX_PATH_KEYS = 5;

const VALUE_START = /(?:^|[=(:,'[])\s*(?=[{["])/g;
const JSON_TOKEN = /\s*(?:([{}[\]])|"[^"\\]*(?:\\[^][^"\\]*)*"|[,:]|-?\d+(?:\.\d+)?(?:e[+-]?\d+)?|true|false|null)/giy;
const DEPTH_CHANGES = new Map([
  ['{', 1],
  ['[', 1],
  ['}', -1],
  [']', -1],
]);

export function findStatements(node: unknown, at: Position = START): Statement[] {
  if (typeof node === 'string') return readText(node, at);
  if (Array.isArray(node)) return readList(node, at);
  return isJsonObject(node) ? readObject(node, at) : [];
}

export function isLatitude(value: number): boolean {
  return value > PERU.south && value < PERU.north;
}

export function isLongitude(value: number): boolean {
  return value > PERU.west && value < PERU.east;
}

function readText(text: string, at: Position): Statement[] {
  const inData = jsonValuesIn(text).flatMap((value) => findStatements(value, at));
  if (inData.some(({ pair }) => pair)) return inData;

  const pairs = [...text.matchAll(TEXT_PAIR)]
    .map(([, first, second]) => pairInAnyOrder(first, second))
    .filter((pair) => pair !== undefined);
  return [...inData, ...pairs.map((pair) => toStatement(at, { pair }))];
}

function readList(list: unknown[], at: Position): Statement[] {
  const pair = list.length === 2 ? pairInAnyOrder(list[0], list[1]) : undefined;
  if (pair) return [toStatement(at, { pair })];
  return list.flatMap((entry) => findStatements(entry, list.length > 1 ? { ...at, ancestors: [] } : at));
}

function readObject(node: JsonObject, at: Position): Statement[] {
  const isLookup = isLookupTable(node);
  return [
    ...readNamedPair(node, at),
    ...Object.entries(node).flatMap(([key, value]) => {
      const ancestors = isLookup ? [{ id: key }] : [node, ...at.ancestors];
      const inside = { path: [...at.path, key], ancestors };
      if (MARK_KEY.test(key) && isScalar(value)) return [toStatement(inside, { mark: String(value) })];
      return findStatements(value, inside);
    }),
  ];
}

function readNamedPair(node: JsonObject, at: Position): Statement[] {
  const keys = Object.keys(node);
  const latitude = keys.find((key) => LATITUDE_WORDS.has(lastWord(key)));
  const longitude = keys.find((key) => LONGITUDE_WORDS.has(lastWord(key)));
  if (latitude === undefined) return [];

  const pair = longitude === undefined ? undefined : pairOf(numberOf(node[latitude]), numberOf(node[longitude]));
  const names = [latitude, longitude ?? 'missing'].join('/');
  return [toStatement({ path: [...at.path, names], ancestors: [node, ...at.ancestors] }, { pair })];
}

function isLookupTable(node: JsonObject): boolean {
  const values = Object.values(node);
  const shapes = new Set(values.map((value) => isJsonObject(value) && Object.keys(value).sort().join()));
  return values.length > 1 && shapes.size === 1 && !shapes.has(false);
}

function isScalar(value: unknown): value is string | number | boolean {
  return ['string', 'number', 'boolean'].includes(typeof value);
}

function toStatement({ path, ancestors }: Position, stated: Pick<Statement, 'pair' | 'mark'>): Statement {
  return { path: path.slice(-MAX_PATH_KEYS).join('.'), ancestors, ...stated };
}

function pairInAnyOrder(first: unknown, second: unknown): Pair | undefined {
  const [a, b] = [numberOf(first), numberOf(second)];
  return pairOf(a, b) ?? pairOf(b, a);
}

function pairOf(latitude: number | undefined, longitude: number | undefined): Pair | undefined {
  if (latitude === undefined || longitude === undefined) return undefined;
  return isLatitude(latitude) && isLongitude(longitude) ? [latitude, longitude] : undefined;
}

function numberOf(value: unknown): number | undefined {
  if (typeof value === 'number') return value;
  return typeof value === 'string' && DECIMAL.test(value.trim()) ? Number(value) : undefined;
}

function lastWord(key: string): string {
  const words = key
    .replace(/([a-z])([A-Z])/g, '$1_$2')
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter(Boolean);
  return words.at(-1) ?? '';
}

function jsonValuesIn(text: string): unknown[] {
  const values: unknown[] = [];
  let readUntil = 0;
  for (const match of text.matchAll(VALUE_START)) {
    const start = match.index + match[0].length;
    const literal = start < readUntil ? undefined : jsonLiteralAt(text, start);
    const value = literal === undefined ? undefined : parseJsonBlock(literal);
    if (literal === undefined || value === undefined) continue;
    values.push(value);
    readUntil = start + literal.length;
  }
  return values;
}

function jsonLiteralAt(text: string, start: number): string | undefined {
  const rest = text.slice(start);
  let depth = 0;
  for (const token of rest.matchAll(JSON_TOKEN)) {
    depth += DEPTH_CHANGES.get(token[1]) ?? 0;
    if (depth === 0) return rest.slice(0, token.index + token[0].length);
  }
  return undefined;
}
