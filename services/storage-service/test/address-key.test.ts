import assert from 'node:assert/strict';
import { test } from 'node:test';
import { addressKey } from '../src/services/address-key';

const DISTRICT = 'Valle Inventado';
const keyOf = (address: string) => addressKey(address, DISTRICT);
const assertNoKey = (addresses: string[]) => {
  for (const address of addresses) assert.equal(keyOf(address), null, address);
};

test('gives one fingerprint to the same address written in different ways', () => {
  const sameAddresses = [
    ['Av. Imaginaria 123, Dpto. 502', 'AVENIDA IMAGINARIA 123 departamento 502', ' avda  Imaginária 123 - DPTO 502 '],
    ['Jr. 28 de Julio 45 Int. B', 'Jirón 28 de julio 45, interior b'],
    ['Psje. Ficticio 7, Torre B, Dpto. 1A', 'PASAJE FICTICIO 7 TORRE B DPTO 1a', 'Pje. Ficticio 7 (torre b) dpto. 1A'],
    ['Ca. Los Inventos 12345 Casa 4', 'calle los inventos 12345, casa 4'],
  ];

  for (const addresses of sameAddresses) {
    const keys = [...new Set(addresses.map(keyOf))];
    assert.equal(keys.length, 1, addresses[0]);
    assert.match(keys[0] ?? '', /^[0-9a-f]{64}$/, addresses[0]);
  }
});

test('ignores case and accents in the district', () => {
  const address = 'Av. Imaginaria 123, Dpto. 502';

  assert.equal(addressKey(address, 'Peñón Inventado'), addressKey(address, 'PENON  INVENTADO'));
});

test('gives another fingerprint to another unit, tower, number, street or district', () => {
  const addresses = [
    'Av. Imaginaria 123, Dpto. 502',
    'Av. Imaginaria 123, Dpto. 503',
    'Av. Imaginaria 123, Int. 502',
    'Av. Imaginaria 123, Casa 502',
    'Av. Imaginaria 123, Torre A, Dpto. 502',
    'Av. Imaginaria 123, Torre B, Dpto. 502',
    'Av. Imaginaria 123, Bloque B, Dpto. 502',
    'Av. Imaginaria 124, Dpto. 502',
    'Av. Ficticia 123, Dpto. 502',
    'Calle Imaginaria 123, Dpto. 502',
  ];
  const keys = [...addresses.map(keyOf), addressKey(addresses[0], 'Lomas Inventadas')];

  assert.ok(!keys.includes(null));
  assert.equal(new Set(keys).size, keys.length);
});

test('gives no fingerprint without a unit, a number or a street type', () => {
  assertNoKey([
    '',
    'Av. Imaginaria 123',
    'Av. Imaginaria 123, Torre B',
    'Av. Imaginaria 123, Dpto.',
    'Av. Imaginaria, Dpto. 502',
    'Av. Imaginaria S/N, Dpto. 502',
    'Av. 123, Dpto. 502',
    'Imaginaria 123, Dpto. 502',
  ]);
  assert.equal(addressKey(null, DISTRICT), null);
});

test('gives no fingerprint without a district', () => {
  for (const district of [null, '', ' - ']) {
    assert.equal(addressKey('Av. Imaginaria 123, Dpto. 502', district), null);
  }
});

test('gives no fingerprint when any text is left over', () => {
  assertNoKey([
    'Av. Imaginaria 123, Dpto. 502, cerca al parque',
    'Av. Imaginaria 123, cerca al parque, Dpto. 502',
    'Frente al parque, Av. Imaginaria 123, Dpto. 502',
    'Av. Imaginaria 123, Dpto. 502, Valle Inventado',
    'Av. Imaginaria 123, Dpto. 502-A',
    'Av. Imaginaria 123, Dpto. 50200',
    'Av. Imaginaria 123-125, Dpto. 502',
    'Av. Imaginaria 12-14, Dpto. 502',
    'Av. Imaginaria 123, Piso 5, Dpto. 502',
    'Av. Imaginaria 東 123, Dpto. 502',
  ]);
});

test('gives no fingerprint when a word stands where the unit should be', () => {
  assertNoKey(['Av. Imaginaria 123, casa sola', 'Av. Imaginaria 123, dpto. flat', 'Av. Imaginaria 123, casa de']);
});

test('does not read the number of something else as the street number', () => {
  assertNoKey([
    'Av. Imaginaria, Torre 3, Dpto. 502',
    'Av. Imaginaria cuadra 5, Dpto. 502',
    'Av. Imaginaria Mz. B Lote 12, Dpto. 502',
    'Av. Imaginaria km 12, Casa 4',
    'Av. Imaginaria frente al 123, Dpto. 502',
    'Av. Imaginaria sector 3, Dpto. 502',
    'Av. Imaginaria, Grupo 5, Casa 4',
    'Av. Imaginaria, Condominio Ficticio 2, Dpto. 502',
    'Av. Imaginaria, Puerta 3, Dpto. 502',
    'Av. Imaginaria sublote 12, Dpto. 5',
    'Av. Imaginaria con Calle 3, Dpto. 502',
  ]);
});

test('gives no fingerprint to an address with a phone number', () => {
  assertNoKey([
    'Av. Imaginaria 123, Dpto. 502, 900000000',
    'Av. Imaginaria 123, 900 000 000, Dpto. 502',
    'Av. Imaginaria 900000000, Dpto. 502',
    'Av. Imaginaria 900 000 000, Dpto. 502',
    'Av. Imaginaria 90-00-00-000, Dpto. 502',
    'Av. Imaginaria 123, Dpto. 900000000',
    'Av. Imaginaria 123, Dpto. 900 000 000',
  ]);
});
