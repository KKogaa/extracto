import { AwsClient } from 'aws4fetch';
import { load } from 'cheerio';

export interface R2Settings {
  endpoint: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
}

export interface StoredFile {
  name: string;
  storedAt: Date;
}

const NOT_FOUND = 404;

const SETTING_NAMES: Record<keyof R2Settings, string> = {
  endpoint: 'PHOTO_COPIES_R2_ENDPOINT',
  bucket: 'PHOTO_COPIES_R2_BUCKET',
  accessKeyId: 'PHOTO_COPIES_R2_ACCESS_KEY_ID',
  secretAccessKey: 'PHOTO_COPIES_R2_SECRET_ACCESS_KEY',
};

export function missingR2Settings(settings: R2Settings): string[] {
  const keys = Object.keys(SETTING_NAMES) as (keyof R2Settings)[];
  return keys.filter((key) => !settings[key]).map((key) => SETTING_NAMES[key]);
}

export class R2Bucket {
  private readonly signer: AwsClient;

  constructor(private readonly settings: R2Settings & { timeoutMs: number }) {
    const { accessKeyId, secretAccessKey } = settings;
    this.signer = new AwsClient({ accessKeyId, secretAccessKey, service: 's3', region: 'auto' });
  }

  async put(name: string, bytes: Buffer, type: string): Promise<void> {
    const response = await this.send(name, { method: 'PUT', headers: { 'content-type': type }, body: new Uint8Array(bytes) });
    if (!response.ok) throw r2Error(`R2Http${response.status}`);
  }

  async get(name: string): Promise<{ bytes: Buffer; type: string } | undefined> {
    const response = await this.fetchSigned(encodeName(name), { method: 'GET' });
    if (response.status === NOT_FOUND) {
      await response.body?.cancel();
      return undefined;
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw r2Error(`R2Http${response.status}`);
    }
    return { bytes: Buffer.from(await response.arrayBuffer()), type: response.headers.get('content-type') ?? '' };
  }

  async delete(name: string): Promise<void> {
    const response = await this.send(encodeName(name), { method: 'DELETE' });
    if (!response.ok && response.status !== NOT_FOUND) throw r2Error(`R2Http${response.status}`);
  }

  async list(after?: string): Promise<StoredFile[]> {
    const query = new URLSearchParams({ 'list-type': '2', ...(after && { 'continuation-token': after }) });
    const response = await this.send(`?${query}`, { method: 'GET' });
    if (!response.ok) throw r2Error(`R2Http${response.status}`);

    const { files, next } = readList(response.body);
    return next ? [...files, ...(await this.list(next))] : files;
  }

  private async send(name: string, init: RequestInit): Promise<{ ok: boolean; status: number; body: string }> {
    const response = await this.fetchSigned(name, init);
    return { ok: response.ok, status: response.status, body: await response.text() };
  }

  private async fetchSigned(name: string, init: RequestInit): Promise<Response> {
    const { endpoint, bucket, timeoutMs } = this.settings;
    try {
      const signed = await this.signer.sign(new URL(`/${bucket}/${name}`, endpoint), init);
      return await fetch(signed, { redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
    } catch {
      throw r2Error('R2Unreachable');
    }
  }
}

function encodeName(name: string): string {
  return name.split('/').map(encodeURIComponent).join('/');
}

function readList(xml: string): { files: StoredFile[]; next: string } {
  const $ = load(xml, { xml: true });
  const files = $('Contents')
    .toArray()
    .map((entry) => ({
      name: $(entry).children('Key').text(),
      storedAt: new Date($(entry).children('LastModified').text()),
    }));
  return { files, next: $('NextContinuationToken').text() };
}

function r2Error(name: string): Error {
  const error = new Error('The request to R2 failed');
  error.name = name;
  return error;
}
