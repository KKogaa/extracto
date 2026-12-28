export interface Refusal {
  refused: string;
}

export interface DownloadedPhoto {
  bytes: Buffer;
  type: string;
}

export interface DownloadRules {
  timeoutMs: number;
  maxBytes: number;
}

export const BUSY = 'busy';

const IMAGE_TYPES: [type: string, startsSo: (bytes: Buffer) => boolean][] = [
  ['image/jpeg', (bytes) => bytes.toString('hex', 0, 3) === 'ffd8ff'],
  ['image/png', (bytes) => bytes.toString('hex', 0, 8) === '89504e470d0a1a0a'],
  ['image/webp', (bytes) => bytes.toString('latin1', 0, 4) === 'RIFF' && bytes.toString('latin1', 8, 12) === 'WEBP'],
  ['image/avif', (bytes) => bytes.toString('latin1', 4, 12) === 'ftypavif'],
];

export async function downloadPhoto(
  url: string,
  hosts: readonly string[],
  rules: DownloadRules,
  request: typeof fetch = fetch,
): Promise<DownloadedPhoto | Refusal> {
  if (!isExpected(url, hosts)) return { refused: 'host' };
  try {
    const response = await request(url, {
      headers: { accept: IMAGE_TYPES.map(([type]) => type).join(', '), 'user-agent': 'extracto' },
      redirect: 'manual',
      signal: AbortSignal.timeout(rules.timeoutMs),
    });
    return await readAnswer(response, rules.maxBytes);
  } catch {
    return { refused: BUSY };
  }
}

function isExpected(url: string, hosts: readonly string[]): boolean {
  if (!URL.canParse(url)) return false;
  const { protocol, host } = new URL(url);
  return protocol === 'https:' && hosts.includes(host);
}

async function readAnswer(response: Response, maxBytes: number): Promise<DownloadedPhoto | Refusal> {
  const refused = refusalOf(response.status);
  if (refused) {
    await response.body?.cancel();
    return { refused };
  }
  const bytes = await readUpTo(response.body, maxBytes);
  if (!bytes) return { refused: 'size' };
  const [type] = IMAGE_TYPES.find(([, startsSo]) => startsSo(bytes)) ?? [];
  return type ? { bytes, type } : { refused: 'type' };
}

function refusalOf(status: number): string | undefined {
  if (status === 200) return undefined;
  if (status >= 300 && status < 400) return 'redirect';
  return status >= 500 ? BUSY : `status ${status}`;
}

async function readUpTo(body: AsyncIterable<Uint8Array> | null, maxBytes: number): Promise<Buffer | undefined> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of body ?? []) {
    size += chunk.length;
    if (size > maxBytes) return undefined;
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
