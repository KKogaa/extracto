import type { Migration } from '.';

export const offersByOperation: Migration = {
  version: 11,
  name: '011-offers-by-operation',
  statements: [
    `ALTER TABLE home_sources ADD COLUMN advert_id TEXT GENERATED ALWAYS AS (
      CASE WHEN substr(listing_id, 1, instr(listing_id, ':')) IN ('rent:', 'sale:', 'vacation_rental:', 'other:')
        THEN substr(listing_id, instr(listing_id, ':') + 1) ELSE listing_id END
    ) VIRTUAL`,
    'CREATE INDEX home_sources_advert ON home_sources (domain, advert_id)',
  ],
};
