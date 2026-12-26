import { initial } from './001-initial';
import { collections } from './002-collections';
import { encajaHomes } from './003-encaja-homes';
import { collectionPageCounts } from './005-collection-page-counts';
import { runSummaries } from './006-run-summaries';

export interface Migration {
  version: number;
  name: string;
  statements: string[];
}

export const MIGRATIONS: Migration[] = [initial, collections, encajaHomes, collectionPageCounts, runSummaries];
