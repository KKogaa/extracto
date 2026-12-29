import type { AdvertAction } from '../advert-pages/plan';
import type { RawPageStore } from '../raw-pages/raw-page-store';
import type { AdvertPage, PageRequest } from '../types';

const CLIENT_ERROR_START = 400;
const CLIENT_ERROR_END = 499;

export interface FetchApiSettings {
  baseUrl: string;
  timeoutMs: number;
}

export class PageRequester {
  constructor(
    private readonly rawPages: Pick<RawPageStore, 'hasPageOf'>,
    private readonly api: FetchApiSettings,
  ) {}

  async request(nextPages: PageRequest[]): Promise<string | null> {
    const [first, ...rest] = nextPages;
    if (!first) return null;
    if (await this.rawPages.hasPageOf(first.collection)) return null;

    const body = rest.length > 0 ? { ...first, nextPages: rest } : first;
    return this.post(body);
  }

  async requestAdvert(url: string, actions: AdvertAction[], advert: AdvertPage): Promise<string | null> {
    const resolved = actions.map((action) => (action.url === '{{url}}' ? { ...action, url } : action));
    return this.post({ url, actions: resolved, advert });
  }

  private async post(body: unknown): Promise<string | null> {
    const endpoint = `${this.api.baseUrl.replace(/\/$/, '')}/fetch`;
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(this.api.timeoutMs),
    });

    if (response.ok) return null;
    if (response.status >= CLIENT_ERROR_START && response.status <= CLIENT_ERROR_END) {
      return readErrorText(response);
    }
    throw new Error(`fetch-api answered HTTP ${response.status}`);
  }
}

async function readErrorText(response: Response): Promise<string> {
  try {
    const body: unknown = await response.json();
    if (body && typeof body === 'object' && 'error' in body && typeof body.error === 'string' && body.error) {
      return body.error;
    }
  } catch {
    return `HTTP ${response.status}`;
  }
  return `HTTP ${response.status}`;
}
