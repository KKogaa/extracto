import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { TestContext } from 'node:test';

export interface StoredObject {
  type?: string;
  bytes: Buffer;
}

export async function startFakeR2(t: TestContext) {
  const objects = new Map<string, StoredObject>();
  const requests: { method?: string; path: string; authorization?: string }[] = [];
  const answers = { statusOf: (_path: string) => 200 };

  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk);
    const path = String(request.url);
    const { authorization, 'content-type': type } = request.headers;
    requests.push({ method: request.method, path, authorization });

    const status = answers.statusOf(path);
    if (status === 200) objects.set(path, { type, bytes: Buffer.concat(chunks) });
    response.writeHead(status).end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());

  const { port } = server.address() as AddressInfo;
  const settings = {
    endpoint: `http://127.0.0.1:${port}`,
    bucket: 'invented-bucket',
    accessKeyId: 'invented-id',
    secretAccessKey: 'invented-secret',
    timeoutMs: 2_000,
  };
  return { settings, objects, requests, answers };
}
