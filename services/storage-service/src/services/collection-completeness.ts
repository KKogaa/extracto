import type { ListingKey } from '../types/real-estate.types';

export interface PageRecord {
  page: number;
  problem: string | null;
  listings: ListingKey[];
  hasNextPage: boolean;
}

export function whyIncomplete(pages: PageRecord[]): string | null {
  const failed = pages.find(({ problem }) => problem !== null);
  if (failed) return `page ${failed.page}: ${failed.problem}`;

  const [first] = pages;
  if (first.page > 1) return `starts at page ${first.page}`;

  const last = pages.find(({ hasNextPage }) => !hasNextPage);
  if (!last) return `page ${pages[pages.length - 1].page} links to a next page`;
  if (pages.length > 1 && last === first) return `page ${first.page} shows no next page`;
  if (last === pages[pages.length - 1]) return `the run stops at page ${last.page}, so the search may have more`;

  const withNewListings = pagesWithNewListings(pages);
  const repeated = pages.find((page) => page.page <= last.page && !withNewListings.has(page));
  if (repeated) return `page ${repeated.page} shows no new listings`;

  const beyond = pages.find((page) => page.page > last.page && withNewListings.has(page));
  return beyond ? `page ${beyond.page} shows new listings after the last page, ${last.page}` : null;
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
