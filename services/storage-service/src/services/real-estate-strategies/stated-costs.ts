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
  nextStandsAlone?: boolean;
  takenBack?: boolean;
  previous?: Statement;
  sentenceBefore: string[];
}

interface Claim {
  covered: string[];
  separate: string[];
  payer?: Payer;
  unclear?: boolean;
  paid?: string[];
  maintenanceUnclear?: boolean;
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
const UNRELATED = ' ajeno ';
const LIMIT = 'limite';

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

const PAYMENT =
  /^(?:pag(?!os?$)|cobr|factur|asum|cuenta$|cargo$|inquilin|arrendatari|tope|maxim|limit|cliente|usted|responsab|extras?$|compart|divid)/;
const FEATURE =
  /^(?:limpieza|vigilan|segurid|porter|guardian|conserj|recepcion|administracion|personal|basura|camaras?$|ascensor|jardin|piscina|gimnasio|gym$|cocher|estacionamiento|deposito|amoblad|muebles?$|dormitorio|habitacion|banos?$|cocina|sala$|comedor|lavanderia|terraza|balcon|vista|m2$|plana$|ajeno$)/;
const BILL_NOUN = /^(?:pagos?|costo|cuota|consumo|recibos?)$/;
const PRONOUN = /^(?:ambos|est[oae]s?|eso|esos)$/;
const BEFORE_TERMS = /^(?:ambos|est[oae]s?|eso|esos|con|solo|previo)$/;
const NEGATIONS = new Set(['no', 'ni', 'sin', 'ningun', 'tampoco']);
const SEPARATORS = new Set([',', ':', '(', ')', '+', '/', 'y', 'e', 'o', 'ni']);
const CONTINUES = new Set([',', 'y', 'e', '+']);
const FILLERS = new Set(
  (
    'el la los las lo de del su sus al a por x mes mensual mensuales es son esta estan se paga pagan va van ' +
    'costo cuota pago pagos cobra cobran factura facturan consumo servicio recibo recibos que cual ya tambien todos ' +
    'aprox aproximado ilimitado ilimitada'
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
  [/(?:¿[^?\n]*|[^.;!?¿\n]*)\?/g, '.'],
  [/\.{2,}|…/g, ' '],
  [/\bs\/\./g, 's/'],
  [/\b(aprox|dpto|depto|dept)\./g, '$1'],
];
const TOKENS: Rewrite[] = [
  [/(?:s\/|us\$|u\$s|\busd|\$) ?\d(?:[\d.,]*\d)?|\b\d(?:[\d.,]*\d)? (?:soles|dolares)\b/g, ` ${MONEY} `],
  [/\b(?:(?:energia|corriente|luz) electrica|electricidad)\b/g, 'luz'],
  [/\bwi[ -]?fi\b/g, 'internet'],
  [/\bagua potable\b/g, 'agua'],
  [/\bde alta velocidad\b|\bfibra optica\b/g, ' '],
  [/\b(?:luz|gas|agua) (?:y \w+ )?(?:natural|solar|directa|led|caliente)\b|\ba gas\b/g, UNRELATED],
  [new RegExp(`\\b${FIXTURE} (?:\\w+ )?(?:de|a|para) (?:el |la )?${BILL_LIST}\\b`, 'g'), UNRELATED],
  [new RegExp(`\\b${BILL_LIST} (?:del?|en|para) (?:el |las? |los )?${SHARED_PLACE}\\b`, 'g'), UNRELATED],
  [new RegExp(`\\b${BILL_LIST} (?:de uso )?comun(?:es)?\\b|\\bservicios comunes de ${BILL_LIST}\\b`, 'g'), UNRELATED],
  [new RegExp(`\\b(?:hasta|maximo)(?: de)? +(?=${MONEY}\\b)|\\bprimer(?:os)? (?:\\w+ )?mes(?:es)?\\b|\\bsolo (?:para|si|en)\\b`, 'g'), ` ${LIMIT} `],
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
  [/(?:\bexcepto|\bsalvo|\bmenos|\bsin|\b(?:a|con) excepcion de|(?:,|\bpero|\bmas|\by) no)\b/g, ' EXCEPTO '],
  [/\baparte de\b/g, UNRELATED],
  [/\baparte\b|\bpor separado\b|\bopcional(?:es)?\b|\bindependientes?\b|\badicional(?:es)?\b/g, ' APARTE '],
  [/\bsegun (?:el |su |tu )?(?:consumo|servicios|medidor|recibo|lectura)\b/g, ' APARTE '],
  [new RegExp(`\\b(?:corren? )?(?:por|a) (?:cuenta|cargo) de(?:l| l[ao]s?)? ${TENANT}\\b`, 'g'), ' APARTE '],
  [/\b(?:corren? )?(?:por|de|a) tu cuenta\b/g, ' APARTE '],
  [new RegExp(`\\b(?:pagan?|asumen?) (?:el |la )?${TENANT}\\b`, 'g'), ' APARTE '],
  [/[,:()+/]/g, ' $& '],
];

export function readStatedCosts(text: string): StatedCosts {
  const sentences = sentencesOf(text);
  const claims = [...sentences.flatMap(readStatements).map(readClaim), ...sentences.map(readCorrection)];
  const covered = new Set(claims.flatMap((claim) => claim.covered));
  const separate = new Set(claims.flatMap((claim) => claim.separate));

  return { ...readBills(claims, covered, separate), ...readMaintenance(claims, covered, separate) };
}

function readMaintenance(claims: Claim[], covered: Set<string>, separate: Set<string>): StatedCosts {
  if (claims.some(({ maintenanceUnclear }) => maintenanceUnclear)) return {};
  if (covered.has(MAINTENANCE) === separate.has(MAINTENANCE)) return {};
  return { maintenanceIncluded: covered.has(MAINTENANCE) };
}

function readBills(claims: Claim[], covered: Set<string>, separate: Set<string>): StatedCosts {
  const bills = [...BILLS.keys()].filter((word) => covered.has(word));
  const everyBill = covered.has(EVERY_SERVICE);
  const all = everyBill || (covered.has('agua') && covered.has('luz'));
  const excluded = all ? [...bills, SERVICES, EVERY_SERVICE] : bills;
  const paid = new Set(claims.flatMap((claim) => claim.paid ?? []));
  const contradicts = excluded.some((word) => separate.has(word) || paid.has(word));
  if (contradicts || claims.some(({ unclear }) => unclear)) return {};

  const someSeparate = [...separate].some(isBill);
  if (bills.length === 0 && !everyBill) return someSeparate && !covered.has(SERVICES) ? { billsIncluded: 'none' } : {};

  const payers = new Set(claims.filter((claim) => claim.covered.some(isBill)).map(({ payer }) => payer));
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
    const listed = tokens.slice(at + 1, marks[order + 1]);
    const inBrackets = untilBracketCloses(listed);
    const next = inBrackets.length < listed.length ? undefined : (tokens[marks[order + 1]] as Marker | undefined);
    statements.push({
      marker: tokens[at] as Marker,
      before: tokens.slice(order === 0 ? 0 : marks[order - 1] + 1, at),
      after: withoutNextSubject(inBrackets, next),
      next,
      nextStandsAlone: standsAlone(tokens.slice(marks[order + 1] + 1, marks[order + 2])),
      takenBack: inBrackets.length < listed.length && startsWithTerms(tokens.slice(at + 1 + inBrackets.length)),
      previous: statements.at(-1),
      sentenceBefore: sentenceBefore.some((token) => MARKERS.has(token)) ? [] : sentenceBefore,
    });
  }
  return statements;
}

function untilBracketCloses(tokens: string[]): string[] {
  const closed = tokens.findIndex((token, at) => token === ')' && !tokens.slice(0, at).includes('('));
  return closed === -1 ? tokens : tokens.slice(0, closed);
}

function standsAlone([first = ',', ...rest]: string[]): boolean {
  const namesNothing = [first, ...rest].every((token) => isLink(token) || token === RENT || token === MONEY || isTerm(token));
  return namesNothing || (first !== ':' && SEPARATORS.has(first));
}

function startsWithTerms(tokens: string[]): boolean {
  const rest = tokens.slice(tokens.findIndex((token) => !SEPARATORS.has(token)));
  const end = rest.findIndex((token) => SEPARATORS.has(token));
  const item = end === -1 ? rest : rest.slice(0, end);
  if (item.some((token) => COSTS.has(token))) return false;
  return item.join() === 'EXCEPTO' || item.some((token) => isTerm(token) || BILL_NOUN.test(token));
}

function isTerm(token: string): boolean {
  return token === 'APARTE' || token === LIMIT || PAYMENT.test(token);
}

function readCorrection(tokens: string[], index: number, sentences: string[][]): Claim {
  const includes = tokens.some((token) => token.startsWith('INCLU'));
  const marked = includes || tokens.some((token) => MARKERS.has(token) && token !== 'APARTE');
  const corrected = sentences[index - 1] ?? [];
  const follows = corrected.some((token) => token.startsWith('INCLU'));
  const paid = tokens.some((token) => PAYMENT.test(token) || token === MONEY);
  const pointsBack = tokens.some((token) => PRONOUN.test(token));
  const [first = ''] = tokens.filter(
    (token) => !isLink(token) && !BEFORE_TERMS.test(token) && !(pointsBack && token === SERVICES),
  );
  const onlyTerms = !marked && follows && isTerm(first);
  const pricedBill = !marked && paid && !tokens.includes('APARTE') && tokens.some(isBill);
  const maintenancePaid = !marked && tokens.includes(MAINTENANCE) && !tokens.some(isBill) && tokens.some(isTerm);
  return {
    covered: [],
    separate: [],
    unclear: pricedBill || onlyTerms,
    paid: paid && !includes ? tokens.filter(isBill) : [],
    maintenanceUnclear: maintenancePaid || (onlyTerms && (tokens.includes('ambos') || !corrected.some(isBill))),
  };
}

function withoutNextSubject(tokens: string[], next?: Marker): string[] {
  const separators = tokens.map((token) => SEPARATORS.has(token));
  const subject = tokens.slice(separators.lastIndexOf(true) + 1).filter((token) => !FILLERS.has(token));
  if (!next?.endsWith('INCLUYE') || !separators.includes(true) || !subject.includes(MAINTENANCE)) return tokens;
  return tokens.slice(0, separators.lastIndexOf(true));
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
    case 'APARTE': {
      const costs = costsIn(listAtEnd(before));
      const onlyMaintenance = previous?.marker === 'INCLUYE' && costs.at(-1) === MAINTENANCE;
      return { covered: [], separate: onlyMaintenance ? [] : costs.filter(isBill) };
    }
  }
}

function readIncluding(statement: Statement): Claim {
  const { after, next } = statement;
  const stated = costsIn(after);
  const optional = statement.previous?.marker === 'APARTE' && statement.before.every(isLink);
  const conditional = optional || statement.before.includes(LIMIT) || statement.takenBack;
  const costs = !conditional && includesMaintenance(statement) ? stated : stated.filter((cost) => cost !== MAINTENANCE);
  const payer = payerOf(statement) ?? (saysWhatIsPaid(statement, costs) ? 'rent' : undefined);
  const nextTakes = next === 'APARTE' || next === 'NO_INCLUIDO';
  const takenByNext = nextTakes ? costsIn(listAtEnd(after)).filter(isBill) : [];
  const covered = costs.filter((cost) => !takenByNext.includes(cost)).map((cost) => coveredBy(payer, cost));
  const denied = (next === 'NO_INCLUYE' || next === 'EXCEPTO') && statement.nextStandsAlone;
  const unclear = denied || conditional || takenByNext.length > 1 || (nextTakes && after.at(-1) === ',') || !isPlainList(after);
  return { covered, separate: [], payer, unclear };
}

function includesMaintenance({ after, next, nextStandsAlone }: Statement): boolean {
  const items = itemsOf(after);
  const alone = items.some((item) => item.includes(MAINTENANCE) && item.every((token) => COSTS.has(token)));
  const named = after.filter((token) => !isLink(token));
  const at = named.indexOf(MAINTENANCE);
  const priced = items.length > 1 && (named[at + 1] === MONEY || named[at - 1] === MONEY);
  const paidApart = PAYMENT.test(named[at + 1] ?? '');
  const limited = named.lastIndexOf(LIMIT) > at && !named.slice(at + 1).some((token) => COSTS.has(token));
  const denied = next === 'APARTE' || next === 'NO_INCLUIDO' || ((next === 'NO_INCLUYE' || next === 'EXCEPTO') && nextStandsAlone);
  return alone && !priced && !paidApart && !limited && !(denied && named.at(-1) === MAINTENANCE);
}

function isPlainList(tokens: string[]): boolean {
  const lastBill = tokens.map(isBill).lastIndexOf(true);
  if (lastBill !== -1 && tokens.slice(lastBill).some((token) => BILL_NOUN.test(token))) return false;
  if (tokens.some((token) => token === LIMIT || PAYMENT.test(token))) return false;
  const items = itemsOf(tokens);
  const bills = tokens.filter(isBill);
  return bills.length === 0 || (!bills.some((bill) => followedByAmount(tokens, bill)) && items.every(isKnownItem));
}

function isKnownItem(item: string[]): boolean {
  return item.every((token) => COSTS.has(token)) || (!item.some(isBill) && item.some((token) => FEATURE.test(token)));
}

function followedByAmount(tokens: string[], cost: string): boolean {
  const named = tokens.filter((token) => !isLink(token));
  return named[named.lastIndexOf(cost) + 1] === MONEY;
}

function coveredBy(payer: Payer | undefined, cost: string): string {
  if (payer === 'rent' || cost === MAINTENANCE) return cost;
  return payer === 'maintenance' && BILLS.has(cost) ? cost : SERVICES;
}

function readIncluded({ marker, before, after, previous, sentenceBefore, next: nextMarker, nextStandsAlone }: Statement): Claim {
  const deniedAfter = nextMarker === 'EXCEPTO' && nextStandsAlone && after.every(isLink);
  const answeredNo = deniedAfter || after.find((token) => !isLink(token)) === 'no';
  const takenApart = nextMarker === 'APARTE' && after.every((token) => isLink(token) || token === MONEY);
  if (answeredNo || takenApart) return { covered: [], separate: [], unclear: true };

  const negated = previous?.marker === 'EXCEPTO' || before.some((token) => NEGATIONS.has(token));
  if (negated) return { covered: [], separate: [], unclear: [...before, ...after].some(isBill) };

  const [next, ...place] = after;
  const placeName = place.find((token) => !FILLERS.has(token)) ?? '';
  const placePayer = PAYERS.get(placeName);
  const rest = next === 'en' ? place.slice(place.indexOf(placeName) + 1) : after;
  if (next === 'en' && !placePayer) return { covered: [], separate: [] };

  const list = listAtEnd(before, ['con']);
  const costs = costsIn(list);
  const following = SEPARATORS.has(next) ? [] : costsIn(listAtStart(after));
  if (costs.length === 0) return { covered: following, separate: [], payer: 'rent', unclear: !isPlainList(after) };

  const priced = followedByAmount(list, MAINTENANCE);
  const withMaintenance = costs.at(-1) === MAINTENANCE || (marker === 'INCLUIDOS' && !priced);
  const covered = withMaintenance ? costs : costs.filter((cost) => cost !== MAINTENANCE);
  const besideMaintenance = covered.length < costs.length || payerIn(sentenceBefore) === 'maintenance';
  const nearPayer = besideMaintenance ? undefined : 'rent';
  return {
    covered,
    separate: [],
    payer: next === 'en' ? placePayer : nearPayer,
    unclear: following.some(isBill) || !isPlainList([...list, ...rest]),
  };
}

function payerOf({ before, previous, sentenceBefore }: Statement): Payer | undefined {
  if (previous?.marker === 'NO_INCLUIDO' && before[0] === 'en') return undefined;
  const stated = payerIn(before);
  if (!previous) return stated ?? (before.every(isLink) ? payerIn(sentenceBefore) : undefined);

  const [last = ','] = before.filter((token) => !FILLERS.has(token)).slice(-1);
  const continued = SEPARATORS.has(last) ? payerOf(previous) : undefined;
  if (!stated) return continued;
  return CONTINUES.has(last) && continued !== stated ? undefined : stated;
}

function payerIn(tokens: string[]): Payer | undefined {
  const canName = tokens.map((token) => isLink(token) || token === MONEY || PAYERS.has(token));
  const near = tokens.slice(canName.lastIndexOf(false) + 1);
  const [payer] = near.flatMap((token) => PAYERS.get(token) ?? []).slice(-1);
  return payer ?? (near.includes(MONEY) && !tokens.includes(MAINTENANCE) ? 'rent' : undefined);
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
