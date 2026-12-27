import type { ListingCandidate } from '../../types/real-estate.types';
import { joinStatements, readFeatureLabel, type FeatureStatement, type Features } from './feature-labels';

export type JsonObject = Record<string, unknown>;

const SQUARE_METRES = /^(?:MTK|m2|m²)$/i;
const DENIAL = /^\s*(?:sin|no)\b/i;

export function readSchemaOrgListing(entity: JsonObject): ListingCandidate {
  const features = readAmenities(entity.amenityFeature);
  const facts: ListingCandidate = {
    ...features,
    bedrooms: quantityOf(entity.numberOfBedrooms),
    bathrooms: quantityOf(entity.numberOfBathroomsTotal),
    areaM2: readFloorSize(entity.floorSize),
    petsAllowed: readPetsAllowed(entity.petsAllowed) ?? features.petsAllowed,
    publishedAt: entity.datePosted,
    address: isJsonObject(entity.address) ? entity.address.streetAddress : undefined,
  };
  return Object.fromEntries(Object.entries(facts).filter(([, value]) => value !== undefined));
}

export function amenityLabels(amenities: unknown): string[] {
  return [amenities].flat().flatMap((amenity) => {
    const { name, value = true } = isJsonObject(amenity) ? amenity : { name: amenity };
    if (typeof name !== 'string') return [];
    if (value === true || (typeof value === 'number' && value > 0)) return [name];
    return (value === false || value === 0) && !DENIAL.test(name) ? [`sin ${name}`] : [];
  });
}

export function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isSquareMetres(floorSize: unknown): boolean {
  const unit = isJsonObject(floorSize) ? (floorSize.unitCode ?? floorSize.unitText) : undefined;
  return unit === undefined || (typeof unit === 'string' && SQUARE_METRES.test(unit));
}

function quantityOf(value: unknown): unknown {
  return isJsonObject(value) ? value.value : value;
}

function readFloorSize(floorSize: unknown): unknown {
  return isSquareMetres(floorSize) ? quantityOf(floorSize) : undefined;
}

function readPetsAllowed(value: unknown): boolean | undefined {
  if (typeof value === 'boolean') return value;
  const [feature, stated] = (typeof value === 'string' && readFeatureLabel(value)) || [];
  return feature === 'petsAllowed' ? stated : undefined;
}

function readAmenities(amenities: unknown): Features {
  return joinStatements([amenities].flat().map(readAmenity));
}

function readAmenity(amenity: unknown): FeatureStatement | undefined {
  const { name, value = true } = isJsonObject(amenity) ? amenity : { name: amenity };
  const statement = typeof name === 'string' ? readFeatureLabel(name) : undefined;
  if (!statement) return undefined;

  if (value === true || (typeof value === 'number' && value > 0)) return statement;
  const [feature, stated] = statement;
  return stated && (value === false || value === 0) ? [feature, false] : undefined;
}
