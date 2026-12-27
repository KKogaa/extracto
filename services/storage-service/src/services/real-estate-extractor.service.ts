import type { ExtractionStrategy, RealEstateExtractionResult } from '../types/real-estate.types';
import { normalizeListings } from './listing-normalizer';
import { normalizeProjects } from './project-normalizer';
import { NexoinmobiliarioStrategy } from './real-estate-strategies/nexoinmobiliario.strategy';
import { PostingCardStrategy } from './real-estate-strategies/posting-card.strategy';
import { ProperatiStrategy } from './real-estate-strategies/properati.strategy';
import { RoommatesPeruStrategy } from './real-estate-strategies/roommates-peru.strategy';
import { RoomverStrategy } from './real-estate-strategies/roomver.strategy';

const PROPERTY_DOMAINS = ['urbania.pe', 'adondevivir.com', 'properati.com.pe', 'nexoinmobiliario.pe', 'roommatesperu.com', 'roomver.com'];

export class RealEstateExtractorService {
  private strategies: ExtractionStrategy[] = [];
  private readonly projectStrategy = new NexoinmobiliarioStrategy();

  constructor() {
    this.registerStrategy(new PostingCardStrategy('Urbania', 'urbania.pe'));
    this.registerStrategy(new PostingCardStrategy('Adondevivir', 'adondevivir.com'));
    this.registerStrategy(new RoommatesPeruStrategy());
    this.registerStrategy(new RoomverStrategy());
    this.registerStrategy(new ProperatiStrategy());
  }

  registerStrategy(strategy: ExtractionStrategy): void {
    this.strategies.push(strategy);
  }

  extractListings(html: string, url: string): RealEstateExtractionResult {
    const errors: string[] = [];
    const strategy = this.strategies.find(({ domain }) => isOnDomain(url, domain));

    try {
      if (!strategy) {
        errors.push('No strategy found for this real estate site');
        return {
          listings: [],
          rejections: [],
          unread: [],
          galleries: [],
          metadata: {
            totalExtracted: 0,
            source: url,
            extractedAt: new Date(),
            parserVersion: null,
            errors,
          },
        };
      }

      const { listings, rejections, unread, galleries } = normalizeListings(strategy.extract(html, url));
      const partial = strategy.whyPartial?.(html, url);
      if (partial) errors.push(partial);

      return {
        listings,
        rejections,
        unread,
        galleries,
        metadata: {
          totalExtracted: listings.length,
          source: url,
          extractedAt: new Date(),
          strategyUsed: strategy.name,
          parserVersion: strategy.version,
          ...(errors.length > 0 && { errors }),
        },
      };
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : 'Unknown error';
      errors.push(`Extraction error: ${errorMsg}`);
      console.error('Real estate extraction failed:', error);

      return {
        listings: [],
        rejections: [],
        unread: [],
        galleries: [],
        metadata: {
          totalExtracted: 0,
          source: url,
          extractedAt: new Date(),
          parserVersion: strategy?.version ?? null,
          errors,
        },
      };
    }
  }

  extractProjects(html: string, url: string): ReturnType<typeof normalizeProjects> & { parserVersion: number } {
    const { version: parserVersion } = this.projectStrategy;
    return { ...normalizeProjects(this.projectStrategy.extract(html, url)), parserVersion };
  }

  isProjectSite(url: string): boolean {
    return isOnDomain(url, this.projectStrategy.domain);
  }

  getRegisteredStrategies(): string[] {
    return this.strategies.map((s) => s.name);
  }

  siteVersions(): ReadonlyMap<string, number> {
    return new Map([...this.strategies, this.projectStrategy].map(({ domain, version }) => [domain, version]));
  }

  isRealEstateSite(url: string): boolean {
    return this.realEstateSiteOf(url) !== undefined;
  }

  realEstateSiteOf(url: string): string | undefined {
    return PROPERTY_DOMAINS.find((domain) => isOnDomain(url, domain));
  }
}

function isOnDomain(url: string, domain: string): boolean {
  if (!URL.canParse(url)) return false;
  const { hostname } = new URL(url);
  return hostname === domain || hostname.endsWith(`.${domain}`);
}
