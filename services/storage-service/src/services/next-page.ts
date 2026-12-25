import * as cheerio from 'cheerio';

const WHOLE_NUMBER = /^\d+$/;

export function hasNextPage(html: string, url: string, page: number, pageParam?: string): boolean {
  const $ = cheerio.load(html);
  if ($('link[rel~="next"], a[rel~="next"]').length > 0) return true;

  return $('a[href]')
    .toArray()
    .flatMap((link) => pagesLinkedBy($(link).attr('href') ?? '', url, pageParam))
    .some((linked) => linked > page);
}

function pagesLinkedBy(href: string, url: string, pageParam?: string): number[] {
  if (!URL.canParse(href, url)) return [];
  const link = new URL(href, url);
  const { hostname, pathname } = new URL(url);
  if (link.hostname !== hostname || link.pathname !== pathname) return [];

  const values = pageParam ? link.searchParams.getAll(pageParam) : [...link.searchParams.values()];
  return values.filter((value) => WHOLE_NUMBER.test(value)).map(Number);
}
