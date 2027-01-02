import type { Migration } from '.';

export const pictureHashes: Migration = {
  version: 20,
  name: '020-picture-hashes',
  statements: [
    'ALTER TABLE photo_copies ADD COLUMN phash TEXT',
    'ALTER TABLE photo_copies ADD COLUMN dhash TEXT',
    "ALTER TABLE photo_copies ADD COLUMN hash_state TEXT CHECK (hash_state IN ('made', 'plain', 'unreadable'))",
  ],
};
