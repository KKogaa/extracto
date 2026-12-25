import assert from 'node:assert/strict';
import { test } from 'node:test';
import { detectRental } from '../src/services/roommate-detector';

const CATEGORY = 'alquiler de departamentos';
const inTitle = (title: string) => detectRental({ category: CATEGORY, title, description: null });
const inDescription = (description: string) =>
  detectRental({ category: CATEGORY, title: 'Aviso inventado', description });

const unknown = { rentalUnit: 'unknown', roommateOption: null, rentalEvidence: null };
const wholeHome = {
  rentalUnit: 'whole_home',
  roommateOption: null,
  rentalEvidence: { source: 'category', value: 'departamentos' },
};
const offer = (rentalUnit: string, value: string) => ({
  rentalUnit,
  roommateOption: true,
  rentalEvidence: { source: 'words', value },
});

const OFFERS: [phrase: string, rentalUnit: string, words: string][] = [
  ['Habitación compartida para estudiantes', 'shared_room', 'habitacion compartida'],
  ['Cuarto compartido', 'shared_room', 'cuarto compartido'],
  ['Alquilo cuartos compartidos', 'shared_room', 'cuartos compartidos'],
  ['Alquilo cama', 'shared_room', 'alquilo cama'],
  ['Se alquila una cama cerca al parque', 'shared_room', 'alquila una cama'],
  ['Cama en habitación con vista', 'shared_room', 'cama en habitacion'],
  ['Alquilo habitación', 'private_room', 'alquilo habitacion'],
  ['ALQUILO HABITACIÓN AMOBLADA', 'private_room', 'alquilo habitacion'],
  ['Se alquila linda habitación', 'private_room', 'alquila linda habitacion'],
  ['Alquilo una amplia y cómoda habitación', 'private_room', 'alquilo una amplia y comoda habitacion'],
  ['Alquiler de habitaciones', 'private_room', 'alquiler de habitaciones'],
  ['Se alquilan cuartos', 'private_room', 'alquilan cuartos'],
  ['Alquilo cuarto', 'private_room', 'alquilo cuarto'],
  ['Arriendo cuarto, piso 3', 'private_room', 'arriendo cuarto'],
  ['Alquilo cuarto, no se aceptan roommates', 'private_room', 'alquilo cuarto'],
  ['Busco roommate', 'unknown', 'roommate'],
  ['Ideal para roomies', 'unknown', 'roomies'],
  ['Nuevo edificio coliving', 'unknown', 'coliving'],
  ['Comparto depa', 'unknown', 'comparto depa'],
  ['Compartir departamento', 'unknown', 'compartir departamento'],
  ['Comparto mi casa', 'unknown', 'comparto mi casa'],
  ['Depa compartido', 'unknown', 'depa compartido'],
];

const NOT_ROOMS = [
  'Departamento con 3 habitaciones',
  '3 habitaciones',
  'Cuarto de servicio',
  'Departamento en alquiler, cuarto de servicio',
  'Se alquila cuarto de depósito',
  'Se alquila cuarto piso',
  'Cuarto piso con ascensor',
  'Cuarto nivel',
  'Cuarto de huéspedes y terraza',
  'Habitación principal con baño',
  'Amplia habitación principal',
  'Incluye cama en habitación principal',
  'Baño compartido entre dormitorios',
];

const DOUBTFUL = [
  'No se aceptan roommates',
  'Sin roommates',
  'No se aceptan mascotas ni roommates',
  'No se aceptan mascotas, niños ni roommates',
  'No hay habitaciones compartidas',
  'No es una habitación compartida',
  'Zona de coliving',
  'Áreas comunes de coliving',
  'Áreas comunes: coworking, coliving, gimnasio',
  'Amenidades: piscina, sala de cine, zona de parrillas y coliving',
  'Sala de coworking y coliving',
  'Alquilo 3 habitaciones',
  'Se alquila dos amplias habitaciones',
  'No se alquilan habitaciones',
];

test('names a room or a shared home, with only the matched words as evidence', () => {
  for (const [phrase, rentalUnit, words] of OFFERS) {
    assert.deepEqual(inTitle(phrase), offer(rentalUnit, words), phrase);
    assert.deepEqual(inDescription(`Aviso ficticio. ${phrase}.`), offer(rentalUnit, words), phrase);
  }
});

test('never reads these as a room', () => {
  for (const phrase of NOT_ROOMS) {
    assert.deepEqual(inTitle(phrase), wholeHome, phrase);
    assert.deepEqual(inDescription(phrase), wholeHome, phrase);
  }
});

test('answers unknown when the phrase is doubtful', () => {
  for (const phrase of DOUBTFUL) {
    assert.deepEqual(inTitle(phrase), unknown, phrase);
    assert.deepEqual(inDescription(phrase), unknown, phrase);
  }
});

test('reads a room only from a title that starts with it, in the singular', () => {
  assert.deepEqual(inTitle('¡Linda habitación en Valle Inventado!'), offer('private_room', 'linda habitacion'));
  assert.deepEqual(inTitle('Cuarto amoblado'), offer('private_room', 'cuarto'));
  assert.deepEqual(inTitle('Habitaciones amplias'), wholeHome);
  assert.deepEqual(inTitle('Departamento, habitación con balcón'), wholeHome);
  assert.deepEqual(inDescription('Habitación con balcón'), wholeHome);
});

test('takes a whole home only from the category of a home whose advert has text', () => {
  const advert = { title: 'Aviso inventado', description: null };

  assert.deepEqual(detectRental({ category: 'venta de casas', ...advert }), {
    ...wholeHome,
    rentalEvidence: { source: 'category', value: 'casas' },
  });
  assert.deepEqual(detectRental({ category: 'condominio', ...advert }), {
    ...wholeHome,
    rentalEvidence: { source: 'category', value: 'condominio' },
  });
  for (const category of ['Apartment', 'House', 'SingleFamilyResidence']) {
    assert.equal(detectRental({ category, ...advert }).rentalUnit, 'whole_home', category);
  }
  for (const category of ['alquiler de oficinas', 'alquiler de habitaciones', 'Residence', null]) {
    assert.deepEqual(detectRental({ category, ...advert }), unknown);
  }
});

test('answers unknown when the advert has no text', () => {
  for (const text of [null, '', ' - ']) {
    assert.deepEqual(detectRental({ category: CATEGORY, title: text, description: text }), unknown);
  }
});
