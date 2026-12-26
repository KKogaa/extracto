import type { RealEstateListing } from '../../types/real-estate.types';
import { plain } from './labelled-facts';

type Bill = NonNullable<RealEstateListing['billsCovered']>[number];
type Payer = NonNullable<RealEstateListing['billsCoveredBy']>;
type Rewrite = [words: RegExp, token: string];
type Marker = 'INCLUYE' | 'INCLUIDO' | 'INCLUIDOS' | 'NO_INCLUYE' | 'NO_INCLUIDO' | 'EXCEPTO' | 'APARTE';

export interface StatedCosts {
  billsIncluded?: RealEstateListing['billsIncluded'];
  billsCovered?: Bill[];
  billsCoveredBy?: Payer;
  maintenanceIncluded?: boolean;
}

interface Statement {
  marker: Marker;
  before: string[];
  after: string[];
  next?: Marker;
  previous?: Statement;
  sentenceBefore: string[];
}

interface Claim {
  covered: string[];
  separate: string[];
  payer?: Payer;
  unclear?: boolean;
}

const BILLS = new Map<string, Bill>([
  ['agua', 'water'],
  ['luz', 'electricity'],
  ['gas', 'gas'],
  ['internet', 'internet'],
]);
const MAINTENANCE = 'mantenimiento';
const RENT = 'renta';
const MONEY = 'monto';
const SERVICES = 'servicios';
const EVERY_SERVICE = 'todoservicio';
const UNRELATED = ' otro ';

const PAYERS = new Map<string, Payer>([
  [MAINTENANCE, 'maintenance'],
  [RENT, 'rent'],
]);
const MARKERS = new Set<string>([
  'INCLUYE',
  'INCLUIDO',
  'INCLUIDOS',
  'NO_INCLUYE',
  'NO_INCLUIDO',
  'EXCEPTO',
  'APARTE',
] satisfies Marker[]);

const SEPARATORS = new Set([',', ':', '(', ')', '+', '/', 'y', 'e', 'o', 'ni']);
const FILLERS = new Set(
  (
    'el la los las lo de del su sus al a por x mes mensual mensuales es son esta estan se paga pagan va van ' +
    'costo cuota pago pagos consumo servicio recibo recibos que cual ya tambien todos aprox aproximado'
  ).split(' '),
);
const COSTS = new Set([
  ...BILLS.keys(),
  MAINTENANCE,
  SERVICES,
  EVERY_SERVICE,
  ...['arbitrios', 'cable', 'tv', 'desague', 'predial', 'impuestos'],
]);

const BILL = '(?:agua|luz|gas|internet)';
const BILL_LIST = `${BILL}(?:(?: ?[,/] ?| y | e | o | ni )(?:el |la )?${BILL})*`;
const FIXTURE =
  '(?:puntos?|conexion(?:es)?|instalacion(?:es)?|red(?:es)?|salidas?|tomas?|tanques?|cisternas?|bombas?|balon(?:es)?|medidor(?:es)?|contador(?:es)?)';
const SHARED_PLACE =
  '(?:areas?|zonas?|espacios?|pasadizos?|pasillos?|escaleras?|ascensor(?:es)?|jardin(?:es)?|piscina|edificio|riego|lobby)';
const TENANT = '(?:inquilin|arrendatari)[oa]s?';
const NOT = '(?:no|sin|tampoco)(?: (?:se|esta|estan|va|van|es|son|encuentran?))*';

const LIST_AFTER_COLON =
  /(\binclu(?:ye|yen)\b[^\n.:]*:)((?:[ \t]*(?:\n[ \t]*[-–•·*]?|[-–•·*])[ \t]*[^\n.:;•·*\d]+)+)/g;
const LIST_ITEM_START = /\n[ \t]*[-–•·*]?|(?<=\s)[-–]|[•·*]/g;
const SENTENCE_END = /\.(?!\d)|[;!?\n•·*|]|(?<=\s|^)[-–—](?=\s|\p{L})|\p{Extended_Pictographic}/u;

const WORDS: Rewrite[] = [
  [/¿[^?\n]*\?/g, '.'],
  [/\.{2,}|…/g, ' '],
  [/\bs\/\./g, 's/'],
  [/\b(aprox|dpto|depto|dept)\./g, '$1'],
];
const TOKENS: Rewrite[] = [
  [/(?:s\/|us\$|u\$s|\busd|\$) ?\d(?:[\d.,]*\d)?|\b\d(?:[\d.,]*\d)? (?:soles|dolares)\b/g, ` ${MONEY} `],
  [/\b(?:(?:energia|corriente|luz) electrica|electricidad)\b/g, 'luz'],
  [/\bwi[ -]?fi\b/g, 'internet'],
  [/\bagua potable\b/g, 'agua'],
  [/\b(?:luz|gas|agua) (?:y \w+ )?(?:natural|solar|directa|led|caliente)\b|\ba gas\b/g, UNRELATED],
  [new RegExp(`\\b${FIXTURE} (?:\\w+ )?(?:de|a|para) (?:el |la )?${BILL_LIST}\\b`, 'g'), UNRELATED],
  [new RegExp(`\\b${BILL_LIST} (?:del?|en|para) (?:el |las? |los )?${SHARED_PLACE}\\b`, 'g'), UNRELATED],
  [/\bdel? (?:este |mismo )?(?:departamento|depa|dpto|depto|dept|inmueble|edificio)\b/g, ' '],
  [new RegExp(`\\bservicios (?:basicos )?de (?=(?:el |la )?${BILL}\\b)`, 'g'), ' '],
  [/\bcomercios y servicios\b|\bservicios independientes\b/g, UNRELATED],
  [/\bservicios (?:de|inmobiliarios|higienicos|generales|disponibles|cercanos)\b/g, UNRELATED],
  [/\btodos (?:los |sus )?(?:servicios|consumos)(?: basicos)?\b/g, EVERY_SERVICE],
  [/\b(?:servicios(?: basicos)?|consumos)\b/g, SERVICES],
  [/(?<!\ben )\b(?:precio|alquiler|renta|mensualidad)\b/g, RENT],
  [new RegExp(`\\b${MAINTENANCE} del? +(?!${MONEY})(?:las? |los )?\\w+`, 'g'), UNRELATED],
  [new RegExp(`\\b${NOT} inclu(?:yen?|ir|yendo)\\b`, 'g'), ' NO_INCLUYE '],
  [new RegExp(`\\b${NOT} incluid[oa]s?\\b`, 'g'), ' NO_INCLUIDO '],
  [/\binclu(?:yen?|yendo)\b/g, ' INCLUYE '],
  [/\bincluid[oa]\b/g, ' INCLUIDO '],
  [/\bincluid[oa]s\b/g, ' INCLUIDOS '],
  [/(?:\bexcepto|\bsalvo|(?:,|\bpero|\bmas|\by) no)\b/g, ' EXCEPTO '],
  [/\baparte de\b/g, UNRELATED],
  [/\baparte\b|\bpor separado\b|\bindependientes?\b|\badicional(?:es)?\b/g, ' APARTE '],
  [/\bsegun (?:el |su |tu )?(?:consumo|servicios|medidor|recibo|lectura)\b/g, ' APARTE '],
  [new RegExp(`\\b(?:por|a) cuenta del? (?:la )?${TENANT}\\b`, 'g'), ' APARTE '],
  [new RegExp(`\\b(?:pagan?|asumen?) (?:el |la )?${TENANT}\\b`, 'g'), ' APARTE '],
  [/[,:()+/]/g, ' $& '],
];

export function readStatedCosts(text: string): StatedCosts {
  const claims = sentencesOf(text).flatMap(readStatements).map(readClaim);
  const covered = new Set(claims.flatMap((claim) => claim.covered));
  const separate = new Set(claims.flatMap((claim) => claim.separate));

  return { ...readBills(claims, covered, separate), ...readMaintenance(covered, separate) };
}

function readMaintenance(covered: Set<string>, separate: Set<string>): StatedCosts {
  if (covered.has(MAINTENANCE) === separate.has(MAINTENANCE)) return {};
  return { maintenanceIncluded: covered.has(MAINTENANCE) };
}

function readBills(claims: Claim[], covered: Set<string>, separate: Set<string>): StatedCosts {
  const bills = [...BILLS.keys()].filter((word) => covered.has(word));
  const everyBill = covered.has(EVERY_SERVICE);
  const contradicts = bills.some((word) => separate.has(word)) || (everyBill && [SERVICES, EVERY_SERVICE].some((word) => separate.has(word)));
  if (contradicts || claims.some(({ unclear }) => unclear)) return {};

  const someSeparate = [...separate].some(isBill);
  if (bills.length === 0 && !everyBill) return someSeparate && !covered.has(SERVICES) ? { billsIncluded: 'none' } : {};

  const payers = new Set(claims.filter((claim) => claim.covered.some(isBill)).map(({ payer }) => payer));
  const all = everyBill || (covered.has('agua') && covered.has('luz'));
  return {
    billsIncluded: all && !someSeparate ? 'all' : 'some',
    billsCovered: bills.length > 0 ? bills.flatMap((word) => BILLS.get(word) ?? []).sort() : undefined,
    billsCoveredBy: payers.size === 1 ? [...payers][0] : undefined,
  };
}

function sentencesOf(text: string): string[][] {
  const lines = text.split('\n').map(plain).join('\n');
  return rewrite(lines, WORDS)
    .replace(LIST_AFTER_COLON, (_, verb: string, items: string) => verb + items.replace(LIST_ITEM_START, ', '))
    .split(SENTENCE_END)
    .map((sentence) => rewrite(sentence, TOKENS).split(/\s+/).filter(Boolean))
    .filter((tokens) => tokens.length > 0);
}

function rewrite(text: string, rewrites: Rewrite[]): string {
  return rewrites.reduce((result, [words, token]) => result.replace(words, token), text);
}

function readStatements(tokens: string[], index: number, sentences: string[][]): Statement[] {
  const marks = tokens.flatMap((token, at) => (MARKERS.has(token) ? [at] : []));
  const sentenceBefore = sentences[index - 1] ?? [];
  const statements: Statement[] = [];
  for (const [order, at] of marks.entries()) {
    statements.push({
      marker: tokens[at] as Marker,
      before: tokens.slice(order === 0 ? 0 : marks[order - 1] + 1, at),
      after: tokens.slice(at + 1, marks[order + 1]),
      next: tokens[marks[order + 1]] as Marker | undefined,
      previous: statements.at(-1),
      sentenceBefore: sentenceBefore.some((token) => MARKERS.has(token)) ? [] : sentenceBefore,
    });
  }
  return statements;
}

function readClaim(statement: Statement): Claim {
  const { marker, before, after, previous } = statement;
  switch (marker) {
    case 'INCLUYE':
      return readIncluding(statement);
    case 'INCLUIDO':
    case 'INCLUIDOS':
      return readIncluded(statement);
    case 'NO_INCLUYE':
      return { covered: [], separate: costsIn(after) };
    case 'EXCEPTO':
      return { covered: [], separate: previous?.marker.startsWith('INCLU') ? costsIn(listAtStart(after)) : [] };
    case 'NO_INCLUIDO': {
      const costs = costsIn(listAtEnd(before));
      return { covered: [], separate: costs.length > 0 ? costs : costsIn(listAtStart(after)) };
    }
    case 'APARTE':
      return { covered: [], separate: costsIn(listAtEnd(before)).filter(isBill) };
  }
}

function readIncluding(statement: Statement): Claim {
  const { after, next } = statement;
  const costs = costsIn(after);
  const payer = payerOf(statement) ?? (saysWhatIsPaid(statement, costs) ? 'rent' : undefined);
  const takenByNext = next === 'APARTE' || next === 'NO_INCLUIDO' ? costsIn(listAtEnd(after)).filter(isBill) : [];
  const covered = costs.filter((cost) => !takenByNext.includes(cost)).map((cost) => coveredBy(payer, cost));
  return { covered, separate: [], payer, unclear: takenByNext.length > 1 };
}

function coveredBy(payer: Payer | undefined, cost: string): string {
  if (payer === 'rent' || cost === MAINTENANCE) return cost;
  return payer === 'maintenance' && BILLS.has(cost) ? cost : SERVICES;
}

function readIncluded({ marker, before, after, sentenceBefore }: Statement): Claim {
  const [next, ...place] = after;
  const placePayer = PAYERS.get(place.find((token) => !FILLERS.has(token)) ?? '');
  if (next === 'en' && !placePayer) return { covered: [], separate: [] };

  const list = listAtEnd(before, ['con']);
  const costs = costsIn(list);
  const following = SEPARATORS.has(next) ? [] : costsIn(listAtStart(after));
  if (costs.length === 0) return { covered: following, separate: [], payer: 'rent' };

  const priced = list.slice(list.lastIndexOf(MAINTENANCE) + 1).find((token) => !isLink(token)) === MONEY;
  const withMaintenance = costs.at(-1) === MAINTENANCE || (marker === 'INCLUIDOS' && !priced);
  const covered = withMaintenance ? costs : costs.filter((cost) => cost !== MAINTENANCE);
  const besideMaintenance = covered.length < costs.length || payerIn(sentenceBefore) === 'maintenance';
  const nearPayer = besideMaintenance ? undefined : 'rent';
  return {
    covered,
    separate: [],
    payer: next === 'en' ? placePayer : nearPayer,
    unclear: following.some(isBill),
  };
}

function payerOf({ before, previous, sentenceBefore }: Statement): Payer | undefined {
  const stated = payerIn(before);
  if (stated) return stated;
  if (!previous) return before.every(isLink) ? payerIn(sentenceBefore) : undefined;
  const [last = ','] = before.filter((token) => !FILLERS.has(token)).slice(-1);
  return SEPARATORS.has(last) ? payerOf(previous) : undefined;
}

function payerIn(tokens: string[]): Payer | undefined {
  const canName = tokens.map((token) => isLink(token) || token === MONEY || PAYERS.has(token));
  const near = tokens.slice(canName.lastIndexOf(false) + 1);
  const [payer] = near.flatMap((token) => PAYERS.get(token) ?? []).slice(-1);
  return payer ?? (near.includes(MONEY) ? 'rent' : undefined);
}

function saysWhatIsPaid({ before, after }: Statement, costs: string[]): boolean {
  return costs.includes(MAINTENANCE) || (before.every(isLink) && itemsOf(after).every(([first]) => COSTS.has(first)));
}

function costsIn(tokens: string[]): string[] {
  return itemsOf(tokens)
    .flatMap((item) => item.slice(0, [...item.map((token) => COSTS.has(token)), false].indexOf(false)))
    .filter((cost) => cost === MAINTENANCE || isBill(cost));
}

function itemsOf(tokens: string[]): string[][] {
  const ends = [...tokens.keys()].filter((at) => SEPARATORS.has(tokens[at]) || tokens[at] === MONEY);
  return [-1, ...ends]
    .map((end, order) => tokens.slice(end + 1, ends[order]).filter((token) => !FILLERS.has(token)))
    .filter((item) => item.length > 0);
}

function listAtEnd(tokens: string[], openers: string[] = []): string[] {
  if (tokens.at(-1) === ',') return [];
  const stop = tokens.map(isInList).lastIndexOf(false);
  const list = tokens.slice(stop + 1);
  if (stop === -1 || openers.includes(tokens[stop])) return list;
  const firstSeparator = list.findIndex((token) => SEPARATORS.has(token));
  return firstSeparator === -1 ? [] : list.slice(firstSeparator);
}

function listAtStart(tokens: string[]): string[] {
  const stop = tokens.findIndex((token) => !isInList(token));
  return stop === -1 ? tokens : tokens.slice(0, stop);
}

function isInList(token: string): boolean {
  return isLink(token) || COSTS.has(token) || token === MONEY;
}

function isLink(token: string): boolean {
  return FILLERS.has(token) || SEPARATORS.has(token);
}

function isBill(token: string): boolean {
  return BILLS.has(token) || token === SERVICES || token === EVERY_SERVICE;
}
