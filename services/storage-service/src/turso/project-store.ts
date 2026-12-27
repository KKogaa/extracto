import type { Client, InStatement } from '@libsql/client';
import type { RealEstateProject } from '../types/project.types';

const UPSERT_PROJECT = `INSERT INTO projects (
    domain, project_id, url, price_from_amount, price_from_currency, area_min_m2, area_max_m2,
    bedrooms_min, bedrooms_max, district, stage, first_seen_at, last_seen_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT (domain, project_id) DO UPDATE SET
    url = excluded.url,
    price_from_amount = excluded.price_from_amount, price_from_currency = excluded.price_from_currency,
    area_min_m2 = excluded.area_min_m2, area_max_m2 = excluded.area_max_m2,
    bedrooms_min = excluded.bedrooms_min, bedrooms_max = excluded.bedrooms_max,
    district = excluded.district, stage = excluded.stage, last_seen_at = excluded.last_seen_at
  WHERE excluded.last_seen_at >= projects.last_seen_at`;

export class TursoProjectStore {
  constructor(private readonly client: Client) {}

  async saveProjects(projects: RealEstateProject[], observedAt: Date, search: string | null): Promise<number> {
    const seenAt = observedAt.toISOString();
    const links = search === null ? [] : projects.map(({ domain, projectId }) => linkToSearch(domain, projectId, search));
    const upserts = projects.map((project) => ({
      sql: UPSERT_PROJECT,
      args: [
        project.domain,
        project.projectId,
        project.url,
        project.priceFrom?.amount ?? null,
        project.priceFrom?.currency ?? null,
        project.areaMinM2,
        project.areaMaxM2,
        project.bedroomsMin,
        project.bedroomsMax,
        project.district,
        project.stage,
        seenAt,
        seenAt,
      ],
    }));

    const results = await this.client.batch([...upserts, ...links], 'write');
    return results.slice(0, upserts.length).reduce((saved, { rowsAffected }) => saved + rowsAffected, 0);
  }
}

function linkToSearch(domain: string, projectId: string, search: string): InStatement {
  return {
    sql: 'INSERT INTO project_searches (domain, project_id, search) VALUES (?, ?, ?) ON CONFLICT DO NOTHING',
    args: [domain, projectId, search],
  };
}
