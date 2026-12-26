import { PassLoop } from '../services/pass-loop';
import type { TursoPermissionStore } from '../turso/permission-store';
import { areSameDates, permittedDates, readPermissionRecords } from './permitted-dates';

export class PermissionCheck extends PassLoop {
  private lastProblem?: string;

  constructor(
    private readonly store: Pick<TursoPermissionStore, 'read' | 'replace'>,
    private readonly recordsPath: string
  ) {
    super('The permission dates in Turso are checked again within a minute');
  }

  start(): void {
    this.repeat();
    this.request();
  }

  protected async pass(): Promise<void> {
    const { records, problem } = readPermissionRecords(this.recordsPath);
    if (problem && problem !== this.lastProblem) console.error(`No search is permitted in Turso: ${problem}`);
    this.lastProblem = problem;

    const { searches, dates } = await this.store.read();
    const permitted = permittedDates(records, searches);
    if (areSameDates(dates, permitted)) return;
    await this.store.replace(permitted);
    console.log(`Permission dates in Turso replaced: ${dates.length} before, ${permitted.length} now`);
  }
}
