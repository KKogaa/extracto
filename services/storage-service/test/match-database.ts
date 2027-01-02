import { createHash } from 'node:crypto';
import type { TestContext } from 'node:test';
import type { Client, InValue } from '@libsql/client';
import type { PictureLook } from '../src/copies/picture-hash';
import { createTursoClient } from '../src/turso/client';
import { TursoCopyStore } from '../src/turso/copy-store';
import { migrate } from '../src/turso/migrate';
import { MIGRATIONS } from '../src/turso/migrations';

const SEEN = '2026-01-02T00:00:00.000Z';

export async function emptyDatabase(t: TestContext): Promise<Client> {
  const client = createTursoClient({ url: ':memory:', authToken: '' });
  t.after(() => client.close());
  await migrate(client, MIGRATIONS);
  return client;
}

export async function addAdvert(
  client: Client,
  site: string,
  homeId: string,
  facts: Record<string, InValue> = {},
  photoKeys: string[] = [],
  photoHost = 'photos.example.com',
): Promise<void> {
  const home = {
    home_id: homeId,
    operation: 'rent',
    property_type: 'apartment',
    price_amount: 2500,
    price_currency: 'PEN',
    area_m2: 60.5,
    bedrooms: 2,
    district: 'Distrito Inventado',
    rental_unit: 'whole_home',
    active: 1,
    first_seen_at: SEEN,
    last_seen_at: SEEN,
    ...facts,
  };
  await insert(client, 'homes', home);
  await insert(client, 'home_sources', {
    domain: site,
    listing_id: homeId,
    home_id: homeId,
    url: `https://${site}/${homeId}`,
    active: home.active,
    first_seen_at: SEEN,
    last_seen_at: SEEN,
  });
  await Promise.all(
    photoKeys.map((key, index) =>
      insert(client, 'listing_photos', {
        domain: site,
        listing_id: homeId,
        position: index + 1,
        photo_key: key,
        url: `https://${photoHost}/${key}.jpg`,
      }),
    ),
  );
}

export async function addCopy(client: Client, site: string, key: string, look?: PictureLook): Promise<void> {
  const copyId = createHash('md5').update(`${site} ${key}`).digest('hex');
  await insert(client, 'photo_copies', { copy_id: copyId, domain: site, photo_key: key, state: 'copied', bytes: 9, changed_at: SEEN });
  if (look) await new TursoCopyStore(client).saveLooks([{ copyId, look }]);
}

function insert(client: Client, table: string, row: Record<string, InValue>) {
  const columns = Object.keys(row);
  return client.execute({
    sql: `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
    args: Object.values(row),
  });
}
