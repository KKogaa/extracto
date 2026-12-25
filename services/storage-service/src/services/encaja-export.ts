import type { ExportHome, ExportLink, ExportSnapshot, LatestCollection } from '../turso/export-store';
import type { Money } from '../types/real-estate.types';
import { groupBy } from './group-by';

const COLUMNS = [
  'codigo',
  'enlace',
  'alquiler',
  'moneda',
  'mantenimiento',
  'moneda_mantenimiento',
  'area_m2',
  'dormitorios',
  'distrito',
  'balcon',
  'estacionamiento',
  'mascotas',
  'amoblado',
] as const;

type Cells = Record<(typeof COLUMNS)[number], string>;

const NOT_A_LINK_TO_ENCAJA =
  /(?:@|%40)[^@/]+\.|[?&](?:phone|tel|cel|whatsapp)\w*=|\/\/(?:[^/]*\.)?(?:wa\.me|wa\.link|whatsapp\.com|t\.me|goo\.gl)(?:[/?#:]|$)/i;
const MAX_LINK_LENGTH = 2048;
const MAX_DISTRICT_LENGTH = 60;

type LeftOut = 'rooms or of unknown rental unit' | 'not a monthly rental' | 'without permission' | 'without facts';

export type EncajaExport =
  | { status: 'file'; csv: string; homes: number; notes: string[] }
  | { status: 'no_file'; reason: string; notes: string[] };

export function planEncajaExport(
  { homes, collections }: ExportSnapshot,
  refusalOf: (search: string) => string | undefined,
): EncajaExport {
  const refusals = new Map(
    [...new Set(homes.flatMap(({ links }) => links.flatMap(({ searches }) => searches)))].map(
      (search) => [search, refusalOf(search)] as const,
    ),
  );
  const isPermittedSearch = (search: string) => refusals.get(search) === undefined;
  const isPermitted = ({ searches }: ExportLink) => searches.some(isPermittedSearch);

  const judged = homes.map((home) => ({ home, ...judge(home, isPermitted) }));
  const included = judged.flatMap(({ home, cells }) => (cells ? [{ home, cells }] : []));
  const searches = new Set(
    included.flatMap(({ home }) => home.links.flatMap((link) => link.searches.filter(isPermittedSearch))),
  );
  const notes = [
    ...leftOutNotes(judged.flatMap(({ leftOut }) => leftOut ?? [])),
    ...new Set([...refusals.values()].filter((refusal) => refusal !== undefined)),
  ];

  const unfinished = collections.filter(({ search, state }) => searches.has(search) && state !== 'complete');
  if (unfinished.length > 0) {
    return { status: 'no_file', reason: unfinished.map(whyUnfinished).join('; '), notes };
  }
  if (included.length === 0) {
    return { status: 'no_file', reason: 'there are no current listings to export', notes };
  }
  const lines = [COLUMNS.join(','), ...included.map(({ cells }) => toLine(cells))];
  return { status: 'file', csv: `${lines.join('\r\n')}\r\n`, homes: included.length, notes };
}

function judge(home: ExportHome, isPermitted: (link: ExportLink) => boolean): { cells?: Cells; leftOut?: LeftOut } {
  if (home.rentalUnit !== 'whole_home') return { leftOut: 'rooms or of unknown rental unit' };
  if (home.operation !== 'rent') return { leftOut: 'not a monthly rental' };
  const [lead] = home.links;
  if (!lead || !home.links.every(isPermitted)) return { leftOut: 'without permission' };
  const { codigo, enlace, ...facts } = toCells(home, lead.url);
  if (Object.values(facts).every((cell) => cell === '')) return { leftOut: 'without facts' };
  return { cells: { codigo, enlace, ...facts } };
}

function toCells(home: ExportHome, url: string): Cells {
  const rent = readableMoney(home.price);
  const maintenance = home.maintenance === 'included' ? null : readableMoney(home.maintenance);
  return {
    codigo: home.homeId,
    enlace: isReadableLink(url) ? url : '',
    alquiler: rent?.amount ?? '',
    moneda: rent?.currency ?? '',
    mantenimiento: home.maintenance === 'included' ? 'incluido' : (maintenance?.amount ?? ''),
    moneda_mantenimiento: maintenance?.currency ?? '',
    area_m2: decimal(home.areaM2),
    dormitorios: home.bedrooms === null ? '' : String(home.bedrooms),
    distrito: readableDistrict(home.district),
    balcon: yesOrNo(home.balcony),
    estacionamiento: yesOrNo(home.parking),
    mascotas: yesOrNo(home.petsAllowed),
    amoblado: yesOrNo(home.furnished),
  };
}

function isReadableLink(url: string): boolean {
  return url.length <= MAX_LINK_LENGTH && !NOT_A_LINK_TO_ENCAJA.test(url);
}

function decimal(value: number | null): string {
  const rounded = value === null ? 0 : Math.round(value * 100) / 100;
  return rounded > 0 ? String(rounded) : '';
}

function readableMoney(money: Money | null): { amount: string; currency: string } | null {
  const amount = decimal(money?.amount ?? null);
  return amount ? { amount, currency: money?.currency ?? '' } : null;
}

function readableDistrict(district: string | null): string {
  return district && district.length <= MAX_DISTRICT_LENGTH && !/[\d@\uFFFD]/.test(district) ? district : '';
}

function yesOrNo(value: boolean | null): string {
  if (value === null) return '';
  return value ? 'si' : 'no';
}

function toLine(cells: Cells): string {
  return COLUMNS.map((column) => quote(cells[column])).join(',');
}

function quote(cell: string): string {
  return /[",\r\n]/.test(cell) ? `"${cell.replaceAll('"', '""')}"` : cell;
}

function leftOutNotes(leftOut: LeftOut[]): string[] {
  return [...groupBy(leftOut, (why) => why)].map(([why, homes]) => `Homes left out, ${why}: ${homes.length}`);
}

function whyUnfinished({ search, startedAt, reason }: LatestCollection): string {
  return `the latest collection of ${search}, started at ${startedAt}, is not complete: ${
    reason ?? 'still running, or pages are missing'
  }`;
}
