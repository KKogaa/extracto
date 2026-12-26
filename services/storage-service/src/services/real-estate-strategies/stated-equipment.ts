import { plain } from './labelled-facts';
import { LIMA_DISTRICTS } from './lima-districts';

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

interface Forms {
  mention: RegExp;
  aboutARoom: RegExp;
  accepted: [reading: Reading, said: RegExp, after: RegExp][];
}

export interface AdvertTexts {
  labels: string[];
  title?: unknown;
  description?: unknown;
}

const HOME =
  '(?:departamento|depa|depto|dpto|dep|mini ?departamento|mini ?depa|casa|flat|duplex|triplex|loft|estudio|monoambiente|penthouse|inmueble|vivienda|propiedad)';
const HOMES =
  '(?:departamentos|depas|deptos|dptos|minidepartamentos|casas|flats|lofts|estudios|inmuebles|viviendas|propiedades)';
const ROOM =
  '(?:lobby|hall|comedor|bano|dormitorio|cuarto|closet|patio|balcon|sum|coworking|gimnasio|kitchen|kitchenet(?:te)?|living|family room|estar|escritorio|ambiente|jardin|salon|edificio|condominio|primer piso|rooftop|roof garden|cocina|sala|terraza|habitacion|lavanderia|recepcion|azotea|oficina|cocineta|zona|area|piscina|parrilla|suite|torre)';
const ARTICLE = '(?:(?:el|la|los|las|un|una|tu|su) )?';
const DISTRICT = `(?:${[...LIMA_DISTRICTS].sort((a, b) => b.length - a.length).join('|')})`;

const EQUIPMENT: Record<Equipment, Words> = {
  furnished: {
    quality: '(?:amoblad|amueblad)[oa]',
    infinitive: '(?:amoblar|amueblar)',
    item: '(?:muebles|mobiliario)',
    notThis: [
      `(?:muebles|mobiliario) (?:del?|en|para) ${ARTICLE}(?:${ROOM}|banos|dormitorios|melamin[ae])`,
      'muebles (?:altos|bajos|empotrados)(?: y (?:altos|bajos))?',
    ],
  },
};

const ROOM_COUNT =
  /\b(?:(?:de |con )?(?:\d|dos|tres|cuatro)|de una?) (?:dormitorios?|dorms?|cuartos?|habitacion(?:es)?|habs?|banos?|ambientes?)\b/g;
const THING = `(?:${ROOM}|cochera|estacionamiento|ascensor|vista(?: (?:al?|a la) (?:mar|parque|calle|ciudad))?)`;
const KNOWN_WORDS = [
  HOME,
  DISTRICT,
  '#',
  '-',
  'el|la|este|un|una|de|en|y',
  'alquilo|alquilamos|alquiler|rento|renta|se (?:alquila|renta|entrega)|esta|es|viene|disponible|oportunidad|precio',
  'totalmente|completamente|full|bien|equipad[oa]|estreno|a estrenar',
  '(?:ampli|modern|nuev|lind|hermos|bonit|comod|remodelad|iluminad|luminos|exclusiv|pequen|bell)[oa]|acogedora?|excelente|grande',
  String.raw`(?:s/|us\$|\$|usd)? ?\d[\d.]*(?: ?(?:%|m[2²]|mt2|mts?|metros(?: cuadrados)?))?`,
  'soles|dolares|mensual(?:es)?|total|piso',
  '(?:sin|no|no se (?:admiten|aceptan)) (?:mascotas|garantia)',
  `con ${THING}(?:(?:, | y | )${THING})*(?=,)`,
].join('|');
const LEAD = `^(?:(?=((?:${KNOWN_WORDS}),? ))\\1)*`;
const LISTED = '(?:(?!(?:con|incluyen?|si|pero|solo|tiene|trae|sino|y|e|o|ni)\\b)[a-z]+)';
const NOT_INCLUDED = `no (?:se )?incluyen?:? (?:${LISTED}(?: ${LISTED})?(?:, | ni | y | e | o |, ni ))*`;
const PLACE = `(?:${ARTICLE}(?:${HOME}|edificio|condominio|residencial|zona|alquiler|renta|piso|avenida|av|calle|urbanizacion|corazon)|excelente|pleno|\\d|${DISTRICT})`;
const GOES_ON = [
  `(?:y |y con |con )${ARTICLE}(?:${THING}|#|~|\\d+|todo|muebles|linea blanca|electrodomesticos|artefactos|refrigeradora|lavadora|cama|internet|wifi|excelente|hermosa|linda|buena|amplia)`,
  'y (?:totalmente |completamente |full |bien )?(?:equipad[oa]|remodelad[oa]|modern[oa]|ampli[oa]|iluminad[oa]|list[oa])',
  'de (?:#|\\d+|estreno|lujo|primera)',
  'para (?:\\d+|una?|dos|ejecutiv[oa]s?|estudiantes?|parejas?|personas?|familias?|entrar|habitar|vivir|mudarse|ocupar)',
  'sin (?:mascotas|garantia|cochera|estacionamiento|ascensor|refrigeradora|lavadora|cama)',
  '(?:cerca|frente|ubicad[oa]|list[oa]|ideal|incluye(?! solo)|no incluye)',
  'disponible(?= (?:desde|ya|inmediat[ao]|para|en)\\b|,|$)',
].join('|');
const AFTER_YES = new RegExp(
  `^(?:$|: ?(?:si(?! (?:se|es|el|la|lo)\\b)|(?:refrigeradora|lavadora|cama|sofa|muebles)(?! no\\b))\\b|, (?!no,)| - (?!no\\b)| si(?:$|,)| (?:#|\\d|s/|us\\$|\\$)| a (?:estrenar|pasos|\\d|una?|media)\\b| en ${PLACE}\\b| (?:${GOES_ON}|${DISTRICT})(?![a-z\\d]))`,
);
const AFTER_NO = new RegExp(`^(?:$|,| ni | y sin | con | #| en (?:alquiler|renta|${DISTRICT})\\b)`);
const NOT_INCLUDED_AFTER = /^ no (?:(?:estan? )?incluid[oa]s?|se incluyen?)(?:$|,)/;
const DENIED_BEFORE = /\b(?:no|ni|sin|nunca|tampoco)\b/;
const DENIED_AFTER = /^(?: ?[-:=/])? ?no\b(?! incluye)|\bno (?:(?:estan? )?incluid|se incluye)/;

const DOUBT = new RegExp(
  [
    String.raw`\?|\bopcion|\bposibilidad|\bsemi|\bparcial(?:mente)?\b|\b(?:medio|casi|medianamente|en parte|para ser) (?:amob|amueb)`,
    String.raw`\b(?!100 ?%)\d+ ?% (?:amob|amueb)|\ba medias\b|\bcosto\b|\d mas\b|\bvaci[oa]\b|\b[ou] no\b`,
    String.raw`\bpued[eo]n?\b|\bpodria|\bsi (?:lo )?(?:desea|prefiere|requiere|necesita|gusta|quiere)`,
    String.raw`\ba (?:eleccion|tratar)\b|\bnegocia|\bconsult|\b(?:a|bajo|segun|previo|mediante) (?:pedido|solicitud|requerimiento|acuerdo|contrato|coordinacion)\b|lad[oa],? (?:previ[oa]|segun|a coordinar|a peticion|por acordar|se coordina)\b|\bmuebles a coordinar|\bcoordinar (?:los )?muebles|\bdepend|\badicional|\bextra\b`,
    String.raw`\bse vend|\bvendo\b|\bventa de\b|\bproxima|\ben caso\b|\b(?:excepto|salvo|menos|falta)\b|lad[oa],? (?:solo|solamente|unicamente) (?:(?:en|el|la|los|las|una?|muebles|de) )*(?:sala|living|cocina|comedor|dormitorio|habitacion|cuarto|bano|closet|cama)|\bno$`,
  ].join('|'),
);
const DENIED_HEADING = /\b(?:sin|no)\b/;
const HEADING_ABOUT_THE_BUILDING = /\b(?:edificio|condominio|comunes|lavanderia)\b/;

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

const FORMS = Object.entries(EQUIPMENT).map(([name, words]): [string, Forms] => [name, formsOf(words)]);

export function readStatedEquipment({ labels, title, description }: AdvertTexts): Partial<Record<Equipment, boolean>> {
  const texts = [...labels, title, description].filter((text) => typeof text === 'string').map(sentencesOf);
  if (severalHomes(texts.flat())) return {};

  const sentences = texts.flatMap(markUnclear);
  const facts = FORMS.map(([name, forms]): [string, boolean | undefined] => [
    name,
    agreed(new Set(sentences.flatMap((sentence) => readSentence(sentence, forms)))),
  ]);
  return Object.fromEntries(facts.filter(([, stated]) => stated !== undefined));
}

function sentencesOf(text: string): string[] {
  const whole = text
    .replace(/<[^<>]*>/g, '\n')
    .replace(/(?<=lad[oa]):[\s•*✓✔–-]+/gi, ': ')
    .replace(/(?<![\s•*✓✔|.!;("–-])[\s•*✓✔|.!;("–-]+(no|opcional|parcial|parcialmente|semi|solo cocina|a consultar|a pedido)[\s!)"]*(?=$|[\n.,;|])/gi, ' $1')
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

function readSentence({ text, unclear }: Sentence, { mention, aboutARoom, accepted }: Forms): Reading[] {
  const own = text.replace(ROOM_COUNT, '#').replace(aboutARoom, '~');
  const mentions = [...own.matchAll(mention)];
  if (mentions.length > 0 && (unclear || DOUBT.test(own))) return ['unclear'];

  return mentions.map(({ 0: match, index }) => {
    const before = own.slice(0, index);
    const after = own.slice(index + match.length);
    const known = accepted.find(([, said, next]) => said.test(before + match) && next.test(after));
    if (known) return known[0];
    return DENIED_BEFORE.test(before) || DENIED_AFTER.test(after) ? 'unclear' : 'mentioned';
  });
}

function formsOf({ quality, infinitive, item, notThis }: Words): Forms {
  const denied = `sin (?:${infinitive}|${quality}|${item})|no (?:(?:esta|es|viene|se alquila|se entrega) )?${quality}`;
  const missing = `(?:${NOT_INCLUDED}|no (?:tiene|trae|cuenta con|viene con) )${ARTICLE}${item}`;
  return {
    mention: new RegExp(`\\b(?:semi)?(?:${quality}|${infinitive}|${item})\\b`, 'g'),
    aboutARoom: new RegExp(`\\b(?:${notThis.join('|')}|${ROOM}(?: esta| es)? ${quality})\\b`, 'g'),
    accepted: [
      ['yes', new RegExp(`${LEAD}${quality}$`), AFTER_YES],
      ['no', new RegExp(`${LEAD}(?:${denied}|${missing})$`), AFTER_NO],
      ['no', new RegExp(`${LEAD}${ARTICLE}${item}$`), NOT_INCLUDED_AFTER],
      ['mentioned', new RegExp(`, (?:con|incluye) ${ARTICLE}${item}$`), /^(?:$|,)/],
    ],
  };
}
