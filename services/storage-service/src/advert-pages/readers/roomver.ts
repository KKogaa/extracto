import type { CheerioAPI } from 'cheerio';
import { readLabelledFacts } from '../../services/real-estate-strategies/labelled-facts';
import type { AdvertFacts, AdvertReader } from '../plan';

const LISTING_PATH = /^\/aquilerhabitaciones\/.+/i;
const SOURCE_ID = /^\d+$/;

export const roomverAdvertReader: AdvertReader = {
  version: 1,
  read($: CheerioAPI, pageUrl: string): AdvertFacts | null {
    if (!URL.canParse(pageUrl)) return null;
    if (!LISTING_PATH.test(new URL(pageUrl).pathname)) return null;

    const labels = readLabelledFacts($);
    if (!labels.has('id') && !labels.has('pais') && !labels.has('tipo')) return null;

    const advertId = labels.get('id')?.match(SOURCE_ID)?.[0] ?? null;
    return { advertId, photos: [], address: null };
  },
};
