import type { JobState } from '../types';
import type { Rejection } from '../types/rejection.types';

export interface JobOutcome {
  jobId: string;
  url: string;
  state: Exclude<JobState, 'unknown'>;
  reason: string | null;
  statusCode: number | null;
  saved: number;
  rejections: Rejection[];
}

export function logJobOutcome({ jobId, url, state, reason, statusCode, saved, rejections }: JobOutcome): void {
  const line = { event: 'job_outcome', jobId, url, state, reason: summaryOf(reason), statusCode, saved, rejections };
  console.log(JSON.stringify(line));
}

function summaryOf(reason: string | null): string | null {
  const [summary] = reason?.split('\n', 1) ?? [null];
  return summary;
}
