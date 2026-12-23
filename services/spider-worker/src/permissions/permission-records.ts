import { readFileSync } from 'node:fs';
import type { Action } from '../types/actions';

interface PermissionRecord {
  source: string;
  collect: string[];
  startDate: string;
  endDate: string;
  withdrawnDate?: string;
}

const FIELDS = ['source', 'collect', 'startDate', 'endDate', 'withdrawnDate'];

function isDate(value: unknown): boolean {
  const time = typeof value === 'string' ? Date.parse(value) : NaN;
  return !Number.isNaN(time) && new Date(time).toISOString().slice(0, 10) === value;
}

function isHost(value: unknown): boolean {
  return typeof value === 'string' && URL.canParse(`http://${value}`) && new URL(`http://${value}`).hostname === value;
}

function isRecord(value: any): value is PermissionRecord {
  return (
    typeof value === 'object' &&
    value !== null &&
    Object.keys(value).every((field) => FIELDS.includes(field)) &&
    isHost(value.source) &&
    Array.isArray(value.collect) &&
    value.collect.length > 0 &&
    value.collect.every((prefix: unknown) => typeof prefix === 'string' && prefix.startsWith('/')) &&
    isDate(value.startDate) &&
    isDate(value.endDate) &&
    (value.withdrawnDate === undefined || isDate(value.withdrawnDate))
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

function covers(record: PermissionRecord, path: string): boolean {
  return record.collect.some((prefix) => path === prefix || path.startsWith(prefix.replace(/\/?$/, '/')));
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
  return active.some((record) => covers(record, pathname))
    ? undefined
    : `Permission for ${hostname} does not cover ${pathname}`;
}

/** Why the URLs may not be collected, or undefined when the records file at the path permits all of them. */
export function permissionRefusal(recordsPath: string, urls: string[]): string | undefined {
  try {
    const records = readRecords(recordsPath);
    return urls.map((url) => refusalFrom(records, url)).find((reason) => reason !== undefined);
  } catch (error) {
    return `Permission records unavailable: ${error instanceof Error ? error.message : String(error)}`;
  }
}

export function requestedUrls(url: string, actions: Action[] = []): string[] {
  return [url, ...actions.flatMap((action) => (action.type === 'navigate' ? [action.url] : []))];
}
