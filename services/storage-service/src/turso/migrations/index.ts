import { initial } from './001-initial';
import { collections } from './002-collections';
import { encajaHomes } from './003-encaja-homes';
import { homeAddress } from './004-home-address';

export interface Migration {
  version: number;
  name: string;
  statements: string[];
}

export const MIGRATIONS: Migration[] = [initial, collections, encajaHomes, homeAddress];
