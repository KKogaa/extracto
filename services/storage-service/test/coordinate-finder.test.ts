import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findCoordinates } from '../src/services/coordinate-finder';

const LAT = -9.1234567;
const LNG = -75.7654321;
const found = (data: unknown) => findCoordinates(data).map(({ path, pair }) => ({ path, pair }));

test('reads a latitude and a longitude by their names, as numbers or text', () => {
  const pair = [LAT, LNG];
  assert.deepEqual(found({ geo: { latitude: LAT, longitude: String(LNG) } }), [{ path: 'geo.latitude/longitude', pair }]);
  assert.deepEqual(found({ geoLat: LAT, geoLng: LNG }), [{ path: 'geoLat/geoLng', pair }]);
  assert.deepEqual(found({ 'data-lat': String(LAT), 'data-long': String(LNG) }), [{ path: 'data-lat/data-long', pair }]);
});

test('reads a pair in a list of two, in either order, and in text or a map link', () => {
  const pair = [LAT, LNG];
  assert.deepEqual(found({ coordinates: [LNG, LAT] }), [{ path: 'coordinates', pair }]);
  for (const text of [
    `${LAT}, ${LNG}`,
    `https://maps.example/?q=${LAT}%2C${LNG}&z=15`,
    `https://maps.example/embed?pb=!2d${LNG}!3d${LAT}`,
    `new Map(${LAT}, ${LNG})`,
  ]) {
    assert.deepEqual(found(text), [{ path: '', pair }], text);
  }
});

test('reads data assigned in a script, passed as text, or after code that is not JSON', () => {
  const pair = [LAT, LNG];
  const data = JSON.stringify({ list: [{ lat: LAT, lng: LNG }] });
  for (const script of [
    `window.state = ${data}; run();`,
    `var a = { b: 1, c: function () {} }; start(${data});`,
    `state = JSON.parse(${JSON.stringify(data)})`,
    `self.push([1, ${JSON.stringify(`5:${data}`)}])`,
    `state = {"ok": 1, "data": ${data}, "gone": undefined}`,
  ]) {
    assert.deepEqual(found(script), [{ path: 'list.lat/lng', pair }], script);
  }
});

test('a named pair that is half, empty, zero, not a number or outside Peru has no pair', () => {
  for (const node of [
    { lat: LAT },
    { lat: null, lng: null },
    { lat: '', lng: '' },
    { lat: 0, lng: 0 },
    { lat: 'x', lng: LNG },
    { lat: 40.5, lng: -3.5 },
    { lat: LNG, lng: LAT },
  ]) {
    const statements = findCoordinates(node);
    assert.equal(statements.length, 1);
    assert.equal(statements[0].pair, undefined, JSON.stringify(node));
  }
});

test('other numbers and words are not coordinates', () => {
  assert.deepEqual(found({ sizes: [40, 75], plate: 'x', long: 'texto', price: -12 }), []);
  assert.deepEqual(found('calc(-12.5px, -77px) y -12.50'), []);
});

test('hides keys that are not plain names', () => {
  const [{ path }] = findCoordinates({ 'Calle Secreta 9': { lat: LAT, lng: LNG } });
  assert.equal(path, '(hidden).lat/lng');
});
