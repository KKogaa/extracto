import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readStatedEquipment } from '../src/services/real-estate-strategies/stated-equipment';

const FURNISHED = [
  'Departamento amoblado',
  'Departamento totalmente amoblado en zona tranquila.',
  'Lindo depa amueblado',
  'Casa amoblada de 3 dormitorios',
  'Departamento de 2 dormitorios, amoblado, con cochera',
  'Departamento de 1 dormitorio amoblado en Lince',
  'Departamento amoblado con cocina amoblada',
  'Departamento amoblado en edificio de 12 departamentos',
  'Departamento amoblado, 2 departamentos por piso',
  'Departamento amoblado. Cerca al par...',
  'Amoblado, con refrigeradora y conexión para lavadora',
  'Amoblado:\n- Refrigeradora\n- Lavadora\n- Sofá',
  'Departamento amoblado (incluye refri, lavadora)',
  'Departamento amoblado y equipado, listo para mudarse',
  'Alquilo departamento en Miraflores 2 dormitorios 2 baños amoblado S/ 2500',
  'Alquiler de departamento amoblado',
  'Full amoblado y equipado',
  '100% amoblado',
  'Sin garantía, amoblado',
  'No se admiten mascotas. Amoblado.',
  'No incluye servicios. Amoblado con refrigeradora',
  'Departamento amoblado, cocina con refrigeradora, lavandería con lavadora',
  'Departamento amoblado, no incluye lavadora',
  'Departamento amoblado sin refrigeradora',
  'Amoblado sí',
  'Departamento 85 m² total, amoblado. Departamento 80 m² ocupada',
  'No incluye mantenimiento, con muebles. Amoblado',
  'No incluye:\nluz\nIncluye:\n- agua\nAmoblado',
  'Precio S/. 2500 amoblado',
  'Departamento con 2 dormitorios amoblado',
  'Con balcón, amoblado',
  'Departamento con terraza, amoblado',
  'Amoblado: Sí, Mascotas: No permitidas',
  'Departamento amoblado, no incluye servicios',
  'Sin mascotas, amoblado',
  'Departamento amoblado de 1 dormitorio, más cochera',
  'Departamento de un dormitorio amplio, amoblado',
  'Departamento en Miraflores amoblado',
  'Departamento Amoblado Miraflores',
  'Hermoso y moderno departamento amoblado en alquiler',
  'Departamento con cochera y terraza, amoblado',
  'Alquilo depa S/2,500 amoblado',
  'Departamento amoblado con 2 dormitorios',
  'Departamento amoblado de 120 m²',
  'Departamento amoblado para 2 personas',
  'Mini departamento amoblado',
  '<b>Amoblado:</b> Sí',
  'Amoblado\nNo se aceptan mascotas',
  'Alquilo departamento amoblado, coordinar visitas',
  'Departamento amoblado, visitas previa cita',
  'Departamento amoblado, mantenimiento bajo',
  'Departamento amoblado, solo parejas',
  'Departamento amoblado. No se aceptan mascotas.',
];

const NOT_FURNISHED = [
  'Se alquila departamento sin muebles',
  'Depa sin amoblar',
  'Departamento no amoblado',
  'El departamento no está amoblado',
  'No incluye muebles',
  'Sin amoblar, con refrigeradora',
  'Sin amoblar, solo cocina y refrigeradora',
  'No incluye muebles ni refrigeradora',
  'Departamento sin amoblar ni refrigeradora',
  'Sin muebles, incluye refri y lavadora',
  'No amoblado, con refrigeradora',
  'No viene amoblado',
  'Departamento de 1 dormitorio sin amoblar',
  'No incluye: muebles',
  'No incluye cocina, refrigeradora ni muebles',
  'Muebles no incluidos',
  'Departamento con sala comedor, sin amoblar',
  'Muebles no están incluidos',
  'Los muebles no se incluyen',
  'Departamento de un dormitorio amplio sin muebles',
  'No incluye servicios ni muebles',
  'Departamento con terraza, sin muebles',
  'Departamento sin amoblar en Lince',
  'Casa sin amoblar en alquiler',
  'Departamento sin amoblar con cochera',
  'Departamento sin muebles y sin electrodomésticos',
  'Características:\nNo amoblado',
  'Detalles:\nNo incluye muebles',
];

const NOT_STATED = [
  'Departamento semi amoblado',
  'Departamento semiamoblado',
  'Se alquila con o sin muebles',
  'Amoblado opcional',
  'Cocina equipada',
  'Cocina amoblada',
  'Muebles de cocina altos y bajos',
  'Sin muebles de cocina',
  'Edificio con lobby amoblado',
  'Lobby amoblado',
  'Departamento con cocina amoblada',
  'Dormitorios amoblados',
  'Amoblado. Se entrega sin muebles',
  'Alquilo dos departamentos, uno amoblado',
  'Tenemos departamentos amoblados',
  'Dpto 101 amoblado. Dpto 201 de estreno',
  'Departamento amoblado o sin amoblar',
  '¿Lo quieres amoblado? Escríbenos',
  'Hermosa vista al parque. Departamento amob...',
  'Vista al parque. Departamento amoblado con…',
  'Incluye refrigeradora y lavadora',
  'Depa con refri',
  'Equipado con cocina, refrigeradora y lavaseca',
  'Sin refrigeradora',
  'No incluye refrigeradora ni lavadora',
  'Sin línea blanca',
  'No incluye línea blanca',
  'Con línea blanca',
  'Cocina equipada con electrodomésticos',
  'Incluye frigobar',
  'Incluye lavavajillas',
  'Incluye secadora',
  'Con espacio para lavadora',
  'Tiene conexión para lavadora',
  'Cuenta con punto de lavadora',
  'Incluye lavandería',
  'Con área de lavado',
  'Con centro de lavado',
  'Con espacio para refrigeradora y lavadora',
  'Con conexiones para lavadora y secadora',
  'El edificio cuenta con lavadora y secadora',
  'Con lavadora de uso común',
  'Incluye lavadora compartida en la azotea',
  'Áreas comunes: gimnasio, lavadora',
  'Refrigeradora opcional',
  'Incluye refrigeradora. Se entrega sin refrigeradora',
  'Incluye lavadora y refrig...',
  'No incluye cocina, refrigeradora ni lavadora',
  'No incluye refrigeradora y lavadora',
  'Refrigeradora no incluida',
  'No incluye mantenimiento. Incluye lavadora',
  'No incluye mantenimiento, incluye lavadora',
  'No incluye:\n- Refrigeradora\n- Lavadora',
  'Refrigeradora, cocina y lavadora incluidas',
  'Lavandería con lavadora',
  'Lavadora de platos incluida',
  'Se vende refrigeradora',
  'Se alquila con muebles',
  'Traer su refrigeradora',
  'Incluye lavadora por un costo adicional',
  'Departamento en edificio nuevo, incluye refrigeradora',
  'Sala comedor, cocina amoblada, 2 baños',
  'Mini refrigeradora incluida',
  'Cocina con muebles altos y bajos, espacio para refrigeradora',
  'Cocina amplia con refrigeradora y horno',
  'Zona para lavadora/secadora',
  'Lavadora-secadora incluida',
  'Instalación para lavadora',
  'Área para lavadora y secadora',
  'Con terma, lavadora y refrigeradora.',
  'Entrega con cocina empotrada, campana, refrigeradora',
  'No cuenta con refrigeradora',
  'No tiene lavadora pero incluye refrigeradora',
  'No incluye línea blanca pero sí muebles',
  'Dormitorio principal amoblado',
  'Terraza amoblada',
  'Departamento parcialmente amoblado',
  'Se puede entregar amoblado',
  'Tiene lavadora y refrigeradora, mascotas a consultar',
  'El condominio ofrece lavadoras compartidas',
  'Precio amoblado S/ 3000, sin amoblar S/ 2500',
  'Refrigeradora: sí',
  'Refrigeradora: no',
  'Lavadora no',
  'Sin refrigeradora, sin lavadora',
  'Con refrigeradora, sin lavadora',
  'Departamento amoblado menos la refrigeradora',
  'Todo incluido excepto lavadora',
  'Falta refrigeradora',
  'Estacionamiento cerca de tienda de lavadoras',
  'Amoblado: no',
  'Con refrigeradora<br>Sin lavadora',
  'Con 3 dormitorios, menos ruido',
  'Dpto. 101 amoblado. Dpto. 201 de estreno',
  'No está totalmente amoblado',
  '3 dormitorios, uno amoblado',
  'Departamento con un dormitorio amoblado',
  'Cocina sin muebles',
  'Cocina no amoblada',
  'Cocina amplia, amoblada',
  'Departamento con sala, cocina amoblada',
  'Edificio con lobby, amoblado',
  'Terraza sin amoblar',
  'Sin muebles en la sala',
  'Con muebles S/ 3000, sin muebles S/ 2500',
  'No incluye:\n- Servicios\n- Muebles',
  'El edificio cuenta con sala amoblada',
  'Amoblado…',
  'Se alquila con/sin muebles',
  'Departamento con / sin muebles',
  'Departamento con y/o sin muebles',
  'Sin/con muebles',
  'Sin y con muebles',
  'Amoblado/sin amoblar',
  'Incluye muebles pero no incluye servicios',
  'Muebles incluidos y servicios no incluidos',
  'Se alquila con muebles y no incluye luz',
  'Amoblado: No, Mascotas: Sí',
  'Amoblado: No - Cochera: Sí',
  'Amoblado - No, Cochera - Sí',
  'Opcionalmente amoblado',
  'Opciones: amoblado o vacío',
  'Se entrega amoblado o vacío',
  'Amoblado 1200 dólares, vacío 1000 dólares',
  'Con posibilidad de entregarse amoblado',
  'Podemos entregarlo amoblado',
  'Si quiere, amoblado',
  'Amoblado por S/ 300 más',
  'Amoblado con costo aparte',
  'Casi amoblado',
  'Medianamente amoblado',
  'En parte amoblado',
  'Amoblado a medias',
  '50% amoblado',
  'Dormitorio principal sin muebles',
  'Cuarto de servicio sin muebles',
  'Cocina amplia sin muebles',
  'Cocina nueva sin amoblar',
  'Departamento con kitchenette amoblado',
  'Departamento con kitchenet amoblada',
  'Departamento con kitchen amoblado',
  'Departamento con living amoblado',
  'Departamento con family room amoblado',
  'Fotos referenciales del departamento amoblado',
  'Departamento piloto amoblado',
  'Listo para ser amoblado a tu gusto',
  'Departamento amoblado con cochera… Leer más',
  'Departamento amoblado con cochera... Ver mas',
  'Amoblado NO / Cochera SI',
  'Amoblado = No, Cochera = Sí',
  'Con, o sin muebles',
  'Amoblado en algunos ambientes',
  'Casi todo amoblado',
  'Nunca amoblado',
  'Muebles y artefactos no incluidos',
  'Departamento en edificio moderno sin muebles',
  'No incluye luz, con agua y muebles',
  'Edificio amoblado',
  'Departamento amoblado de ser necesario',
  'Departamento amoblado con previo acuerdo',
  'Departamento amoblado para quien lo pida',
  'Departamento amoblado disponible por 200 dólares más',
  'Amoblado:<br>No',
  '<b>Amoblado:</b> No',
  'Amoblado:\nNo tiene',
  'Amoblado\nNo',
  'Departamento amoblado, bajo pedido',
  'Amoblado, previo acuerdo',
  'Departamento amoblado, según contrato',
  'Departamento amoblado, solo cocina',
  'Amoblado:\n- No',
  'Amoblado:\n• No',
  'Amoblado:\nOpcional',
  'Amoblado:\nParcial',
  'Amoblado:\nConsultar',
  'Amoblado:\nSolo cocina',
  'Amoblado:\nSegún contrato',
  'Amoblado\n• No',
  'Amoblado\nOpcional',
  'Amoblado. Opcional.',
  'Amoblado | No',
  'Departamento amoblado, a requerimiento',
  'Departamento amoblado, solamente cocina',
  'Departamento amoblado, solo los dormitorios',
  'Departamento amoblado, solo una habitación',
  'Departamento amoblado, previa solicitud',
  'Departamento amoblado, previo pago',
  'Departamento amoblado, según se acuerde',
  'Departamento amoblado, a coordinar',
  'Departamento amoblado, muebles a coordinar',
  'Amoblado: cama no incluida',
  'Amoblado: si se requiere',
  'Amoblado\n(No)',
  'Amoblado\nNo!',
  'Amoblado\nSemi',
  'Amoblado\nSolo cocina',
  'Amoblado; No',
  'Amoblado. A pedido.',
];

const EXPECTED: [furnished: boolean | undefined, texts: string[]][] = [
  [true, FURNISHED],
  [false, NOT_FURNISHED],
  [undefined, NOT_STATED],
];
const furnished = (labels: string[], title?: string, description?: string) =>
  readStatedEquipment({ labels, title, description }).furnished;

for (const [expected, texts] of EXPECTED) {
  test(`furnished is ${expected ?? 'not stated'} in a title or a description that says so`, () => {
    for (const text of texts) {
      assert.equal(furnished([], undefined, text), expected, `description: ${text}`);
      assert.equal(furnished([], text), expected, `title: ${text}`);
    }
  });
}

test('an advert that says nothing gives an empty answer', () => {
  assert.deepEqual(readStatedEquipment({ labels: ['2 dorm.', 'Balcón'], title: 'Departamento en Lince' }), {});
  assert.deepEqual(readStatedEquipment({ labels: [], title: 7, description: null }), {});
});

test('a label counts when the title and the description do not contradict it', () => {
  assert.equal(furnished(['Amoblado'], 'Departamento en Lince'), true);
  assert.equal(furnished(['sin Lavadora', 'Amoblado']), true);
  assert.equal(furnished(['Sin amoblar'], 'Departamento en Lince', 'Sin muebles'), false);
  assert.equal(furnished(['Amoblado', 'Sin amoblar']), undefined);
  assert.equal(furnished(['Amoblado'], undefined, 'Sin muebles'), undefined);
  assert.equal(furnished(['Amoblado'], undefined, 'Semi amoblado'), undefined);
});

test('a title and a description that contradict each other state nothing', () => {
  assert.equal(furnished([], 'Departamento amoblado', 'Dos ambientes, sin amoblar'), undefined);
});

test('a denial that is not understood still contradicts a furnished label or title', () => {
  const denials = [
    'Departamento en edificio moderno sin muebles',
    'Departamento en zona tranquila sin amoblar',
    'Muebles y artefactos no incluidos',
    'Cocina amplia sin muebles',
  ];

  for (const description of denials) {
    assert.equal(furnished(['Amoblado'], undefined, description), undefined, description);
    assert.equal(furnished([], 'Departamento amoblado', description), undefined, description);
  }
});

test('other words about furniture do not erase what the title says', () => {
  const descriptions = ['Elegante y cálido depa amoblado', 'Cocina amoblada', 'Fotos del departamento amoblado', 'Con muebles nuevos'];

  for (const description of descriptions) {
    assert.equal(furnished([], 'Departamento amoblado', description), true, description);
    assert.equal(furnished([], undefined, description), undefined, description);
  }
});

test('an advert about several homes states nothing, not even by its label', () => {
  assert.equal(furnished(['Amoblado'], 'Departamento en Lince', 'También tenemos otro departamento'), undefined);
  assert.equal(furnished(['Amoblado'], 'Dpto 101', 'Dpto 202 de estreno'), undefined);
});

test('a cut description only loses its last sentence', () => {
  assert.equal(furnished([], 'Departamento amoblado', 'Vista al parque. Departamento sin mue...'), true);
  assert.equal(furnished([], undefined, 'Sin muebles. Cerca al par…'), false);
});

test('a long text with repeated words is read at once', () => {
  const words = ['Lima Cercado de Lima, ', 'Lurigancho Chosica Lurigancho ', 'con sala, comedor, ', 'no incluye agua luz, ', 'amoblado ', '<'];
  const started = performance.now();

  for (const word of words) furnished([], undefined, `${word.repeat(400)}xyz amoblado`);

  assert.ok(performance.now() - started < 1000);
});
