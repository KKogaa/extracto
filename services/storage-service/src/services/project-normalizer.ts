import type { ProjectCandidate, RealEstateProject } from '../types/project.types';
import type { Money } from '../types/real-estate.types';
import type { Rejection } from '../types/rejection.types';
import {
  isBelowSaleMinimum,
  MAX_DISTRICT_LENGTH,
  readCount,
  readId,
  readLink,
  readMoney,
  readOption,
  readPositive,
  readText,
  type Options,
  type RejectionReason,
} from './listing-normalizer';

const STAGES: Options<NonNullable<RealEstateProject['stage']>> = { planning: true, construction: true, ready: true };

export function normalizeProjects(candidates: ProjectCandidate[]): {
  projects: RealEstateProject[];
  rejections: Rejection[];
} {
  const read = candidates.map(readProject);
  const projects = read.filter((project) => typeof project !== 'string');
  const reasons = read.filter((project) => typeof project === 'string');

  return {
    projects: [...new Map(projects.map((project) => [project.projectId, project])).values()],
    rejections: [...new Set(reasons)].map((reason) => ({
      reason,
      count: reasons.filter((each) => each === reason).length,
    })),
  };
}

function readProject(candidate: ProjectCandidate): RealEstateProject | RejectionReason {
  const projectId = readId(candidate.projectId);
  if (projectId === null) return 'no stable id';

  const url = readLink(candidate.url);
  if (url === null) return 'no link of its own';

  const priceFrom = readPriceFrom(candidate.priceFrom);
  const [areaMinM2, areaMaxM2] = inOrder(readPositive(candidate.areaMinM2), readPositive(candidate.areaMaxM2));
  const [bedroomsMin, bedroomsMax] = inOrder(readCount(candidate.bedroomsMin), readCount(candidate.bedroomsMax));
  if ([priceFrom, areaMinM2, areaMaxM2, bedroomsMin, bedroomsMax].every((fact) => fact === null)) {
    return 'no price, area or bedrooms';
  }

  return {
    projectId,
    domain: readText(candidate.domain) ?? url.hostname,
    url: url.href,
    priceFrom,
    areaMinM2,
    areaMaxM2,
    bedroomsMin,
    bedroomsMax,
    district: readText(candidate.district, MAX_DISTRICT_LENGTH),
    stage: readOption(STAGES, candidate.stage),
  };
}

function readPriceFrom(value: unknown): Money | null {
  const price = readMoney(value);
  return price === null || isBelowSaleMinimum(price) ? null : price;
}

function inOrder(min: number | null, max: number | null): [number | null, number | null] {
  return min !== null && max !== null && min > max ? [null, null] : [min, max];
}
