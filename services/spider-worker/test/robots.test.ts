import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, mock, test } from 'node:test';
import { CONFIG } from '../src/config';
import { FetchService } from '../src/services/fetch.service';
import type { Action } from '../src/types/actions';

const directory = mkdtempSync(join(tmpdir(), 'robots-'));
const recordsPath = join(directory, 'permissions.json');
const record = { source: 'localhost', collect: ['/'], startDate: '2000-01-01', endDate: '2999-12-31' };

const service = new FetchService(recordsPath, { ...CONFIG.robots, keepMs: 0, retryMs: 0, timeoutMs: 500 });
let visits: { path: string; at: number }[] = [];
let robots: { status: number; text: string; delayMs?: number };
let onVisit: () => void;
let server: Server;
let origin: string;

const disallow = (...lines: string[]) => ({ status: 200, text: ['User-agent: *', 'Disallow: /closed', ...lines].join('\n') });
const page = (html: string) => `${origin}/open?html=${encodeURIComponent(html)}`;
const redirect = (to: string) => `${origin}/open?to=${encodeURIComponent(to)}`;
const run = (url: string, actions?: Action[]) => service.fetchPage({ jobId: 'job', url, actions });
const visit = (url: string, ...then: Action[]) => run(url, [{ type: 'navigate', url }, ...then]);
const pause: Action = { type: 'waitForTimeout', timeout: 1500 };
const click: Action = { type: 'click', selector: 'a' };
const paths = () => visits.map(({ path }) => path);

before(async () => {
  mock.method(console, 'error', () => {});
  server = createServer((request, response) => {
    const { pathname, searchParams } = new URL(request.url!, 'http://ignored');
    if (pathname === '/robots.txt') {
      const { status, text, delayMs = 0 } = robots;
      setTimeout(() => response.writeHead(status, { 'content-type': 'text/plain' }).end(text), delayMs);
      return;
    }
    if (pathname === '/favicon.ico') {
      response.writeHead(404).end();
      return;
    }
    visits.push({ path: pathname, at: performance.now() });
    onVisit();
    const location = searchParams.get('to');
    if (location) {
      response.writeHead(302, { location }).end();
      return;
    }
    response.writeHead(200, { 'content-type': 'text/html' }).end(searchParams.get('html') ?? '<p>invented</p>');
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  origin = `http://localhost:${(server.address() as AddressInfo).port}`;
  await service.initialize();
});

beforeEach(() => {
  visits = [];
  onVisit = () => {};
  robots = disallow();
  writeFileSync(recordsPath, JSON.stringify([record]));
});

after(async () => {
  await service.close();
  server.close();
  rmSync(directory, { recursive: true, force: true });
});

test('refuses a job that targets a disallowed path, before requesting any page', async () => {
  const reason = /^Error: robots\.txt of localhost disallows \/closed$/;

  await assert.rejects(run(`${origin}/closed`), reason);
  await assert.rejects(visit(`${origin}/open`, { type: 'navigate', url: `${origin}/closed` }), reason);
  assert.deepEqual(visits, []);
});

test('collects nothing from a site whose robots.txt cannot be read', async () => {
  robots = { status: 503, text: '' };

  await assert.rejects(run(`${origin}/open`), /^Error: robots\.txt of localhost cannot be read: HTTP status 503$/);
  assert.deepEqual(visits, []);
});

test('collects a disallowed path that the permission record names as an exception', async () => {
  writeFileSync(recordsPath, JSON.stringify([{ ...record, robotsExceptions: ['/closed'] }]));

  const direct = await run(`${origin}/closed`);
  const redirected = await run(redirect(`${origin}/closed`));

  assert.match(direct.html, /invented/);
  assert.match(redirected.html, /invented/);
});

const navigations: Record<string, () => Promise<unknown>> = {
  'a redirect': () => run(redirect(`${origin}/closed`)),
  'a click': () => visit(page(`<a href="${origin}/closed">go</a>`), click, pause),
  'a script': () => visit(page(`<script>location.href = '${origin}/closed'</script>`), pause),
  'a popup': () => visit(page(`<script>window.open('${origin}/closed')</script>`), pause),
};

Object.entries(navigations).forEach(([name, navigate]) => {
  test(`stops the job before ${name} reaches a disallowed path`, async () => {
    await assert.rejects(navigate(), /Collection stopped: robots\.txt of localhost disallows \/closed/);
    assert.deepEqual(paths(), ['/open']);
  });
});

test('keeps the crawl delay between the pages of concurrent jobs, redirects included', async () => {
  robots = disallow('Crawl-delay: 1');

  await Promise.all([run(`${origin}/first`), run(`${origin}/second`), run(redirect(`${origin}/third`))]);

  const times = visits.map(({ at }) => at).sort((a, b) => a - b);
  const gaps = times.slice(1).map((at, index) => at - times[index]);
  assert.equal(times.length, 4);
  assert.ok(gaps.every((gap) => gap >= 950), gaps.join(', '));
});

test('stops the job when the permission ends while a request waits for its turn', async () => {
  robots = disallow('Crawl-delay: 1');
  const withdraw = () => writeFileSync(recordsPath, JSON.stringify([{ ...record, withdrawnDate: '2000-01-02' }]));
  onVisit = () => void setTimeout(withdraw, 400);

  await assert.rejects(run(redirect(`${origin}/new`)), /Collection stopped: Permission for localhost was withdrawn/);
  assert.deepEqual(paths(), ['/open']);
});

test('stops the job although the page replaced the refused request during its check', async () => {
  robots = { ...disallow('Crawl-delay: 1'), delayMs: 200 };
  const insistent = page(`<script>setInterval(() => { location.href = '${origin}/closed?' + Date.now(); }, 50)</script>`);
  const next = (path: string): Action => ({ type: 'navigate', url: `${origin}${path}`, waitUntil: 'load' });

  await assert.rejects(
    run(insistent, [{ type: 'navigate', url: insistent, waitUntil: 'load' }, next('/next1'), next('/next2')]),
    /Collection stopped: robots\.txt of localhost disallows \/closed/,
  );
  assert.deepEqual(paths(), ['/open']);
});

test('leaves no turns booked by a page that keeps navigating', async () => {
  robots = disallow('Crawl-delay: 1');
  const restless = page(`<script>setInterval(() => { location.href = '${origin}/next?' + Date.now(); }, 50)</script>`);
  await visit(restless, { type: 'waitForTimeout', timeout: 800 }).catch(() => {});

  const started = performance.now();
  await run(`${origin}/open`);

  assert.ok(performance.now() - started < 3500, String(performance.now() - started));
});

test('collects the page a click leads to, not the one it left, when the delay holds the click', async () => {
  robots = disallow('Crawl-delay: 1');

  const result = await visit(page(`<p>old</p><a href="${page('<p>new</p>')}">go</a>`), click, {
    type: 'getContent',
    saveTo: 'data',
  });

  assert.match(result.extractedData!.data, /new/);
  assert.doesNotMatch(result.extractedData!.data, /old/);
});
