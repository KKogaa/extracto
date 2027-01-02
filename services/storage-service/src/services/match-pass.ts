import type { TursoMatchStore } from '../turso/match-store';
import { planMatches, type MatchMode, type MatchRule } from './match-homes';
import { PassLoop } from './pass-loop';

export interface MatchSettings {
  mode: MatchMode;
  rules: readonly MatchRule[];
  intervalMs: number;
}

export class MatchPass extends PassLoop {
  constructor(
    private readonly store: Pick<TursoMatchStore, 'read' | 'applyPlan'>,
    private readonly settings: MatchSettings,
  ) {
    super('Repeated homes are looked for again at the next pass');
  }

  start(): void {
    if (this.settings.mode === 'off') return;
    this.repeat(this.settings.intervalMs);
    this.request();
  }

  protected async pass(): Promise<void> {
    const { mode, rules } = this.settings;
    const { homes, pictures, joins, keptApart } = await this.store.read();
    const plan = planMatches(homes, pictures, joins, keptApart, rules);
    const runId = new Date().toISOString();
    if (mode === 'apply') await this.store.applyPlan(plan, runId);

    console.log(
      JSON.stringify({
        event: 'home_matching',
        mode,
        runId,
        join: plan.join.length,
        separate: plan.separate.length,
        hidden: plan.report.rent.repeats + plan.report.sale.repeats,
      }),
    );
  }
}
