import assert from 'node:assert/strict';
import { test } from 'node:test';
import { UnrecoverableError } from 'bullmq';
import { errors, type BrowserContext, type Page } from 'playwright';
import { ActionExecutor } from '../src/services/action-executor.service';
import { asJobError, PageTimeoutError } from '../src/services/collection-error';
import { FetchService } from '../src/services/fetch.service';
import type { Action } from '../src/types/actions';

const timeOut = async () => {
  throw new errors.TimeoutError('Timeout 30000ms exceeded.');
};

const answering = (status: number) =>
  ((_event: string, listen: (response: unknown) => void) => {
    const frame = {};
    page.mainFrame = () => frame as never;
    listen({ request: () => ({ isNavigationRequest: () => true }), frame: () => frame, status: () => status });
  }) as Page['on'];

const page = {} as Page;

const failureOf = async (action: Action, fake: Partial<Record<keyof Page, unknown>>) => {
  Object.assign(page, { on: () => {}, ...fake });
  const error = await new ActionExecutor().executeActions(page, {} as BrowserContext, [action]).then(
    () => assert.fail('the step did not fail'),
    (reason: unknown) => reason,
  );
  return asJobError(error);
};

const navigate: Action = { type: 'navigate', url: 'https://listings.test/search' };

test('a page that times out while loading is tried again', async () => {
  const onLoad = await failureOf(navigate, { goto: timeOut });
  const afterAClick = await failureOf({ type: 'waitForNavigation' }, { waitForLoadState: timeOut });

  assert.ok(onLoad instanceof PageTimeoutError);
  assert.ok(afterAClick instanceof PageTimeoutError);
  assert.match(onLoad.message, /^Step 1 of 1 \(navigate\) failed: Timeout 30000ms exceeded\./);
});

test('a selector missing from a loaded page is not tried again, though it times out', async () => {
  const error = await failureOf({ type: 'waitForSelector', selector: '#missing' }, { waitForSelector: timeOut });

  assert.ok(error instanceof UnrecoverableError);
  assert.match(error.message, /waitForSelector/);
});

test('a refusal is never tried again, even when the load then times out', async () => {
  for (const status of [400, 403, 429]) {
    const error = await failureOf(navigate, { on: answering(status), goto: timeOut });

    assert.ok(error instanceof UnrecoverableError);
    assert.equal(error.message, `The site answered with HTTP status ${status}`);
  }
});

test('any other failure, such as a missing permission record, is final', async () => {
  const dropped = await failureOf(navigate, {
    goto: async () => {
      throw new Error('net::ERR_CONNECTION_RESET');
    },
  });
  const refused = asJobError(new Error('No permission record for listings.test'));

  assert.ok(dropped instanceof UnrecoverableError);
  assert.ok(refused instanceof UnrecoverableError);
  assert.equal(refused.message, 'No permission record for listings.test');
});

test('a load that times out on a job without actions is tried again', async () => {
  const service = new FetchService('');
  Object.assign(service, {
    browser: {},
    inPermittedPage: (_job: unknown, work: (page: unknown) => unknown) => work({ on: () => {}, goto: timeOut }),
  });

  await assert.rejects(service.fetchPage({ jobId: 'job-test', url: 'https://listings.test/search' }), PageTimeoutError);
});
