import { load, type CheerioAPI } from 'cheerio';
import type { ExtractionStrategy, ListingCandidate } from '../../types/real-estate.types';
import { readGallery } from '../photo-candidates';
import { readFeatureLabels } from './feature-labels';
import { LIMA_DISTRICTS } from './lima-districts';
import {
  BATHROOMS,
  BUILT_AREA,
  findWord,
  OPEN_ENDED_PRICE,
  OPERATION_WORDS,
  plain,
  PROPERTY_TYPE_WORDS,
  readAgeYears,
  readLabel,
  readMoney,
  readSaleCondition,
  TOTAL_AREA,
} from './posting-card.strategy';
import { readStatedEquipment } from './stated-equipment';

type Card = ReturnType<CheerioAPI>;

const KIND_IN_TITLE = /^(\p{L}+(?: \p{L}+)?) en\b/iu;
const BEDROOMS = /^(\d+) dormitorios?$/i;
const PROJECT = /^proyecto$/i;
const PROJECT_TITLE = /^lima,/i;
export const PROPERATI_CARD_SELECTOR = 'article.snippet';
const GALLERY_SELECTOR = '.gallery-swiper-container img';
const GALLERY_COPY_SELECTOR = '.swiper-slide-duplicate img';
const districtSet = (names: string[]) => new Set(names.map(plain));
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
  ['lima', new Set(LIMA_DISTRICTS)],
  ['callao', CALLAO_DISTRICTS],
  ['canete', CANETE_DISTRICTS],
  ['huaral', HUARAL_DISTRICTS],
  ['huarochiri', HUAROCHIRI_DISTRICTS],
]);

export class ProperatiStrategy implements ExtractionStrategy {
  readonly name = 'Properati';
  readonly domain = 'properati.com.pe';
  readonly version = 9;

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
    const operation = findWord(OPERATION_WORDS, [new URL(pageUrl).pathname, title]);
    const stated = operation === 'rent' ? readStatedEquipment({ labels, title }) : undefined;

    return {
      ...source,
      operation,
      propertyType: findWord(PROPERTY_TYPE_WORDS, [kind]),
      price: readMoney(price, operation),
      bedrooms: factOf('bedrooms-value').match(BEDROOMS)?.[1],
      bathrooms: readLabel([factOf('full-bathrooms-value')], BATHROOMS),
      areaM2: readLabel([factOf('area-value')], TOTAL_AREA),
      builtAreaM2: readLabel([factOf('area-value'), ...labels], BUILT_AREA),
      ageYears: readAgeYears(labels),
      saleCondition: readSaleCondition(labels),
      parking,
      balcony,
      furnished: operation === 'rent' ? stated?.furnished : undefined,
      fridge: stated?.fridge,
      washingMachine: stated?.washingMachine,
      district: districtOf(factOf('snippet__location')),
      category: kind,
      title,
      photos: readGallery($, card.find(GALLERY_SELECTOR).not(GALLERY_COPY_SELECTOR), pageUrl),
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
