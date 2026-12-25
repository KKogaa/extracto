import * as cheerio from 'cheerio';

const WHOLE_NUMBER = /^\d+$/;
const PAGE_SLOT = '{{page}}';

export function hasNextPage(html: string, url: string, page: number, pageParam?: string): boolean {
  const $ = cheerio.load(html);
  if ($('link[rel~="next"], a[rel~="next"]').length > 0) return true;

  return $('a[href]')
    .toArray()
    .flatMap((link) => pagesLinkedBy($(link).attr('href') ?? '', url, pageParam))
    .some((linked) => linked > page);
}

export function isPageOfSearch(url: string, search: string, pageParam?: string): boolean {
  const path = trimSlash(new URL(url).pathname);
  return path === trimSlash(new URL(search).pathname) || pagesInPath(path, pageParam).length > 0;
}

function pagesLinkedBy(href: string, url: string, pageParam?: string): number[] {
  if (!URL.canParse(href, url)) return [];
  const link = new URL(href, url);
  const { hostname, pathname } = new URL(url);
  if (link.hostname !== hostname) return [];
  if (pageParam?.includes(PAGE_SLOT)) return pagesInPath(trimSlash(link.pathname), pageParam);
  if (link.pathname !== pathname) return [];

  const values = pageParam ? link.searchParams.getAll(pageParam) : [...link.searchParams.values()];
  return values.filter((value) => WHOLE_NUMBER.test(value)).map(Number);
}

function pagesInPath(path: string, pageParam = ''): number[] {
  const [before, after] = trimSlash(pageParam).split(PAGE_SLOT);
  if (after === undefined || !path.startsWith(before) || !path.endsWith(after)) return [];

  const page = path.slice(before.length, path.length - after.length);
  return WHOLE_NUMBER.test(page) ? [Number(page)] : [];
}

function trimSlash(path: string): string {
  return path.replace(/\/$/, '');
}
