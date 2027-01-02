import {
  areOnDifferentSites,
  contradictions,
  countContradictions,
  countEach,
  countShared,
  FILE_ON_HOST,
  haveCommonSite,
  haveEqualFacts,
  HomeGroups,
  homesOfPictures,
  isUsable,
  neededFacts,
  pairKey,
  pairsOfPicture,
  pairsSharing,
  planMatches,
  sitesOfPair,
  strongestFirst,
  withOnePartner,
  type Contradictions,
  type Join,
  type MatchHome,
  type MatchOffer,
  type Pair,
  type PictureHomes,
  type PictureUse,
  type SharedPair,
} from './match-homes';
import { measureLooks, type LookMeasures } from './look-measures';
import { findSamePictures, type LookUse, type SamePictures } from './same-pictures';

export const LOOK_RULES = ['same-picture', 'near-miss', 'same-site'] as const;

export type LookRule = (typeof LOOK_RULES)[number];

export interface RuleReport {
  proven: number;
  contradictions: Contradictions;
  provenOnlyByLook: number;
  contradictionsOnlyByLook: Contradictions;
  severalPartners: number;
  groupDisagrees: number;
  joins: number;
  joinsBySites: Map<string, number>;
}

export interface LookReport {
  picturesInSeveralDistricts: number;
  rules: Record<LookRule, RuleReport>;
}

export interface LookPlan {
  join: Record<LookRule, SharedPair[]>;
  report: Record<MatchOffer, LookReport>;
  measures: LookMeasures;
}

export interface MatchInput {
  homes: MatchHome[];
  pictures: PictureUse[];
  keptApart: Pair[];
}

interface RuleSteps {
  proven: SharedPair[];
  provenOnlyByLook: SharedPair[];
  possible: SharedPair[];
  onlyPartners: SharedPair[];
  fresh: SharedPair[];
  joined: SharedPair[];
}

interface KnownPairs {
  joined: Join[];
  provenByFile: ReadonlySet<string>;
  apart: ReadonlySet<string>;
}

interface Proof {
  pictures: number;
  isProof: (picture: PictureHomes) => boolean;
  canPair: (a: MatchHome, b: MatchHome) => boolean;
  doFactsFit: (pair: SharedPair) => boolean;
  choosePartners: (pairs: SharedPair[]) => SharedPair[];
  unite: 'add' | 'keep';
}

const MAX_RENT_DIFFERENCE = 0.05;

const ACROSS_SITES = {
  isProof: (picture: PictureHomes) => isUsable(picture) && !isInSeveralDistricts(picture),
  canPair: areOnDifferentSites,
  choosePartners: withOnePartner,
  unite: 'add',
} as const;

const PROOFS: Record<LookRule, Proof> = {
  'same-picture': { ...ACROSS_SITES, pictures: 2, doFactsFit: haveEqualFacts },
  'near-miss': { ...ACROSS_SITES, pictures: 3, doFactsFit: haveOneSmallDifference },
  'same-site': {
    pictures: 3,
    isProof: doUsersStateSameFacts,
    canPair: haveCommonSite,
    doFactsFit: haveEqualFacts,
    choosePartners: (pairs) => pairs,
    unite: 'keep',
  },
};

export function planByLook({ homes, pictures: files, keptApart }: MatchInput, looks: LookUse[]): LookPlan {
  const homesById = new Map(homes.map((home) => [home.homeId, home]));
  const same = findSamePictures(files, looks, homesById);
  const sameFile = planMatches(homes, files, [], keptApart, ['same-file']).join;
  const known = {
    joined: sameFile,
    provenByFile: new Set(pairsSharing(homesOfPictures(files, homesById, FILE_ON_HOST)).map(pairKey)),
    apart: new Set(keptApart.map(pairKey)),
  };
  const stepsOf = (rule: LookRule) => planRule(PROOFS[rule], homes, same, known);
  const steps = {
    'same-picture': stepsOf('same-picture'),
    'near-miss': stepsOf('near-miss'),
    'same-site': stepsOf('same-site'),
  };

  const reportOn = (offer: MatchOffer): LookReport => ({
    picturesInSeveralDistricts: same.pictures.filter(
      (picture) => picture.offer === offer && isUsable(picture) && isInSeveralDistricts(picture),
    ).length,
    rules: {
      'same-picture': reportRule(steps['same-picture'], offer),
      'near-miss': reportRule(steps['near-miss'], offer),
      'same-site': reportRule(steps['same-site'], offer),
    },
  });

  return {
    join: {
      'same-picture': steps['same-picture'].joined,
      'near-miss': steps['near-miss'].joined,
      'same-site': steps['same-site'].joined,
    },
    report: { rent: reportOn('rent'), sale: reportOn('sale') },
    measures: measureLooks(homes, looks, same, sameFile),
  };
}

function planRule(
  { pictures: needed, isProof, canPair, doFactsFit, choosePartners, unite }: Proof,
  homes: MatchHome[],
  { pictures, showSamePicture }: SamePictures,
  { joined, provenByFile, apart }: KnownPairs,
): RuleSteps {
  const sharing = countShared(
    pictures
      .filter(isProof)
      .flatMap((picture) => pairsOfPicture(picture, canPair).filter((pair) => showSamePicture(picture, pair))),
  );
  const proven = sharing.filter((pair) => pair.pictures >= needed);
  const partners = sharing.filter((pair) => !apart.has(pairKey(pair)) && contradictions(...pair.homes).length === 0);
  const fits = (pair: SharedPair) => pair.pictures >= needed && doFactsFit(pair);

  const groups = new HomeGroups(homes, apart);
  for (const pair of joined) groups.keep(pair);
  const codes = groups.shownAs();
  const codeOf = (homeId: string) => codes.get(homeId) ?? homeId;

  const onlyPartners = choosePartners(partners).filter(fits);
  const fresh = onlyPartners.filter(({ homeA, homeB }) => codeOf(homeA) !== codeOf(homeB)).sort(strongestFirst);
  return {
    proven,
    provenOnlyByLook: proven.filter((pair) => !provenByFile.has(pairKey(pair))),
    possible: partners.filter(fits),
    onlyPartners,
    fresh,
    joined: fresh.filter((pair) => groups[unite](pair)),
  };
}

function reportRule(steps: RuleSteps, offer: MatchOffer): RuleReport {
  const ofOffer = (pairs: SharedPair[]) => pairs.filter(({ homes: [home] }) => home.operation === offer);
  const joined = ofOffer(steps.joined);
  return {
    proven: ofOffer(steps.proven).length,
    contradictions: countContradictions(ofOffer(steps.proven)),
    provenOnlyByLook: ofOffer(steps.provenOnlyByLook).length,
    contradictionsOnlyByLook: countContradictions(ofOffer(steps.provenOnlyByLook)),
    severalPartners: ofOffer(steps.possible).length - ofOffer(steps.onlyPartners).length,
    groupDisagrees: ofOffer(steps.fresh).length - joined.length,
    joins: joined.length,
    joinsBySites: countEach(joined.map(sitesOfPair)),
  };
}

function isInSeveralDistricts({ compared }: PictureHomes): boolean {
  return new Set([...compared].flatMap(({ district }) => district ?? [])).size > 1;
}

function doUsersStateSameFacts({ usersBySite, compared }: PictureHomes): boolean {
  const users = new Set([...usersBySite.values()].flatMap((homeIds) => [...homeIds]));
  const facts = [...compared].map(neededFacts);
  return (
    users.size === compared.size &&
    facts.every((stated) => stated.every((fact, index) => fact != null && fact === facts[0][index]))
  );
}

function haveOneSmallDifference({ homes: [a, b] }: SharedPair): boolean {
  if (a.district === null || a.district !== b.district) return false;
  if (a.bedrooms === null || a.bedrooms !== b.bedrooms) return false;
  if (!a.price?.currency || a.price.currency !== b.price?.currency) return false;

  const [low, high] = [a.price.amount, b.price.amount].sort((one, other) => one - other);
  const isAreaEqual = a.areaM2 !== null && a.areaM2 === b.areaM2;
  const isAreaMissingOnce = (a.areaM2 === null) !== (b.areaM2 === null);
  return low === high ? isAreaMissingOnce : isAreaEqual && high - low <= low * MAX_RENT_DIFFERENCE;
}
