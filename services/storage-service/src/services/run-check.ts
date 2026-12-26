import type { DistrictRun, TursoRunStore } from '../turso/run-store';
import type { AlertChannel } from './alert-channel';
import { PassLoop } from './pass-loop';
import { sumPhotoCounts } from './photo-counts';
import { judgeRun, type RunAlert, type RunCounts, type RunLimits, type RunSummary } from './run-verdict';

const OPEN_REASON = 'the run did not finish';

export interface RunCheckSettings extends RunLimits {
  deadlineMs: number;
  submissionSettleMs: number;
  lookbackMs: number;
}

type RunStore = Pick<
  TursoRunStore,
  | 'districtsStartedSince'
  | 'summarizedSince'
  | 'countHomes'
  | 'photoCounts'
  | 'newHomesBefore'
  | 'save'
  | 'unsentAlerts'
  | 'markSent'
>;

interface Run {
  site: string;
  startedAt: string;
  districts: DistrictRun[];
}

export class RunCheck extends PassLoop {
  constructor(
    private readonly runs: RunStore,
    private readonly channel: AlertChannel,
    private readonly siteOf: (search: string) => string | undefined,
    private readonly settings: RunCheckSettings,
    private readonly now: () => Date = () => new Date(),
  ) {
    super('The runs are checked again within a minute');
    const { failedShare, newHomesShare, deadlineMs } = settings;
    if (![failedShare, newHomesShare, deadlineMs].every((value) => value > 0)) {
      throw new Error('A RUN_ALERT_* setting is not a positive number');
    }
  }

  start(): void {
    this.repeat();
    this.request();
  }

  protected async pass(): Promise<void> {
    await this.summarizeFinishedRuns();
    await this.sendUnsentAlerts();
  }

  private async summarizeFinishedRuns(): Promise<void> {
    for (const run of await this.runsToSummarizeOldestFirst()) await this.summarize(run);
  }

  private async sendUnsentAlerts(): Promise<void> {
    for (const alert of await this.runs.unsentAlerts()) await this.send(alert);
  }

  private async runsToSummarizeOldestFirst(): Promise<Run[]> {
    const since = new Date(this.now().getTime() - this.settings.lookbackMs).toISOString();
    const done = new Set((await this.runs.summarizedSince(since)).map(keyOf));
    const districts = await this.runs.districtsStartedSince(since);
    return groupRuns(districts, this.siteOf)
      .filter((run) => !done.has(keyOf(run)) && this.isOver(run))
      .sort((a, b) => a.startedAt.localeCompare(b.startedAt));
  }

  private isOver({ startedAt, districts }: Run): boolean {
    const age = this.now().getTime() - Date.parse(startedAt);
    if (districts.some(({ pages }) => pages === null)) return false;
    if (age >= this.settings.deadlineMs) return true;
    return age >= this.settings.submissionSettleMs && districts.every(({ open }) => !open);
  }

  private async summarize({ site, startedAt, districts }: Run): Promise<void> {
    const end = new Date(Date.parse(startedAt) + this.settings.deadlineMs).toISOString();
    const summary: RunSummary = {
      site,
      startedAt,
      pages: totalPages(districts),
      ...(await this.runs.countHomes(site, startedAt, end)),
    };
    const problems = districts.map(({ open, reason, pages }) => ({
      reason: open ? OPEN_REASON : reason,
      pages: pages!.failed + pages!.missing,
    }));
    const earlier = await this.runs.newHomesBefore(site, startedAt);
    const flags = judgeRun(summary, problems.filter(({ pages }) => pages > 0), earlier, this.settings);
    const photos = sumPhotoCounts(await this.runs.photoCounts(districts.map(({ search }) => search), startedAt));

    await this.runs.save(summary, flags);
    console.log(JSON.stringify({ event: 'run_summary', ...summary, flagged: flags.length > 0 }));
    console.log(JSON.stringify({ event: 'run_photos', site, startedAt, ...photos }));
  }

  private async send(alert: RunAlert): Promise<void> {
    try {
      await this.channel.send(alert);
    } catch (error) {
      console.error(`The alert for the ${alert.site} run of ${alert.startedAt} was not sent (${errorNameOnly(error)}), trying again`);
      return;
    }
    await this.runs.markSent(alert, this.now());
  }
}

function errorNameOnly(error: unknown): string {
  return error instanceof Error ? error.name : typeof error;
}

function keyOf({ site, startedAt }: { site: string; startedAt: string }): string {
  return `${site} ${startedAt}`;
}

function groupRuns(districts: DistrictRun[], siteOf: (search: string) => string | undefined): Run[] {
  const runs = new Map<string, Run>();
  districts.forEach((district) => {
    const site = siteOf(district.search);
    if (site === undefined) return;
    const run = { site, startedAt: district.startedAt };
    const known = runs.get(keyOf(run)) ?? { ...run, districts: [] };
    runs.set(keyOf(run), { ...known, districts: [...known.districts, district] });
  });
  return [...runs.values()];
}

function totalPages(districts: DistrictRun[]): RunCounts {
  const expected = districts.reduce((total, { pages }) => total + pages!.expected, 0);
  const failed = districts.reduce((total, { pages }) => total + pages!.failed, 0);
  const missing = districts.reduce((total, { pages }) => total + pages!.missing, 0);
  return { expected, read: expected - failed - missing, failed, missing };
}
