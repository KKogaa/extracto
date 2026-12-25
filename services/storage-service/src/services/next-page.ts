import * as cheerio from 'cheerio';

export function hasNextPage(html: string, url: string, page: number, pageParam?: string): boolean {
  const $ = cheerio.load(html);
  if ($('link[rel~="next"], a[rel~="next"]').length > 0) return true;
  if (!pageParam) return false;

  return $('a[href]')
    .toArray()
    .some((link) => pageLinkedBy($(link).attr('href') ?? '', url, pageParam) > page);
}

function pageLinkedBy(href: string, url: string, pageParam: string): number {
  if (!URL.canParse(href, url)) return NaN;
  const link = new URL(href, url);
  const { hostname, pathname } = new URL(url);
  const isSameSearch = link.hostname === hostname && link.pathname === pathname;
  return isSameSearch ? Number(link.searchParams.get(pageParam)) : NaN;
}
