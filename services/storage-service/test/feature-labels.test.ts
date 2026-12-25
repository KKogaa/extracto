import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFeatureLabels } from '../src/services/real-estate-strategies/feature-labels';

test('reads each stated feature as true', () => {
  const labels = ['Balcón', 'Amoblado', 'Acepta mascotas', 'Cochera'];

  assert.deepEqual(readFeatureLabels(labels), { balcony: true, furnished: true, petsAllowed: true, parking: true });
});

test('reads each denied feature as false', () => {
  const labels = ['Sin balcón', 'Sin amoblar', 'No acepta mascotas', 'Sin estacionamiento'];

  assert.deepEqual(readFeatureLabels(labels), { balcony: false, furnished: false, petsAllowed: false, parking: false });
});

test('leaves a feature missing without a label that states it', () => {
  const labels = ['2 dorm.', 'Semi amoblado', 'Estacionamiento de visitas', 'Departamento con balcón y mascotas'];

  assert.deepEqual(readFeatureLabels(labels), {});
});

test('leaves a feature missing when labels contradict each other', () => {
  assert.deepEqual(readFeatureLabels(['Amoblado', 'Sin amoblar', 'Balcón']), { balcony: true });
});
