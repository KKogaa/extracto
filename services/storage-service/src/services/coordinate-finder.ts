import { parseJsonBlock } from './address-survey';
import { isJsonObject, type JsonObject } from './real-estate-strategies/schema-org';

export type Pair = readonly [latitude: number, longitude: number];

export interface CoordinateStatement {
  path: string;
  pair: Pair | undefined;
  ancestors: JsonObject[];
  item: JsonObject | undefined;
}

interface Position {
  path: string[];
  ancestors: JsonObject[];
  item: JsonObject | undefined;
}

const START: Position = { path: [], ancestors: [], item: undefined };
const PERU = { south: -18.4, north: 0, west: -81.4, east: -68.6 };
const LATITUDE_WORDS = new Set(['lat', 'latitude', 'latitud']);
const LONGITUDE_WORDS = new Set(['lng', 'lon', 'long', 'longitude', 'longitud']);
const DECIMAL = /^-?\d+(?:\.\d+)?$/;
const TEXT_PAIR = /(-\d{1,2}\.\d{3,})(?:(?:\s|%20|\+)*(?:[,;]|%2C)(?:\s|%20|\+)*|!4d|!3d)(-\d{1,2}\.\d{3,})/gi;
const SAFE_KEY = /^(?:@?[a-z_][a-z0-9_]{0,40}|data-[a-z-]{1,40})$/i;
const LIST_KEY = /^\d+$/;
const MAX_PATH_KEYS = 5;

const VALUE_START = /(?:^|[=(:,'[])\s*(?=[{["])/g;
const JSON_TOKEN = /\s*(?:([{}[\]])|"[^"\\]*(?:\\[^][^"\\]*)*"|[,:]|-?\d+(?:\.\d+)?(?:e[+-]?\d+)?|true|false|null)/giy;
const DEPTH_CHANGES = new Map([
  ['{', 1],
  ['[', 1],
  ['}', -1],
  [']', -1],
]);

export function findCoordinates(node: unknown, at: Position = START): CoordinateStatement[] {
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

export function safeKey(key: string): string {
  return SAFE_KEY.test(key) ? key : '(hidden)';
}

function readText(text: string, at: Position): CoordinateStatement[] {
  const inData = jsonValuesIn(text).flatMap((value) => findCoordinates(value, at));
  if (inData.some(({ pair }) => pair)) return inData;

  const pairs = [...text.matchAll(TEXT_PAIR)]
    .map(([, first, second]) => pairInAnyOrder(first, second))
    .filter((pair) => pair !== undefined);
  return [...inData, ...pairs.map((pair) => toStatement(at, pair))];
}

function readList(list: unknown[], at: Position): CoordinateStatement[] {
  const pair = list.length === 2 ? pairInAnyOrder(list[0], list[1]) : undefined;
  if (pair) return [toStatement(at, pair)];
  return list.flatMap((entry) => findCoordinates(entry, { ...at, item: isJsonObject(entry) ? entry : at.item }));
}

function readObject(node: JsonObject, at: Position): CoordinateStatement[] {
  const ancestors = [node, ...at.ancestors];
  const keys = Object.keys(node);
  const latitude = keys.find((key) => LATITUDE_WORDS.has(lastWord(key)));
  const longitude = keys.find((key) => LONGITUDE_WORDS.has(lastWord(key)));
  const named =
    latitude === undefined
      ? []
      : [
          toStatement(
            { ...at, ancestors, path: [...at.path, [latitude, longitude ?? 'missing'].map(safeKey).join('/')] },
            pairOf(numberOf(node[latitude]), numberOf(longitude === undefined ? undefined : node[longitude])),
          ),
        ];
  const nested = Object.entries(node).flatMap(([key, value]) =>
    findCoordinates(value, {
      path: [...at.path, safeKey(key)],
      ancestors,
      item: LIST_KEY.test(key) && isJsonObject(value) ? value : at.item,
    }),
  );
  return [...named, ...nested];
}

function toStatement({ path, ancestors, item }: Position, pair: Pair | undefined): CoordinateStatement {
  return { path: path.slice(-MAX_PATH_KEYS).join('.'), pair, ancestors, item };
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
