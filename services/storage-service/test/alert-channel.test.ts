import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { inspect } from 'node:util';
import { createAlertChannel, createOperatorNotice } from '../src/services/alert-channel';
import type { RunAlert } from '../src/services/run-verdict';

const SETTINGS = { apiUrl: 'https://api.telegram.org', botToken: 'invented-token', chatId: '42', timeoutMs: 1_000 };

const ALERT: RunAlert = {
  site: 'one.example.test',
  startedAt: '2026-01-02T03:00:00.000Z',
  pages: { expected: 10, read: 3, failed: 5, missing: 2 },
  listingsSaved: 4,
  newHomes: 1,
  flags: [
    { kind: 'mostly_failed', reason: 'the page timed out' },
    { kind: 'few_new_homes', median: 20 },
  ],
};

const LOG_LINE = JSON.stringify({ event: 'run_alert', ...ALERT });

function setUp(t: TestContext, answer: typeof fetch = async () => new Response('{}')) {
  const logged = t.mock.method(console, 'log', () => {});
  const request = t.mock.fn(answer);
  const lines = () => logged.mock.calls.map(({ arguments: [line] }) => line);
  return { request, lines };
}

test('an alert is logged and sent to the chat', async (t) => {
  const { request, lines } = setUp(t);

  await createAlertChannel(SETTINGS, request).send(ALERT);

  assert.deepEqual(lines(), [LOG_LINE]);
  assert.equal(request.mock.callCount(), 1);
  const [url, init] = request.mock.calls[0].arguments;
  assert.equal(url, 'https://api.telegram.org/botinvented-token/sendMessage');
  assert.equal(init?.method, 'POST');
  assert.deepEqual(JSON.parse(String(init?.body)), {
    chat_id: '42',
    text: [
      'Extracto run alert: one.example.test',
      'Run started: 2026-01-02T03:00:00.000Z',
      'Mostly failed: the page timed out',
      'Few new homes: the median of earlier runs is 20',
      'Pages: 10 expected, 3 read, 5 failed, 2 missing',
      'Listings saved: 4',
      'New homes: 1',
    ].join('\n'),
  });
});

for (const missing of ['botToken', 'chatId'] as const) {
  test(`without ${missing} an alert is only logged`, async (t) => {
    const { request, lines } = setUp(t);

    await createAlertChannel({ ...SETTINGS, [missing]: '' }, request).send(ALERT);

    assert.deepEqual(lines(), [LOG_LINE]);
    assert.equal(request.mock.callCount(), 0);
  });
}

test('a notice is logged and sent to the chat as it is', async (t) => {
  const { request, lines } = setUp(t);

  await createOperatorNotice(SETTINGS, request).send('An invented notice');

  assert.deepEqual(lines(), ['{"event":"operator_notice","text":"An invented notice"}']);
  assert.deepEqual(JSON.parse(String(request.mock.calls[0].arguments[1]?.body)), {
    chat_id: '42',
    text: 'An invented notice',
  });
});

test('without the chat settings a notice is only logged', async (t) => {
  const { request, lines } = setUp(t);

  await createOperatorNotice({ ...SETTINGS, botToken: '' }, request).send('An invented notice');

  assert.deepEqual([lines().length, request.mock.callCount()], [1, 0]);
});

async function failureOf(sending: Promise<void>): Promise<Error> {
  const error = await sending.then(() => assert.fail('the send did not fail'), (reason: Error) => reason);
  assert.doesNotMatch(inspect(error, { showHidden: true }), /invented-token|api\.telegram\.org/);
  return error;
}

test('an answer outside 2xx fails the send and names the status', async (t) => {
  const { request, lines } = setUp(t, async () => new Response('invented-token', { status: 401 }));

  const error = await failureOf(createAlertChannel(SETTINGS, request).send(ALERT));

  assert.equal(error.name, 'TelegramHttp401');
  assert.deepEqual(lines(), [LOG_LINE]);
});

test('a failed request fails the send without quoting the URL', async (t) => {
  const { request } = setUp(t, async (url) => {
    throw new TypeError(`Failed to fetch ${url}`);
  });

  const error = await failureOf(createAlertChannel(SETTINGS, request).send(ALERT));

  assert.equal(error.name, 'TelegramUnreachable');
});

test('a request that hangs is ended after the timeout', async (t) => {
  const { request } = setUp(t, (_url, init) => {
    return new Promise((_resolve, reject) => {
      // Keeps the test alive: the timer behind AbortSignal.timeout does not.
      const alive = setTimeout(() => reject(new Error('never aborted')), 5_000);
      init?.signal?.addEventListener('abort', () => {
        clearTimeout(alive);
        reject(init.signal?.reason);
      });
    });
  });

  const error = await failureOf(createAlertChannel({ ...SETTINGS, timeoutMs: 5 }, request).send(ALERT));

  assert.equal(error.name, 'TelegramUnreachable');
});
