import type { TursoPermissionStore } from '../turso/permission-store';
import { areSameDates, permittedDates, readPermissionRecords } from './permitted-dates';

type PermissionStore = Pick<TursoPermissionStore, 'read' | 'replace'>;

export function startPermissionCheck(store: PermissionStore, recordsPath: string, intervalMs: number): Promise<void> {
  let lastProblem: string | undefined;

  const check = async () => {
    try {
      const { records, problem } = readPermissionRecords(recordsPath);
      if (problem && problem !== lastProblem) console.error(`No search is permitted in Turso: ${problem}`);
      lastProblem = problem;

      const { searches, dates } = await store.read();
      const permitted = permittedDates(records, searches);
      if (areSameDates(dates, permitted)) return;
      await store.replace(permitted);
      console.log(`Permission dates in Turso replaced: ${dates.length} before, ${permitted.length} now`);
    } catch (error) {
      console.error('Permission check failed, the next one tries again:', error);
    }
  };

  const firstCheck = check();
  let lastCheck = firstCheck;
  setInterval(() => {
    lastCheck = lastCheck.then(check);
  }, intervalMs);
  return firstCheck;
}
