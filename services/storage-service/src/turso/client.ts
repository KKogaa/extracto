import { Client, createClient, LibsqlError } from '@libsql/client';

export interface TursoConfig {
  url: string;
  authToken: string;
}

const REQUEST_TIMEOUT_MS = 15_000;
const LOCAL_URL = /^(?::memory:$|file:)/i;

export function isLocalUrl(url: string): boolean {
  return LOCAL_URL.test(url);
}

export function createTursoClient({ url, authToken }: TursoConfig): Client {
  if (!url) throw new Error('TURSO_DATABASE_URL is not set');
  if (!authToken && !isLocalUrl(url)) throw new Error('TURSO_AUTH_TOKEN is not set');

  try {
    return createClient({ url, authToken, fetch: fetchWithTimeout });
  } catch (error) {
    if (!(error instanceof LibsqlError)) throw error;
    throw new Error(`TURSO_DATABASE_URL is not a usable database URL (${error.code})`);
  }
}

function fetchWithTimeout(request: Request): Promise<Response> {
  return fetch(request, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
}
