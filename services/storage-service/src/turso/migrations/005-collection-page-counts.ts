import type { Migration } from '.';

export const collectionPageCounts: Migration = {
  version: 5,
  name: '005-collection-page-counts',
  statements: [
    'ALTER TABLE collections ADD COLUMN pages_expected INTEGER CHECK (pages_expected >= 0)',
    'ALTER TABLE collections ADD COLUMN pages_failed INTEGER CHECK (pages_failed >= 0)',
    'ALTER TABLE collections ADD COLUMN pages_missing INTEGER CHECK (pages_missing >= 0)',
  ],
};
