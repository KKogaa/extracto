import { load, type CheerioAPI } from 'cheerio';
import type { ExtractionStrategy, ListingCandidate, RealEstateListing } from '../../types/real-estate.types';
import { readGallery } from '../photo-candidates';
import { plain, readLabelledFacts, toRoomCandidate } from './labelled-facts';

type Kind = Pick<RealEstateListing, 'rentalUnit' | 'roommateOption' | 'propertyType'> & {
  bedrooms?: number;
  bathrooms?: number;
};

const LISTING_PATH = /^\/aquilerhabitaciones\/.+/i;
const SOURCE_ID = /^\d+$/;
export const COMPARE_ID = /(?:^|\s)compare-(\d+)(?:\s|$)/;
const SOMEONE_LOOKING = /\b(?:busco|buscando)\b/;
export const DISTRICT_PATH = /^\/distrito\/([^/]+)/i;
const MONTHLY_SOLES = /^s\/\.? ?([\d.,]+) ?\/ ?mes$/;
const LOWERCASE_WORDS = ['de', 'del'];
const ACCENTED_DISTRICTS = new Map([
  ['brena', 'Breña'],
  ['jesus-maria', 'Jesús María'],
  ['rimac', 'Rímac'],
  ['san-martin-de-porres', 'San Martín de Porres'],
  ['villa-maria-del-triunfo', 'Villa María del Triunfo'],
]);
const PERSON_LOOKING = 'personas buscando habitacion';
const COUNTRY = 'peru';
export const ROOMVER_CARD_SELECTOR = 'div.property-item';
const GALLERY_SELECTOR = '.item-media a.hover-effect > img';

const PRIVATE_ROOM: Kind = { rentalUnit: 'private_room', roommateOption: true, propertyType: 'other' };
const APARTMENT: Kind = { rentalUnit: 'whole_home', roommateOption: false, propertyType: 'apartment' };
const HOUSE: Kind = { ...APARTMENT, propertyType: 'house' };
const TYPES = new Map<string, Kind>([
  ['habitacion privada', PRIVATE_ROOM],
  ['habitacion compartida', { ...PRIVATE_ROOM, rentalUnit: 'shared_room' }],
  ['departamento', APARTMENT],
  ['departamento completo', APARTMENT],
  ['casa', HOUSE],
  ['casa completa', HOUSE],
  ['monoambiente', { ...APARTMENT, bedrooms: 0 }],
  ['minidepa', APARTMENT],
]);
const UNKNOWN_KIND: Kind = {
  rentalUnit: 'unknown',
  roommateOption: null,
  propertyType: 'other',
  bedrooms: undefined,
  bathrooms: undefined,
};

export class RoomverStrategy implements ExtractionStrategy {
  readonly name = 'Roomver';
  readonly domain = 'roomver.com';
  readonly version = 4;

  extract(html: string, url: string): ListingCandidate[] {
    const { origin, pathname } = new URL(url);
    const [, districtSlug] = pathname.match(DISTRICT_PATH) ?? [];
    if (districtSlug) return this.readCards(load(html), url, districtSlug);
    if (!LISTING_PATH.test(pathname)) return [];

    const labels = readLabelledFacts(load(html));
    if (plain(labels.get('categoria') ?? '') === PERSON_LOOKING) {
      throw new Error('it is a person looking for a room, not a home');
    }
    if (plain(labels.get('pais') ?? '') !== COUNTRY) throw new Error('the page does not say it is in Peru');

    const type = plain(labels.get('tipo') ?? '');
    const kind = TYPES.get(type);

    return [
      {
        ...toRoomCandidate(labels),
        ...(kind ?? UNKNOWN_KIND),
        rentalEvidence: kind ? { source: 'category', value: type } : null,
        listingId: labels.get('id')?.match(SOURCE_ID)?.[0],
        domain: this.domain,
        url: `${origin}${pathname}`,
        operation: 'rent',
      },
    ];
  }

  private readCards($: CheerioAPI, pageUrl: string, districtSlug: string): ListingCandidate[] {
    return $(ROOMVER_CARD_SELECTOR)
      .toArray()
      .map((element) => {
        const card = $(element);
        const link = card.find('h2.title a').first();
        const title = link.text();
        const href = link.attr('href') ?? '';
        const { origin, pathname } = new URL(URL.canParse(href, pageUrl) ? href : '', pageUrl);
        const source = {
          listingId: card.find('a.homey_compare').attr('class')?.match(COMPARE_ID)?.[1],
          domain: this.domain,
          url: LISTING_PATH.test(pathname) ? `${origin}${pathname}` : undefined,
        };
        if (SOMEONE_LOOKING.test(plain(title))) return source;

        const address = card.find('address.item-address').first().text();
        return {
          ...source,
          operation: 'rent',
          price: readMonthlySoles(card.find('span.item-price').first().text()),
          district: districtOf(address, districtSlug),
          address,
          title,
          photos: readGallery($, card.find(GALLERY_SELECTOR), pageUrl),
        };
      });
  }
}

function readMonthlySoles(text: string): { amount: string; currency: 'PEN' } | undefined {
  const [, amount] = plain(text).match(MONTHLY_SOLES) ?? [];
  return amount ? { amount, currency: 'PEN' } : undefined;
}

function districtOf(address: string, slug: string): string {
  const words = slug.toLowerCase().split('-').filter(Boolean);
  const spelled = address.split(',').find((part) => plain(part) === words.join(' '));
  return spelled ?? ACCENTED_DISTRICTS.get(slug.toLowerCase()) ?? words.map(capitalize).join(' ');
}

function capitalize(word: string, index: number): string {
  return index > 0 && LOWERCASE_WORDS.includes(word) ? word : word.charAt(0).toUpperCase() + word.slice(1);
}
