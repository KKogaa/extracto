import { readFileSync } from 'node:fs';
import { recordsProblem } from './permission-records';

export interface PermissionRecord {
  source: string;
  collect: string[];
  startDate: string;
  endDate: string;
  withdrawnDate?: string;
  photos?: boolean;
  photoCopies?: boolean;
}

export interface PermittedDates {
  search: string;
  startsOn: string;
  endsOn: string;
}

const DAY_MS = 24 * 60 * 60 * 1000;

export function readPermissionRecords(path: string): { records: PermissionRecord[]; problem?: string } {
  try {
    const records: PermissionRecord[] = JSON.parse(readFileSync(path, 'utf8'));
    const problem = recordsProblem(records);
    return problem === undefined ? { records } : { records: [], problem };
  } catch (error) {
    return { records: [], problem: problemWith(error) };
  }
}

export function permittedDates(records: PermissionRecord[], searches: string[]): PermittedDates[] {
  const dates = searches.flatMap((search) =>
    records
      .filter((record) => covers(record, search))
      .map((record) => ({ search, startsOn: record.startDate, endsOn: lastDay(record) })),
  );
  const possible = dates.filter(({ startsOn, endsOn }) => startsOn <= endsOn);
  return [...new Map(possible.map((range) => [keyOf(range), range])).values()];
}

export function photoDates(records: PermissionRecord[], searches: string[]): PermittedDates[] {
  return permittedDates(records.filter((record) => record.photos === true), searches);
}

export function photoCopyDates(records: PermissionRecord[], searches: string[]): PermittedDates[] {
  return permittedDates(
    records.filter((record) => record.photos === true && record.photoCopies === true),
    searches,
  );
}

export function arePhotosAllowed(records: PermissionRecord[], search: string, day: string): boolean {
  return photoDates(records, [search]).some((range) => includesDay(range, day));
}

export function includesDay({ startsOn, endsOn }: PermittedDates, day: string): boolean {
  return startsOn <= day && day <= endsOn;
}

export function areSameDates(some: PermittedDates[], others: PermittedDates[]): boolean {
  const keys = new Set(some.map(keyOf));
  return some.length === others.length && others.every((range) => keys.has(keyOf(range)));
}

function problemWith(error: unknown): string {
  if (error instanceof SyntaxError) return 'the file is not valid JSON';
  const { code } = error as NodeJS.ErrnoException;
  return code === 'ENOENT' ? 'the file is missing' : `the file can't be read (${code})`;
}

function covers({ source, collect }: PermissionRecord, search: string): boolean {
  if (!URL.canParse(search)) return false;
  const { protocol, hostname, pathname } = new URL(search);
  return (
    /^https?:$/.test(protocol) &&
    hostname === source &&
    collect.some((prefix) => pathname === prefix || pathname.startsWith(prefix.replace(/\/?$/, '/')))
  );
}

function lastDay({ endDate, withdrawnDate }: PermissionRecord): string {
  if (withdrawnDate === undefined) return endDate;
  const dayBefore = new Date(Date.parse(withdrawnDate) - DAY_MS).toISOString().slice(0, 10);
  return dayBefore < endDate ? dayBefore : endDate;
}

function keyOf({ search, startsOn, endsOn }: PermittedDates): string {
  return JSON.stringify([search, startsOn, endsOn]);
}
