import { load, type CheerioAPI } from 'cheerio';
import type { ExtractionStrategy, ListingCandidate, RealEstateListing } from '../../types/real-estate.types';
import { readGallery } from '../photo-candidates';
import { plain, readLabelledFacts, toRoomCandidate } from './labelled-facts';

type Kind = Pick<RealEstateListing, 'rentalUnit' | 'roommateOption' | 'propertyType'> & { bedrooms?: number };

export const LISTING_PATH = /^\/habitacion\/([a-z0-9-]+)-([a-z0-9]+)\/?$/i;
export const LIST_PATH = /^\/(buscar\/?)?$/;
const CARD_TITLE = /^(.*) en (.+)$/;
const LISTING_COUNT = /^(\d+) anuncios?$/i;
const CARD_BATHROOMS = new Map([
  ['bano compartido', 'compartido'],
  ['bano propio dentro', 'propio'],
  ['bano propio fuera', 'propio'],
]);
const CARD_BILLS = new Map([
  ['incluye agua y luz', ['water', 'electricity']],
  ['incluye wifi', ['internet']],
]);
const LOWERCASE_WORDS = ['de', 'del'];
export const ROOMMATES_PERU_CARD_SELECTOR = 'a.card[href]';
const GALLERY_SELECTOR = '.ph.car .csl > img';

const PRIVATE_ROOM: Kind = { rentalUnit: 'private_room', roommateOption: true, propertyType: 'other' };
const MINI_APARTMENT: Kind = { rentalUnit: 'whole_home', roommateOption: false, propertyType: 'apartment' };
const CATEGORIES = new Map<string, Kind>([
  ['habitacion', PRIVATE_ROOM],
  ['habitacion privada', PRIVATE_ROOM],
  ['habitacion compartida', { ...PRIVATE_ROOM, rentalUnit: 'shared_room' }],
  ['monoambiente', { ...MINI_APARTMENT, bedrooms: 0 }],
  ['minidepa', MINI_APARTMENT],
]);
const UNKNOWN_KIND: Kind = { rentalUnit: 'unknown', roommateOption: null, propertyType: 'other' };

export class RoommatesPeruStrategy implements ExtractionStrategy {
  readonly name = 'RoommatesPeru';
  readonly domain = 'roommatesperu.com';
  readonly version = 4;

  extract(html: string, url: string): ListingCandidate[] {
    const { origin, pathname } = new URL(url);
    if (LIST_PATH.test(pathname)) return this.readCards(load(html), url);

    const [, districtSlug, code] = pathname.match(LISTING_PATH) ?? [];
    if (!code) return [];

    const labels = readLabelledFacts(load(html));
    if (labels.size === 0) throw new Error('the page was not rendered: it shows no labelled fact');

    return [
      {
        district: districtFromSlug(districtSlug),
        ...toRoomCandidate(labels),
        ...readKind(labels.get('categoria') ?? ''),
        listingId: code,
        domain: this.domain,
        url: `${origin}${pathname}`,
        operation: 'rent',
      },
    ];
  }

  whyPartial(html: string, url: string): string | undefined {
    if (!LIST_PATH.test(new URL(url).pathname)) return undefined;

    const $ = load(html);
    const [shown] = $('body *')
      .toArray()
      .flatMap((element) => $(element).text().trim().match(LISTING_COUNT)?.[1] ?? []);
    const read = new Set(this.readCards($, url).map(({ listingId }) => listingId)).size;
    if (shown === undefined || Number(shown) === read) return undefined;
    return `the page counts ${shown} listings and ${read} were read`;
  }

  private readCards($: CheerioAPI, pageUrl: string): ListingCandidate[] {
    return $(ROOMMATES_PERU_CARD_SELECTOR)
      .toArray()
      .flatMap((card) => {
        const { origin, pathname } = new URL($(card).attr('href') ?? '', pageUrl);
        const [, districtSlug, code] = pathname.match(LISTING_PATH) ?? [];
        if (!code || origin !== new URL(pageUrl).origin) return [];

        const title = $(card).find('.ttl').text().trim();
        const [, category = title, district = ''] = title.match(CARD_TITLE) ?? [];
        const chips = $(card)
          .find('.bd > div > span')
          .toArray()
          .map((span) => $(span).text());
        const bathroom = chips.map((chip) => CARD_BATHROOMS.get(plain(chip))).find(Boolean);
        const billsCovered = chips.flatMap((chip) => CARD_BILLS.get(plain(chip)) ?? []);
        const labels = new Map([
          ['precio', $(card).find('.price').text()],
          ['distrito', district],
          ['bano', bathroom ?? ''],
        ]);

        return [
          {
            district: districtFromSlug(districtSlug),
            ...toRoomCandidate(labels),
            ...readKind(category),
            listingId: code,
            domain: this.domain,
            url: `${origin}${pathname}`,
            operation: 'rent',
            cardOnly: true,
            photos: readGallery($, $(card).find(GALLERY_SELECTOR), pageUrl),
            ...(billsCovered.length > 0 && {
              billsIncluded: billsCovered.includes('electricity') ? 'all' : 'some',
              billsCovered,
              billsCoveredBy: 'rent',
            }),
          },
        ];
      });
  }
}

function readKind(words: string): Kind & Pick<RealEstateListing, 'rentalEvidence'> {
  const category = plain(words);
  const kind = CATEGORIES.get(category);
  return { ...(kind ?? UNKNOWN_KIND), rentalEvidence: kind ? { source: 'category', value: category } : null };
}

function districtFromSlug(slug: string): string {
  return slug
    .toLowerCase()
    .split('-')
    .filter(Boolean)
    .map((word, index) =>
      index > 0 && LOWERCASE_WORDS.includes(word) ? word : word.charAt(0).toUpperCase() + word.slice(1),
    )
    .join(' ');
}
