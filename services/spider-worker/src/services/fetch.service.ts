import { chromium, Browser, BrowserContext, Page } from 'playwright';
import { CONFIG } from '../config';
import type { FetchJobData, FetchResult } from '../types';
import { NavigationGuard, type Visit } from '../permissions/navigation-guard';
import { requestedUrls } from '../permissions/permission-records';
import { CollectionGate } from '../permissions/collection-gate';
import { RobotsReader, type RobotsOptions } from '../robots/robots-reader';
import { ActionExecutor } from './action-executor.service';
import { watchSiteStatus } from './collection-error';

const { version } = require('../../package.json');

export class FetchService {
  private browser: Browser | null = null;
  private userAgent = '';
  private actionExecutor: ActionExecutor;
  private guard: NavigationGuard | null = null;
  private gate: CollectionGate | null = null;

  constructor(
    private readonly permissionRecordsPath: string,
    private readonly robots: RobotsOptions = CONFIG.robots,
  ) {
    this.actionExecutor = new ActionExecutor();
  }

  async initialize(): Promise<void> {
    this.browser = await chromium.launch({
      headless: true,
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
      ],
    });
    const session = await this.browser.newBrowserCDPSession();
    const { userAgent } = await session.send('Browser.getVersion');
    await session.detach();
    this.userAgent = `${userAgent} extracto/${version} (+${CONFIG.browser.contactUrl})`;
    this.gate = new CollectionGate(
      this.permissionRecordsPath,
      new RobotsReader(this.userAgent, this.robots),
      this.robots.maxCrawlDelaySeconds,
    );
    this.guard = await NavigationGuard.attach(this.browser, this.gate);
    console.log('Playwright browser initialized');
  }

  private newContext(headers: Record<string, string>): Promise<BrowserContext> {
    const extraHTTPHeaders = Object.fromEntries(
      Object.entries(headers).filter(([name]) => !/^(user-agent$|sec-ch-ua)/i.test(name))
    );

    return this.browser!.newContext({
      extraHTTPHeaders,
      userAgent: this.userAgent,
      viewport: CONFIG.browser.viewport,
      locale: CONFIG.browser.locale,
      serviceWorkers: 'block',
    });
  }

  private async inPermittedPage<T>(
    jobData: FetchJobData,
    work: (page: Page, context: BrowserContext, visit: Visit) => Promise<T>
  ): Promise<T> {
    const { url, actions, options = {} } = jobData;
    const refusal = await this.gate!.refusal(requestedUrls(url, actions));
    if (refusal) {
      throw new Error(refusal);
    }

    const context = await this.newContext(options.headers ?? {});
    try {
      const page = await context.newPage();
      return await this.guard!.run(context, page, (visit) => work(page, context, visit));
    } finally {
      await context.close();
    }
  }

  async close(): Promise<void> {
    if (this.browser) {
      await this.browser.close();
      this.browser = null;
      console.log('Playwright browser closed');
    }
  }

  async fetchPage(jobData: FetchJobData): Promise<FetchResult> {
    if (!this.browser) {
      throw new Error('Browser not initialized. Call initialize() first.');
    }

    const { actions } = jobData;

    if (actions && actions.length > 0) {
      return this.executeActionsWorkflow(jobData);
    }

    return this.simpleFetch(jobData);
  }

  private async simpleFetch(jobData: FetchJobData): Promise<FetchResult> {
    const { url, jobId, options = {} } = jobData;
    const {
      waitFor,
      timeout = 30000,
      screenshot = false,
    } = options;

    return this.inPermittedPage(jobData, async (page, _context, visit) => {
      const assertAccepted = watchSiteStatus(page);
      const [navigation] = await Promise.allSettled([
        visit(url, () => page.goto(url, {
          timeout,
          waitUntil: 'networkidle',
        })),
      ]);
      assertAccepted();

      if (navigation.status === 'rejected') {
        throw navigation.reason;
      }
      const response = navigation.value;
      if (!response) {
        throw new Error('Failed to load page');
      }

      if (waitFor) {
        await page.waitForSelector(waitFor, { timeout });
      }

      const html = await page.content();
      const statusCode = response.status();
      const responseHeaders = response.headers();

      let screenshotData: string | undefined;
      if (screenshot) {
        const screenshotBuffer = await page.screenshot({
          fullPage: true,
          type: 'png',
        });
        screenshotData = screenshotBuffer.toString('base64');
      }

      return {
        jobId,
        url,
        html,
        screenshot: screenshotData,
        statusCode,
        headers: responseHeaders,
        fetchedAt: new Date(),
      };
    });
  }

  private async executeActionsWorkflow(jobData: FetchJobData): Promise<FetchResult> {
    const { jobId, actions = [] } = jobData;

    return this.inPermittedPage(jobData, async (page, context, visit) => {
      const { results, extractedData } = await this.actionExecutor.executeActions(
        page,
        context,
        actions,
        visit
      );

      const html = await page.content();
      const currentUrl = page.url();

      return {
        jobId,
        url: currentUrl,
        html,
        fetchedAt: new Date(),
        actionResults: results,
        extractedData,
      };
    });
  }
}
