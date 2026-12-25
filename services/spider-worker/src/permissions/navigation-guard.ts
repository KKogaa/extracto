import type { Browser, BrowserContext, CDPSession, Page } from 'playwright';
import type { CollectionGate } from './collection-gate';

// Chromium sends speculation-rules prefetches without pausing them in any DevTools interception.
const REMOVE_SPECULATION_RULES = `new MutationObserver(() => {
  document.querySelectorAll('script[type*="speculationrules" i]').forEach((script) => script.remove());
}).observe(document, { childList: true, subtree: true });`;

export type Visit = <T>(url: string, open: () => Promise<T>) => Promise<T>;

interface Watch {
  context: BrowserContext;
  checks: Set<Promise<void>>;
  latestRequest: Map<string, string>;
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
    session.on('Fetch.requestPaused', (event) => guard.track(guard.checks, guard.handle(event)));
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
    const watch: Watch = { context, checks: new Set(), latestRequest: new Map() };
    this.watches.set(id, watch);

    const [outcome] = await Promise.allSettled([work((url, open) => this.visit(watch, url, open))]);
    await Promise.all(this.checks);
    await Promise.all(watch.checks);
    this.watches.delete(id);
    watch.latestRequest.clear();

    if (watch.refusal) {
      throw new Error(`Collection stopped: ${watch.refusal}`);
    }
    if (outcome.status === 'rejected') {
      throw outcome.reason;
    }
    return outcome.value;
  }

  private async visit<T>(watch: Watch, url: string, open: () => Promise<T>): Promise<T> {
    await this.gate.waitTurn(url, () => !watch.refusal);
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

  private track(checks: Set<Promise<void>>, work: Promise<void>): void {
    const check = work
      .catch((error) => console.error('Navigation check failed:', error))
      .finally(() => checks.delete(check));
    checks.add(check);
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
    if (!watch) {
      await this.session.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' });
      return;
    }
    watch.latestRequest.set(frameId, requestId);
    this.track(watch.checks, this.check(watch, frameId, requestId, request.url));
  }

  private async check(watch: Watch, frameId: string, requestId: string, url: string): Promise<void> {
    const refusal = await this.gate.refusal([url]);
    if (refusal) {
      await this.refuse(watch, requestId, refusal);
      return;
    }
    if (watch.turnTaken === new URL(url).hostname) {
      watch.turnTaken = undefined;
      await this.session.send('Fetch.continueRequest', { requestId });
      return;
    }
    void this.sendInTurn(watch, frameId, requestId, url).catch((error) =>
      console.error('Page request not sent:', error),
    );
  }

  private async sendInTurn(watch: Watch, frameId: string, requestId: string, url: string): Promise<void> {
    const wanted = () => !watch.refusal && watch.latestRequest.get(frameId) === requestId;
    if (!(await this.gate.waitTurn(url, wanted))) {
      return;
    }
    const refusal = await this.gate.refusal([url]);
    if (refusal) {
      await this.refuse(watch, requestId, refusal);
      return;
    }
    await this.session.send('Fetch.continueRequest', { requestId });
  }

  private async refuse(watch: Watch, requestId: string, refusal: string): Promise<void> {
    const alreadyStopped = watch.refusal !== undefined;
    watch.refusal ??= refusal;
    await this.session.send('Fetch.failRequest', { requestId, errorReason: 'BlockedByClient' });
    if (!alreadyStopped) {
      await watch.context.close();
    }
  }
}
