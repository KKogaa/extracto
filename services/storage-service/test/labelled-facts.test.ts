import assert from 'node:assert/strict';
import { test } from 'node:test';
import { load } from 'cheerio';
import { readLabelledFacts, toRoomCandidate } from '../src/services/real-estate-strategies/labelled-facts';

const labelsOf = (html: string) => readLabelledFacts(load(html));
const facts = (lines: Record<string, string>) =>
  toRoomCandidate(labelsOf(Object.entries(lines).map(([label, value]) => `<p>${label}: ${value}</p>`).join('')));

test('reads labels from definition lists, tables and labelled lines', () => {
  const labels = labelsOf(`
    <dl><dt>Precio:</dt><dd>S/ 500</dd></dl>
    <table><tr><th>Baño</th><td>Privado</td></tr></table>
    <div><span>Distrito:</span> <span>Valle Inventado</span></div>
    <p>Visitas: Sí<br>Fumadores: No</p>`);

  assert.deepEqual(Object.fromEntries(labels), {
    precio: 'S/ 500',
    bano: 'Privado',
    distrito: 'Valle Inventado',
    visitas: 'Sí',
    fumadores: 'No',
  });
});

test('reads labelled spans that touch each other', () => {
  const labels = labelsOf('<div><span>Precio: S/ 500</span><span>Baño: Privado</span></div>');

  assert.deepEqual(Object.fromEntries(labels), { precio: 'S/ 500', bano: 'Privado' });
});

test('drops a label that shows two different values', () => {
  const labels = labelsOf('<p>Precio: S/ 500</p><p>Precio: S/ 600</p><p>Balcón: Sí</p><li>Balcón: si</li>');

  assert.equal(labels.has('precio'), false);
  assert.equal(labels.has('balcon'), true);
});

test('gives a missing fact for a value it does not know', () => {
  assert.deepEqual(
    facts({
      Precio: 'desde S/ 500',
      Baño: 'consultar',
      Mascotas: 'depende',
      Distrito: 'Valle Inventado 900000000',
      Preferencia: 'llamar a Persona Ficticia',
      'Estadía mínima': '1',
      'Áreas comunes': 'jardín',
    }),
    {},
  );
});

test('counts people only when the label says which', () => {
  assert.deepEqual(facts({ Ocupantes: '2' }), {});
  assert.deepEqual(facts({ 'Máximo de ocupantes': '3', 'Compañeros actuales': '1' }), {
    maxOccupants: '3',
    currentHousemates: '1',
  });
});

test('ignores a label that is not on its list', () => {
  assert.deepEqual(facts({ Anunciante: 'Persona Ficticia', Teléfono: '900 000 000' }), {});
});

test('reads prices in soles or dollars, and guesses no currency', () => {
  assert.deepEqual(facts({ Precio: 'S/. 1,200' }).price, { amount: '1,200', currency: 'PEN' });
  assert.deepEqual(facts({ Precio: 'US$ 300 / mes' }).price, { amount: '300', currency: 'USD' });
  assert.deepEqual(facts({ Precio: '450' }).price, { amount: '450', currency: null });
  assert.deepEqual(facts({ Precio: '$ 450' }).price, { amount: '450', currency: null });
});

test('gives a missing fact when two names of one fact disagree', () => {
  assert.deepEqual(facts({ Precio: 'S/ 500', Alquiler: 'S/ 600' }), {});
});
