import { load, type CheerioAPI } from 'cheerio';
import type { ExtractionStrategy, ListingCandidate } from '../../types/real-estate.types';
import { readGallery } from '../photo-candidates';
import { readFeatureLabels } from './feature-labels';
import {
  BATHROOMS,
  findWord,
  OPEN_ENDED_PRICE,
  OPERATION_WORDS,
  plain,
  PROPERTY_TYPE_WORDS,
  readLabel,
  readMoney,
  TOTAL_AREA,
} from './posting-card.strategy';
import { readStatedEquipment } from './stated-equipment';

type Card = ReturnType<CheerioAPI>;

const KIND_IN_TITLE = /^(\p{L}+(?: \p{L}+)?) en\b/iu;
const BEDROOMS = /^(\d+) dormitorios?$/i;
const PROJECT = /^proyecto$/i;
const PROJECT_TITLE = /^lima,/i;
export const PROPERATI_CARD_SELECTOR = 'article.snippet';
const GALLERY_SELECTOR = '[data-test="snippet__image"] img, img[data-test="snippet__image"]';
const LIMA_DISTRICTS = new Set(
  [
    'Ancón', 'Ate', 'Ate Vitarte', 'Barranco', 'Breña', 'Carabayllo', 'Chaclacayo', 'Chorrillos', 'Cieneguilla', 'Comas',
    'El Agustino', 'Independencia', 'Jesús María', 'La Molina', 'La Victoria', 'Lima', 'Lima Cercado', 'Cercado de Lima',
    'Lince', 'Los Olivos', 'Lurigancho', 'Chosica Lurigancho', 'Lurigancho Chosica', 'Lurín', 'Magdalena',
    'Magdalena del Mar', 'Miraflores', 'Pachacámac', 'Pucusana', 'Pueblo Libre', 'Puente Piedra', 'Punta Hermosa',
    'Punta Negra', 'Rímac', 'San Bartolo', 'San Borja', 'San Isidro', 'San Juan de Lurigancho', 'San Juan de Miraflores',
    'San Luis', 'San Martín de Porres', 'San Miguel', 'Santa Anita', 'Santa María del Mar', 'Santa Rosa',
    'Santiago de Surco', 'Surco', 'Surquillo', 'Villa El Salvador', 'Villa María del Triunfo',
  ].map(plain),
);

export class ProperatiStrategy implements ExtractionStrategy {
  readonly name = 'Properati';
  readonly domain = 'properati.com.pe';
  readonly version = 4;

  extract(html: string, url: string): ListingCandidate[] {
    const $ = load(html);
    return $(PROPERATI_CARD_SELECTOR)
      .toArray()
      .map((element) => this.readCard($, $(element), url));
  }

  private readCard($: CheerioAPI, card: Card, pageUrl: string): ListingCandidate {
    const textsOf = (selector: string) =>
      card
        .find(selector)
        .toArray()
        .map((element) => $(element).text().replace(/\s+/g, ' ').trim());
    const factOf = (name: string) => textsOf(`[data-test="${name}"]`)[0] ?? '';

    const link = card.attr('data-url');
    const source = {
      listingId: card.attr('data-idanuncio'),
      domain: this.domain,
      url: link && URL.canParse(link, pageUrl) ? new URL(link, pageUrl).href : undefined,
    };
    const title = factOf('snippet__title');
    const price = factOf('snippet__price');
    const isProject = textsOf('*').some((text) => PROJECT.test(text));
    if (isProject || PROJECT_TITLE.test(title) || OPEN_ENDED_PRICE.test(price)) return source;

    const kind = title.match(KIND_IN_TITLE)?.[1];
    const labels = textsOf('[data-test="principal-amenity-value"]');
    const { balcony, parking } = readFeatureLabels(labels);
    const operation = findWord(OPERATION_WORDS, [title, new URL(pageUrl).pathname]);

    return {
      ...source,
      operation,
      propertyType: findWord(PROPERTY_TYPE_WORDS, [kind]),
      price: readMoney(price),
      bedrooms: factOf('bedrooms-value').match(BEDROOMS)?.[1],
      bathrooms: readLabel([factOf('full-bathrooms-value')], BATHROOMS),
      areaM2: readLabel([factOf('area-value')], TOTAL_AREA),
      parking,
      balcony,
      furnished: operation === 'rent' ? readStatedEquipment({ labels, title }).furnished : undefined,
      district: districtOf(factOf('snippet__location')),
      category: kind,
      title,
      photos: readGallery($, card.find(GALLERY_SELECTOR), pageUrl),
    };
  }
}

function districtOf(location: string): string | undefined {
  const parts = location.split(',').map((part) => part.trim());
  if (parts.length !== 4) return undefined;

  const [first, second] = parts;
  return [second, first].find((part) => LIMA_DISTRICTS.has(plain(part)));
}
