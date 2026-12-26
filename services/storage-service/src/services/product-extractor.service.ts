import type { ExtractionStrategy, ProductExtractionResult } from '../types/product.types';
import { FalabellaStrategy } from './extraction-strategies/falabella.strategy';
import { GenericStrategy } from './extraction-strategies/generic.strategy';

export class ProductExtractorService {
  private strategies: ExtractionStrategy[] = [];
  private fallbackStrategy: ExtractionStrategy;
  private readonly siteVersionsByDomain: ReadonlyMap<string, number>;

  constructor() {
    const falabella = new FalabellaStrategy();
    this.registerStrategy(falabella);
    this.siteVersionsByDomain = new Map([['falabella.com.pe', falabella.version]]);

    this.fallbackStrategy = new GenericStrategy();
  }

  registerStrategy(strategy: ExtractionStrategy): void {
    this.strategies.push(strategy);
  }

  extractProducts(data: any, url: string, jobId?: string): ProductExtractionResult {
    const errors: string[] = [];
    const strategy = this.findStrategy(data, url);

    try {
      const products = strategy.extract(data, url, jobId);

      return {
        products,
        metadata: {
          totalExtracted: products.length,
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
      console.error('Product extraction failed:', error);

      return {
        products: [],
        metadata: {
          totalExtracted: 0,
          source: url,
          extractedAt: new Date(),
          parserVersion: strategy.version,
          errors,
        },
      };
    }
  }

  private findStrategy(data: any, url: string): ExtractionStrategy {
    for (const strategy of this.strategies) {
      if (strategy.canHandle(data, url)) {
        return strategy;
      }
    }

    return this.fallbackStrategy;
  }

  getRegisteredStrategies(): string[] {
    return this.strategies.map((s) => s.name);
  }

  siteVersions(): ReadonlyMap<string, number> {
    return this.siteVersionsByDomain;
  }
}
