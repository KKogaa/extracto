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

type Card = ReturnType<CheerioAPI>;

const KIND_IN_TITLE = /^(\p{L}+(?: \p{L}+)?) en\b/iu;
const BEDROOMS = /^(\d+) dormitorios?$/i;
const PROJECT = /^proyecto$/i;
const PROJECT_TITLE = /^lima,/i;
export const PROPERATI_CARD_SELECTOR = 'article.snippet';
const GALLERY_SELECTOR = '[data-test="snippet__image"] img, img[data-test="snippet__image"]';
const districtSet = (names: string[]) => new Set(names.map(plain));
const LIMA_DISTRICTS = districtSet([
  'Ancón', 'Ate', 'Ate Vitarte', 'Barranco', 'Breña', 'Carabayllo', 'Chaclacayo', 'Chorrillos', 'Cieneguilla', 'Comas',
  'El Agustino', 'Independencia', 'Jesús María', 'La Molina', 'La Victoria', 'Lima', 'Lima Cercado', 'Cercado de Lima',
  'Lince', 'Los Olivos', 'Lurigancho', 'Chosica Lurigancho', 'Lurigancho Chosica', 'Lurín', 'Magdalena',
  'Magdalena del Mar', 'Miraflores', 'Pachacámac', 'Pucusana', 'Pueblo Libre', 'Puente Piedra', 'Punta Hermosa',
  'Punta Negra', 'Rímac', 'San Bartolo', 'San Borja', 'San Isidro', 'San Juan de Lurigancho', 'San Juan de Miraflores',
  'San Luis', 'San Martín de Porres', 'San Miguel', 'Santa Anita', 'Santa María del Mar', 'Santa Rosa',
  'Santiago de Surco', 'Surco', 'Surquillo', 'Villa El Salvador', 'Villa María del Triunfo',
]);
const CALLAO_DISTRICTS = districtSet([
  'Bellavista', 'Callao', 'Callao Cercado', 'Cercado del Callao', 'Carmen de la Legua',
  'Carmen de la Legua Reynoso', 'La Perla', 'La Punta', 'Mi Perú', 'Ventanilla',
]);
const CANETE_DISTRICTS = districtSet([
  'Asia', 'Calango', 'Cañete', 'Cerro Azul', 'Chilca', 'Coayllo', 'Imperial', 'Lunahuaná', 'Mala', 'Nuevo Imperial',
  'Pacarán', 'Quilmaná', 'San Antonio', 'San Luis', 'San Vicente de Cañete', 'Santa Cruz de Flores', 'Zúñiga',
]);
const HUARAL_DISTRICTS = districtSet([
  'Atavillos Alto', 'Atavillos Bajo', 'Aucallama', 'Chancay', 'Huaral', 'Ihuarí', 'Lampián', 'Pacaraos',
  'San Miguel de Acos', 'Santa Cruz de Andamarca', 'Sumbilca', 'Veintisiete de Noviembre', '27 de Noviembre',
]);
const HUAROCHIRI_DISTRICTS = districtSet([
  'Antioquía', 'Callahuanca', 'Carampoma', 'Chicla', 'Cuenca', 'Huachupampa', 'Huanza', 'Huarochirí', 'Lahuaytambo',
  'Langa', 'Laraos', 'Mariatana', 'Matucana', 'Ricardo Palma', 'San Andrés de Tupicocha', 'San Antonio',
  'San Bartolomé', 'San Damián', 'San Juan de Iris', 'San Juan de Tantaranche', 'San Lorenzo de Quinti', 'San Mateo',
  'San Mateo de Otao', 'San Pedro de Casta', 'San Pedro de Huancayre', 'Sangallaya', 'Santa Cruz de Cocachacra',
  'Santa Eulalia', 'Santiago de Anchucaya', 'Santiago de Tuna', 'Santo Domingo de los Olleros', 'Surco',
]);
const DISTRICTS_IN_LIMA = new Map<string, ReadonlySet<string>>([
  ['lima', LIMA_DISTRICTS],
  ['callao', CALLAO_DISTRICTS],
  ['canete', CANETE_DISTRICTS],
  ['huaral', HUARAL_DISTRICTS],
  ['huarochiri', HUAROCHIRI_DISTRICTS],
]);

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
    const { balcony, parking } = readFeatureLabels(textsOf('[data-test="principal-amenity-value"]'));

    return {
      ...source,
      operation: findWord(OPERATION_WORDS, [title, new URL(pageUrl).pathname]),
      propertyType: findWord(PROPERTY_TYPE_WORDS, [kind]),
      price: readMoney(price),
      bedrooms: factOf('bedrooms-value').match(BEDROOMS)?.[1],
      bathrooms: readLabel([factOf('full-bathrooms-value')], BATHROOMS),
      areaM2: readLabel([factOf('area-value')], TOTAL_AREA),
      parking,
      balcony,
      district: districtOf(factOf('snippet__location')),
      category: kind,
      title,
      photos: readGallery($, card.find(GALLERY_SELECTOR), pageUrl),
    };
  }
}

function districtOf(location: string): string | undefined {
  const parts = location.split(',').map((part) => part.trim());
  if (parts.length !== 4 || parts.some((part) => part === '')) return undefined;

  const [first, second, third, fourth] = parts;
  const districts = districtsFor(plain(third), plain(fourth));
  return districts ? [second, first].find((part) => districts.has(plain(part))) : undefined;
}

function districtsFor(province: string, department: string): ReadonlySet<string> | undefined {
  if (department === 'callao') return province === 'callao' ? CALLAO_DISTRICTS : undefined;
  return department === 'lima' ? DISTRICTS_IN_LIMA.get(province) : undefined;
}
