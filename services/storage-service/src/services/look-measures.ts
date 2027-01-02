import type { PictureHash } from '../copies/picture-hash';
import {
  areOnDifferentSites,
  contradictions,
  FILE_ON_HOST,
  haveEqualFacts,
  isUsable,
  neededFacts,
  pairKey,
  pairOf,
  sitesOf,
  type Join,
  type MatchHome,
  type MatchOffer,
} from './match-homes';
import { distanceBetween } from './picture-distance';
import { groupBy, MEASURED_BITS, type HashedUse, type LookUse, type SamePictures } from './same-pictures';

export interface Distances {
  compared: number;
  within: number[];
}

export interface PicturesOnBothSides {
  offer: MatchOffer;
  site: string;
  otherSite: string;
  homes: number;
  withAtLeast: number[];
}

export interface LookMeasures {
  knownPictures: Distances;
  differentDistricts: Distances;
  picturesOnBothSides: PicturesOnBothSides[];
}

const PICTURES_NEEDED = [1, 2, 3];

export function measureLooks(homes: MatchHome[], looks: LookUse[], same: SamePictures, known: Join[]): LookMeasures {
  const hashed = looks.filter((use): use is HashedUse => use.hash !== null);
  const usesByHome = groupBy(hashed, ({ homeId }) => homeId);
  const filesByHome = new Map(usesByHome.map((uses) => [uses[0].homeId, hashesByFile(uses)]));
  return {
    knownPictures: measureKnown(known, filesByHome),
    differentDistricts: measureDifferentDistricts(homes, same),
    picturesOnBothSides: countOnBothSides(homes, (homeId) => filesByHome.get(homeId)?.size ?? 0),
  };
}

function hashesByFile(uses: HashedUse[]): Map<string, PictureHash> {
  return new Map(uses.map((use) => [FILE_ON_HOST(use), use.hash]));
}

function measureKnown(known: Join[], filesByHome: Map<string, Map<string, PictureHash>>): Distances {
  const distances = known.flatMap(({ homeA, homeB }) => {
    const others = filesByHome.get(homeB);
    return [...(filesByHome.get(homeA) ?? [])].flatMap(([file, hash]) => {
      const other = others?.get(file);
      return other ? [distanceBetween(hash, other)] : [];
    });
  });
  return { compared: distances.length, within: countWithin(distances) };
}

function measureDifferentDistricts(
  homes: MatchHome[],
  { pictures, near, usesByLook, pictureOf }: SamePictures,
): Distances {
  const homesById = new Map(homes.map((home) => [home.homeId, home]));
  const usable = new Set(pictures.filter(isUsable).map(({ id }) => id));
  const homesByLook = usesByLook.map((uses) => {
    const homeIds = new Set(uses.filter((use) => usable.has(pictureOf(use))).map(({ homeId }) => homeId));
    return [...homeIds].flatMap((homeId) => homesById.get(homeId) ?? []);
  });

  const closest = new Map<string, number>();
  const sameLook = usesByLook.map((_, look) => ({ a: look, b: look, distance: 0 }));
  const pairsAt = ({ a, b, distance }: SamePictures['near'][number]) =>
    homesByLook[a].flatMap((one) =>
      homesByLook[b]
        .filter((other) => areComparableElsewhere(one, other))
        .map((other) => ({ key: pairKey(pairOf(one, other)), distance })),
    );
  for (const { key, distance } of [...sameLook, ...near].flatMap(pairsAt)) {
    closest.set(key, Math.min(distance, closest.get(key) ?? distance));
  }
  const compared = [...new Set(homesByLook.flat())];
  return { compared: countComparableElsewhere(compared), within: countWithin([...closest.values()]) };
}

function areComparableElsewhere(a: MatchHome, b: MatchHome): boolean {
  const areDifferent = a.district !== null && b.district !== null && a.district !== b.district;
  return areDifferent && a.operation === b.operation && areOnDifferentSites(a, b);
}

function countComparableElsewhere(homes: MatchHome[]): number {
  const alike = groupBy(homes, (home) => JSON.stringify([home.operation, home.district, sitesOf(home)]));
  const pairs = alike.flatMap((some, index) =>
    alike
      .slice(index + 1)
      .filter((others) => areComparableElsewhere(some[0], others[0]))
      .map((others) => some.length * others.length),
  );
  return pairs.reduce((total, count) => total + count, 0);
}

function countWithin(distances: number[]): number[] {
  const limits = Array.from({ length: MEASURED_BITS + 1 }, (_, most) => most);
  return limits.map((most) => distances.filter((distance) => distance <= most).length);
}

function countOnBothSides(homes: MatchHome[], picturesOf: (homeId: string) => number): PicturesOnBothSides[] {
  const active = homes.filter(({ adverts }) => adverts.length > 0);
  const candidates = groupBy(active, (home) => JSON.stringify([home.operation, neededFacts(home)])).flatMap(
    (alike) => alike.flatMap((home) => bestPerSite(home, alike, picturesOf)),
  );
  const keyOf = ({ offer, site, otherSite }: (typeof candidates)[number]) => `${offer} ${site} ${otherSite}`;
  return groupBy(candidates, keyOf).map((group) => ({
    offer: group[0].offer,
    site: group[0].site,
    otherSite: group[0].otherSite,
    homes: group.length,
    withAtLeast: PICTURES_NEEDED.map((needed) => group.filter(({ pictures }) => pictures >= needed).length),
  }));
}

function bestPerSite(home: MatchHome, alike: MatchHome[], picturesOf: (homeId: string) => number) {
  const isCandidate = (other: MatchHome) =>
    areOnDifferentSites(home, other) &&
    haveEqualFacts({ homes: [home, other] }) &&
    contradictions(home, other).length === 0;
  const found = alike.filter(isCandidate).flatMap((other) => {
    const pictures = Math.min(picturesOf(home.homeId), picturesOf(other.homeId));
    return sitesOf(other).map((site) => ({ site, pictures }));
  });
  const best = new Map<string, number>();
  for (const { site, pictures } of found) best.set(site, Math.max(pictures, best.get(site) ?? 0));
  return sitesOf(home).flatMap((site) =>
    [...best].map(([otherSite, pictures]) => ({ offer: home.operation, site, otherSite, pictures })),
  );
}
