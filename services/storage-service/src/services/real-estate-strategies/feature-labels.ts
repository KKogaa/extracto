type Feature = 'balcony' | 'parking' | 'petsAllowed' | 'furnished';

export type Features = Partial<Record<Feature, boolean>>;
export type FeatureStatement = [feature: Feature, stated: boolean];

const PARKING_WORDS = '(?:estacionamientos?|cocheras?|garajes?)';
const FURNISHED_WORDS = '(?:amoblad|amueblad)[oa]';
const PETS_VERB = '(?:se )?(?:aceptan?|permiten?|admiten?)';

const LABELS: [words: RegExp, feature: Feature, stated: boolean][] = [
  [/^(?:con )?balcon(?:es)?$/, 'balcony', true],
  [/^(?:sin|no tiene) balcon(?:es)?$/, 'balcony', false],
  [new RegExp(`^(?:con )?${PARKING_WORDS}$`), 'parking', true],
  [new RegExp(`^(?:sin|no tiene) ${PARKING_WORDS}$`), 'parking', false],
  [new RegExp(`^(?:(?:totalmente|full) )?${FURNISHED_WORDS}$`), 'furnished', true],
  [new RegExp(`^(?:sin (?:amoblar|amueblar|muebles)|no ${FURNISHED_WORDS})$`), 'furnished', false],
  [new RegExp(`^(?:${PETS_VERB} mascotas|mascotas (?:permitidas|aceptadas)|pet[ -]?friendly)$`), 'petsAllowed', true],
  [new RegExp(`^(?:no ${PETS_VERB} mascotas|sin mascotas|mascotas no (?:permitidas|aceptadas))$`), 'petsAllowed', false],
];

export function readFeatureLabels(labels: string[]): Features {
  return joinStatements(labels.map(readFeatureLabel));
}

export function readFeatureLabel(label: string): FeatureStatement | undefined {
  const text = label.normalize('NFD').replace(/\p{M}/gu, '').replace(/\s+/g, ' ').trim().toLowerCase();
  const match = LABELS.find(([words]) => words.test(text));
  return match && [match[1], match[2]];
}

export function joinStatements(statements: (FeatureStatement | undefined)[]): Features {
  const stated = statements.filter((statement) => statement !== undefined);
  return Object.fromEntries(
    stated.filter(([feature, value]) => !stated.some(([other, opposite]) => other === feature && opposite !== value)),
  );
}
