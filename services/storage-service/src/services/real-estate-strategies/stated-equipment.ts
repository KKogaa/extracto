import { plain } from './labelled-facts';
import { LIMA_DISTRICTS } from './lima-districts';

type Equipment = 'furnished' | 'fridge' | 'washingMachine';
type Reading = 'yes' | 'no' | 'mentioned' | 'unclear';

interface Words {
  quality?: string;
  infinitive?: string;
  item?: string;
  deniedAs?: string;
  notThis: string[];
}

interface Sentence {
  text: string;
  unclear: boolean;
}

interface Forms {
  words: Words;
  mention: RegExp;
  notThis: RegExp;
  aboutARoom?: RegExp;
  accepted?: [reading: Reading, said: RegExp, after: RegExp][];
  itemPattern?: RegExp;
  deniedItemPattern?: RegExp;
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
    deniedAs: '(?:muebles|mobiliario)',
    notThis: [
      `(?:muebles|mobiliario) (?:del?|en|para) ${ARTICLE}(?:${ROOM}|banos|dormitorios|melamin[ae])`,
      'muebles (?:altos|bajos|empotrados)(?: y (?:altos|bajos))?',
    ],
  },
  fridge: {
    item: '(?:refri|refrigerador|refrigeradora|nevera)',
    deniedAs: 'linea blanca',
    notThis: [
      'mini ?(?:refri|refrigerador|refrigeradora|nevera)',
      '(?:refri|refrigerador|refrigeradora|nevera) (?:de vinos|tipo frigobar|pequen[oa]|chic[oa])',
    ],
  },
  washingMachine: {
    item: '(?:lavadora|lavaseca|lava ?seca|lavasecadora)(?:[ /-]secadora)?',
    deniedAs: 'linea blanca',
    notThis: ['lavadora de (?:platos|vajilla)'],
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
const ITEM_DENIED_AFTER = /^(?: ?[-:=/])? ?no\b(?! incluye)/;
const ITEM_NOT_INCLUDED_AFTER = /^ no (?:(?:estan? )?incluid[oa]s?|se incluye)\b/;
const ITEM_INCLUDED_AFTER = /^[^,]*? incluid[oa]s?\b/;
const ITEM_STARTS_AFTER =
  /^(?:$|(?:: ?|[-=] ?)?si(?:$|,)|(?:, [a-z]{1,20}){0,3}(?: (?:y|e) [a-z]{1,20})? incluid[oa]s?(?:$|,))/;
const ITEM_PLACE =
  '(?:espacios?|zonas?|areas?|lugar|sitio|ambiente|cuarto|closet|puntos?|tomas?|conexion(?:es)?|instalacion(?:es)?|salidas?|desague|mueble|nicho)';
const ITEM_JOIN = '(?:, | y | e | o | ni )';
const ITEM_ARTICLE = '(?:(?:el|la|los|las|un|una|tu|su) )?';
const SHARED_BEFORE =
  /\b(?:edificio|condominio|residencial|torre|areas? comun(?:es)?|zonas? comun(?:es)?)(?: [a-z]+)? (?:con|cuenta|tiene|ofrece|incluye|dispone|posee)\b|\b(?:areas|zonas) comunes\b/;
const SHARED_AFTER =
  /^[^,]*?\b(?:comun|comunes|comunitari[oa]s?|compartid[oa]s?|del? (?:el )?(?:edificio|condominio)|en (?:el |la )?(?:edificio|condominio|azotea|sotano))\b/;
const NOT_PHRASE =
  '(?:sin|no (?:se )?(?:incluye|incluyen|cuenta con|tiene|viene con|trae|hay|posee|dispone de|esta|es))';
const NOT_BEFORE = new RegExp(`\\b${NOT_PHRASE}:? `, 'g');
const NOT_START = new RegExp(`^${NOT_PHRASE}:? `);
const AFFIRMS =
  /\b(?:con|incluye|incluyen|incluid[oa]s?|tiene|trae|equipad[oa]|amoblad[oa]|amueblad[oa]|cuenta|viene|hay|posee|dispone|dejo|dejamos)\b|:/g;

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

function readSentence({ text, unclear }: Sentence, forms: Forms): Reading[] {
  const { words, mention, notThis, aboutARoom } = forms;
  const own = text.replace(ROOM_COUNT, '#').replace(notThis, '~');
  const clean = aboutARoom ? own.replace(aboutARoom, '~') : own;
  if (!mention.test(clean)) return [];
  if (unclear || DOUBT.test(clean)) return ['unclear'];

  return [
    ...readQualityForm(clean, forms),
    ...(forms.itemPattern ? readItem(own, forms.itemPattern, true) : []),
    ...(words.item && forms.deniedItemPattern ? readItem(own, forms.deniedItemPattern, false) : []),
  ];
}

function readQualityForm(clean: string, { words, aboutARoom, accepted }: Forms): Reading[] {
  if (!words.quality || !aboutARoom || !accepted) return [];
  const qualityMention = new RegExp(
    `\\b(?:semi)?(?:${words.quality}|${words.infinitive}|${words.deniedAs})\\b`,
    'g',
  );
  return [...clean.matchAll(qualityMention)].map(({ 0: match, index }) => {
    const before = clean.slice(0, index);
    const after = clean.slice(index + match.length);
    const known = accepted.find(([, said, next]) => said.test(before + match) && next.test(after));
    if (known) return known[0];
    return DENIED_BEFORE.test(before) || DENIED_AFTER.test(after) ? 'unclear' : 'mentioned';
  });
}

function readItem(text: string, item: RegExp, canAffirm: boolean): Reading[] {
  const source = item.source;
  const place = new RegExp(
    `\\b(?:${ITEM_PLACE}(?: [a-z]+){0,3}? (?:para|de|a)|${ITEM_PLACE}|para) ${ITEM_ARTICLE}(?:[a-z]{1,20}${ITEM_JOIN}${ITEM_ARTICLE}){0,4}${source}\\b`,
    'g',
  );
  const rest = text.replace(place, '#');
  return [...rest.matchAll(new RegExp(`\\b${source}\\b`, 'g'))]
    .map((match): Reading | undefined => {
      const before = rest.slice(0, match.index);
      const after = rest.slice(match.index + match[0].length);
      if (SHARED_BEFORE.test(before) || SHARED_AFTER.test(after)) return undefined;
      if (ITEM_NOT_INCLUDED_AFTER.test(after)) return 'no';
      if (ITEM_DENIED_AFTER.test(after)) return 'unclear';
      const denial = lastMatch(before, NOT_BEFORE);
      const affirmation = lastMatch(
        before.replace(NOT_BEFORE, (found) => '~'.repeat(found.length)),
        AFFIRMS,
      );
      if (denial > affirmation) return readDeniedItem(before.slice(denial), after);
      if (!canAffirm) return undefined;
      const starts = /^(?:(?:el|la|un|una) )?$/.test(before) && ITEM_STARTS_AFTER.test(after);
      return affirmation >= 0 || starts || ITEM_INCLUDED_AFTER.test(after) ? 'yes' : undefined;
    })
    .filter((reading): reading is Reading => reading !== undefined);
}

function readDeniedItem(fromDenial: string, after: string): Reading {
  if (/^ (?:esta )?incluid/.test(after)) return 'unclear';
  const between = fromDenial.replace(NOT_START, '');
  const direct = new RegExp(`^${ITEM_ARTICLE}$`).test(between);
  const joined =
    / ni (?:(?:el|la|un|una) )?$/.test(between) ||
    /^[^,]* (?:y|e|o) (?:(?:el|la|un|una) )?$/.test(between) ||
    (/, (?:(?:el|la|un|una) )?$/.test(between) && /^[^.]* ni /.test(after));
  return direct || joined ? 'no' : 'unclear';
}

function lastMatch(text: string, words: RegExp): number {
  return [...text.matchAll(words)].at(-1)?.index ?? -1;
}

function formsOf(words: Words): Forms {
  const { quality, infinitive, item, deniedAs, notThis } = words;
  const names = [quality, infinitive, item, deniedAs].filter(Boolean).join('|');
  const base: Forms = {
    words,
    mention: new RegExp(`\\b(?:semi)?(?:${names})\\b`),
    notThis: new RegExp(`\\b(?:${notThis.join('|')})\\b`, 'g'),
    ...(item && { itemPattern: new RegExp(item) }),
    ...(deniedAs && { deniedItemPattern: new RegExp(deniedAs) }),
  };
  if (!quality || !infinitive || !deniedAs) return base;

  const denied = `sin (?:${infinitive}|${quality}|${deniedAs})|no (?:(?:esta|es|viene|se alquila|se entrega) )?${quality}`;
  const missing = `(?:${NOT_INCLUDED}|no (?:tiene|trae|cuenta con|viene con) )${ARTICLE}${deniedAs}`;
  return {
    ...base,
    aboutARoom: new RegExp(`\\b(?:${ROOM}(?: esta| es)? ${quality})\\b`, 'g'),
    accepted: [
      ['yes', new RegExp(`${LEAD}${quality}$`), AFTER_YES],
      ['no', new RegExp(`${LEAD}(?:${denied}|${missing})$`), AFTER_NO],
      ['no', new RegExp(`${LEAD}${ARTICLE}${deniedAs}$`), NOT_INCLUDED_AFTER],
      ['mentioned', new RegExp(`, (?:con|incluye) ${ARTICLE}${deniedAs}$`), /^(?:$|,)/],
    ],
  };
}
