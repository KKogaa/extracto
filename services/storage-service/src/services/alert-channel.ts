import type { RunAlert } from './run-verdict';

export interface AlertChannel {
  send(alert: RunAlert): Promise<void>;
}

export class LogAlertChannel implements AlertChannel {
  async send(alert: RunAlert): Promise<void> {
    console.log(JSON.stringify({ event: 'run_alert', ...alert }));
  }
}
