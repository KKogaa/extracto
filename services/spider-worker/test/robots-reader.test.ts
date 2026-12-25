import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, type RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { test, type TestContext } from 'node:test';
import { CONFIG } from '../src/config';
import { RobotsReader } from '../src/robots/robots-reader';

const DISALLOW = 'User-agent: *\nDisallow: /closed';

async function site(t: TestContext, answer: RequestListener): Promise<string> {
  const server = createServer(answer).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const answering =
  (status: number, headers: Record<string, string> = {}, body = ''): RequestListener =>
  (_request, response) =>
    void response.writeHead(status, headers).end(body);

const plain = { 'content-type': 'text/plain; charset=utf-8' };
const reader = (options = {}) => new RobotsReader('test-agent/1.0', { ...CONFIG.robots, timeoutMs: 1000, ...options });

async function rulesOf(origin: string) {
  const reading = await reader().read(origin);
  assert.ok('rules' in reading, JSON.stringify(reading));
  return reading.rules;
}

async function unreadable(origin: string, options = {}): Promise<string> {
  const reading = await reader(options).read(origin);
  assert.ok('unreadable' in reading);
  return reading.unreadable;
}

test('reads the rules, identifying itself as the worker', async (t) => {
  const asked: unknown[] = [];
  const origin = await site(t, (request, response) => {
    asked.push([request.url, request.headers['user-agent']]);
    response.writeHead(200, plain).end(DISALLOW);
  });

  const { allows } = await rulesOf(origin);

  assert.equal(allows('/closed'), false);
  assert.equal(allows('/open'), true);
  assert.deepEqual(asked, [['/robots.txt', 'test-agent/1.0']]);
});

[404, 410].forEach((status) => {
  test(`takes status ${status} as a site without rules`, async (t) => {
    const { allows, crawlDelaySeconds } = await rulesOf(await site(t, answering(status)));

    assert.equal(allows('/closed'), true);
    assert.equal(crawlDelaySeconds, 0);
  });
});

[204, 304, 401, 403, 429, 500, 503].forEach((status) => {
  test(`cannot read status ${status}`, async (t) => {
    assert.equal(await unreadable(await site(t, answering(status, plain))), `HTTP status ${status}`);
  });
});

test('cannot read another content type', async (t) => {
  const page = await site(t, answering(200, { 'content-type': 'text/html' }, DISALLOW));
  const untyped = await site(t, answering(200, {}, DISALLOW));

  assert.equal(await unreadable(page), 'it is text/html, not text/plain');
  assert.equal(await unreadable(untyped), 'it is no content type, not text/plain');
});

test('cannot read a file over the size limit', async (t) => {
  const origin = await site(t, answering(200, plain, DISALLOW));

  assert.ok('rules' in (await reader({ maxBytes: DISALLOW.length }).read(origin)));
  assert.match(await unreadable(origin, { maxBytes: DISALLOW.length - 1 }), /it is larger than/);
});

test('cannot read a site that is slow to answer or to finish', async (t) => {
  const silent = await site(t, () => {});
  const unfinished = await site(t, (_request, response) => void response.writeHead(200, plain).write(DISALLOW));

  assert.match(await unreadable(silent, { timeoutMs: 100 }), /timeout/);
  assert.match(await unreadable(unfinished, { timeoutMs: 100 }), /timeout/);
});

test('cannot read a site that refuses the connection', async () => {
  const server = createServer().listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as AddressInfo;
  server.close();
  await once(server, 'close');

  assert.match(await unreadable(`http://127.0.0.1:${port}`), /fetch failed \(.*ECONNREFUSED/);
});

const redirecting =
  (times: number): RequestListener =>
  (request, response) => {
    const step = Number(new URL(request.url!, 'http://ignored').searchParams.get('step'));
    if (step < times) {
      response.writeHead(302, { location: `/robots.txt?step=${step + 1}` }).end();
      return;
    }
    response.writeHead(200, plain).end(DISALLOW);
  };

test('follows up to 5 redirects on the same host', async (t) => {
  const { allows } = await rulesOf(await site(t, redirecting(5)));
  assert.equal(allows('/closed'), false);

  assert.equal(await unreadable(await site(t, redirecting(6))), 'it redirects too many times');
});

test('does not follow a redirect to another host', async (t) => {
  let reached = false;
  const other = await site(t, (_request, response) => {
    reached = true;
    response.writeHead(200, plain).end();
  });
  const location = other.replace('127.0.0.1', 'localhost');

  assert.equal(await unreadable(await site(t, answering(301, { location }))), 'it redirects to another host, localhost');
  assert.equal(reached, false);
});

const counting = (t: TestContext, status: number) => {
  const count = { requests: 0 };
  const origin = site(t, (request, response) => {
    count.requests += 1;
    answering(status, plain)(request, response);
  });
  return { count, origin };
};

test('shares one request between jobs that read at the same time', async (t) => {
  const { count, origin } = counting(t, 200);
  const shared = reader();
  const url = await origin;

  await Promise.all([shared.read(url), shared.read(url)]);
  await shared.read(url);

  assert.equal(count.requests, 1);
});

test('asks again once a reading is too old, sooner when it was unreadable', async (t) => {
  const readable = counting(t, 200);
  const failing = counting(t, 503);
  const kept = reader({ keepMs: 60_000, retryMs: 20 });
  const brief = reader({ keepMs: 20, retryMs: 60_000 });
  const [good, bad] = await Promise.all([readable.origin, failing.origin]);

  const readAll = () => Promise.all([kept.read(good), kept.read(bad), brief.read(good), brief.read(bad)]);
  await readAll();
  await sleep(50);
  await readAll();

  assert.equal(readable.count.requests, 3);
  assert.equal(failing.count.requests, 3);
});
