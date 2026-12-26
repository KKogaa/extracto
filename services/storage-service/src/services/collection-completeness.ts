import type { ListingKey } from '../types/real-estate.types';

const FIRST_PAGE = 1;

export interface PageRecord {
  page: number;
  problem: string | null;
  listings: ListingKey[];
  hasNextPage: boolean;
}

export interface PageCounts {
  expected: number;
  failed: number;
  missing: number;
}

type OnePageDistrict = 'empty' | 'repeat';

export function firstPageAgain(page: number): string {
  return `page ${page} ended at page 1`;
}

export function endsRun(pages: PageRecord[], isRefused: boolean, minFailedInARow: number): boolean {
  if (isRefused) return true;
  const last = pages[pages.length - 1];
  if (!last) return false;
  if (last.problem === firstPageAgain(last.page)) return true;
  if (isFailed(last)) return pages.length >= minFailedInARow && isFailed(pages[pages.length - 2]);
  return !pagesWithNewListings(pages).has(last);
}

export function whyIncomplete(pages: PageRecord[], hasConfirmedNextLinks: boolean): string | null {
  const onePage = onePageDistrict(pages);
  if (onePage === 'empty') return null;
  if (onePage === 'repeat') {
    return hasConfirmedNextLinks
      ? null
      : `page ${pages[1].page} is page 1 again, and the next links of this site are not confirmed`;
  }

  const failed = pages.find(({ problem }) => problem !== null);
  if (failed) return `page ${failed.page}: ${failed.problem}`;

  const [first] = pages;
  if (first.page > FIRST_PAGE) return `starts at page ${first.page}`;

  const last = pages.find(({ hasNextPage }) => !hasNextPage);
  if (!last) return `page ${pages[pages.length - 1].page} links to a next page`;
  if (pages.length > 1 && last === first) return `page ${first.page} shows no next page`;

  const withNewListings = pagesWithNewListings(pages);
  const repeated = pages.find((page) => page.page <= last.page && !withNewListings.has(page));
  if (repeated) return `page ${repeated.page} shows no new listings`;
  if (last === pages[pages.length - 1]) return `the run stops at page ${last.page}, so the search may have more`;

  const beyond = pages.find((page) => page.page > last.page && withNewListings.has(page));
  return beyond ? `page ${beyond.page} shows new listings after the last page, ${last.page}` : null;
}

export function countPages(pages: PageRecord[], missing = 0): PageCounts {
  const withNewListings = pagesWithNewListings(pages);
  const failed = pages.filter((page, index) => {
    const previous = pages[index - 1];
    if (isPastTheEnd(previous) && page.problem === firstPageAgain(page.page)) return false;
    if (page.problem !== null) return true;
    const owesListings = previous ? previous.hasNextPage : page.page <= FIRST_PAGE;
    return owesListings && !withNewListings.has(page);
  }).length;
  return { expected: pages.length + missing, failed, missing };
}

function isPastTheEnd(previous: PageRecord | undefined): boolean {
  return Boolean(previous && previous.problem === null && previous.listings.length > 0 && !previous.hasNextPage);
}

function isFailed(page: PageRecord): boolean {
  return page.problem !== null && page.listings.length === 0;
}

function onePageDistrict(pages: PageRecord[]): OnePageDistrict | null {
  if (pages.length !== 2) return null;
  const [first, second] = pages;
  if (first.page > FIRST_PAGE || first.problem !== null || first.listings.length === 0 || first.hasNextPage) {
    return null;
  }
  if (second.hasNextPage) return null;
  if (second.problem === null && second.listings.length === 0) return 'empty';
  const repeatsFirst =
    second.listings.length > 0 &&
    !pagesWithNewListings(pages).has(second) &&
    (second.problem === null || second.problem === firstPageAgain(second.page));
  return repeatsFirst ? 'repeat' : null;
}

function pagesWithNewListings(pages: PageRecord[]): Set<PageRecord> {
  const seen = new Set<string>();
  return new Set(
    pages.filter(({ listings }) => {
      const seenBefore = seen.size;
      listings.forEach((listing) => seen.add(JSON.stringify(listing)));
      return seen.size > seenBefore;
    }),
  );
}
