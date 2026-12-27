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

type ProjectRejectionReason = RejectionReason | 'not for sale';

const STAGES: Options<NonNullable<RealEstateProject['stage']>> = { planning: true, construction: true, ready: true };

export function normalizeProjects(candidates: ProjectCandidate[]): {
  projects: RealEstateProject[];
  rejections: Rejection[];
} {
  const read = candidates.map(readProject);
  const projects = read.filter((project) => typeof project !== 'string');
  const reasons = read.filter((project) => typeof project === 'string');

  return {
    projects: mergeRepeated(projects),
    rejections: [...new Set(reasons)].map((reason) => ({
      reason,
      count: reasons.filter((each) => each === reason).length,
    })),
  };
}

function mergeRepeated(projects: RealEstateProject[]): RealEstateProject[] {
  const merged = new Map<string, RealEstateProject>();
  for (const project of projects) {
    const earlier = merged.get(project.projectId);
    merged.set(project.projectId, earlier ? fillMissing(project, earlier) : project);
  }
  return [...merged.values()];
}

function fillMissing(later: RealEstateProject, earlier: RealEstateProject): RealEstateProject {
  const stated: Partial<RealEstateProject> = Object.fromEntries(
    Object.entries(later).filter(([, value]) => value !== null),
  );
  const project = { ...earlier, ...stated };
  const [areaMinM2, areaMaxM2] = inOrder(project.areaMinM2, project.areaMaxM2);
  const [bedroomsMin, bedroomsMax] = inOrder(project.bedroomsMin, project.bedroomsMax);
  return { ...project, areaMinM2, areaMaxM2, bedroomsMin, bedroomsMax };
}

function readProject(candidate: ProjectCandidate): RealEstateProject | ProjectRejectionReason {
  if (candidate.operation !== undefined && candidate.operation !== 'sale') return 'not for sale';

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
