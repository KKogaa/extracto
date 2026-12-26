import type { RunAlert, RunFlag } from './run-verdict';

export interface AlertChannel {
  send(alert: RunAlert): Promise<void>;
}

export class LogAlertChannel implements AlertChannel {
  async send(alert: RunAlert): Promise<void> {
    console.log(JSON.stringify({ event: 'run_alert', ...alert }));
  }
}

export interface TelegramSettings {
  botToken: string;
  chatId: string;
  timeoutMs: number;
}

const TELEGRAM_API_URL = 'https://api.telegram.org';

export class TelegramAlertChannel implements AlertChannel {
  constructor(
    private readonly settings: TelegramSettings,
    private readonly request: typeof fetch = fetch,
  ) {}

  async send(alert: RunAlert): Promise<void> {
    const response = await this.post(messageOf(alert));
    if (!response.ok) throw sendError(`TelegramHttp${response.status}`);
  }

  private async post(text: string): Promise<Response> {
    const { botToken, chatId, timeoutMs } = this.settings;
    try {
      return await this.request(`${TELEGRAM_API_URL}/bot${botToken}/sendMessage`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ chat_id: chatId, text }),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch {
      // fetch errors can quote the request URL, which holds the token, so none is kept as the cause.
      throw sendError('TelegramUnreachable');
    }
  }
}

export function createAlertChannel(settings: TelegramSettings, request?: typeof fetch): AlertChannel {
  const log = new LogAlertChannel();
  if (!settings.botToken || !settings.chatId) return log;
  const telegram = new TelegramAlertChannel(settings, request);
  return {
    async send(alert) {
      await log.send(alert);
      await telegram.send(alert);
    },
  };
}

// The caller logs errors by name only, so the name says what went wrong.
function sendError(name: string): Error {
  const error = new Error('The Telegram message was not sent');
  error.name = name;
  return error;
}

function messageOf({ site, startedAt, pages, listingsSaved, newHomes, flags }: RunAlert): string {
  return [
    `Extracto run alert: ${site}`,
    `Run started: ${startedAt}`,
    ...flags.map(describe),
    `Pages: ${pages.expected} expected, ${pages.read} read, ${pages.failed} failed, ${pages.missing} missing`,
    `Listings saved: ${listingsSaved}`,
    `New homes: ${newHomes}`,
  ].join('\n');
}

function describe(flag: RunFlag): string {
  switch (flag.kind) {
    case 'mostly_failed':
      return `Mostly failed: ${flag.reason}`;
    case 'few_new_homes':
      return `Few new homes: the median of earlier runs is ${flag.median}`;
  }
}
