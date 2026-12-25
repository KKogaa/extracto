import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, mock, test } from 'node:test';
import { FetchService } from '../src/services/fetch.service';
import type { Action } from '../src/types/actions';

const directory = mkdtempSync(join(tmpdir(), 'permissions-'));
const recordsPath = join(directory, 'permissions.json');
const record = { source: 'localhost', collect: ['/open'], startDate: '2000-01-01', endDate: '2999-12-31' };

const service = new FetchService(recordsPath);
const reached: string[] = [];
const served: string[] = [];
let permitted: Server;
let forbidden: Server;
let allowed: string;
let blocked: string;

async function serve(onRequest: (path: string) => void): Promise<Server> {
  const server = createServer((request, response) => {
    const { pathname, searchParams } = new URL(request.url!, 'http://ignored');
    if (pathname === '/robots.txt') {
      response.writeHead(200, { 'content-type': 'text/plain' }).end();
      return;
    }
    if (pathname !== '/favicon.ico') {
      onRequest(pathname);
    }
    const status = Number(searchParams.get('status'));
    if (status) {
      response.writeHead(status, { 'content-type': 'text/html' }).end(searchParams.get('body') ?? '');
      return;
    }
    const location = searchParams.get('to');
    const rules = searchParams.get('rules');
    if (location) {
      response.writeHead(302, { location }).end();
      return;
    }
    if (pathname === '/open/rules.json') {
      response.writeHead(200, { 'content-type': 'application/speculationrules+json' }).end(searchParams.get('body'));
      return;
    }
    response.writeHead(200, { 'content-type': 'text/html', ...(rules && { 'speculation-rules': `"${rules}"` }) });
    response.end(searchParams.get('html') ?? '<p>invented</p>');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return server;
}

const port = (server: Server) => (server.address() as AddressInfo).port;
const page = (html: string) => `${allowed}/open?html=${encodeURIComponent(html)}`;
const redirect = (to: string) => `${allowed}/open?to=${encodeURIComponent(to)}`;
const run = (url: string, actions?: Action[]) => service.fetchPage({ jobId: 'job', url, actions });
const visit = (url: string, ...then: Action[]) => run(url, [{ type: 'navigate', url }, ...then]);
const pause: Action = { type: 'waitForTimeout', timeout: 1500 };
const stopped = /Collection stopped: No permission record for 127\.0\.0\.1/;

before(async () => {
  mock.method(console, 'error', () => {});
  permitted = await serve((path) => served.push(path));
  forbidden = await serve((path) => reached.push(path));
  allowed = `http://localhost:${port(permitted)}`;
  blocked = `http://127.0.0.1:${port(forbidden)}`;
  await service.initialize();
});

beforeEach(() => {
  reached.length = 0;
  writeFileSync(recordsPath, JSON.stringify([record]));
});

after(async () => {
  await service.close();
  permitted.close();
  forbidden.close();
  rmSync(directory, { recursive: true, force: true });
});

test('collects a permitted page, following permitted redirects and leaving frames alone', async () => {
  const result = await run(redirect(page('<p>listing</p>')));
  assert.match(result.html, /listing/);

  const framed = await run(page(`<iframe src="${blocked}/frame"></iframe>`));
  assert.equal(framed.statusCode, 200);
  assert.deepEqual(reached, ['/frame']);

  const uncovered = await run(page(`<iframe src="${allowed}/closed-frame"></iframe>`));
  assert.equal(uncovered.statusCode, 200);
  assert.ok(served.includes('/closed-frame'));
});

test('refuses a queued job before opening a page, and applies a withdrawal without a restart', async () => {
  await assert.rejects(run(`${blocked}/direct`), /^Error: No permission record for 127\.0\.0\.1$/);
  await assert.rejects(
    run(page('ok'), [{ type: 'navigate', url: `${blocked}/action` }]),
    /No permission record/,
  );

  writeFileSync(recordsPath, JSON.stringify([{ ...record, withdrawnDate: '2000-01-02' }]));
  await assert.rejects(run(page('ok')), /withdrawn on 2000-01-02/);
  assert.deepEqual(reached, []);
});

const navigations: Record<string, () => Promise<unknown>> = {
  'a server redirect': () => run(redirect(`${blocked}/server`)),
  'a redirect chain': () => visit(redirect(redirect(`${blocked}/chain`))),
  'a meta refresh': () => visit(page(`<meta http-equiv="refresh" content="0;url=${blocked}/meta">`), pause),
  'a script redirect': () => visit(page(`<script>location.href = '${blocked}/script'</script>`), pause),
  'a click': () => visit(page(`<a href="${blocked}/click">go</a>`), { type: 'click', selector: 'a' }, pause),
  'a redirected form post': () =>
    visit(
      page(`<form method="post" action="${redirect(`${blocked}/post`)}"><button>go</button></form>`),
      { type: 'click', selector: 'button' },
      pause,
    ),
  'a popup': () => visit(page(`<script>window.open('${blocked}/popup')</script>`), pause),
  'a redirected popup without an opener': () =>
    visit(
      page(`<a target="_blank" rel="noopener" href="${redirect(`${blocked}/blank`)}">go</a>`),
      { type: 'click', selector: 'a' },
      pause,
    ),
};

Object.entries(navigations).forEach(([name, navigate]) => {
  test(`stops the job before ${name} reaches a source without permission`, async () => {
    await assert.rejects(navigate(), stopped);
    assert.deepEqual(reached, []);
  });
});

test('stops on a redirect to a path the record does not cover', async () => {
  await assert.rejects(run(redirect(`${allowed}/closed`)), /does not cover \/closed/);
});

test('does not wait out the remaining actions once stopped', async () => {
  const started = Date.now();
  await assert.rejects(
    visit(redirect(`${blocked}/early`), { type: 'waitForSelector', selector: '#never', timeout: 20000 }),
    stopped,
  );
  assert.ok(Date.now() - started < 10000);
});

test('keeps concurrent jobs apart', async () => {
  const [ok, refused] = await Promise.allSettled([
    visit(page('<p>clean</p>'), pause),
    visit(page(`<script>location.href = '${blocked}/other-job'</script>`), pause),
  ]);

  assert.equal(ok.status, 'fulfilled');
  assert.equal(refused.status, 'rejected');
});

test('sends no speculative prefetch', async () => {
  const rules = JSON.stringify({ prefetch: [{ source: 'list', urls: [`${blocked}/prefetch`], eagerness: 'immediate' }] });
  const inline = `<script type="speculationrules">${rules}</script>`;
  const inserted = `<script>const s = document.createElement('script'); s.type = 'speculationrules';
    s.textContent = JSON.stringify(${rules}); document.head.append(s)</script>`;
  const header = `${allowed}/open?rules=${encodeURIComponent(`/open/rules.json?body=${encodeURIComponent(rules)}`)}`;

  await visit(page(inline), pause);
  await visit(page(inserted), pause);
  await visit(header, pause);
  await run(page(inline));

  assert.deepEqual(reached, []);
});

const answered = (statusCode: number) => ({ statusCode, message: `The site answered with HTTP status ${statusCode}` });

test('fails with the status code when the site answers with an error or refusal', async () => {
  const refusal = `${allowed}/open?status=403&body=refused`;

  await assert.rejects(run(refusal), answered(403));
  await assert.rejects(run(`${allowed}/open?status=500`), answered(500));
  await assert.rejects(visit(refusal, { type: 'getContent', saveTo: 'data' }), answered(403));
  await assert.rejects(
    visit(page(`<a href="${allowed}/open?status=429&body=slow">next</a>`), { type: 'click', selector: 'a' }, pause),
    answered(429),
  );
});
