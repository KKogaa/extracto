import { parseArgs } from 'node:util';
import {
  MATCH_OFFERS,
  MATCH_RULES,
  planMatches,
  type Contradictions,
  type Join,
  type MatchHome,
  type MatchOffer,
  type MatchRule,
  type OfferReport,
  type PairCounts,
} from './services/match-homes';
import { LOOK_RULES, planByLook, type LookReport, type LookRule, type RuleReport } from './services/match-by-look';
import type { LookMeasures } from './services/look-measures';
import { createTursoClient, type TursoConfig } from './turso/client';
import { TursoMatchStore, type StoredLooks, type StoredMatches } from './turso/match-store';

export type MatchCliStore = Pick<TursoMatchStore, 'read' | 'readLooks' | 'applyPlan' | 'undo'>;

type PairToShow = Pick<Join, 'homeA' | 'homeB' | 'pictures'>;

type Command = (store: MatchCliStore) => Promise<string[]>;

interface OpenStore {
  store: MatchCliStore;
  close: () => void;
}

type SampleRule = MatchRule | LookRule;

interface SampleArgs {
  count: number;
  offer?: MatchOffer;
}

const SAMPLE_RULES = [...MATCH_RULES, ...LOOK_RULES];
const USAGE = [
  'Usage: node dist/match-homes-cli.js report',
  `       node dist/match-homes-cli.js sample --rule ${SAMPLE_RULES.join('|')} --count N [--offer ${MATCH_OFFERS.join('|')}]`,
  `       node dist/match-homes-cli.js apply --rule ${MATCH_RULES.join('|')}`,
  '       node dist/match-homes-cli.js undo --all | --run <run>',
  '       node dist/match-homes-cli.js apart <code> <code>',
].join('\n');
const POSITIVE_INT = /^[1-9]\d*$/;
const TEXT = { type: 'string' } as const;

export async function runMatchHomesCli(
  args: string[],
  turso: TursoConfig,
  openStore: (config: TursoConfig) => OpenStore = openTursoStore,
  log: (line: string) => void = console.log,
): Promise<void> {
  const command = parseCommand(args);
  const { store, close } = openStore(turso);
  try {
    (await command(store)).forEach((line) => log(line));
  } finally {
    close();
  }
}

function parseCommand([name, ...rest]: string[]): Command {
  const commands: Record<string, (args: string[]) => Command> = {
    report: parseReport,
    sample: parseSample,
    apply: parseApply,
    undo: parseUndo,
    apart: parseApart,
  };
  if (!Object.hasOwn(commands, name ?? '')) throw new Error(USAGE);
  return commands[name](rest);
}

function parseReport(args: string[]): Command {
  if (args.length > 0) throw new Error(USAGE);
  return async (store) => {
    const stored = await store.read();
    return [...reportLines(stored), ...lookLines(stored, await store.readLooks()), '', 'Nothing was changed.'];
  };
}

function parseApply(args: string[]): Command {
  const { values } = parseArgs({ args, options: { rule: TEXT } });
  const rule = ruleNamed(values.rule, MATCH_RULES);
  return (store) => apply(store, rule);
}

function parseUndo(args: string[]): Command {
  const { values } = parseArgs({ args, options: { run: TEXT, all: { type: 'boolean' } } });
  if (Boolean(values.run) === Boolean(values.all)) throw new Error(USAGE);
  const what = values.run ? { run: values.run } : 'all';
  return async (store) => [`Undid ${await store.undo(what)} joins.`];
}

function parseApart([one, other, ...rest]: string[]): Command {
  if (!one || !other || rest.length > 0) throw new Error(USAGE);
  return async (store) => {
    await store.undo({ pair: [one, other] });
    return ['These homes are never shown as one again.'];
  };
}

async function apply(store: MatchCliStore, rule: MatchRule): Promise<string[]> {
  const { homes, pictures, joins, keptApart } = await store.read();
  const plan = planMatches(homes, pictures, joins, keptApart, [rule]);
  const runId = new Date().toISOString();
  await store.applyPlan(plan, runId);
  return [
    `Joined ${plan.join.length} pairs and separated ${plan.separate.length}.`,
    `To undo these joins: undo --run ${runId}`,
  ];
}

function ruleNamed<Rule extends string>(name: string | undefined, rules: readonly Rule[]): Rule {
  const rule = rules.find((known) => known === name);
  if (!rule) throw new Error(USAGE);
  return rule;
}

function parseSample(args: string[]): Command {
  const { values } = parseArgs({ args, options: { rule: TEXT, count: TEXT, offer: TEXT } });
  const rule = ruleNamed(values.rule, SAMPLE_RULES);
  const offer = MATCH_OFFERS.find((name) => name === values.offer);

  if (!POSITIVE_INT.test(values.count ?? '') || offer !== values.offer) throw new Error(USAGE);
  return async (store) => {
    const stored = await store.read();
    const pairs = await pairsOfRule(store, stored, rule);
    return sampleLines(stored.homes, pairs, { count: Number(values.count), offer });
  };
}

async function pairsOfRule(store: MatchCliStore, stored: StoredMatches, rule: SampleRule): Promise<PairToShow[]> {
  const lookRule = LOOK_RULES.find((name) => name === rule);
  if (lookRule) return planByLook(stored, (await store.readLooks()).looks).join[lookRule];
  return planMatches(stored.homes, stored.pictures, [], stored.keptApart, MATCH_RULES).join;
}

function reportLines({ homes, pictures, keptApart }: StoredMatches): string[] {
  const { report } = planMatches(homes, pictures, [], keptApart, MATCH_RULES);
  return [
    ...MATCH_OFFERS.flatMap((offer) => [...offerLines(offer, report[offer]), '']),
    'Equal facts: district, bedrooms, area, rent or price, and currency are all stated and equal.',
  ];
}

function offerLines(offer: MatchOffer, report: OfferReport): string[] {
  const { sameName, sameFile, contradictions, contradictionsWithEqualFacts } = report;
  return [
    `Homes for ${offer}: ${report.homes} active`,
    `Pictures used by several homes of one site, so they prove nothing: ${report.picturesSharedInOneSite}`,
    `Pairs on different sites with the same photo file name: ${pairCounts(sameName)}`,
    `- with the same file name and photo host: ${pairCounts(sameFile)}`,
    'Of the pairs with the same file and host:',
    ...contradictionLines('contradict each other', contradictions, sameFile.pairs),
    ...contradictionLines('have equal facts but contradict another', contradictionsWithEqualFacts, sameFile.equalFacts),
    `- state a different rent or price (not a contradiction): ${report.differentPrice}`,
    'Rule same-file:',
    `- pairs left out, a home has several possible partners: ${report.severalPartners}`,
    `- pairs left out, another home of the group does not agree: ${report.groupDisagrees}`,
    `- pairs it would join: ${report.joins}`,
    ...[...report.joinsBySites].map(([sites, pairs]) => `  - ${sites}: ${pairs}`),
    `- repeated homes it would hide: ${report.repeats}`,
  ];
}

function lookLines(stored: StoredMatches, { looks, waiting }: StoredLooks): string[] {
  const { report, measures } = planByLook(stored, looks);
  return [
    '',
    'Comparing how pictures look (only reported, nothing joins by it):',
    `- stored copies still without a hash: ${waiting}`,
    ...MATCH_OFFERS.flatMap((offer) => ['', ...lookOfferLines(offer, report[offer], measures)]),
    '',
    ...distanceLines(measures),
  ];
}

function lookOfferLines(
  offer: MatchOffer,
  { picturesInSeveralDistricts, rules }: LookReport,
  measures: LookMeasures,
): string[] {
  const sides = measures.picturesOnBothSides.filter((side) => side.offer === offer);
  return [
    `Homes for ${offer}, by look:`,
    `- pictures used in several districts, so they prove nothing: ${picturesInSeveralDistricts}`,
    '- homes with equal facts on another site, and how many have at least 1, 2 and 3 hashed pictures on both sides:',
    ...sides.map(
      ({ site, otherSite, homes, withAtLeast }) => `  - ${site} on ${otherSite}: ${homes} (${withAtLeast.join(', ')})`,
    ),
    ...LOOK_RULES.flatMap((rule) => ruleLines(rule, rules[rule])),
  ];
}

function ruleLines(rule: LookRule, report: RuleReport): string[] {
  return [
    `Rule ${rule}, on top of same-file:`,
    `- pairs with enough pictures in common: ${report.proven}`,
    ...contradictionLines('contradict each other', report.contradictions, report.proven),
    `- of those pairs, the ones that same-file does not prove: ${report.provenOnlyByLook}`,
    ...contradictionLines(
      'of these, contradict each other',
      report.contradictionsOnlyByLook,
      report.provenOnlyByLook,
    ),
    `- pairs left out, a home has several possible partners: ${report.severalPartners}`,
    `- pairs left out, another home of the group does not agree: ${report.groupDisagrees}`,
    `- pairs it would join: ${report.joins}`,
    ...[...report.joinsBySites].map(([sites, pairs]) => `  - ${sites}: ${pairs}`),
  ];
}

function distanceLines({ knownPictures, differentDistricts }: LookMeasures): string[] {
  const known = (bits: number) => share(knownPictures.within[bits], knownPictures.compared);
  const different = (bits: number) => share(differentDistricts.within[bits], differentDistricts.compared);
  const share = (count: number, total: number) => `${count} (${(total === 0 ? 0 : (count / total) * 100).toFixed(4)}%)`;
  return [
    'How close pictures look, in bits that differ:',
    `- known: pictures that two joined homes share by file, ${knownPictures.compared} compared`,
    `- different: pairs of homes on different sites and in different districts, ${differentDistricts.compared} compared`,
    ...knownPictures.within.map((_, bits) => `- at most ${bits}: known ${known(bits)}, different ${different(bits)}`),
  ];
}

function pairCounts({ pairs, equalFacts }: PairCounts): string {
  return `${pairs} (with equal facts: ${equalFacts})`;
}

function contradictionLines(what: string, { pairs, facts }: Contradictions, total: number): string[] {
  const percent = total === 0 ? 0 : (pairs / total) * 100;
  return [
    `- ${what}: ${pairs} of ${total} (${percent.toFixed(1)}%)`,
    ...[...facts].sort(([, a], [, b]) => b - a).map(([fact, count]) => `  - ${fact}: ${count}`),
  ];
}

function sampleLines(homes: MatchHome[], found: PairToShow[], { count, offer }: SampleArgs): string[] {
  const homesById = new Map(homes.map((home) => [home.homeId, home]));
  const pairs = found
    .map(({ homeA, homeB, pictures: shared }) => ({
      homes: [homeA, homeB].flatMap((homeId) => homesById.get(homeId) ?? []),
      shared,
    }))
    .filter(({ homes: [home] }) => !offer || home.operation === offer);
  const chosen = inRandomOrder(pairs).slice(0, count);

  return [
    ...chosen.flatMap(({ homes: pair, shared }, index) => [
      `${index + 1}. ${pair[0].operation}, same pictures: ${shared}`,
      ...pair.flatMap(advertLines),
    ]),
    `${chosen.length} of ${pairs.length} pairs. Nothing was changed.`,
  ];
}

function advertLines({ homeId, adverts }: MatchHome): string[] {
  return adverts.map(({ url }) => `   ${homeId} ${url}`);
}

function inRandomOrder<Item>(items: Item[]): Item[] {
  return items
    .map((item) => ({ item, place: Math.random() }))
    .sort((a, b) => a.place - b.place)
    .map(({ item }) => item);
}

function openTursoStore(config: TursoConfig): OpenStore {
  const client = createTursoClient(config);
  return { store: new TursoMatchStore(client), close: () => client.close() };
}

async function main(): Promise<void> {
  const { CONFIG } = await import('./config');
  await runMatchHomesCli(process.argv.slice(2), CONFIG.turso);
}

if (require.main === module) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
