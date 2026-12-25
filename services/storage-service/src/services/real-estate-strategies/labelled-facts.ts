import type { CheerioAPI } from 'cheerio';
import type { ListingCandidate, Money, RealEstateListing } from '../../types/real-estate.types';

type Words<T> = Record<string, T>;
type SharedArea = NonNullable<RealEstateListing['sharedAreas']>[number];
type Reader = (value: string) => unknown;

const BLOCKS = 'address, article, aside, div, dl, footer, header, li, main, nav, ol, p, section, table, ul';
const LABELLED_LINE = /^([^:]{1,40}):(.+)$/;
const AMOUNT = String.raw`(\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?`;
const PRICE = new RegExp(`^(s/\\.?|us\\$|usd|\\$)? ?(${AMOUNT})(?: ?(?:/|al|por) ?mes| mensual(?:es)?)?$`);
const AREA = new RegExp(`^(${AMOUNT}) ?m(?:2|²)?$`);
const COUNT = /^\d{1,2}$/;
const MONTHS = /^(\d{1,2}) mes(?:es)?$/;
const DAY_MONTH_YEAR = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
const PLACE_NAME = /^[\p{L}\p{M} .'-]+$/u;

const YES_NO: Words<boolean> = {
  si: true,
  no: false,
  permitido: true,
  permitidas: true,
  'no permitido': false,
  'no permitidas': false,
};
const BATHROOM_TYPES: Words<NonNullable<RealEstateListing['bathroomType']>> = {
  privado: 'private',
  propio: 'private',
  compartido: 'shared',
};
const BILLS: Words<NonNullable<RealEstateListing['billsIncluded']>> = {
  si: 'all',
  todos: 'all',
  incluidos: 'all',
  algunos: 'some',
  no: 'none',
  ninguno: 'none',
  'no incluidos': 'none',
};
const TENANTS: Words<string> = {
  mujeres: 'mujeres',
  'solo mujeres': 'solo mujeres',
  hombres: 'hombres',
  'solo hombres': 'solo hombres',
  estudiantes: 'estudiantes',
  'solo estudiantes': 'solo estudiantes',
  indistinto: 'indistinto',
};
const SHARED_AREAS: Words<SharedArea> = {
  cocina: 'kitchen',
  sala: 'living_room',
  comedor: 'dining_room',
  lavanderia: 'laundry',
  terraza: 'terrace',
  patio: 'patio',
};

const price: Reader = (value) => {
  const [, sign, amount] = plain(value).match(PRICE) ?? [];
  return amount && { amount, currency: currencyOf(sign) };
};
const yesNo: Reader = (value) => known(YES_NO, value);
const count: Reader = (value) => value.match(COUNT)?.[0];
const area: Reader = (value) => plain(value).match(AREA)?.[1];

const FACTS: [fact: keyof ListingCandidate, labels: string[], read: Reader][] = [
  ['price', ['precio', 'alquiler'], price],
  ['maintenance', ['mantenimiento'], (value) => (plain(value) === 'incluido' ? 'included' : price(value))],
  ['district', ['distrito'], (value) => value.match(PLACE_NAME)?.[0]],
  ['areaM2', ['area', 'area total'], area],
  ['roomAreaM2', ['area de la habitacion', 'area del cuarto'], area],
  ['bedrooms', ['dormitorios'], count],
  ['bathrooms', ['banos'], count],
  ['bathroomType', ['bano'], (value) => known(BATHROOM_TYPES, value)],
  ['parking', ['cochera', 'estacionamiento'], (value) => count(value) ?? yesNo(value)],
  ['balcony', ['balcon'], yesNo],
  ['furnished', ['amoblado', 'amueblado'], yesNo],
  ['petsAllowed', ['mascotas'], yesNo],
  ['visitorsAllowed', ['visitas'], yesNo],
  ['smokingAllowed', ['fumadores', 'fumar'], yesNo],
  ['maxOccupants', ['maximo de ocupantes', 'ocupantes maximos'], count],
  ['currentHousemates', ['roommates actuales', 'companeros actuales'], count],
  ['tenantPreference', ['preferencia'], (value) => known(TENANTS, value)],
  ['billsIncluded', ['servicios', 'servicios incluidos'], (value) => known(BILLS, value)],
  ['minimumStayMonths', ['estadia minima', 'estancia minima'], (value) => plain(value).match(MONTHS)?.[1]],
  ['sharedAreas', ['areas comunes'], readSharedAreas],
  ['publishedAt', ['publicado'], readDate],
];

export function readLabelledFacts($: CheerioAPI): Map<string, string> {
  const pairs = $('dt, th')
    .toArray()
    .map((label): [string, string] => [$(label).text(), $(label).next('dd, td').text()]);
  const lines = $('li, p, div, span')
    .not(`:has(${BLOCKS})`)
    .toArray()
    .filter((element) => !$(element).children('span').toArray().some((span) => LABELLED_LINE.test($(span).text().trim())))
    .flatMap((element) => {
      const copy = $(element).clone();
      copy.find('br').replaceWith('\n');
      return copy.text().split('\n');
    })
    .map((line) => line.trim().match(LABELLED_LINE))
    .filter((match) => match !== null)
    .map(([, label, value]): [string, string] => [label, value]);

  const stated = [...pairs, ...lines]
    .map(([label, value]) => [plain(label).replace(/ ?:$/, ''), oneSpaced(value)])
    .filter(([label, value]) => label && value);

  return new Map(
    stated
      .filter(([label, value]) => stated.every(([other, its]) => other !== label || plain(its) === plain(value)))
      .map(([label, value]) => [label, value]),
  );
}

export function toRoomCandidate(labels: Map<string, string>): ListingCandidate {
  return Object.fromEntries(
    FACTS.map(([fact, names, read]) => {
      const values = names.flatMap((name) => labels.get(name) ?? []).map(read);
      const [first] = values;
      const agreed = values.every((value) => JSON.stringify(value) === JSON.stringify(first));
      return [fact, agreed ? first : undefined];
    }).filter(([, value]) => value !== undefined),
  );
}

export function plain(text: string): string {
  return oneSpaced(text.normalize('NFD').replace(/\p{M}/gu, '')).toLowerCase();
}

function oneSpaced(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function known<T>(words: Words<T>, value: string): T | undefined {
  const word = plain(value);
  return Object.hasOwn(words, word) ? words[word] : undefined;
}

function currencyOf(sign: string | undefined): Money['currency'] {
  if (sign?.startsWith('us')) return 'USD';
  return sign?.startsWith('s') ? 'PEN' : null;
}

function readSharedAreas(value: string): SharedArea[] | undefined {
  const areas = value
    .split(/,| y /)
    .map((name) => known(SHARED_AREAS, name))
    .filter((name) => name !== undefined);
  return areas.length > 0 ? areas : undefined;
}

function readDate(value: string): string | undefined {
  const [, day, month, year] = value.match(DAY_MONTH_YEAR) ?? [];
  if (year) return `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`;
  return value.match(ISO_DAY)?.[0];
}
