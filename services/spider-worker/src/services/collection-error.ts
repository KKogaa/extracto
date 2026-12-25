import type { Page } from 'playwright';

export class CollectionError extends Error {
  constructor(message: string, readonly statusCode?: number) {
    super(message);
    this.name = 'CollectionError';
  }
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
