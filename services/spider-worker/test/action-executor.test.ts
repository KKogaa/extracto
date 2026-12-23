import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import type { BrowserContext, Page } from 'playwright';
import { ActionExecutor } from '../src/services/action-executor.service';

test('keeps going after a failed action and returns the saved data', async () => {
  mock.method(console, 'error', () => {});
  const page = {
    click: async () => {
      throw new Error('no such element');
    },
    content: async () => '<html>invented</html>',
  } as unknown as Page;

  const { results, extractedData } = await new ActionExecutor().executeActions(page, {} as BrowserContext, [
    { type: 'click', selector: '#missing' },
    { type: 'getContent', saveTo: 'pageHtml' },
  ]);

  assert.deepEqual(
    results.map(({ success, error }) => ({ success, error })),
    [
      { success: false, error: 'no such element' },
      { success: true, error: undefined },
    ],
  );
  assert.deepEqual(extractedData, { pageHtml: '<html>invented</html>' });
});
