import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import axios, { AxiosError, type InternalAxiosRequestConfig } from 'axios';
import { ApiClientService } from '../src/services/api-client.service';

type Answer = number | 'ECONNABORTED' | 'ECONNREFUSED';

const collection = { search: 'https://listings.test/search', startedAt: '2026-01-02T03:04:05.000Z', page: 1, pages: 1 };

const submit = async (t: TestContext, answers: Answer[]) => {
  const sent: unknown[] = [];
  const pauses: unknown[] = [];
  const adapter = axios.defaults.adapter;
  t.after(() => (axios.defaults.adapter = adapter));
  axios.defaults.adapter = async (config: InternalAxiosRequestConfig) => {
    sent.push(config.data);
    const answer = answers.shift() ?? 200;
    const response = { data: { jobId: 'job-test' }, status: Number(answer), statusText: '', headers: {}, config };
    if (answer === 200) return response;
    if (typeof answer === 'string') throw new AxiosError(answer, answer, config);
    throw new AxiosError(`Request failed with status code ${answer}`, undefined, config, null, response);
  };
  t.mock.method(globalThis, 'setTimeout', (callback: () => void, delay: number) => {
    pauses.push(delay);
    callback();
  });

  const result = await new ApiClientService().submitScrapeJob(collection.search, [], undefined, collection);

  return { result, sent, pauses };
};

test('submits the same page again, after a pause, until it is accepted', async (t) => {
  for (const failure of ['ECONNABORTED', 'ECONNREFUSED', 503] as const) {
    await t.test(String(failure), async (each) => {
      const { result, sent, pauses } = await submit(each, [failure, failure]);

      assert.equal(result.success, true);
      assert.equal(sent.length, 3);
      assert.equal(new Set(sent).size, 1);
      assert.deepEqual(pauses, [10_000, 10_000]);
    });
  }
});

test('a refused submission is final', async (t) => {
  for (const status of [400, 403]) {
    await t.test(String(status), async (each) => {
      const { result, sent } = await submit(each, [status]);

      assert.deepEqual(result, { success: false, error: `Request failed with status code ${status}` });
      assert.equal(sent.length, 1);
    });
  }
});

test('a page that fails three times is reported lost, with the last error', async (t) => {
  const { result, sent } = await submit(t, [500, 502, 'ECONNREFUSED']);

  assert.deepEqual(result, { success: false, error: 'page lost after 3 submissions: ECONNREFUSED' });
  assert.equal(sent.length, 3);
});

test('sends nextPages when present and omits it when absent or empty', async (t) => {
  const sent: unknown[] = [];
  const adapter = axios.defaults.adapter;
  t.after(() => (axios.defaults.adapter = adapter));
  axios.defaults.adapter = async (config: InternalAxiosRequestConfig) => {
    sent.push(config.data);
    return { data: { jobId: 'job-test' }, status: 200, statusText: '', headers: {}, config };
  };
  const nextPages = [{ url: 'https://listings.test/search?page=2', collection: { ...collection, page: 2, pages: 2 } }];
  const client = new ApiClientService();

  await client.submitScrapeJob(collection.search, [], undefined, collection, nextPages);
  await client.submitScrapeJob(collection.search, [], undefined, collection, []);

  assert.deepEqual(JSON.parse(String(sent[0])).nextPages, nextPages);
  assert.equal('nextPages' in JSON.parse(String(sent[1])), false);
});
