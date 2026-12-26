import type { Migration } from '.';

export const homeAddress: Migration = {
  version: 4,
  name: '004-home-address',
  statements: ['ALTER TABLE homes ADD COLUMN address TEXT'],
};
