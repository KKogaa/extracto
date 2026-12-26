import { UnrecoverableError } from 'bullmq';
import type { Page } from 'playwright';

export class CollectionError extends Error {
  constructor(message: string, readonly statusCode?: number) {
    super(message);
    this.name = 'CollectionError';
  }
}

export class PageTimeoutError extends CollectionError {}

// The queue tries a failed job again unless its error is unrecoverable.
export function asJobError(error: unknown): Error {
  if (error instanceof PageTimeoutError) return error;
  return new UnrecoverableError(error instanceof Error ? error.message : String(error));
}

export function watchSiteStatus(page: Page): () => void {
  let status = 0;
  page.on('response', (response) => {
    if (response.request().isNavigationRequest() && response.frame() === page.mainFrame()) {
      status = response.status();
    }
  });
  return () => {
    if (status >= 400) {
      throw new CollectionError(`The site answered with HTTP status ${status}`, status);
    }
  };
}
