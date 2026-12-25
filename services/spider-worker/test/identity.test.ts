import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, IncomingHttpHeaders, Server } from 'node:http';
import { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, test } from 'node:test';
import { chromium } from 'playwright';
import { FetchService } from '../src/services/fetch.service';
import type { Action } from '../src/types/actions';

const directory = mkdtempSync(join(tmpdir(), 'identity-'));
const recordsPath = join(directory, 'permissions.json');
const record = { source: 'localhost', collect: ['/'], startDate: '2000-01-01', endDate: '2999-12-31' };

// Every document reports what its own JavaScript sees.
const PAGE = `<script>
  const data = navigator.userAgentData;
  const report = (extra) => fetch('/report' + location.pathname, { method: 'POST', body: JSON.stringify({
    webdriver: navigator.webdriver, userAgent: navigator.userAgent, platform: navigator.platform,
    hints: { platform: data.platform, brands: data.brands }, ...extra,
  }) });
  report();
  if (location.pathname === '/opener') {
    window.open('/popup');
    window.open('/detached', '_blank', 'noopener');
    new Worker('/worker.js').onmessage = (event) => report({ worker: event.data });
  }
</script>`;

interface Seen {
  headers: IncomingHttpHeaders;
  js?: {
    webdriver: boolean;
    userAgent: string;
    platform: string;
    hints: { platform: string; brands: { brand: string; version: string }[] };
    worker?: string;
  };
}

const service = new FetchService(recordsPath);
const seen = new Map<string, Seen>();
let server: Server;
let origin: string;
let version: string;

before(async () => {
  server = createServer(async (request, response) => {
    const path = request.url!;
    if (path.startsWith('/report/')) {
      const body = Buffer.concat(await request.toArray()).toString();
      const page = seen.get(path.slice('/report'.length))!;
      page.js = { ...page.js, ...JSON.parse(body) };
      response.end();
      return;
    }
    seen.set(path, { headers: request.headers });
    if (path === '/worker.js') {
      response.writeHead(200, { 'content-type': 'text/javascript' }).end('postMessage(navigator.userAgent)');
      return;
    }
    response.writeHead(200, { 'content-type': 'text/html' }).end(PAGE);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  origin = `http://localhost:${(server.address() as AddressInfo).port}`;
  writeFileSync(recordsPath, JSON.stringify([record]));

  const browser = await chromium.launch({ channel: 'chromium' });
  version = browser.version().split('.')[0];
  await browser.close();
  await service.initialize();
});

beforeEach(() => seen.clear());

after(async () => {
  await service.close();
  server.close();
  rmSync(directory, { recursive: true, force: true });
});

const pause: Action = { type: 'waitForTimeout', timeout: 1500 };
const run = (path: string, headers?: Record<string, string>, actions?: Action[]) =>
  service.fetchPage({ jobId: 'job', url: origin + path, actions, options: { headers } });

function assertNormalChrome(path: string): void {
  const { headers, js } = seen.get(path)!;
  assert.ok(js, path);
  const userAgent = headers['user-agent']!;
  assert.match(userAgent, new RegExp(`^Mozilla/5\\.0 \\(X11; Linux x86_64\\) .* Chrome/${version}\\.0\\.0\\.0 Safari/537\\.36$`), path);
  assert.equal(js.userAgent, userAgent, path);
  assert.equal(js.webdriver, false, path);
  assert.match(js.platform, /^Linux /, path);
  assert.equal(js.hints.platform, 'Linux', path);
  assert.equal(headers['sec-ch-ua-platform'], '"Linux"', path);

  const { brands } = js.hints;
  assert.equal(brands.find(({ brand }) => brand === 'Chromium')?.version, version, path);
  assert.equal(headers['sec-ch-ua'], brands.map((b) => `"${b.brand}";v="${b.version}"`).join(', '), path);
  assert.doesNotMatch(JSON.stringify([headers, js]), /headless|extracto/i, path);
}

test('presents a simple fetch as a normal Chrome', async () => {
  await run('/simple');

  assertNormalChrome('/simple');
});

test('presents an action workflow, its popups and its workers as a normal Chrome', async () => {
  await run('/', undefined, [{ type: 'navigate', url: `${origin}/opener` }, pause]);

  ['/opener', '/popup', '/detached'].forEach(assertNormalChrome);
  assert.equal(seen.get('/opener')!.js!.worker, seen.get('/opener')!.headers['user-agent']);
  assert.equal(seen.get('/worker.js')!.headers['user-agent'], seen.get('/opener')!.headers['user-agent']);
});

test("honours a job's User-Agent and client hint headers", async () => {
  const userAgent = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) InventedBrowser/1.0';
  const headers = { 'User-Agent': userAgent, 'sec-ch-ua': '"Invented";v="1"', 'Sec-CH-UA-Platform': '"Windows"' };

  await run('/job', headers);

  const { headers: received, js } = seen.get('/job')!;
  assert.equal(received['user-agent'], userAgent);
  assert.equal(received['sec-ch-ua'], '"Invented";v="1"');
  assert.equal(received['sec-ch-ua-platform'], '"Windows"');
  assert.equal(js!.userAgent, userAgent);
  assert.equal(js!.hints.platform, 'Windows');
});
