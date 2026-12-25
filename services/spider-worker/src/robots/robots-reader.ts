import { parseRobots, type RobotsRules } from './robots-rules';

export interface RobotsOptions {
  agent: string;
  timeoutMs: number;
  maxBytes: number;
  maxRedirects: number;
  keepMs: number;
  retryMs: number;
  maxCrawlDelaySeconds: number;
}

export type RobotsReading = { rules: RobotsRules } | { unreadable: string };

const NO_RULES = parseRobots('', '');

export class RobotsReader {
  private readonly readings = new Map<string, { reading: Promise<RobotsReading>; until: number }>();

  constructor(
    private readonly userAgent: string,
    private readonly options: RobotsOptions,
  ) {}

  read(origin: string): Promise<RobotsReading> {
    const kept = this.readings.get(origin);
    if (kept && Date.now() < kept.until) {
      return kept.reading;
    }
    const entry = { reading: this.request(origin), until: Infinity };
    this.readings.set(origin, entry);
    void entry.reading.then((reading) => {
      entry.until = Date.now() + ('rules' in reading ? this.options.keepMs : this.options.retryMs);
    });
    return entry.reading;
  }

  private async request(origin: string): Promise<RobotsReading> {
    try {
      const signal = AbortSignal.timeout(this.options.timeoutMs);
      const response = await this.follow(new URL('/robots.txt', origin), signal, this.options.maxRedirects);
      if (response.status === 404 || response.status === 410) {
        await response.body?.cancel();
        return { rules: NO_RULES };
      }
      return { rules: parseRobots(await this.textOf(response), this.options.agent) };
    } catch (error) {
      const { message, cause } = error as Error;
      return { unreadable: cause instanceof Error ? `${message} (${cause.message})` : message };
    }
  }

  private async follow(url: URL, signal: AbortSignal, redirectsLeft: number): Promise<Response> {
    const response = await fetch(url, { headers: { 'user-agent': this.userAgent }, redirect: 'manual', signal });
    const location = response.headers.get('location');
    if (response.status < 300 || response.status >= 400 || !location) {
      return response;
    }
    await response.body?.cancel();
    const next = new URL(location, url);
    if (next.hostname !== url.hostname) {
      throw new Error(`it redirects to another host, ${next.hostname}`);
    }
    if (redirectsLeft === 0) {
      throw new Error('it redirects too many times');
    }
    return this.follow(next, signal, redirectsLeft - 1);
  }

  private async textOf(response: Response): Promise<string> {
    const type = response.headers.get('content-type') ?? 'no content type';
    if (response.status !== 200 || !/^text\/plain\b/i.test(type)) {
      await response.body?.cancel();
      throw new Error(response.status === 200 ? `it is ${type}, not text/plain` : `HTTP status ${response.status}`);
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of response.body ?? []) {
      size += chunk.length;
      if (size > this.options.maxBytes) {
        throw new Error(`it is larger than ${this.options.maxBytes} bytes`);
      }
      chunks.push(chunk);
    }
    return Buffer.concat(chunks).toString('utf8');
  }
}
