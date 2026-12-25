import { createHash } from 'node:crypto';

const STREET_TYPES: Record<string, string> = {
  avenida: 'avenida',
  avda: 'avenida',
  av: 'avenida',
  calle: 'calle',
  ca: 'calle',
  jiron: 'jiron',
  jr: 'jiron',
  pasaje: 'pasaje',
  psje: 'pasaje',
  pje: 'pasaje',
  alameda: 'alameda',
  malecon: 'malecon',
};
const UNIT_TYPES: Record<string, string> = {
  departamento: 'departamento',
  dpto: 'departamento',
  interior: 'interior',
  int: 'interior',
  casa: 'casa',
};
const NOT_IN_STREET_NAME = [
  ...Object.keys(UNIT_TYPES),
  'torre|bloque|block|edificio|edif|etapa|piso|depto',
  'manzana|mza?|lote|lt|cuadra|cdra|kilometro|km',
  'altura|frente|cerca|esquina|esq',
].join('|');

const NAME_WORD = `(?!(?:${NOT_IN_STREET_NAME}) )[a-z]+`;
const NUMBER_IN_NAME = '\\d{1,2}(?= [a-z])';
const UNIT = '[a-z]|(?=[a-z]*\\d)[a-z0-9]{1,4}';
const ADDRESS = new RegExp(
  [
    `^(?<streetType>${Object.keys(STREET_TYPES).join('|')})`,
    `(?<streetName>(?: (?:${NAME_WORD}|${NUMBER_IN_NAME}))+?)`,
    ' (?<number>\\d{1,5})',
    '(?: (?<tower>(?:torre|bloque) [a-z0-9]{1,4}))?',
    ` (?<unitType>${Object.keys(UNIT_TYPES).join('|')})`,
    ` (?<unit>${UNIT})$`,
  ].join(''),
);

export function addressKey(address: string | null, district: string | null): string | null {
  const place = plain(district);
  const parts = plain(address).match(ADDRESS)?.groups;
  if (!place || !parts) return null;

  const { streetType, streetName, number, tower = '', unitType, unit } = parts;
  const home = [place, STREET_TYPES[streetType], streetName, number, tower, UNIT_TYPES[unitType], unit];
  return createHash('sha256').update(JSON.stringify(home)).digest('hex');
}

function plain(text: string | null): string {
  return (text ?? '')
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}
