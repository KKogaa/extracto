import type { Browser, BrowserContext, CDPSession, Page } from 'playwright';
import type { CollectionGate } from './collection-gate';

// Chromium sends speculation-rules prefetches without pausing them in any DevTools interception.
const REMOVE_SPECULATION_RULES = `new MutationObserver(() => {
  document.querySelectorAll('script[type*="speculationrules" i]').forEach((script) => script.remove());
}).observe(document, { childList: true, subtree: true });`;

export type Visit = <T>(url: string, open: () => Promise<T>) => Promise<T>;

interface Watch {
  context: BrowserContext;
  refusal?: string;
  turnTaken?: string;
}

// Playwright routes do not see redirected requests, so this uses the browser's DevTools session.
export class NavigationGuard {
  private readonly watches = new Map<string, Watch>();
  private readonly checks = new Set<Promise<void>>();

  private constructor(
    private readonly session: CDPSession,
    private readonly gate: CollectionGate,
  ) {}

  static async attach(browser: Browser, gate: CollectionGate): Promise<NavigationGuard> {
    const session = await browser.newBrowserCDPSession();
    const guard = new NavigationGuard(session, gate);
    session.on('Fetch.requestPaused', (event) => guard.track(event));
    await session.send('Fetch.enable', {
      patterns: [
        { resourceType: 'Document', requestStage: 'Request' },
        { resourceType: 'Document', requestStage: 'Response' },
      ],
    });
    return guard;
  }

  async run<T>(context: BrowserContext, page: Page, work: (visit: Visit) => Promise<T>): Promise<T> {
    await context.addInitScript(REMOVE_SPECULATION_RULES);
    const id = await this.contextId(context, page);
    const watch: Watch = { context };
    this.watches.set(id, watch);

    const [outcome] = await Promise.allSettled([work((url, open) => this.visit(watch, url, open))]);
    await Promise.all(this.checks);
    this.watches.delete(id);

    if (watch.refusal) {
      throw new Error(`Collection stopped: ${watch.refusal}`);
    }
    if (outcome.status === 'rejected') {
      throw outcome.reason;
    }
    return outcome.value;
  }

  private async visit<T>(watch: Watch, url: string, open: () => Promise<T>): Promise<T> {
    await this.gate.waitTurn(url);
    watch.turnTaken = new URL(url).hostname;
    try {
      return await open();
    } finally {
      watch.turnTaken = undefined;
    }
  }

  private async contextId(context: BrowserContext, page: Page): Promise<string> {
    const session = await context.newCDPSession(page);
    const { targetInfo } = await session.send('Target.getTargetInfo');
    await session.detach();
    return targetInfo.browserContextId!;
  }

  private async targetOf(requestId: string, frameId: string) {
    try {
      return (await this.session.send('Target.getTargetInfo', { targetId: frameId })).targetInfo;
    } catch (error) {
      if (String(error).includes('No target with given id')) {
        return undefined;
      }
      await this.session.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' });
      throw error;
    }
  }

  private track(event: any): void {
    const check = this.handle(event)
      .catch((error) => console.error('Navigation check failed:', error))
      .finally(() => this.checks.delete(check));
    this.checks.add(check);
  }

  private async handle(event: any): Promise<void> {
    const { requestId, frameId, request, responseStatusCode, responseHeaders } = event;

    if (responseStatusCode !== undefined) {
      await this.session.send('Fetch.continueResponse', {
        requestId,
        responseCode: responseStatusCode,
        responseHeaders: responseHeaders.filter(
          ({ name }: { name: string }) => name.toLowerCase() !== 'speculation-rules',
        ),
      });
      return;
    }

    const target = event.responseErrorReason ? undefined : await this.targetOf(requestId, frameId);
    if (target?.type !== 'page') {
      await this.session.send('Fetch.continueRequest', { requestId });
      return;
    }

    const watch = this.watches.get(target.browserContextId!);
    const refusal = await this.gate.refusal([request.url]);
    if (!refusal) {
      void this.release(requestId, request.url, watch).catch((error) => console.error('Page request not sent:', error));
      return;
    }

    await this.session.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' });
    if (watch && !watch.refusal) {
      watch.refusal = refusal;
      await watch.context.close();
    }
  }

  private async release(requestId: string, url: string, watch?: Watch): Promise<void> {
    if (watch?.turnTaken === new URL(url).hostname) {
      watch.turnTaken = undefined;
    } else {
      await this.gate.waitTurn(url);
    }
    if (watch && ![...this.watches.values()].includes(watch)) {
      return;
    }
    await this.session.send('Fetch.continueRequest', { requestId });
  }
}
