import assert from 'node:assert/strict';
import { test, TestContext } from 'node:test';
import { PageRequester } from '../src/services/page-requester';
import type { PageRequest } from '../src/types';

const API = { baseUrl: 'http://fetch-api.test:3000/', timeoutMs: 2_000 };
const STARTED_AT = '2026-01-02T03:00:00.000Z';
const page = (number: number): PageRequest => ({
  url: `https://one.example.test/search?page=${number}`,
  actions: [{ type: 'navigate', url: `https://one.example.test/search?page=${number}` }],
  collection: {
    search: 'https://one.example.test/search',
    startedAt: STARTED_AT,
    page: number,
    pages: 10,
    pageParam: 'page',
  },
});

function setUp(
  t: TestContext,
  options: { alreadyStored?: boolean; respond?: (url: string, init?: RequestInit) => Promise<Response> } = {},
) {
  const calls: { url: string; body: unknown }[] = [];
  t.mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    calls.push({ url, body });
    return options.respond
      ? options.respond(url, init)
      : new Response(JSON.stringify({ status: 'queued' }), { status: 200 });
  });
  const lookedUp: PageRequest['collection'][] = [];
  const requester = new PageRequester(
    {
      hasPageOf: async (collection) => {
        lookedUp.push(collection);
        return options.alreadyStored ?? false;
      },
    },
    API,
  );
  return { requester, calls, lookedUp };
}

test('posts the first remaining page with the rest as nextPages', async (t) => {
  const { requester, calls, lookedUp } = setUp(t);
  const [page2, page3] = [page(2), page(3)];

  assert.equal(await requester.request([page2, page3]), null);
  assert.deepEqual(lookedUp, [page2.collection]);
  assert.deepEqual(calls, [{ url: 'http://fetch-api.test:3000/fetch', body: { ...page2, nextPages: [page3] } }]);
});

test('omits nextPages when posting the last remaining page', async (t) => {
  const { requester, calls } = setUp(t);
  const page10 = page(10);

  assert.equal(await requester.request([page10]), null);
  assert.deepEqual(calls, [{ url: 'http://fetch-api.test:3000/fetch', body: page10 }]);
});

test('skips the post when MongoDB already holds that page', async (t) => {
  const { requester, calls } = setUp(t, { alreadyStored: true });

  assert.equal(await requester.request([page(2), page(3)]), null);
  assert.deepEqual(calls, []);
});

test('returns the refusal text on a 4xx answer', async (t) => {
  const { requester } = setUp(t, {
    respond: async () => new Response(JSON.stringify({ error: 'Permission denied' }), { status: 403 }),
  });

  assert.equal(await requester.request([page(2)]), 'Permission denied');
});

test('throws on a 5xx answer or timeout', async (t) => {
  const serverError = setUp(t, {
    respond: async () => new Response('down', { status: 503 }),
  });
  await assert.rejects(serverError.requester.request([page(2)]), /HTTP 503/);

  const timeout = setUp(t, {
    respond: async () => {
      throw new DOMException('timed out', 'TimeoutError');
    },
  });
  await assert.rejects(timeout.requester.request([page(2)]), /timed out/);
});

test('requestAdvert posts url, actions with {{url}} replaced, and advert without collection', async (t) => {
  const { requester, calls } = setUp(t);
  const url = 'https://www.roomver.com/aquilerhabitaciones/42';
  const advert = { id: '42', requestedAt: STARTED_AT };
  const actions = [
    { type: 'navigate', url: '{{url}}', waitUntil: 'domcontentloaded', timeout: 30_000 },
    { type: 'waitForTimeout', timeout: 3_000 },
  ];

  assert.equal(await requester.requestAdvert(url, actions, advert), null);
  assert.deepEqual(calls, [
    {
      url: 'http://fetch-api.test:3000/fetch',
      body: {
        url,
        actions: [
          { type: 'navigate', url, waitUntil: 'domcontentloaded', timeout: 30_000 },
          { type: 'waitForTimeout', timeout: 3_000 },
        ],
        advert,
      },
    },
  ]);
});
