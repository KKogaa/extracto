import { parseExpression } from 'cron-parser';

export function lastDueTime(expression: string, timezone: string, now: Date): Date {
  const justAfterNow = new Date(now.getTime() + 1);
  return parseExpression(expression, { currentDate: justAfterNow, tz: timezone }).prev().toDate();
}
