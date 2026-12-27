import * as cheerio from 'cheerio';

const WHOLE_NUMBER = /^\d+$/;
const PAGE_SLOT = '{{page}}';
const PAGER_NUMBER = /^PAGING_(\d+)$/;
const FIRST_PAGE = 1;

export function hasConfirmedNextLinks(search: string, confirmedHosts: readonly string[]): boolean {
  if (!URL.canParse(search)) return false;
  const hostname = new URL(search).hostname.toLowerCase();
  return confirmedHosts.some((domain) => {
    const normalized = domain.toLowerCase();
    return hostname === normalized || hostname.endsWith(`.${normalized}`);
  });
}

export function hasNextPage(html: string, url: string, page: number, pageParam?: string): boolean {
  const $ = cheerio.load(html);
  if ($('link[rel~="next"], a[rel~="next"], [data-qa="PAGING_NEXT"]').length > 0) return true;

  const pagerNumbers = $('[data-qa^="PAGING_"]')
    .toArray()
    .map((button) => Number($(button).attr('data-qa')?.match(PAGER_NUMBER)?.[1] ?? 0));
  const linkedNumbers = $('a[href]')
    .toArray()
    .flatMap((link) => pagesLinkedBy($(link).attr('href') ?? '', url, pageParam));
  return [...pagerNumbers, ...linkedNumbers].some((number) => number > page);
}

export function isPageOfSearch(url: string, search: string, pageParam?: string): boolean {
  const path = trimSlash(new URL(url).pathname);
  return path === trimSlash(new URL(search).pathname) || pagesInPath(path, pageParam).length > 0;
}

export function isFirstPageAddress(url: string, pageParam?: string): boolean {
  return pagesInAddress(new URL(url), pageParam).every((page) => page <= FIRST_PAGE);
}

function pagesLinkedBy(href: string, url: string, pageParam?: string): number[] {
  if (!URL.canParse(href, url)) return [];
  const link = new URL(href, url);
  const { hostname, pathname } = new URL(url);
  if (link.hostname !== hostname) return [];
  if (!pageParam?.includes(PAGE_SLOT) && link.pathname !== pathname) return [];
  return pagesInAddress(link, pageParam);
}

function pagesInAddress(address: URL, pageParam?: string): number[] {
  if (pageParam?.includes(PAGE_SLOT)) return pagesInPath(trimSlash(address.pathname), pageParam);

  const values = pageParam ? address.searchParams.getAll(pageParam) : [...address.searchParams.values()];
  return values.filter((value) => WHOLE_NUMBER.test(value)).map(Number);
}

function pagesInPath(path: string, pageParam = ''): number[] {
  const [before, after] = trimSlash(pageParam.split('?')[0]).split(PAGE_SLOT);
  if (after === undefined || !path.startsWith(before) || !path.endsWith(after)) return [];

  const page = path.slice(before.length, path.length - after.length);
  return WHOLE_NUMBER.test(page) ? [Number(page)] : [];
}

function trimSlash(path: string): string {
  return path.replace(/\/$/, '');
}
