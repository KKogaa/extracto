import { readFileSync } from 'node:fs';
import type { Action } from '../types/actions';

interface PermissionRecord {
  source: string;
  collect: string[];
  startDate: string;
  endDate: string;
  withdrawnDate?: string;
  robotsExceptions?: string[];
}

const FIELDS = ['source', 'collect', 'startDate', 'endDate', 'withdrawnDate', 'robotsExceptions'];

function isDate(value: unknown): boolean {
  const time = typeof value === 'string' ? Date.parse(value) : NaN;
  return !Number.isNaN(time) && new Date(time).toISOString().slice(0, 10) === value;
}

function isHost(value: unknown): boolean {
  return typeof value === 'string' && URL.canParse(`http://${value}`) && new URL(`http://${value}`).hostname === value;
}

function isPathList(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((prefix: unknown) => typeof prefix === 'string' && prefix.startsWith('/'))
  );
}

function isRecord(value: any): value is PermissionRecord {
  return (
    typeof value === 'object' &&
    value !== null &&
    Object.keys(value).every((field) => FIELDS.includes(field)) &&
    isHost(value.source) &&
    isPathList(value.collect) &&
    isDate(value.startDate) &&
    isDate(value.endDate) &&
    (value.withdrawnDate === undefined || isDate(value.withdrawnDate)) &&
    (value.robotsExceptions === undefined || isPathList(value.robotsExceptions))
  );
}

function readRecords(path: string): PermissionRecord[] {
  const records: unknown = JSON.parse(readFileSync(path, 'utf8'));
  if (!Array.isArray(records) || !records.every(isRecord)) {
    throw new Error('the file is not a list of valid permission records');
  }
  return records;
}

function inactiveReason(record: PermissionRecord, today: string): string | undefined {
  if (record.withdrawnDate !== undefined && record.withdrawnDate <= today) {
    return `was withdrawn on ${record.withdrawnDate}`;
  }
  if (record.endDate < today) {
    return `ended on ${record.endDate}`;
  }
  return record.startDate > today ? `starts on ${record.startDate}` : undefined;
}

function covers(prefixes: string[], path: string): boolean {
  return prefixes.some((prefix) => path === prefix || path.startsWith(prefix.replace(/\/?$/, '/')));
}

function refusalFrom(records: PermissionRecord[], url: string): string | undefined {
  if (!URL.canParse(url) || !/^https?:$/.test(new URL(url).protocol)) {
    return 'Only http and https URLs can have a permission record';
  }
  const { hostname, pathname } = new URL(url);
  const today = new Date().toISOString().slice(0, 10);
  const forSource = records.filter((record) => record.source === hostname);
  if (forSource.length === 0) {
    return `No permission record for ${hostname}`;
  }
  const active = forSource.filter((record) => !inactiveReason(record, today));
  if (active.length === 0) {
    return `Permission for ${hostname} ${inactiveReason(forSource[forSource.length - 1], today)}`;
  }
  return active.some((record) => covers(record.collect, pathname))
    ? undefined
    : `Permission for ${hostname} does not cover ${pathname}`;
}

export function permissionRefusal(recordsPath: string, urls: string[]): string | undefined {
  try {
    const records = readRecords(recordsPath);
    return urls.map((url) => refusalFrom(records, url)).find((reason) => reason !== undefined);
  } catch (error) {
    return `Permission records unavailable: ${error instanceof Error ? error.message : String(error)}`;
  }
}

export function robotsException(recordsPath: string, url: string): boolean {
  const { hostname, pathname } = new URL(url);
  const today = new Date().toISOString().slice(0, 10);
  return readRecords(recordsPath).some(
    (record) =>
      record.source === hostname &&
      !inactiveReason(record, today) &&
      covers(record.collect, pathname) &&
      covers(record.robotsExceptions ?? [], pathname),
  );
}

export function requestedUrls(url: string, actions?: Action[] | null): string[] {
  return [url, ...(actions ?? []).flatMap((action) => (action.type === 'navigate' ? [action.url] : []))];
}
