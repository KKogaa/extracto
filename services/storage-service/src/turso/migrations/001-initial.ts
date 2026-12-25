import type { Migration } from '.';

export const initial: Migration = {
  version: 1,
  name: '001-initial',
  statements: [
    `CREATE TABLE products (
  domain TEXT NOT NULL, product_id TEXT NOT NULL,
  name TEXT NOT NULL, brand TEXT, url TEXT NOT NULL,
  price_amount REAL NOT NULL CHECK (price_amount > 0), price_currency TEXT NOT NULL,
  details TEXT NOT NULL,
  first_seen_at TEXT NOT NULL, last_seen_at TEXT NOT NULL,
  UNIQUE (domain, product_id)
) STRICT`,
    `CREATE TABLE product_prices (
  domain TEXT NOT NULL, product_id TEXT NOT NULL, observed_at TEXT NOT NULL,
  amount REAL NOT NULL CHECK (amount > 0), currency TEXT NOT NULL,
  UNIQUE (domain, product_id, observed_at),
  FOREIGN KEY (domain, product_id) REFERENCES products (domain, product_id)
) STRICT`,
    `CREATE TABLE homes (
  home_id TEXT PRIMARY KEY,
  operation TEXT NOT NULL, property_type TEXT NOT NULL,
  price_amount REAL CHECK (price_amount > 0), price_currency TEXT, price_usd_amount REAL,
  maintenance_included INTEGER, maintenance_amount REAL, maintenance_currency TEXT,
  area_m2 REAL CHECK (area_m2 > 0), bedrooms INTEGER, bathrooms INTEGER, district TEXT, address_key TEXT,
  balcony INTEGER, parking INTEGER, pets_allowed INTEGER, furnished INTEGER, published_at TEXT,
  rental_unit TEXT NOT NULL CHECK (rental_unit IN ('whole_home','private_room','shared_room','unknown')),
  roommate_option INTEGER CHECK (roommate_option IN (0, 1)),
  rental_evidence_source TEXT CHECK (rental_evidence_source IN ('category','words')), rental_evidence TEXT,
  bathroom_type TEXT CHECK (bathroom_type IN ('private','shared')),
  max_occupants INTEGER CHECK (max_occupants > 0), current_housemates INTEGER CHECK (current_housemates >= 0),
  tenant_preference TEXT, bills_included TEXT CHECK (bills_included IN ('all','some','none')),
  minimum_stay_months INTEGER CHECK (minimum_stay_months > 0),
  visitors_allowed INTEGER, smoking_allowed INTEGER, shared_areas TEXT,
  active INTEGER NOT NULL, delisted_at TEXT, first_seen_at TEXT NOT NULL, last_seen_at TEXT NOT NULL,
  CHECK (roommate_option IS NULL OR rental_evidence IS NOT NULL),
  CHECK (rental_unit = 'whole_home' OR (rental_unit = 'unknown' AND roommate_option IS NOT 1)
         OR (bedrooms IS NULL AND bathrooms IS NULL))
) STRICT`,
    `CREATE TABLE home_sources (
  domain TEXT NOT NULL, listing_id TEXT NOT NULL,
  home_id TEXT NOT NULL REFERENCES homes (home_id), url TEXT NOT NULL,
  price_amount REAL CHECK (price_amount > 0), price_currency TEXT, price_usd_amount REAL,
  active INTEGER NOT NULL, delisted_at TEXT, first_seen_at TEXT NOT NULL, last_seen_at TEXT NOT NULL,
  UNIQUE (domain, listing_id)
) STRICT`,
    `CREATE TABLE home_prices (
  home_id TEXT NOT NULL REFERENCES homes (home_id), observed_at TEXT NOT NULL,
  amount REAL NOT NULL CHECK (amount > 0), currency TEXT, usd_amount REAL,
  UNIQUE (home_id, observed_at)
) STRICT`,
    `CREATE INDEX homes_address_key ON homes (address_key)`,
    `CREATE INDEX home_sources_home ON home_sources (home_id)`,
    `CREATE INDEX home_sources_seen ON home_sources (active, last_seen_at)`,
  ],
};
