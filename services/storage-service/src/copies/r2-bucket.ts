import { AwsClient } from 'aws4fetch';

export interface R2Settings {
  endpoint: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
}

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

  private async send(name: string, init: RequestInit): Promise<Response> {
    const { endpoint, bucket, timeoutMs } = this.settings;
    try {
      const signed = await this.signer.sign(new URL(`/${bucket}/${name}`, endpoint), init);
      const response = await fetch(signed, { redirect: 'manual', signal: AbortSignal.timeout(timeoutMs) });
      await response.arrayBuffer();
      return response;
    } catch {
      throw r2Error('R2Unreachable');
    }
  }
}

function r2Error(name: string): Error {
  const error = new Error('R2 did not store a photo copy');
  error.name = name;
  return error;
}
