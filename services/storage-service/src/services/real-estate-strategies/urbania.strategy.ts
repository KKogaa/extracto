import type { ExtractionStrategy, RealEstateListing } from '../../types/real-estate.types';
import { load } from 'cheerio';

export class UrbaniaStrategy implements ExtractionStrategy {
  readonly name = 'Urbania';

  canHandle(data: any, url: string): boolean {
    return url.includes('urbania.pe');
  }

  extract(data: any, url: string, jobId?: string): RealEstateListing[] {
    try {
      if (typeof data === 'object' && data.html) {
        return this.extractFromHTML(data.html, url, jobId);
      }

      if (typeof data === 'string') {
        return this.extractFromHTML(data, url, jobId);
      }

      if (typeof data === 'object' && !data.html) {
        return this.extractFromJSON(data, url, jobId);
      }

      console.log('⚠️  Urbania: Unsupported data format');
      return [];
    } catch (error) {
      console.error('Urbania extraction error:', error);
      return [];
    }
  }

  private extractFromJSON(data: any, url: string, jobId?: string): RealEstateListing[] {
    try {
      console.log('Attempting to extract Urbania listings from JSON data');
      
      if (Array.isArray(data)) {
        return data.map(item => this.parseJsonListing(item, url, jobId)).filter(Boolean) as RealEstateListing[];
      }
      
      if (data.listings && Array.isArray(data.listings)) {
        return data.listings.map((item: any) => this.parseJsonListing(item, url, jobId)).filter(Boolean) as RealEstateListing[];
      }
      
      if (data.results && Array.isArray(data.results)) {
        return data.results.map((item: any) => this.parseJsonListing(item, url, jobId)).filter(Boolean) as RealEstateListing[];
      }
      
      if (data.id || data.listingId) {
        const listing = this.parseJsonListing(data, url, jobId);
        return listing ? [listing] : [];
      }
      
      console.log('⚠️  Could not find listings array in JSON data');
      return [];
    } catch (error) {
      console.error('JSON extraction error:', error);
      return [];
    }
  }

  private parseJsonListing(item: any, url: string, jobId?: string): RealEstateListing | null {
    try {
      const listing: RealEstateListing = {
        listingId: String(item.id || item.listingId || item.propertyId || `unknown-${Date.now()}`),
        source: {
          url: item.url || item.link || url,
          domain: 'urbania.pe',
          scrapedAt: new Date(),
          jobId,
        },
        title: item.title || item.name || 'Sin título',
        description: item.description || undefined,
        listingType: this.determineListingType(item),
        propertyType: this.determinePropertyType(item),
        price: {
          amount: parseFloat(item.price?.amount || item.price || 0),
          currency: item.price?.currency || 'PEN',
          period: item.price?.period || this.determinePricePeriod(url, item),
        },
        location: {
          country: 'Peru',
          city: item.location?.city || item.city || undefined,
          district: item.location?.district || item.district || undefined,
          region: item.location?.region || item.region || undefined,
          address: item.location?.address || item.address || undefined,
        },
        details: {
          bedrooms: parseInt(item.bedrooms || item.rooms || 0) || undefined,
          bathrooms: parseInt(item.bathrooms || 0) || undefined,
          parkingSpaces: parseInt(item.parking || item.parkingSpaces || 0) || undefined,
          totalArea: parseFloat(item.area || item.totalArea || 0) || undefined,
        },
        images: item.images || (item.image ? [item.image] : undefined),
      };

      return listing;
    } catch (error) {
      console.error('Failed to parse JSON listing:', error);
      return null;
    }
  }

  private determineListingType(item: any): RealEstateListing['listingType'] {
    const type = (item.type || item.listingType || '').toLowerCase();
    if (type.includes('alquiler') || type.includes('rent')) return 'rent';
    if (type.includes('venta') || type.includes('sale')) return 'sale';
    return 'other';
  }

  private determinePropertyType(item: any): RealEstateListing['propertyType'] {
    const type = (item.propertyType || item.category || '').toLowerCase();
    if (type.includes('departamento') || type.includes('apartment')) return 'apartment';
    if (type.includes('casa') || type.includes('house')) return 'house';
    if (type.includes('terreno') || type.includes('land')) return 'land';
    if (type.includes('oficina') || type.includes('office')) return 'office';
    return 'other';
  }

  private determinePricePeriod(url: string, item: any): 'monthly' | 'one_time' {
    const urlLower = url.toLowerCase();
    const isRent = urlLower.includes('alquiler') || urlLower.includes('rent') ||
                   (item.type && item.type.toLowerCase().includes('rent'));
    return isRent ? 'monthly' : 'one_time';
  }

  private extractFromCards($: any, url: string, jobId?: string): RealEstateListing[] {
    const listings: RealEstateListing[] = [];
    const cards = $('div[data-to-posting]');
    console.log(`Found ${cards.length} Urbania posting cards`);

    const datePostedById = this.buildDatePostedMap($);

    const ctx = this.parseSearchContext(url);

    cards.each((_: any, el: any) => {
      try {
        const $card = $(el);

        const href = $card.attr('data-to-posting') || $card.find('a').first().attr('href') || '';
        const listingUrl = href
          ? (href.startsWith('http') ? href : `https://urbania.pe${href}`)
          : url;
        const listingId = $card.attr('data-id') || this.generateIdFromUrl(listingUrl);

        if (!listingId) return;

        const priceText = $card.find('[data-qa="POSTING_CARD_PRICE"]').first().text().trim();
        const price = this.parseCardPrice(priceText, url);

        const expensasText = $card.find('[data-qa="expensas"]').first().text().trim();
        const maintenance = this.parseMaintenance(expensasText);
        if (maintenance) {
          price.maintenance = maintenance.amount;
          price.maintenanceCurrency = maintenance.currency;
        }

        const details = this.parseCardFeatures($, $card);

        const area = details.totalArea || details.builtArea;
        if (price.amount && area) {
          price.pricePerSqm = Math.round((price.amount / area) * 100) / 100;
        }

        const publishedAt = datePostedById.get(String(listingId));

        const address = $card
          .find('[class*="location-address"]')
          .first()
          .text()
          .trim();
        const locationText = $card.find('[data-qa="POSTING_CARD_LOCATION"]').first().text().trim();
        const district = ctx.district || this.fallbackDistrict(locationText);
        const neighborhood = this.extractNeighborhood(locationText, district, ctx.city);
        const location: RealEstateListing['location'] = {
          country: 'Peru',
          region: ctx.region,
          city: ctx.city,
          district,
          neighborhood,
          address: address || undefined,
        };

        const description = $card.find('[data-qa="POSTING_CARD_DESCRIPTION"]').first().text().trim();
        const images = this.extractCardImages($, $card);

        const title = address
          ? `${address}${district ? ', ' + district : ''}`
          : (description.slice(0, 80) || 'Sin título');
        const fallbackTypes = this.determineTypes(url, `${title} ${description}`);

        listings.push({
          listingId: String(listingId),
          source: {
            url: listingUrl,
            domain: 'urbania.pe',
            scrapedAt: new Date(),
            jobId,
          },
          title,
          description: description || undefined,
          listingType: ctx.listingType || fallbackTypes.listingType,
          propertyType: ctx.propertyType || fallbackTypes.propertyType,
          price,
          location,
          details,
          images: images.length > 0 ? images : undefined,
          metadata: publishedAt ? { publishedAt } : undefined,
        });
      } catch (error) {
        console.error('Failed to parse Urbania posting card:', error);
      }
    });

    return listings;
  }

  private buildDatePostedMap($: any): Map<string, Date> {
    const map = new Map<string, Date>();
    $('script[type="application/ld+json"]').each((_: any, el: any) => {
      try {
        const j = JSON.parse($(el).html() || '');
        if (j['@type'] !== 'RealEstateListing' || !Array.isArray(j.mainEntity)) return;
        for (const entity of j.mainEntity) {
          const id = (String(entity.url || '').match(/(\d+)(?:\?|$)/) || [])[1];
          const date = this.parseUsDate(entity.datePosted);
          if (id && date) map.set(id, date);
        }
      } catch {
      }
    });
    return map;
  }

  private parseUsDate(raw?: string): Date | null {
    if (!raw) return null;
    const m = raw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})$/);
    if (!m) return null;
    const month = parseInt(m[1], 10) - 1;
    const day = parseInt(m[2], 10);
    let year = parseInt(m[3], 10);
    if (year < 100) year += 2000;
    const d = new Date(Date.UTC(year, month, day));
    return isNaN(d.getTime()) ? null : d;
  }

  private parseSearchContext(url: string): {
    listingType?: RealEstateListing['listingType'];
    propertyType?: RealEstateListing['propertyType'];
    district?: string;
    city?: string;
    region?: string;
  } {
    const ctx: any = {};
    try {
      const seg = (new URL(url).pathname.split('/').filter(Boolean).pop() || '').toLowerCase();
      const i = seg.indexOf('-en-');
      if (i < 0) return ctx;

      const typePart = seg.slice(0, i);
      const locPart = seg.slice(i + 4);

      if (/alquiler|rent/.test(typePart)) ctx.listingType = 'rent';
      else if (/venta|sale/.test(typePart)) ctx.listingType = 'sale';

      if (/departamento|apartment/.test(typePart)) ctx.propertyType = 'apartment';
      else if (/casa|house/.test(typePart)) ctx.propertyType = 'house';
      else if (/oficina|office/.test(typePart)) ctx.propertyType = 'office';
      else if (/terreno|land/.test(typePart)) ctx.propertyType = 'land';

      const parts = locPart.split('--').map((s) => this.titleCase(s.replace(/-/g, ' ').trim())).filter(Boolean);
      if (parts[0]) ctx.district = parts[0];
      if (parts[1]) ctx.city = parts[1];
      if (parts[2]) ctx.region = parts[2];
    } catch {
    }
    return ctx;
  }

  private fallbackDistrict(locationText: string): string | undefined {
    const parts = locationText.split(',').map((s) => s.trim()).filter(Boolean);
    if (parts.length >= 3) return parts[parts.length - 2];
    if (parts.length === 2) return parts[1];
    return parts[0] || undefined;
  }

  private extractNeighborhood(locationText: string, district?: string, city?: string): string | undefined {
    const parts = locationText.split(',').map((s) => s.trim()).filter(Boolean);
    const skip = new Set([district?.toLowerCase(), city?.toLowerCase(), 'lima', 'peru']);
    const hood = parts.find((p) => !skip.has(p.toLowerCase()));
    return hood && hood.toLowerCase() !== district?.toLowerCase() ? hood : undefined;
  }

  private titleCase(s: string): string {
    return s.replace(/\b\w/g, (c) => c.toUpperCase());
  }

  private parseCardPrice(priceText: string, url: string): RealEstateListing['price'] {
    const isRent = /alquiler|rent/i.test(url);
    const period: 'monthly' | 'one_time' = isRent ? 'monthly' : 'one_time';

    const pen = this.toNumber((priceText.match(/S\/\s*([\d.,]+)/) || [])[1] || '');
    const usd = this.toNumber((priceText.match(/(?:USD|US\$|\$)\s*([\d.,]+)/i) || [])[1] || '');

    const price: RealEstateListing['price'] = pen
      ? { amount: pen, currency: 'PEN', period }
      : { amount: usd, currency: usd ? 'USD' : 'PEN', period };

    if (usd && price.currency !== 'USD') {
      price.usdAmount = usd;
    }
    return price;
  }

  private parseMaintenance(text: string): { amount: number; currency: string } | null {
    if (!text) return null;
    const usd = /USD|US\$|\$/i.test(text) && !/S\//.test(text);
    const match = text.match(/([\d.,]+)/);
    if (!match) return null;
    const amount = this.toNumber(match[1]);
    if (!amount) return null;
    return { amount, currency: usd ? 'USD' : 'PEN' };
  }

  private parseCardFeatures($: any, $card: any): RealEstateListing['details'] {
    const details: RealEstateListing['details'] = {};
    $card.find('[data-qa="POSTING_CARD_FEATURES"] span').each((_: any, el: any) => {
      const t = $(el).text().replace(/\s+/g, ' ').trim();
      const num = this.toNumber((t.match(/[\d.,]+/) || [])[0] || '');
      if (!t) return;
      if (/m²|m2/i.test(t)) {
        if (/cub/i.test(t)) details.builtArea = num;
        else details.totalArea = num;
      } else if (/dorm|hab|amb/i.test(t)) {
        details.bedrooms = num || undefined;
      } else if (/baño|bano/i.test(t)) {
        details.bathrooms = num || undefined;
      } else if (/estac|coch|garage|parking/i.test(t)) {
        details.parkingSpaces = num || undefined;
      }
    });
    return details;
  }

  private extractCardImages($: any, $card: any): string[] {
    const images: string[] = [];
    $card.find('img').each((_: any, img: any) => {
      const src = $(img).attr('src') || $(img).attr('data-src') || '';
      if (/\/avisos\//.test(src) && !/\.svg(\?|$)/.test(src) && !/logo/i.test(src)) {
        const clean = src.split('?')[0];
        if (!images.includes(clean)) images.push(clean);
      }
    });
    return images;
  }

  private toNumber(raw: string): number {
    if (!raw) return 0;
    const cleaned = raw.replace(/,/g, '');
    return parseFloat(cleaned) || 0;
  }

  private extractFromHTML(html: string, url: string, jobId?: string): RealEstateListing[] {
    const $ = load(html);

    const cardListings = this.extractFromCards($, url, jobId);
    if (cardListings.length > 0) {
      console.log(`✅ Extracted ${cardListings.length} listings from posting cards`);
      return cardListings;
    }

    const listings: RealEstateListing[] = [];

    const jsonLdScripts = $('script[type="application/ld+json"]');
    console.log(`Found ${jsonLdScripts.length} JSON-LD script tags`);
    
    jsonLdScripts.each((_, element) => {
      try {
        const scriptContent = $(element).html();
        if (scriptContent) {
          const jsonData = JSON.parse(scriptContent);
          
          if (jsonData['@type'] === 'RealEstateListing') {
            const extracted = this.extractFromJsonLd(jsonData, url, jobId);
            listings.push(...extracted);
          }
        }
      } catch (e) {
        console.log('Failed to parse JSON-LD:', e instanceof Error ? e.message : e);
      }
    });

    if (listings.length > 0) {
      console.log(`✅ Extracted ${listings.length} listings from JSON-LD`);
      return listings;
    }

    console.log('No JSON-LD data found, trying HTML selectors...');
    const listingCards = $('.listing-card, .property-card, [data-property-id]');
    console.log(`Found ${listingCards.length} potential listings on page`);

    listingCards.each((index, element) => {
      try {
        const $card = $(element);

        const listingId = $card.attr('data-property-id') ||
                         $card.find('[data-property-id]').attr('data-property-id') ||
                         this.generateIdFromUrl($card.find('a').attr('href') || '');

        const title = $card.find('.title, .property-title, h2, h3').first().text().trim();
        const description = $card.find('.description, .property-description').first().text().trim();

        const priceText = $card.find('.price, .property-price, [class*="price"]').first().text().trim();
        const price = this.parsePrice(priceText, url);

        const locationText = $card.find('.location, .address, [class*="location"]').text().trim();
        const location = this.parseLocation(locationText);

        const details = this.extractDetails($card);

        const images = this.extractImages($card);

        const types = this.determineTypes(url, title);

        const listingUrl = this.extractListingUrl($card, url);

        if (!listingId || !title) {
          console.log(`⚠️  Skipping listing ${index}: missing required fields`);
          return;
        }

        const listing: RealEstateListing = {
          listingId,
          source: {
            url: listingUrl,
            domain: 'urbania.pe',
            scrapedAt: new Date(),
            jobId,
          },
          title,
          description: description || undefined,
          listingType: types.listingType,
          propertyType: types.propertyType,
          price,
          location,
          details,
          images: images.length > 0 ? images : undefined,
        };

        listings.push(listing);
      } catch (error) {
        console.error(`Failed to extract listing ${index}:`, error);
      }
    });

    console.log(`✅ Successfully extracted ${listings.length} Urbania listings`);
    return listings;
  }

  private extractFromJsonLd(jsonData: any, url: string, jobId?: string): RealEstateListing[] {
    const listings: RealEstateListing[] = [];
    
    try {
      if (jsonData.mainEntity && Array.isArray(jsonData.mainEntity)) {
        for (const entity of jsonData.mainEntity) {
          const listing = this.parseJsonLdEntity(entity, jsonData, url, jobId);
          if (listing) listings.push(listing);
        }
      }
      else if (jsonData.name || jsonData.description) {
        const listing = this.parseJsonLdEntity(jsonData, jsonData, url, jobId);
        if (listing) listings.push(listing);
      }
    } catch (error) {
      console.error('Error extracting from JSON-LD:', error);
    }
    
    return listings;
  }

  private parseJsonLdEntity(entity: any, parent: any, url: string, jobId?: string): RealEstateListing | null {
    try {
      const listingUrl = entity.url || parent.url || url;
      const listingId = this.generateIdFromUrl(listingUrl);
      
      const offers = entity.offers || parent.offers;
      let priceAmount = 0;
      let priceCurrency = 'PEN';
      
      if (offers) {
        if (offers['@type'] === 'AggregateOffer') {
          priceAmount = parseFloat(offers.lowPrice || offers.highPrice || 0);
        } else {
          priceAmount = parseFloat(offers.price || 0);
        }
        priceCurrency = offers.priceCurrency || 'PEN';
      }
      
      const contentLocation = entity.contentLocation || {};
      const location: RealEstateListing['location'] = {
        country: 'Peru',
        district: contentLocation.name || undefined,
      };
      
      const types = this.determineTypes(listingUrl, entity.name || '');
      
      const listing: RealEstateListing = {
        listingId,
        source: {
          url: listingUrl,
          domain: 'urbania.pe',
          scrapedAt: new Date(),
          jobId,
        },
        title: entity.name || 'Sin título',
        description: entity.description || undefined,
        listingType: types.listingType,
        propertyType: types.propertyType,
        price: {
          amount: priceAmount,
          currency: priceCurrency,
          period: types.listingType === 'rent' ? 'monthly' : 'one_time',
        },
        location,
        details: {},
        images: entity.image ? [entity.image] : undefined,
      };
      
      return listing;
    } catch (error) {
      console.error('Failed to parse JSON-LD entity:', error);
      return null;
    }
  }

  private parsePrice(priceText: string, url: string): RealEstateListing['price'] {
    const cleanPrice = priceText.replace(/[^\d.]/g, '');
    const amount = parseFloat(cleanPrice) || 0;

    const isRent = url.includes('alquiler') || url.includes('rent');

    return {
      amount,
      currency: 'PEN',
      period: isRent ? 'monthly' : 'one_time',
    };
  }

  private parseLocation(locationText: string): RealEstateListing['location'] {
    const parts = locationText.split(',').map(s => s.trim());

    return {
      country: 'Peru',
      district: parts[0] || undefined,
      city: parts[1] || undefined,
      region: parts[2] || undefined,
    };
  }

  private extractDetails($card: any): RealEstateListing['details'] {
    const details: RealEstateListing['details'] = {};

    const detailsText = $card.find('.details, .property-details, .features').text();

    const bedroomsMatch = detailsText.match(/(\d+)\s*(?:dorm|hab|bedroom|recámara)/i);
    if (bedroomsMatch) {
      details.bedrooms = parseInt(bedroomsMatch[1]);
    }

    const bathroomsMatch = detailsText.match(/(\d+)\s*(?:baño|bath|bathroom)/i);
    if (bathroomsMatch) {
      details.bathrooms = parseInt(bathroomsMatch[1]);
    }

    const parkingMatch = detailsText.match(/(\d+)\s*(?:estac|parking|garage)/i);
    if (parkingMatch) {
      details.parkingSpaces = parseInt(parkingMatch[1]);
    }

    const areaMatch = detailsText.match(/(\d+(?:\.\d+)?)\s*m[²2]/i);
    if (areaMatch) {
      details.totalArea = parseFloat(areaMatch[1]);
    }

    return details;
  }

  private extractImages($card: any): string[] {
    const images: string[] = [];

    $card.find('img').each((_: any, img: any) => {
      const $img = $card.constructor(img);
      const src = $img.attr('src') || $img.attr('data-src');
      if (src && !src.includes('placeholder') && !src.includes('logo')) {
        const absoluteUrl = src.startsWith('http') ? src : `https://urbania.pe${src}`;
        images.push(absoluteUrl);
      }
    });

    return images;
  }

  private determineTypes(url: string, title: string): {
    listingType: RealEstateListing['listingType'];
    propertyType: RealEstateListing['propertyType'];
  } {
    const urlLower = url.toLowerCase();
    const titleLower = title.toLowerCase();

    let listingType: RealEstateListing['listingType'] = 'other';
    if (urlLower.includes('alquiler') || urlLower.includes('rent')) {
      listingType = 'rent';
    } else if (urlLower.includes('venta') || urlLower.includes('sale')) {
      listingType = 'sale';
    }

    let propertyType: RealEstateListing['propertyType'] = 'other';
    if (titleLower.includes('departamento') || titleLower.includes('apartment')) {
      propertyType = 'apartment';
    } else if (titleLower.includes('casa') || titleLower.includes('house')) {
      propertyType = 'house';
    } else if (titleLower.includes('terreno') || titleLower.includes('land')) {
      propertyType = 'land';
    } else if (titleLower.includes('oficina') || titleLower.includes('office')) {
      propertyType = 'office';
    }

    return { listingType, propertyType };
  }

  private extractListingUrl($card: any, baseUrl: string): string {
    const href = $card.find('a').first().attr('href');
    if (!href) return baseUrl;

    return href.startsWith('http') ? href : `https://urbania.pe${href}`;
  }

  private generateIdFromUrl(href: string): string {
    const match = href.match(/\/(\d+)/);
    if (match) return match[1];

    const parts = href.split('/').filter(Boolean);
    return parts[parts.length - 1] || `unknown-${Date.now()}`;
  }
}
