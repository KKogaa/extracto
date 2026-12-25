import { setTimeout as sleep } from 'node:timers/promises';
import type { RobotsReader } from '../robots/robots-reader';
import { permissionRefusal, robotsException } from './permission-records';

export class CollectionGate {
  private readonly nextTurn = new Map<string, number>();

  constructor(
    private readonly recordsPath: string,
    private readonly robots: Pick<RobotsReader, 'read'>,
    private readonly maxCrawlDelaySeconds: number,
  ) {}

  async refusal(urls: string[]): Promise<string | undefined> {
    const refused = permissionRefusal(this.recordsPath, urls);
    if (refused) {
      return refused;
    }
    const reasons = await Promise.all(urls.map((url) => this.robotsRefusal(new URL(url))));
    return reasons.find((reason) => reason !== undefined);
  }

  async waitTurn(url: string): Promise<void> {
    const { origin, hostname } = new URL(url);
    const reading = await this.robots.read(origin);
    const delay = 'rules' in reading ? Math.min(reading.rules.crawlDelaySeconds, this.maxCrawlDelaySeconds) : 0;
    const turn = Math.max(Date.now(), this.nextTurn.get(hostname) ?? 0);
    this.nextTurn.set(hostname, turn + delay * 1000);
    await sleep(Math.max(0, turn - Date.now()));
  }

  private async robotsRefusal(url: URL): Promise<string | undefined> {
    const { origin, hostname, pathname, search } = url;
    const reading = await this.robots.read(origin);
    if ('unreadable' in reading) {
      return `robots.txt of ${hostname} cannot be read: ${reading.unreadable}`;
    }
    const { crawlDelaySeconds, allows } = reading.rules;
    if (crawlDelaySeconds > this.maxCrawlDelaySeconds) {
      return `robots.txt of ${hostname} asks for ${crawlDelaySeconds} s between pages, more than the worker waits`;
    }
    return allows(pathname + search) || robotsException(this.recordsPath, url.href)
      ? undefined
      : `robots.txt of ${hostname} disallows ${pathname}`;
  }
}
