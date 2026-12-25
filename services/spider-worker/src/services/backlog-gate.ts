import type { Queue, Worker } from 'bullmq';

interface BacklogLimits {
  maxCompletedJobs: number;
  checkIntervalMs: number;
}

export class BacklogGate {
  private timer?: NodeJS.Timeout;
  private stopped = false;

  constructor(
    private readonly worker: Pick<Worker, 'isPaused' | 'isRunning' | 'pause' | 'resume'>,
    private readonly queue: Pick<Queue, 'getCompletedCount'>,
    private readonly limits: BacklogLimits
  ) {}

  async start(): Promise<void> {
    this.timer = setInterval(() => this.check(), this.limits.checkIntervalMs);
    await this.check();
  }

  stop(): void {
    this.stopped = true;
    clearInterval(this.timer);
  }

  async check(): Promise<void> {
    try {
      const completed = await this.queue.getCompletedCount();
      if (this.stopped) return;
      await (completed < this.limits.maxCompletedJobs ? this.open() : this.close(completed));
    } catch (error) {
      console.error('Failed to check how many completed jobs wait to be stored:', error);
    }
  }

  private open(): void {
    const takesOrFinishesJobs = this.worker.isRunning();
    if (takesOrFinishesJobs) return;
    this.worker.resume();
    console.log('Taking jobs: there is room for completed jobs');
  }

  private async close(completed: number): Promise<void> {
    if (this.worker.isPaused()) return;
    console.warn(`Taking no new jobs: ${completed} completed jobs wait for storage-service to store them`);
    const doNotWaitForRunningJobs = true;
    await this.worker.pause(doNotWaitForRunningJobs);
  }
}
