import type { RealEstateListing } from '../../types/real-estate.types';
import { plain } from './labelled-facts';

type Bill = NonNullable<RealEstateListing['billsCovered']>[number];

export interface StatedCosts {
  billsIncluded?: RealEstateListing['billsIncluded'];
  billsCovered?: Bill[];
  billsCoveredBy?: RealEstateListing['billsCoveredBy'];
  maintenance?: string;
}

interface Statement {
  payer?: string;
  amount?: string;
  covered?: string;
  separate?: string;
}

const BILLS: Record<string, Bill> = {
  agua: 'water',
  luz: 'electricity',
  electricidad: 'electricity',
  gas: 'gas',
  internet: 'internet',
  wifi: 'internet',
  'wi-fi': 'internet',
};
const PAYERS: Record<string, StatedCosts['billsCoveredBy']> = {
  precio: 'rent',
  alquiler: 'rent',
  renta: 'rent',
  mantenimiento: 'maintenance',
};
const EVERY_SERVICE = 'todos los servicios';
const MAINTENANCE = 'mantenimiento';

const MONEY = String.raw`(?:s/|us\$|\$) ?(?:\d{1,3}(?:[.,]\d{3})+|\d+)(?:[.,]\d{2})?`;
const AMOUNT = String.raw`(?: es)?(?: de)?:? (?<amount>${MONEY})(?: mensual(?:es)?| (?:al|por) mes| ?/ ?mes)?`;
const RENT = '(?:el )?(?<payer>precio|alquiler|renta)(?: mensual)?';
const FEE = `(?:el )?(?<payer>${MAINTENANCE})(?: mensual)?`;
const BILL = `(?:el |la )?(?:${Object.keys(BILLS).join('|')}|cable|arbitrios)`;
const HOME_BILL = '(?:el )?(?:agua|gas)';
const COST = `(?:${BILL}|(?:el )?${MAINTENANCE})`;
const severalOf = (item: string) => `${item}(?:, ${item})*,? (?:y|e) ${item}`;
const listOf = (item: string) => `(?:${severalOf(item)}|${item})`;
const includedOf = (item: string) =>
  `(?<covered>${item}(?= (?:esta )?incluid[oa]\\b)|${severalOf(item)}(?= (?:estan )?incluid[oa]s\\b)) (?:estan? )?incluid[oa]s?`;
const SEPARATE_COSTS = `(?:${COST}(?:, ${COST})*(?: ni ${COST})+|${listOf(COST)}|(?:los )?servicios)`;

const STATEMENTS = [
  `${RENT} incluye (?<covered>${listOf(COST)}|${EVERY_SERVICE})`,
  `${FEE}(?:${AMOUNT})?,? (?:que )?incluye (?<covered>${listOf(HOME_BILL)})`,
  `incluye (?<covered>${listOf(COST)})`,
  `${includedOf(COST)}(?: en el (?<payer>precio|alquiler))?`,
  `${includedOf(HOME_BILL)} en el (?<payer>${MAINTENANCE})`,
  `(?<covered>${EVERY_SERVICE}) (?:estan )?incluidos en el (?<payer>precio|alquiler)`,
  `(?:${RENT} )?no incluye (?<separate>${SEPARATE_COSTS})`,
  `(?<separate>${SEPARATE_COSTS}) (?:no (?:estan? )?incluid[oa]s?|aparte|por separado)`,
  `${FEE}${AMOUNT}`,
].map((words) => new RegExp(`^${words}$`));

const DEPOSIT = String.raw`\d (?:mes(?:es)? )?de (?:garantia|adelanto)`;
const OPENING = '(?:(?:se alquila|alquilo|un|una|hermos[oa]|lind[oa]|bonit[oa]|ampli[oa]|modern[oa]) )*';
const HOME_DETAILS = [
  'dormitorios?|banos?|sala|comedor|cocina|lavanderia|cocheras?|estacionamientos?|balcon|terraza|patio|closets?|estreno|vista|parque',
  'cerca|ampli[oa]|modern[oa]|remodelad[oa]|amoblad[oa]|equipad[oa]|iluminad[oa]|ubicad[oa]|principal',
  'miraflores|lince|barranco|surco|surquillo|magdalena|brena|san isidro|san borja|san miguel|jesus maria|pueblo libre|la molina',
].join('|');
const HOME_DETAIL = String.raw`(?:(?:\d+ )?(?:${HOME_DETAILS})|\d{2,} ?m2)`;
const ABOUT_THE_HOME = new RegExp(
  `^${OPENING}(?:departamento|depa|dpto|casa|duplex|flat)(?:,? (?:(?:con|de|del|en|y|a|al|el|la) ){0,2}${HOME_DETAIL})*$`,
);
const ABOUT_THE_DEPOSIT = new RegExp(`^${DEPOSIT}(?:,? (?:y )?${DEPOSIT})?$`);

export function readStatedCosts(text: string): StatedCosts {
  const sentences = sentencesOf(text);
  const statements = sentences.map(readSentence);
  if (statements.includes(undefined)) return {};

  const known = statements.filter((statement) => statement !== undefined);
  const covered = new Set(known.flatMap((statement) => costsIn(statement.covered)));
  const separate = new Set(known.flatMap((statement) => costsIn(statement.separate)));
  const amounts = new Set(known.flatMap((statement) => statement.amount ?? []));
  const severalHomes = sentences.filter((sentence) => ABOUT_THE_HOME.test(sentence)).length > 1;
  const unclearSubject =
    known.some(({ payer }) => payer === MAINTENANCE) && known.some(({ covered, payer }) => covered && !payer);

  const contradictory = [...covered].some((cost) => separate.has(cost)) || (covered.has(MAINTENANCE) && amounts.size > 0);
  if (contradictory || severalHomes || unclearSubject || amounts.size > 1) return {};

  return { ...readBills(known, covered, separate), maintenance: covered.has(MAINTENANCE) ? 'incluido' : [...amounts][0] };
}

function sentencesOf(text: string): string[] {
  return text
    .replace(/\.{2,}/g, '…')
    .replace(/s\/\./gi, 's/')
    .split(/\.(?!\d)|[;!\n•|]/)
    .map((sentence) => plain(sentence).replace(/\s+/g, ' ').replace(/^[-*¡]\s*/, '').replace(/ ?\(([^()]*)\)$/, ' $1').trim())
    .filter(Boolean);
}

function readSentence(sentence: string): Statement | undefined {
  const match = STATEMENTS.map((form) => sentence.match(form)).find(Boolean);
  if (match) return { ...match.groups };
  return ABOUT_THE_HOME.test(sentence) || ABOUT_THE_DEPOSIT.test(sentence) ? {} : undefined;
}

function costsIn(list?: string): string[] {
  if (!list) return [];
  if (list.endsWith('servicios')) return Object.values(BILLS);
  return list.split(/,? (?:y|e|ni) |, /).map((item) => item.replace(/^(?:el|la) /, '')).map((item) => BILLS[item] ?? item);
}

function readBills(statements: Statement[], covered: Set<string>, separate: Set<string>): StatedCosts {
  const isBill = (cost: string): cost is Bill => Object.values<string>(BILLS).includes(cost);
  const billsCovered = [...covered].filter(isBill).sort();
  const waterAndLight = (costs: Set<string>) => costs.has('water') && costs.has('electricity');
  if (billsCovered.length === 0) return waterAndLight(separate) ? { billsIncluded: 'none' } : {};

  const payers = new Set(statements.filter(({ covered }) => costsIn(covered).some(isBill)).map(({ payer }) => payer));
  const [payer = ''] = payers.size === 1 ? payers : [];
  return {
    billsIncluded: waterAndLight(covered) && ![...separate].some(isBill) ? 'all' : 'some',
    billsCovered: statements.some((statement) => statement.covered === EVERY_SERVICE) ? undefined : billsCovered,
    billsCoveredBy: PAYERS[payer],
  };
}
