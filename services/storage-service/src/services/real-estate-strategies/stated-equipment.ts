import { plain } from './labelled-facts';

type Equipment = 'furnished';
type Reading = 'yes' | 'no' | 'mentioned' | 'unclear';

interface Words {
  quality: string;
  infinitive: string;
  item: string;
  notThis: string[];
}

interface Sentence {
  text: string;
  unclear: boolean;
}

interface Mention {
  before: string;
  match: string;
  after: string;
}

export interface AdvertTexts {
  labels: string[];
  title?: unknown;
  description?: unknown;
}

const HOME =
  '(?:departamento|depa|depto|dpto|dep|minidepartamento|casa|flat|duplex|triplex|loft|estudio|monoambiente|penthouse|inmueble|vivienda|propiedad)';
const HOMES =
  '(?:departamentos|depas|deptos|dptos|minidepartamentos|casas|flats|lofts|estudios|inmuebles|viviendas|propiedades)';
const ROOMS = {
  o: '(?:lobby|hall|comedor|bano|dormitorio|cuarto|closet|patio|balcon|sum|coworking|gimnasio|kitchen|kitchenet(?:te)?|living|family room|estar|escritorio|ambiente|jardin|salon|edificio|condominio|primer piso|rooftop|roof garden)',
  a: '(?:cocina|sala|terraza|habitacion|lavanderia|recepcion|azotea|oficina|kitchen|kitchenet(?:te)?|cocineta|zona|area|piscina|parrilla|suite|torre)',
};
const ANY_ROOM = `(?:${ROOMS.o}|${ROOMS.a})`;
const ARTICLE = '(?:(?:el|la|los|las|un|una|tu|su) )?';

const EQUIPMENT: Record<Equipment, Words> = {
  furnished: {
    quality: '(?:amoblad|amueblad)[oa]',
    infinitive: '(?:amoblar|amueblar)',
    item: '(?:muebles|mobiliario)',
    notThis: [
      `(?:muebles|mobiliario) (?:del?|en|para) ${ARTICLE}(?:${ANY_ROOM}|banos|dormitorios|melamin[ae])`,
      'muebles (?:altos|bajos|empotrados)(?: y (?:altos|bajos))?',
    ],
  },
};

const ROOM_COUNT =
  /\b(?:(?:de |con )?(?:\d|dos|tres|cuatro)|de una?) (?:dormitorios?|cuartos?|habitacion(?:es)?|banos?|ambientes?)\b/g;
const ONE_OF_SEVERAL = /\b(?:1|un[oa]) $/;
const DOUBT = new RegExp(
  [
    String.raw`\?|\bopcion|\bposibilidad|\bsemi|\bparcial(?:mente)?\b|\b(?:medio|casi|medianamente|en parte) (?:amob|amueb)`,
    String.raw`\b(?!100 ?%)\d+ ?% (?:amob|amueb)|\ba medias\b|\bpodemos\b|\bcosto aparte\b|\d mas\b|\bvaci[oa]\b`,
    String.raw`\bfotos?\b|\bimagen(?:es)?\b|\breferencial|\bpiloto\b|\bpara ser (?:amob|amueb)`,
    String.raw`\b(?:con|amoblad[oa]|amueblad[oa])(?: [oy] | y/o | ?/ ?)sin\b|\b[ou] no\b|\bsin(?: [oy] | y/o | ?/ ?)con\b`,
    String.raw`\bpued[eo]n?\b|\bpodria|\bsi (?:lo )?(?:desea|prefiere|requiere|necesita|gusta|quiere)`,
    String.raw`\ba (?:eleccion|tratar|solicitud|pedido)\b|\bnegocia|\bconsult|\badicional|\bextra\b`,
    String.raw`\bse vend|\bvendo\b|\bventa de\b|\bproxima|\ben caso\b|\b(?:excepto|salvo|menos|falta)\b`,
    String.raw`lad[oa] ?: ?no\b|lad[oa](?: -)? no,|\bno$`,
  ].join('|'),
);
const SHARED_BEFORE =
  /\b(?:edificio|condominio|residencial|torre|areas? comun(?:es)?|zonas? comun(?:es)?)(?: [a-z]+)? (?:con|cuenta|tiene|ofrece|incluye|dispone|posee)\b|\b(?:areas|zonas) comunes\b/;
const NOT = '(?:sin|no (?:se )?(?:incluye|incluyen|cuenta con|tiene|viene con|trae|hay|posee|dispone de|esta|es))';
const DENIED_HEADING = new RegExp(`\\b${NOT}\\b`);
const HEADING_ABOUT_THE_BUILDING = /\b(?:edificio|condominio|comunes|lavanderia)\b/;
const UNREACHED_DENIAL = /\b(?:no|ni|sin)\b[^,]*$/;
const LAST_DENIAL = new RegExp(`^(.*)\\b${NOT}:? (.*)$`);
const REACHED_ITEM = new RegExp(`^(?:|.* ni |[^,]* (?:y|e|o) )${ARTICLE}$`);
const LISTED_ITEM = new RegExp(`, ${ARTICLE}$`);
const OFFERED_ITEM = new RegExp(`\\b(?:con|incluyen?|tiene|trae)(?: todos)? ${ARTICLE}$`);
const ROOM_THE_HOME_HAS = new RegExp(`\\bcon ${ARTICLE}${ANY_ROOM}, $`);
const ABOUT_A_ROOM = new RegExp(`\\b${ANY_ROOM}(?: (?!${HOME}\\b)[a-z]+){0,2} $`);

const SEVERAL_HOMES = new RegExp(`\\b${HOMES}\\b`);
const HOMES_OF_THE_BUILDING = new RegExp(
  `\\b(?:edificio|condominio|torre|piso|proyecto)(?: [a-z]+)? (?:de|con)(?: solo)?(?: \\d+)? ${HOMES}|${HOMES} por piso`,
  'g',
);
const NUMBERED_HOME = new RegExp(
  `\\b${HOME} (?:n[°ºro.]* ?)?(\\d{1,4}|[a-d])\\b(?! ?(?:dorm|hab|cuarto|bano|m[2²]|mt|metro|ambiente|piso|nivel|estac|coch))`,
  'g',
);
const OTHER_HOME = new RegExp(
  `\\b(?:otr[oa]|segund[oa]|ambos|ambas|cada) (?:${HOME}|${HOMES})\\b|\\btambien (?:tengo|tenemos|hay|alquil|disponible)|\\b(?:uno|una) [^,]* y (?:el )?otr[oa]\\b`,
);

export function readStatedEquipment({ labels, title, description }: AdvertTexts): Partial<Record<Equipment, boolean>> {
  const texts = [...labels, title, description].filter((text) => typeof text === 'string').map(sentencesOf);
  if (severalHomes(texts.flat())) return {};

  const sentences = texts.flatMap(markUnclear);
  const facts = Object.entries(EQUIPMENT).map(([name, words]): [string, boolean | undefined] => [
    name,
    agreed(new Set(sentences.flatMap((sentence) => readSentence(sentence, words)))),
  ]);
  return Object.fromEntries(facts.filter(([, stated]) => stated !== undefined));
}

function sentencesOf(text: string): string[] {
  const whole = text
    .replace(/<[^>]*>/g, '\n')
    .replace(/\b(dpto|depto|dep|nro|s\/)\./gi, '$1')
    .replace(/\.{2,}/g, '…')
    .replace(/\?/g, '?\n')
    .replace(/…\s*(?:leer|ver) m[aá]s\s*$/i, '…')
    .trim();
  const sentences = whole.split(/\.(?!\d)|[;!\n•|…]/);
  const complete = whole.endsWith('…') ? sentences.slice(0, -2) : sentences;
  return complete.map(tidy).filter(Boolean);
}

function tidy(sentence: string): string {
  return plain(sentence.replace(/[()"“”]/g, ' '))
    .replace(/^[-*¡¿✓✔]+ ?/, '')
    .replace(/ ?, ?/g, ', ')
    .trim();
}

function markUnclear(sentences: string[]): Sentence[] {
  const headings = sentences.map((text) => text.endsWith(':'));
  return sentences.map((text, index) => {
    const heading = sentences[headings.lastIndexOf(true, index)] ?? '';
    const patterns = [DENIED_HEADING, DOUBT, HEADING_ABOUT_THE_BUILDING];
    return { text, unclear: patterns.some((words) => words.test(heading)) };
  });
}

function severalHomes(sentences: string[]): boolean {
  const text = sentences.join(' | ').replace(HOMES_OF_THE_BUILDING, ' ');
  const numbers = new Set([...text.matchAll(NUMBERED_HOME)].map(([, number]) => number));
  return SEVERAL_HOMES.test(text) || numbers.size > 1 || OTHER_HOME.test(text);
}

function agreed(readings: Set<Reading>): boolean | undefined {
  if (readings.has('unclear') || (readings.has('yes') && readings.has('no'))) return undefined;
  if (readings.has('yes')) return true;
  return readings.has('no') && !readings.has('mentioned') ? false : undefined;
}

function readSentence({ text, unclear }: Sentence, { quality, infinitive, item, notThis }: Words): Reading[] {
  const own = text.replace(new RegExp(`\\b(?:${notThis.join('|')})\\b`, 'g'), '#');
  if (!new RegExp(`\\b(?:semi)?(?:${quality}|${infinitive}|${item})\\b`).test(own)) return [];
  if (unclear || DOUBT.test(own)) return ['unclear'];

  const denied = new RegExp(
    `\\b(?:sin ${infinitive}|(?:no|sin)(?: esta| es| viene| se alquila| se entrega)? ${quality})\\b`,
    'g',
  );
  return [
    ...readEach(own, denied, ({ before }) => (ABOUT_A_ROOM.test(before) ? undefined : 'no')),
    ...readEach(own.replace(denied, '#'), new RegExp(`\\b${quality}\\b`, 'g'), readQuality),
    ...readEach(own, new RegExp(`\\b${item}\\b`, 'g'), readItem),
  ];
}

function readEach(text: string, words: RegExp, read: (mention: Mention) => Reading | undefined): Reading[] {
  return [...text.matchAll(words)]
    .map(({ 0: match, index }) => ({
      before: text.slice(0, index).replace(ROOM_COUNT, '#'),
      match,
      after: text.slice(index + match.length),
    }))
    .filter(({ before }) => !SHARED_BEFORE.test(before))
    .map(read)
    .filter((reading) => reading !== undefined);
}

function readQuality({ before, match }: Mention): Reading | undefined {
  if (UNREACHED_DENIAL.test(before) || ONE_OF_SEVERAL.test(before)) return 'unclear';
  const rooms = match.endsWith('o') ? ROOMS.o : ROOMS.a;
  const described = before.replace(ROOM_THE_HOME_HAS, '');
  const nouns = [...described.matchAll(new RegExp(`\\b(?:(${HOME})|${rooms})\\b`, 'g'))];
  const nearest = nouns.at(-1);
  return !nearest || nearest[1] ? 'yes' : undefined;
}

function readItem({ before, after }: Mention): Reading | undefined {
  if (/^ no (?:(?:estan? )?incluid|se incluyen?\b)/.test(after)) return 'no';

  const denial = before.match(LAST_DENIAL);
  const [, subject, between] = denial ?? ['', '', before];
  if (OFFERED_ITEM.test(between)) return 'mentioned';
  if (!denial) return undefined;
  if (/^ (?:estan? )?incluid/.test(after)) return 'unclear';
  if (ABOUT_A_ROOM.test(subject)) return undefined;
  return REACHED_ITEM.test(between) || (LISTED_ITEM.test(between) && / ni /.test(after)) ? 'no' : 'unclear';
}
