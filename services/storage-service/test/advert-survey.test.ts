import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runAdvertPagesCli } from '../src/advert-pages-cli';
import { roomverAdvertPlan } from '../src/advert-pages/plans/roomver';
import { formatAdvertSurvey, surveyAdvertPages } from '../src/services/advert-survey';
import type { WaitingPage } from '../src/raw-pages/raw-page-store';

test('survey prints safe tags, hosts, compressed sizes, and marks without leaking text or links', () => {
  const secretText = 'Nombre Inventado Calle Falsa 123';
  const secretPhone = '555019876';
  const secretToken = 'secret-token-xyz';
  const html = `
    <html>
      <body>
        <div class="gallery-wrap"><img src="https://www.roomver.com/uploads/photo-1.jpg?token=${secretToken}" /></div>
        <p>${secretText} ${secretPhone}</p>
        <input type="password" />
      </body>
    </html>
  `;

  const lines = formatAdvertSurvey(
    surveyAdvertPages('roomver.com', [
      { url: 'https://www.roomver.com/aquilerhabitaciones/1', html, compressedSize: 1234 },
      { url: 'https://www.roomver.com/aquilerhabitaciones/2', html, compressedSize: 2345 },
    ])
  ).join('\n');

  assert.match(lines, /compressed bytes: min=1234 median=1790 max=2345/);
  assert.match(lines, /marks: password=2 captcha=0 challenge=0/);
  assert.match(lines, /www\.roomver\.com/);
  for (const secret of [secretText, secretPhone, secretToken, 'photo-1.jpg']) {
    assert.equal(lines.includes(secret), false, `survey leaked ${secret}`);
  }
});

test('advert-pages-cli status, start, and stop drive site state and reprocess stored advert pages', async () => {
  let state: 'proving' | 'running' | 'stopped' = 'proving';
  let reason: string | null = null;
  let reprocessedArgs: unknown[] = [];
  const logs: string[] = [];

  const html = '<div class="info"><p>ID: 42</p><p>Pais: Peru</p></div>';
  const page: WaitingPage = {
    kind: 'readable',
    compressedSize: 512,
    job: { jobId: 'a1', url: 'https://www.roomver.com/aquilerhabitaciones/42', advert: { id: '42', requestedAt: '2026-06-01T00:00:00.000Z' } },
    result: { jobId: 'a1', url: 'https://www.roomver.com/aquilerhabitaciones/42', html, fetchedAt: new Date('2026-06-01T00:00:00.000Z') },
  };

  const deps = {
    findPlan: (domain: string) => (domain === 'roomver.com' ? roomverAdvertPlan : undefined),
    openRawPages: () => ({
      async *newest() {
        yield page;
      },
      markForReprocess: async (...args: unknown[]) => {
        reprocessedArgs = args;
        return { counts: [], marked: 5 };
      },
      close: async () => {},
    }),
    openAdvertStore: () => ({
      store: {
        site: async () => ({
          domain: 'roomver.com',
          state,
          reason,
          day: '2026-06-01',
          opened: 5,
          openedInBatch: 5,
          lastRequestedAt: null,
          waitUntil: null,
        }),
        ensureSite: async () => {
          throw new Error('unexpected');
        },
        setSiteState: async (_d: string, next: 'proving' | 'running' | 'stopped', nextReason: string | null) => {
          state = next;
          reason = nextReason;
        },
        stopSite: async (_d: string, nextReason: string) => {
          state = 'stopped';
          reason = nextReason;
        },
        stats: async () => ({ read: 5, waiting: 0, failed: 0, photoCounts: [0, 0, 0, 0, 0] }),
      },
      close: () => {},
    }),
    surveyLimit: 20,
    now: () => new Date('2026-06-01T12:00:00.000Z'),
    log: (line: string) => logs.push(line),
  };

  await runAdvertPagesCli(['status', 'roomver.com'], deps);
  assert.ok(logs.some((line) => line.includes('state=proving')));
  assert.ok(logs.some((line) => line.includes('recognised 1/1')));

  await runAdvertPagesCli(['start', 'roomver.com'], deps);
  assert.equal(state, 'running');
  assert.deepEqual(reprocessedArgs, ['roomver.com', roomverAdvertPlan.reader.version, true, { advert: true }]);

  await runAdvertPagesCli(['stop', 'roomver.com'], deps);
  assert.equal(state, 'stopped');
  assert.equal(reason, 'stopped_by_cli');
});
