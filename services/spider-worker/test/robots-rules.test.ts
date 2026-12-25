import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseRobots } from '../src/robots/robots-rules';

const rules = (...lines: string[]) => parseRobots(lines.join('\n'), 'extracto');
const forAll = (...lines: string[]) => rules('User-agent: *', ...lines);

test('follows the longest matching rule, and Allow on a tie', () => {
  const { allows } = forAll('Disallow: /rentals', 'Allow: /rentals/feed', 'Disallow: /rentals/feed/old', 'Disallow: /tie', 'Allow: /tie');

  assert.equal(allows('/sales'), true);
  assert.equal(allows('/rentals/1'), false);
  assert.equal(allows('/rentals/feed/1'), true);
  assert.equal(allows('/rentals/feed/old/1'), false);
  assert.equal(allows('/tie'), true);
});

test('supports * and $', () => {
  const { allows } = forAll('Disallow: /*.pdf$', 'Disallow: /*?sort=', 'Disallow: /exact$', 'Disallow: /a*b*b$');

  assert.equal(allows('/files/plan.pdf'), false);
  assert.equal(allows('/files/plan.pdf?page=2'), true);
  assert.equal(allows('/rentals?sort=price'), false);
  assert.equal(allows('/exact'), false);
  assert.equal(allows('/exactly'), true);
  assert.equal(allows('/a-b'), true);
  assert.equal(allows('/a-b-b'), false);
});

test('is not stalled by a rule full of wildcards', () => {
  const { allows } = forAll(`Disallow: /${'a*'.repeat(200)}b$`);
  const started = performance.now();

  assert.equal(allows(`/${'a'.repeat(5000)}`), true);
  assert.ok(performance.now() - started < 500);
});

test('is not stalled by a long line of spaces', () => {
  const started = performance.now();

  assert.equal(forAll(' '.repeat(100_000), 'Disallow: /closed').allows('/closed'), false);
  assert.ok(performance.now() - started < 500);
});

test('merges the groups that name extracto and leaves the * group out', () => {
  const { allows, crawlDelaySeconds } = rules(
    'User-agent: *',
    'Disallow: /',
    'Crawl-delay: 9',
    'User-agent: Extracto/1.0',
    'Disallow: /first',
    'Crawl-delay: 2',
    'User-agent: other',
    'User-agent: EXTRACTO',
    'Disallow: /second',
    'Crawl-delay: 3',
  );

  assert.equal(allows('/open'), true);
  assert.equal(allows('/first'), false);
  assert.equal(allows('/second'), false);
  assert.equal(crawlDelaySeconds, 3);
});

test('uses the * group when only a similar agent is named', () => {
  const { allows } = rules('User-agent: extractor', 'Disallow: /similar', 'User-agent: *', 'Disallow: /everyone');

  assert.equal(allows('/similar'), true);
  assert.equal(allows('/everyone'), false);
});

test('ends the list of agents at a crawl delay', () => {
  const { allows, crawlDelaySeconds } = rules('User-agent: extracto', 'Crawl-delay: 4', 'User-agent: other', 'Disallow: /');

  assert.equal(allows('/open'), true);
  assert.equal(crawlDelaySeconds, 4);
});

test('allows everything without a rule that applies', () => {
  assert.equal(rules('').allows('/'), true);
  assert.equal(forAll('Disallow:').allows('/'), true);
  assert.equal(rules('Disallow: /').allows('/'), true);
});

test('reads a byte order mark, comments and every line ending', () => {
  ['\n', '\r', '\r\n'].forEach((ending) => {
    const text = ['\uFEFFUser-agent : * # everyone', '# note', ' DISALLOW : /closed # private'].join(ending);
    const { allows } = parseRobots(text, 'extracto');

    assert.equal(allows('/closed'), false);
    assert.equal(allows('/open'), true);
  });
});

test('compares paths whatever their percent-encoding', () => {
  const { allows } = forAll('Disallow: /habitación', 'Disallow: /%7euser', 'Disallow: /a%2fb');

  assert.equal(allows(new URL('http://site.test/habitación/1').pathname), false);
  assert.equal(allows('/~user'), false);
  assert.equal(allows('/a%2Fb'), false);
  assert.equal(allows('/a/b'), true);
});

test('ignores an invalid crawl delay', () => {
  assert.equal(forAll('Crawl-delay: soon', 'Crawl-delay: -1', 'Crawl-delay:').crawlDelaySeconds, 0);
  assert.equal(forAll('Crawl-delay: soon', 'Crawl-delay: 1.5').crawlDelaySeconds, 1.5);
});
