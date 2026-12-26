import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readStatedCosts, type StatedCosts } from '../src/services/real-estate-strategies/stated-costs';

const bills = (
  billsIncluded: StatedCosts['billsIncluded'],
  billsCovered: StatedCosts['billsCovered'],
  billsCoveredBy?: StatedCosts['billsCoveredBy'],
): StatedCosts => ({ billsIncluded, billsCovered, billsCoveredBy });
const waterAndLight: StatedCosts['billsCovered'] = ['electricity', 'water'];
const none: StatedCosts = { billsIncluded: 'none' };
const included: StatedCosts = { maintenance: 'incluido' };
const read = (text: string) => JSON.parse(JSON.stringify(readStatedCosts(text)));
const expected = (costs: StatedCosts) => JSON.parse(JSON.stringify(costs));

const ACCEPTED: [text: string, costs: StatedCosts][] = [
  ['El precio incluye agua y luz', bills('all', waterAndLight, 'rent')],
  ['El alquiler incluye agua, luz e internet', bills('all', ['electricity', 'internet', 'water'], 'rent')],
  ['El precio incluye agua', bills('some', ['water'], 'rent')],
  ['El precio incluye todos los servicios', { billsIncluded: 'all', billsCoveredBy: 'rent' }],
  ['El precio incluye mantenimiento, agua y luz', { ...bills('all', waterAndLight, 'rent'), ...included }],
  ['El alquiler (incluye mantenimiento)', included],
  ['Incluye agua y luz', bills('all', waterAndLight)],
  ['Agua y luz incluidas', bills('all', waterAndLight)],
  ['Agua incluida en el alquiler', bills('some', ['water'], 'rent')],
  ['Incluye mantenimiento', included],
  ['Mantenimiento incluido', included],
  ['Mantenimiento incluido en el precio', included],
  ['El mantenimiento incluye agua', bills('some', ['water'], 'maintenance')],
  ['Agua y gas incluidos en el mantenimiento', bills('some', ['gas', 'water'], 'maintenance')],
  ['Mantenimiento S/ 250 (incluye agua)', { ...bills('some', ['water'], 'maintenance'), maintenance: 's/ 250' }],
  ['Mantenimiento S/ 250', { maintenance: 's/ 250' }],
  ['Mantenimiento: S/. 250', { maintenance: 's/ 250' }],
  ['Mantenimiento S/ 250 (mensual)', { maintenance: 's/ 250' }],
  ['Servicios no incluidos', none],
  ['El precio no incluye servicios', none],
  ['El precio no incluye agua ni luz', none],
  ['Agua y luz aparte', none],
];

const WITH_HARMLESS_SENTENCES: [text: string, costs: StatedCosts][] = [
  ['Hermoso departamento en Lince, 90 m2, 2 dormitorios y 1 baño. ¡Incluye agua y luz!', bills('all', waterAndLight)],
  ['Casa en Surco\n- Mantenimiento S/ 250\n- 2 meses de garantía y 1 de adelanto', { maintenance: 's/ 250' }],
  ['Agua y luz aparte. Mantenimiento incluido', { ...none, ...included }],
  ['El precio incluye internet. El mantenimiento incluye agua', bills('some', ['internet', 'water'])],
  ['El precio no incluye luz. El mantenimiento incluye agua', bills('some', ['water'], 'maintenance')],
];

const REJECTED: [start: string, ends: string[]][] = [
  ['El precio incluye mantenimiento, luz y agua', [
    ' a cargo del inquilino',
    ' a cargo de los inquilinos',
    ' corren por cuenta del inquilino',
    ' se cobran aparte',
    ' son pagados por el inquilino',
    ' asumidos por el inquilino',
    ' lo paga usted',
    ' extra',
    ' (por el inquilino)',
    ', responsabilidad del inquilino',
    ' (extra)',
    ' (tope S/ 50)',
    ' no incluye',
    ', no',
    ' por consumo',
    ' (por consumo)',
    ' por recibo',
    ' es a su costo',
    '. El inquilino paga luz y agua',
  ]],
  ['El precio incluye agua y luz', [
    '. Tope S/ 100',
    '; a cargo del inquilino',
    ' - a cargo del inquilino',
    ' • a cargo del inquilino',
    '\na cargo del inquilino',
    '. Luz extra',
    '. Con tope de S/ 100',
    '. Solo el primer mes',
    '. Estos servicios los paga el inquilino',
    '. No incluye cochera, el inquilino paga la luz',
    '. El inquilino paga la luz, no incluye internet',
    ', excepto en verano',
    ', salvo consumo excesivo',
    ', no todos los meses',
    ' menos los fines de semana',
    ', no los cubre el propietario',
    '. Todo a cargo del inquilino',
    '. Los dos a cargo del inquilino',
    '. Estos costos los paga el inquilino',
    '. Previo pago de S/ 100',
  ]],
  ['El precio incluye mantenimiento', [
    ', solo pagas luz y agua',
    ', sin luz, agua ni gas',
    ', extra',
    ', solo primer mes',
    '; a cargo del inquilino',
    ', excepto en verano',
    '. El inquilino paga la luz',
    ' y cochera. Mantenimiento aparte',
    ' y agua. Ambos a cargo del inquilino',
    '. Mantenimiento aparte',
  ]],
  ['Alquiler S/ 1500 (incluye agua y luz)', [
    ' hasta S/ 100',
    ' con tope S/ 100',
    ' por consumo',
  ]],
  ['Alquiler S/ 1500 (incluye mantenimiento)', [
    ' aparte',
    ' a cargo del inquilino',
    ' + luz y agua',
  ]],
  ['Alquiler S/ 1500 (agua y luz incluidas)', [
    ' hasta S/ 100',
    ' aparte',
  ]],
  ['Alquiler S/ 1500 (mantenimiento incluido)', [
    ' a cargo del inquilino',
  ]],
  ['Agua y luz incluidas', [
    ' en el precio con tope de S/ 50',
    ' en el precio, no',
    ' por consumo',
    ' según consumo',
    ': no',
  ]],
  ['Mantenimiento incluido', [
    ': no',
    ', no',
    ' - no',
    '. Adicional: cochera S/ 100',
  ]],
  ['El precio incluye todos los servicios', [
    ' menos luz',
    ' a excepción de luz',
    ' sin internet',
  ]],
  ['Por S/ 200 adicionales ', [
    'incluye agua y luz',
    'incluye mantenimiento',
  ]],
  ['Opcional: ', [
    'incluye agua y luz',
    'incluye mantenimiento',
  ]],
  ['Promoción primer mes: ', [
    'el precio incluye agua y luz',
    'el precio incluye mantenimiento',
  ]],
  ['Mantenimiento S/ 5', [
    ' por m2',
    ' x mt2',
    ' el m2',
    ' mts2',
    ' por cada m2',
    ' c/m2',
    ' el metro cuadrado',
    ', por m2',
    ' - por m2',
    ' (por m2)',
    ' más IGV por m2',
    '. Por m2',
  ]],
  ['Mantenimiento S/ 2,400', [
    ' anual',
    ' al año',
    ' - anual',
    ', anual',
    ' (pago anual)',
    ' y es anual',
    '. Anual',
    '\npago anual',
    '. Es anual',
    '. Se paga anual',
    '\n(anual)',
    '. Por año',
    ' (por los 12 meses)',
    '. Costo anual',
    '. Cuota anual',
    '. El pago es anual',
    '. Cada año',
    ', 12 meses',
  ]],
  ['Mantenimiento S/ 500', [
    ' (cada dos meses)',
    ' (por 2 meses)',
    ', por 2 meses',
    ' (semanal)',
    ' a S/ 600',
  ]],
  ['', [
    'No tiene luz ni agua incluida',
    'No va con agua incluida',
    'Sin agua ni luz incluidas',
    'El precio no tiene incluido el mantenimiento',
    'Precio incluye agua? No',
    'Incluye agua y luz?',
    'El mantenimiento incluye agua y luz comunes',
    'El mantenimiento incluye luz de uso común',
    'El mantenimiento incluye luz común',
    'Mantenimiento S/ 300 no incluido en el precio (incluye agua)',
    'S/ 1500 sin amoblar, agua incluida',
    'No se aceptan mascotas, agua y luz incluidas',
    'Sin cochera, agua y luz incluidas',
    'No tiene cochera, agua incluida',
    'Sin mascotas, agua incluida',
    'Alquiler S/ 1,500 incluye agua y luz, mantenimiento S/ 300',
    'S/ 1,500 incluye agua + mantenimiento S/ 300',
    'Alquiler S/ 1,500 (incluye cochera), mantenimiento S/ 300',
    'Incluye cochera, mantenimiento S/ 300',
    'El precio incluye cochera, mantenimiento aparte',
    'Incluye agua y luz, mantenimiento aparte',
    'Incluye agua, mantenimiento aparte',
    'Incluye agua, luz aparte',
    'S/ 1500 incluye agua y luz + S/ 300 de mantenimiento',
    'Precio incluye agua, luz no se incluye',
    'El mantenimiento incluye agua y luz (áreas comunes)',
    'El mantenimiento incluye áreas comunes (agua, luz, limpieza)',
    'El mantenimiento incluye zonas comunes: luz y agua',
    'S/ 1500 + mantenimiento (incluye agua) + luz',
    'El propietario cubre agua y luz a su cuenta',
    'El precio incluye cochera y mantenimiento. El inquilino paga el mantenimiento',
    'Precio S/ 1,500 no incluye servicios. S/ 1,700 incluye agua y luz',
    'Precio S/ 1,500 no incluye servicios. Precio S/ 1,700 incluye agua y luz',
    'Cochera opcional, incluye mantenimiento',
    'Precio sin mantenimiento S/ 1,500',
    'Alquiler S/ 1,700, incluye mantenimiento',
    'Precio S/ 1,700. Incluye mantenimiento',
    'Precio S/ 1,700 incluye agua y luz',
    'Departamento en Lince, 2 dormitorios. Cochera. Alquiler S/ 200, incluye mantenimiento',
    'Cochera. Mantenimiento S/ 50',
    'Mantenimiento aparte. Incluye agua y luz',
    'Mantenimiento no incluido. Incluye agua y luz',
    'Mantenimiento por separado. Agua y luz incluidas',
    'Mantenimiento aparte. Incluye luz',
    'Mantenimiento incluido. Incluye agua y luz',
    'Mantenimiento S/ 250. No incluye agua ni luz',
    'Departamento de 1 dormitorio y de 2 dormitorios. Mantenimiento S/ 200',
    'Departamento en Lince y en Surco. Mantenimiento S/ 200',
    'Departamento de 45 m2 y 60 m2. Mantenimiento S/ 200',
    'Departamento de 1 dormitorio y 2 dormitorios. El precio incluye agua y luz',
    'Casa en Surco. Incluye agua y luz. Departamento en Lince. Mantenimiento S/ 250',
    'Departamento de 1 dormitorio. Mantenimiento S/ 200. Departamento de 2 dormitorios',
    'Casa en Surco, departamento en Lince. Mantenimiento S/ 250',
    'El mantenimiento incluye agua y luz',
    'El mantenimiento incluye luz',
    'Luz incluida en el mantenimiento',
    'Mantenimiento S/ 250. Incluye agua y luz',
    'Mantenimiento: desde S/ 222',
    'Mantenimiento S/ 250. Mantenimiento S/ 300',
  ]],
  ...['Precio con', 'Precio alquiler +', 'Precio alquiler /', 'Mensualidad +', 'Precio total +', 'Alquiler &', 'Alquiler incl.', 'Alquiler c/', 'Precio final +', 'Arriendo +', 'Total +'].map(
    (start): [string, string[]] => [start, [' mantenimiento S/ 1,722']],
  ),
];

const UNKNOWN = ['palabra', 'no', 'aparte', 'hasta S/ 100', 'a cargo del inquilino', 'gastos del ocupante', 'solo en verano', 'luz común', 'anual', 'por m2'];
test('reads the statements that match a known form as a whole', () => {
  for (const [text, costs] of [...ACCEPTED, ...WITH_HARMLESS_SENTENCES]) assert.deepEqual(read(text), expected(costs), text);
});

test('gives nothing for every wording that a review found read wrongly', () => {
  for (const [start, ends] of REJECTED) for (const end of ends) assert.deepEqual(read(start + end), {}, start + end);
});

test('gives nothing when anything unknown stands around an accepted statement', () => {
  for (const [text] of ACCEPTED) {
    for (const words of UNKNOWN) {
      const endings = [` ${words}`, `, ${words}`, ` (${words})`, ` - ${words}`, `: ${words}`, `. ${words}`, `; ${words}`, `\n${words}`, `... ${words}`];
      const prefixes = [`${words} `, `${words}, `, `(${words}) `, `${words}: `, `${words}. `, `${words}\n`];
      const homes = [`. Departamento ${words}`, `. Cocina con ${words}`];
      const adverts = [...endings.map((end) => text + end), ...homes.map((end) => text + end), ...prefixes.map((start) => start + text)];
      for (const advert of adverts) assert.deepEqual(read(advert), {}, advert);
    }
  }
});
