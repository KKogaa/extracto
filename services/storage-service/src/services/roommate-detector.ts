import type { RealEstateListing } from '../types/real-estate.types';

type Rental = Pick<RealEstateListing, 'rentalUnit' | 'roommateOption' | 'rentalEvidence'>;
export type AdvertText = Record<'category' | 'title' | 'description', string | null>;

const ADJECTIVE = [
  '(?:lind|bonit|hermos|precios|bell|ampli|espacios|comod|pequen|modern|nuev|tranquil|limpi|economic)[oa]s?',
  '(?:iluminad|ventilad|amoblad|amueblad|equipad|remodelad|privad)[oa]s?',
  'acogedor(?:as?|es)?',
  'gran(?:des?)?',
  'buen(?:[oa]s?)?',
  '(?:excelente|confortable|independiente|elegante|agradable|simple)s?',
  'individual(?:es)?',
].join('|');
const ARTICLE = '(?:una? )?';
const ADJECTIVES = `(?:(?:${ADJECTIVE})(?: y)? ){0,2}`;
const OTHER_USE = '(?! (?:de (?:servicios?|depositos?|lavado|banos?|huesped(?:es)?)|piso|nivel)\\b)';
const NOT_MAIN = '(?! principal\\b)';
const ROOM = `${ADJECTIVES}(?:habitacion|cuarto)\\b${OTHER_USE}`;
const ROOMS = `${ADJECTIVES}(?:habitacion(?:es)?|cuartos?)\\b${OTHER_USE}`;
const RENT = '(?:alquilo|alquilan?|arriendo|arriendan?|alquiler de)';
const NUMBER = '(?:\\d{1,2}|dos|tres|cuatro|cinco|seis)';
const HOME = '(?:depas?|dptos?|departamentos?|casas?)';

const NOT_OFFERED = '(?<!\\b(?:no|sin|ni)(?: (?:se|es|son|hay|ofrezco|ofrecemos))?(?: una?)? )';
const NOT_WANTED = '(?<!\\b(?:no|sin|ni)(?: [a-z0-9]+){0,4} )';
const NOT_AN_AMENITY = '(?<!\\b(?:zona|area|sala|salon|espacio|ambiente)(?:e?s)?(?: comun(?:es)?)?(?: de| para)?(?: coworking y)? )';
const AMENITY_LIST = '(?:(?:area|zona|espacio)s? (?:comun|social)(?:es)?|amenidades|amenities|coworking)';
const NOT_LISTED = `(?<!\\b${AMENITY_LIST}(?: (?:[a-z0-9]+|\\|)){0,20} )`;

const SHARED_ROOM = [
  '(?:habitacion compartida|habitaciones compartidas|cuarto compartido|cuartos compartidos)',
  `${RENT} ${ARTICLE}camas?`,
  `camas? en ${ROOMS}${NOT_MAIN}`,
].join('|');
const OFFERED_ROOM = `${RENT} ${ARTICLE}${ROOMS}`;
const SHARING = [
  'roommates?',
  'roomies?',
  `(?:comparto|compartir) ${ARTICLE}(?:mi )?${HOME}`,
  `${HOME} compartid[oa]s?`,
].join('|');

const STATED_SHARED_ROOM = words(SHARED_ROOM, NOT_OFFERED);
const STATED_ROOM = words(OFFERED_ROOM, NOT_OFFERED);
const TITLE_OF_ROOM = new RegExp(`^${ARTICLE}${ROOM}${NOT_MAIN}`);
const STATED_SHARED_HOME = words(`${SHARING}|${NOT_LISTED}coliving`, NOT_WANTED + NOT_AN_AMENITY);
const DOUBTFUL = words([SHARED_ROOM, OFFERED_ROOM, SHARING, 'coliving', `${RENT} ${NUMBER} ${ROOMS}`].join('|'));
const HOME_CATEGORY = words(`${HOME}|condominios?|apartment|house|singlefamilyresidence`);

export function detectRental(advert: AdvertText): Rental {
  const titles = (advert.title ?? '').split('\n').map(plain);
  const text = [...titles, plain(advert.description)].filter(Boolean).join(' | ');

  const sharedRoom = find(STATED_SHARED_ROOM, text);
  if (sharedRoom) return offer('shared_room', sharedRoom);

  const room = find(STATED_ROOM, text) ?? titles.map((title) => find(TITLE_OF_ROOM, title)).find(Boolean);
  if (room) return offer('private_room', room);

  const sharedHome = find(STATED_SHARED_HOME, text);
  if (sharedHome) return offer('unknown', sharedHome);

  const category = find(HOME_CATEGORY, plain(advert.category));
  if (!category || !/[a-z]/.test(text) || DOUBTFUL.test(text)) {
    return { rentalUnit: 'unknown', roommateOption: null, rentalEvidence: null };
  }
  return { rentalUnit: 'whole_home', roommateOption: null, rentalEvidence: { source: 'category', value: category } };
}

function offer(rentalUnit: Rental['rentalUnit'], value: string): Rental {
  return { rentalUnit, roommateOption: true, rentalEvidence: { source: 'words', value } };
}

function words(pattern: string, notAfter = ''): RegExp {
  return new RegExp(`\\b${notAfter}(?:${pattern})\\b`);
}

function find(pattern: RegExp, text: string): string | undefined {
  return text.match(pattern)?.[0];
}

function plain(text: string | null): string {
  return (text ?? '')
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, (gap) => (/[^ \t]/.test(gap) ? ' | ' : ' '))
    .replace(/^[ |]+|[ |]+$/g, '');
}
