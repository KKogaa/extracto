import type { ExtractionStrategy, RealEstateExtractionResult } from '../types/real-estate.types';
import { UrbaniaStrategy } from './real-estate-strategies/urbania.strategy';

export class RealEstateExtractorService {
  private strategies: ExtractionStrategy[] = [];

  constructor() {
    this.registerStrategy(new UrbaniaStrategy());
  }

  registerStrategy(strategy: ExtractionStrategy): void {
    this.strategies.push(strategy);
  }

  extractListings(data: any, url: string, jobId?: string): RealEstateExtractionResult {
    const errors: string[] = [];

    try {
      const strategy = this.findStrategy(data, url);

      if (!strategy) {
        errors.push('No strategy found for this real estate site');
        return {
          listings: [],
          metadata: {
            totalExtracted: 0,
            source: url,
            extractedAt: new Date(),
            errors,
          },
        };
      }

      const listings = strategy.extract(data, url, jobId);

      return {
        listings,
        metadata: {
          totalExtracted: listings.length,
          source: url,
          extractedAt: new Date(),
          strategyUsed: strategy.name,
          ...(errors.length > 0 && { errors }),
        },
      };
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : 'Unknown error';
      errors.push(`Extraction error: ${errorMsg}`);
      console.error('Real estate extraction failed:', error);

      return {
        listings: [],
        metadata: {
          totalExtracted: 0,
          source: url,
          extractedAt: new Date(),
          errors,
        },
      };
    }
  }

  private findStrategy(data: any, url: string): ExtractionStrategy | null {
    for (const strategy of this.strategies) {
      if (strategy.canHandle(data, url)) {
        return strategy;
      }
    }

    return null;
  }

  getRegisteredStrategies(): string[] {
    return this.strategies.map((s) => s.name);
  }

  isRealEstateSite(url: string): boolean {
    const realEstateDomains = [
      'urbania.pe',
      'adondevivir.com',
      'properati.com.pe',
      'nexoinmobiliario.pe',
    ];

    return realEstateDomains.some(domain => url.includes(domain));
  }
}
