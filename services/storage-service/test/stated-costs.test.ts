import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readStatedCosts, type StatedCosts } from '../src/services/real-estate-strategies/stated-costs';

const covered = (
  billsIncluded: StatedCosts['billsIncluded'],
  billsCovered: StatedCosts['billsCovered'],
  billsCoveredBy?: StatedCosts['billsCoveredBy'],
): StatedCosts => ({ billsIncluded, billsCovered, billsCoveredBy });
const none: StatedCosts = { billsIncluded: 'none' };
const included: StatedCosts = { maintenanceIncluded: true };
const notIncluded: StatedCosts = { maintenanceIncluded: false };

const CASES: Record<string, [text: string, costs: StatedCosts][]> = {
  'covered by the maintenance': [
    [
      'El mantenimiento incluye: Agua del departamento, Internet y Cable, Limpieza de pasadizos',
      covered('some', ['internet', 'water'], 'maintenance'),
    ],
    ['Mantenimiento: S/ 999 aprox. (incluye consumo de agua)', covered('some', ['water'], 'maintenance')],
    ['El mantenimiento es de S/. 999... que incluye el consumo del agua, tarifa plana', covered('some', ['water'], 'maintenance')],
    ['Mantenimiento S/ 999. Incluye agua, vigilancia y limpieza', covered('some', ['water'], 'maintenance')],
    ['Mantenimiento S/ 999, agua incluida', covered('some', ['water'])],
    ['El precio no incluye luz, el mantenimiento incluye agua', covered('some', ['water'], 'maintenance')],
    ['El precio incluye internet, el mantenimiento incluye agua', covered('some', ['internet', 'water'])],
    ['Agua y gas incluidos en el mantenimiento', covered('some', ['gas', 'water'], 'maintenance')],
    ['Mantenimiento incluye agua y luz', covered('all', ['electricity', 'water'], 'maintenance')],
    ['Precio S/ 9,999 + mantenimiento S/ 999 que incluye agua', covered('some', ['water'], 'maintenance')],
    ['El mantenimiento incluye:\n- Agua\n- Limpieza\n- Gas\n\n- WiFi', covered('some', ['gas', 'water'], 'maintenance')],
    ['El mantenimiento incluye agua, limpieza, luz independiente', covered('some', ['water'], 'maintenance')],
    ['El mantenimiento incluye agua, no incluye luz ni gas', covered('some', ['water'], 'maintenance')],
  ],
  'covered by the rent': [
    [
      'Precio incluye mantenimiento, luz, agua y arbitrios',
      { ...covered('all', ['electricity', 'water'], 'rent'), ...included },
    ],
    ['ALQUILER S/ 9,999 INCLUYE MANTENIMIENTO Y AGUA', { ...covered('some', ['water'], 'rent'), ...included }],
    ['Incluye agua y luz', covered('all', ['electricity', 'water'], 'rent')],
    ['Agua, energía eléctrica y Wi-Fi incluidos', covered('all', ['electricity', 'internet', 'water'], 'rent')],
    ['Departamento amoblado con internet incluido', covered('some', ['internet'], 'rent')],
    ['El precio incluye todos los servicios', covered('all', undefined, 'rent')],
    ['El precio incluye todos los servicios excepto luz', covered('some', undefined, 'rent')],
    ['Mantenimiento, agua y luz incluidos en el precio', { ...covered('all', ['electricity', 'water'], 'rent'), ...included }],
    ['Incluye agua luz e internet', covered('all', ['electricity', 'internet', 'water'], 'rent')],
    ['El precio incluye todos los servicios menos luz', covered('some', undefined, 'rent')],
    ['El precio incluye todos los servicios a excepción de luz', covered('some', undefined, 'rent')],
    ['El precio incluye todos los servicios sin internet', covered('some', undefined, 'rent')],
    ['No tiene cochera incluida. El precio incluye agua', covered('some', ['water'], 'rent')],
    ['El precio incluye agua, pero no luz', covered('some', ['water'], 'rent')],
    ['Agua incluida en el alquiler. Luz aparte', covered('some', ['water'], 'rent')],
  ],
  'paid separately': [
    ['*Los servicios y consumos del departamento se pagan por separado', none],
    ['Gas, electricidad e internet no incluidos', none],
    ['Mantenimiento S/. 999 consumo de agua aparte', none],
    ['Luz: consumo independiente', none],
    ['Luz independiente. Agua independiente', none],
    ['Luz, agua y gas según consumo', none],
    ['El precio no incluye agua ni luz', none],
    ['No están incluidos el agua ni la luz', none],
    ['El precio incluye mantenimiento, sin luz, agua ni gas', { ...none, ...included }],
    ['El precio incluye mantenimiento, no servicios de luz y agua', { ...none, ...included }],
    ['No incluye mantenimiento ni servicios', { ...none, ...notIncluded }],
  ],
  'maintenance alone': [
    ['S/ 9,999 incluye mantenimiento', included],
    ['Alquiler S/ 9,999 (mantenimiento incluido)', included],
    ['Incluido mantenimiento', included],
    ['Incluye mantenimiento y 1 cochera', included],
    ['No incluye mantenimiento', notIncluded],
    ['Mantenimiento no incluido', notIncluded],
    ['Precio incluye mantenimiento. El precio no incluye mantenimiento', {}],
    ['El precio incluye mantenimiento de jardines', {}],
  ],
  'traps that say nothing about payment': [
    ['Sala con luz natural', {}],
    ['El mantenimiento incluye agua y luz comunes', {}],
    ['El mantenimiento incluye luz de uso común', {}],
    ['Edificio con gas natural, cocina independiente', {}],
    ['Incluye terma a gas', {}],
    ['El precio incluye encimera a gas y agua caliente', {}],
    ['Grupo Ficticio Servicios Inmobiliarios incluye asesoría', {}],
    ['Cerca de comercios y servicios. Ingreso independiente', {}],
    ['Servicios básicos de agua y luz listos para operar', {}],
    ['Los servicios disponibles incluyen internet, electricidad y agua', {}],
    ['Dormitorio principal\n- WiFi.\n- Terraza', {}],
    ['Contactar a Luz. Incluye 9 cocheras', {}],
    ['Llamar a Luz, ingreso independiente', {}],
    ['El precio incluye 9 cocheras', {}],
    ['El mantenimiento incluye agua y luz de áreas comunes, vigilancia', {}],
    ['El departamento incluye cocina, internet y agua', {}],
    ['El precio incluye punto de internet y conexión de gas', {}],
    ['El mantenimiento incluye todos los servicios', {}],
    ['Baño de servicio independiente', {}],
    ['Terraza con luz independiente', {}],
    ['Agua, luz y desagüe', {}],
    ['', {}],
  ],
  'unclear or contradictory': [
    ['El precio incluye agua. Agua independiente', {}],
    ['El precio incluye mantenimiento, agua y luz aparte', included],
    ['El mantenimiento incluye agua, luz independiente', {}],
    ['Todos los servicios incluidos. Servicios por separado', {}],
    ['El departamento incluye internet. Luz independiente', {}],
    ['¿El precio incluye agua? Consultar', {}],
    ['Precio incluye agua? No', {}],
    ['Incluye agua y luz?', {}],
    ['El precio incluye mantenimiento, luz y agua a cargo del inquilino', included],
    ['El precio incluye mantenimiento, luz y agua corren por cuenta del inquilino', included],
    ['El precio incluye mantenimiento, solo pagas luz y agua', included],
    ['No tiene luz ni agua incluida', {}],
    ['No va con agua incluida', {}],
    ['Sin agua ni luz incluidas', {}],
    ['El precio no tiene incluido el mantenimiento', {}],
    ['Mantenimiento S/ 300 no incluido en el precio (incluye agua)', { maintenanceIncluded: false }],
    ['El precio incluye agua y luz hasta S/ 100', {}],
    ['Agua incluida solo por el primer mes', {}],
    ['El precio incluye agua y luz solo para estudiantes', {}],
    ['Incluye agua y luz, internet opcional', {}],
    ['El precio incluye mantenimiento y también incluye agua y luz', included],
    ['El precio incluye mantenimiento, agua y luz por tu cuenta', included],
    ['Precio sin incluir mantenimiento, incluye agua', { maintenanceIncluded: false }],
    ['Precio S/ 1,500 no incluye servicios. S/ 1,700 incluye agua y luz', {}],
    ['El precio incluye todos los servicios. Todos los servicios se pagan aparte', {}],
    ['El precio incluye servicios. Luz independiente', {}],
    [
      'El precio incluye internet. El mantenimiento incluye agua',
      covered('some', ['internet', 'water']),
    ],
  ],
};

for (const [name, cases] of Object.entries(CASES)) {
  for (const [text, costs] of cases) {
    test(`${name}: ${text}`, () => {
      assert.deepEqual(JSON.parse(JSON.stringify(readStatedCosts(text))), JSON.parse(JSON.stringify(costs)));
    });
  }
}
