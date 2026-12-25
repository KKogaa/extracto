import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { BrowserContext, Page } from 'playwright';
import type { Visit } from '../src/permissions/navigation-guard';
import { ActionExecutor } from '../src/services/action-executor.service';

const fakePage = (content: () => Promise<string>) =>
  ({
    on: () => {},
    click: async () => {
      throw new Error('no such element');
    },
    content,
  }) as unknown as Page;

const visit: Visit = (_url, open) => open();

test('fails on the first failed step, naming the step and the reason', async () => {
  let collected = false;
  const page = fakePage(async () => {
    collected = true;
    return '';
  });

  await assert.rejects(
    new ActionExecutor().executeActions(page, {} as BrowserContext, [
      { type: 'click', selector: '#missing' },
      { type: 'getContent' },
    ], visit),
    /^CollectionError: Step 1 of 2 \(click\) failed: no such element$/,
  );
  assert.equal(collected, false);
});

test('keeps the saved data of concurrent jobs apart', async () => {
  const executor = new ActionExecutor();
  const collect = (html: string, delay: number) =>
    executor.executeActions(
      fakePage(() => new Promise((resolve) => setTimeout(() => resolve(html), delay))),
      {} as BrowserContext,
      [
        { type: 'getContent', saveTo: html },
        { type: 'getContent', saveTo: `${html}-again` },
      ],
      visit,
    );

  const [slow, fast] = await Promise.all([collect('first', 20), collect('second', 1)]);

  assert.deepEqual(slow.extractedData, { first: 'first', 'first-again': 'first' });
  assert.deepEqual(fast.extractedData, { second: 'second', 'second-again': 'second' });
});
