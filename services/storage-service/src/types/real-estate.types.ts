export interface RealEstateListing {
  listingId: string;

  source: {
    url: string;
    domain: string;
    scrapedAt: Date;
    jobId?: string;
  };

  title: string;
  description?: string;

  listingType: 'sale' | 'rent' | 'vacation_rental' | 'shared' | 'other';
  propertyType: 'apartment' | 'house' | 'condo' | 'land' | 'commercial' | 'office' | 'other';

  price: {
    amount: number;
    currency: string;
    period?: 'monthly' | 'daily' | 'one_time';
    pricePerSqm?: number;
    usdAmount?: number;
    maintenance?: number;
    maintenanceCurrency?: string;
  };

  location: {
    country?: string;
    region?: string;
    city?: string;
    district?: string;
    neighborhood?: string;
    address?: string;
    coordinates?: {
      lat: number;
      lng: number;
    };
  };

  details: {
    bedrooms?: number;
    bathrooms?: number;
    halfBathrooms?: number;
    parkingSpaces?: number;
    totalArea?: number;
    builtArea?: number;
    lotArea?: number;
    floor?: number;
    totalFloors?: number;
    yearBuilt?: number;
    condition?: 'new' | 'excellent' | 'good' | 'needs_renovation' | 'under_construction';
  };

  features?: string[];
  amenities?: string[];

  images?: string[];
  videos?: string[];
  virtualTour?: string;

  contact?: {
    name?: string;
    phone?: string;
    email?: string;
    agency?: string;
    agentId?: string;
  };

  metadata?: {
    publishedAt?: Date;
    updatedAt?: Date;
    expiresAt?: Date;
    viewCount?: number;
    featured?: boolean;
    verified?: boolean;
    [key: string]: any;
  };
}

export interface RealEstateExtractionResult {
  listings: RealEstateListing[];
  metadata: {
    totalExtracted: number;
    source: string;
    extractedAt: Date;
    strategyUsed?: string;
    errors?: string[];
  };
}

export interface ExtractionStrategy {
  name: string;
  canHandle(data: any, url: string): boolean;
  extract(data: any, url: string, jobId?: string): RealEstateListing[];
}
