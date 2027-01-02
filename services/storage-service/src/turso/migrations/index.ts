import { initial } from './001-initial';
import { collections } from './002-collections';
import { encajaHomes } from './003-encaja-homes';
import { homeAddress } from './004-home-address';
import { collectionPageCounts } from './005-collection-page-counts';
import { runSummaries } from './006-run-summaries';
import { encajaHomesAddress } from './007-encaja-homes-address';
import { homePhotos } from './008-home-photos';
import { encajaRooms } from './009-encaja-rooms';
import { homeEquipment } from './010-home-equipment';
import { offersByOperation } from './011-offers-by-operation';
import { encajaSales } from './012-encaja-sales';
import { encajaProjects } from './013-encaja-projects';
import { fastHomePhotos } from './014-fast-home-photos';
import { fastHomeViews } from './015-fast-home-views';
import { photoCopies } from './016-photo-copies';
import { advertPages } from './017-advert-pages';
import { projectPhotos } from './018-project-photos';
import { homeGroups } from './019-home-groups';
import { pictureHashes } from './020-picture-hashes';
import { copiedHomePhotos } from './021-copied-home-photos';

export interface Migration {
  version: number;
  name: string;
  statements: string[];
}

export const MIGRATIONS: Migration[] = [
  initial,
  collections,
  encajaHomes,
  homeAddress,
  collectionPageCounts,
  runSummaries,
  encajaHomesAddress,
  homePhotos,
  encajaRooms,
  homeEquipment,
  offersByOperation,
  encajaSales,
  encajaProjects,
  fastHomePhotos,
  fastHomeViews,
  photoCopies,
  advertPages,
  projectPhotos,
  homeGroups,
  pictureHashes,
  copiedHomePhotos,
];
