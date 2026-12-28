import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { TestContext } from 'node:test';

export interface StoredObject {
  type?: string;
  bytes: Buffer;
}

const BUCKET = 'invented-bucket';

export async function startFakeR2(t: TestContext) {
  const objects = new Map<string, StoredObject>();
  const storedAt = new Map<string, string>();
  const requests: { method?: string; path: string; authorization?: string }[] = [];
  const lists: { path: string; authorization?: string }[] = [];
  const answers = { statusOf: (_path: string, _method?: string) => 200, pageSize: 1_000 };

  const listFrom = (path: string) => {
    const from = Number(new URL(path, 'http://invented').searchParams.get('continuation-token') ?? 0);
    const names = [...objects.keys()];
    const entries = names.slice(from, from + answers.pageSize).map((name) => {
      const date = storedAt.get(name) ?? new Date().toISOString();
      const key = name.replace(`/${BUCKET}/`, '').replaceAll('&', '&amp;');
      return `<Contents><Key>${key}</Key><LastModified>${date}</LastModified></Contents>`;
    });
    const next = from + answers.pageSize;
    const more = next < names.length ? `<NextContinuationToken>${next}</NextContinuationToken>` : '';
    return `<?xml version="1.0" encoding="UTF-8"?><ListBucketResult>${more}${entries.join('')}</ListBucketResult>`;
  };

  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    const path = String(request.url);
    const { method } = request;
    const { authorization, 'content-type': type } = request.headers;
    const isList = method === 'GET' && path.includes('?list-type=2');
    if (isList) lists.push({ path, authorization });
    else requests.push({ method, path, authorization });

    const status = answers.statusOf(path, method);
    if (status === 200 && method === 'PUT') objects.set(path, { type, bytes: Buffer.concat(chunks) });
    if (status === 200 && method === 'DELETE') objects.delete(decodeURIComponent(path));
    if (method === 'GET' && !isList) {
      if (status !== 200) return void response.writeHead(status).end();
      const stored = objects.get(decodeURIComponent(path));
      if (!stored) return void response.writeHead(404).end();
      const headers = stored.type ? { 'content-type': stored.type } : undefined;
      return void response.writeHead(200, headers).end(stored.bytes);
    }
    response.writeHead(status).end(status === 200 && isList ? listFrom(path) : undefined);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());

  const { port } = server.address() as AddressInfo;
  const settings = {
    endpoint: `http://127.0.0.1:${port}`,
    bucket: BUCKET,
    accessKeyId: 'invented-id',
    secretAccessKey: 'invented-secret',
    timeoutMs: 2_000,
  };
  return { settings, objects, storedAt, requests, lists, answers };
}
