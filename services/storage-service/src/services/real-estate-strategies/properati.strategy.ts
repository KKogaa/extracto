import { load, type CheerioAPI } from 'cheerio';
import type { ExtractionStrategy, ListingCandidate } from '../../types/real-estate.types';
import {
  BATHROOMS,
  findWord,
  OPEN_ENDED_PRICE,
  OPERATION_WORDS,
  ownDistrict,
  PROPERTY_TYPE_WORDS,
  readLabel,
  readMoney,
  TOTAL_AREA,
} from './posting-card.strategy';

type Card = ReturnType<CheerioAPI>;

const KIND_IN_TITLE = /^(\p{L}+(?: \p{L}+)?) en (?:alquiler|venta)\b/iu;
const BEDROOMS = /^(\d+)(?:\s*(?:dorm|hab)\D*)?$/i;
const PROJECT = /^(?:proyecto$|desde(?:$|\s*(?:S\/|US|\$)))/i;

export class ProperatiStrategy implements ExtractionStrategy {
  readonly name = 'Properati';
  readonly domain = 'properati.com.pe';

  extract(html: string, url: string): ListingCandidate[] {
    const $ = load(html);
    return $('article.snippet')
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
    const price = factOf('snippet__price');
    if (OPEN_ENDED_PRICE.test(price) || textsOf('*').some((text) => PROJECT.test(text))) return source;

    const title = factOf('snippet__title');
    const kind = title.match(KIND_IN_TITLE)?.[1];
    const properties = textsOf('div.properties *:not(:has(*))');

    return {
      ...source,
      operation: findWord(OPERATION_WORDS, [title, new URL(pageUrl).pathname]),
      propertyType: findWord(PROPERTY_TYPE_WORDS, [kind]),
      price: readMoney(price),
      bedrooms: factOf('bedrooms-value').match(BEDROOMS)?.[1],
      bathrooms: readLabel(properties, BATHROOMS),
      areaM2: readLabel(properties, TOTAL_AREA),
      district: ownDistrict(factOf('snippet__location'), []),
      category: kind,
      title,
    };
  }
}
