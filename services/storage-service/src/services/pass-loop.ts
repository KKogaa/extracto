import { CONFIG } from '../config';

export abstract class PassLoop {
  protected stopped = false;
  private current: Promise<void> = Promise.resolve();
  private next?: Promise<void>;
  private timer?: NodeJS.Timeout;

  constructor(private readonly failure: string) {}

  request(): void {
    this.run().catch((error) => console.error(`${this.failure}:`, error));
  }

  run(): Promise<void> {
    const startPass = () => {
      this.next = undefined;
      this.current = this.stopped ? Promise.resolve() : this.pass();
      return this.current;
    };
    this.next ??= this.current.then(startPass, startPass);
    return this.next;
  }

  async stop(): Promise<void> {
    this.stopped = true;
    clearInterval(this.timer);
    await Promise.allSettled([this.current]);
  }

  protected abstract pass(): Promise<void>;

  protected repeat(intervalMs: number = CONFIG.passes.intervalMs): void {
    this.timer = setInterval(() => this.request(), intervalMs);
  }
}
