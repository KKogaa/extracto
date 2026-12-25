import { load } from 'cheerio';
import type { ExtractionStrategy, ListingCandidate, RealEstateListing } from '../../types/real-estate.types';
import { plain, readLabelledFacts, toRoomCandidate } from './labelled-facts';

type Kind = Pick<RealEstateListing, 'rentalUnit' | 'roommateOption' | 'propertyType'> & { bedrooms?: number };

const LISTING_PATH = /^\/habitacion\/([a-z0-9-]+)-([a-z0-9]+)\/?$/i;
const LOWERCASE_WORDS = ['de', 'del'];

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

  extract(html: string, url: string): ListingCandidate[] {
    const { origin, pathname } = new URL(url);
    const [, districtSlug, code] = pathname.match(LISTING_PATH) ?? [];
    if (!code) return [];

    const labels = readLabelledFacts(load(html));
    if (labels.size === 0) throw new Error('the page was not rendered: it shows no labelled fact');

    const category = plain(labels.get('categoria') ?? '');
    const kind = CATEGORIES.get(category);

    return [
      {
        district: districtFromSlug(districtSlug),
        ...toRoomCandidate(labels),
        ...(kind ?? UNKNOWN_KIND),
        rentalEvidence: kind ? { source: 'category', value: category } : null,
        listingId: code,
        domain: this.domain,
        url: `${origin}${pathname}`,
        operation: 'rent',
      },
    ];
  }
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
