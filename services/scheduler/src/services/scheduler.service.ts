import cron from 'node-cron';
import { readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import type { ScrapeSchedule } from '../types/schedule.types';
import { CONFIG } from '../config';
import { lastDueTime } from './due-time';
import { ExecutorService } from './executor.service';

export class SchedulerService {
  private schedules: Map<string, ScrapeSchedule> = new Map();
  private cronJobs: Map<string, cron.ScheduledTask> = new Map();
  private runningSchedules: Set<string> = new Set();
  private executor: ExecutorService;

  constructor() {
    this.executor = new ExecutorService();
  }

  loadSchedules(): void {
    const files = readdirSync(CONFIG.scheduler.schedulesDir).filter(f => f.endsWith('.json'));
    console.log(`\n📂 Loading ${files.length} schedule(s)...`);
    for (const file of files) {
      try {
        const content = readFileSync(join(CONFIG.scheduler.schedulesDir, file), 'utf-8');
        const schedule: ScrapeSchedule = JSON.parse(content);
        this.schedules.set(schedule.id, schedule);
        console.log(`   ✅ ${schedule.name}`);
      } catch (e) {
        console.error(`   ❌ ${file}`);
      }
    }
  }

  registerSchedules(): void {
    console.log('\n📅 Registering cron jobs...\n');
    for (const [id, schedule] of this.schedules) {
      if (schedule.enabled && cron.validate(schedule.schedule)) {
        const task = cron.schedule(schedule.schedule, () => {
          this.runSchedule(schedule, dueTimeOf(schedule, new Date())).catch(console.error);
        }, { scheduled: true, timezone: CONFIG.scheduler.timezone });
        this.cronJobs.set(id, task);
        console.log(`   ✅ ${schedule.name} - ${schedule.schedule}`);
      } else if (!schedule.enabled) {
        console.log(`   ⏸️  ${schedule.name} (disabled)`);
      }
    }
  }

  async resumeRuns(now: Date = new Date()): Promise<void> {
    const registered = Array.from(this.schedules.values()).filter(({ id }) => this.cronJobs.has(id));
    await Promise.all(registered.map(schedule => this.resumeRun(schedule, now)));
  }

  private async resumeRun(schedule: ScrapeSchedule, now: Date): Promise<void> {
    const startedAt = dueTimeOf(schedule, now);
    if (now.getTime() - startedAt.getTime() > CONFIG.scheduler.resumeWithinMs) return;
    console.log(`🔁 Resuming ${schedule.name}: the run of ${startedAt.toISOString()}`);
    await this.runSchedule(schedule, startedAt);
  }

  async executeNow(scheduleId: string): Promise<void> {
    const schedule = this.schedules.get(scheduleId);
    if (!schedule) throw new Error(`Schedule not found: ${scheduleId}`);
    await this.runSchedule(schedule, new Date());
  }

  private async runSchedule(schedule: ScrapeSchedule, startedAt: Date): Promise<void> {
    if (this.runningSchedules.has(schedule.id)) {
      console.warn(`⏭️  Skipping ${schedule.name}: previous run still in progress`);
      return;
    }
    this.runningSchedules.add(schedule.id);
    try {
      await this.executor.executeSchedule(schedule, startedAt);
    } finally {
      this.runningSchedules.delete(schedule.id);
    }
  }

  stopAll(): void {
    for (const task of this.cronJobs.values()) task.stop();
    this.cronJobs.clear();
  }

  getStats() {
    return {
      totalSchedules: this.schedules.size,
      enabledSchedules: Array.from(this.schedules.values()).filter(s => s.enabled).length,
      activeJobs: this.cronJobs.size,
    };
  }
}

function dueTimeOf({ schedule }: ScrapeSchedule, now: Date): Date {
  return lastDueTime(schedule, CONFIG.scheduler.timezone, now);
}
