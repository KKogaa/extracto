import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createAddressSurvey, formatAddressSurvey, isStreetLike } from '../src/services/address-survey';

const surveyOf = (html: string, selector = 'article') => {
  const survey = createAddressSurvey(selector);
  survey.addPage(html);
  return survey.report();
};

test('street-like text is a street abbreviation, or a street word followed by a name or number', () => {
  for (const text of ['Av. Inventada 123', 'av inventada', 'AV.INVENTADA', 'Jr. Falso', 'Mz A Lt 4', 'Calle Ficticia',
    'CALLE 7', 'Avenida de los Inventos', 'Ca. Falsa 10', 'Jirón Falso']) {
    assert.equal(isStreetLike(text), true, text);
  }
  for (const text of ['San Borja, Lima', 'vista a la calle con balcón', 'Casa en alquiler', 'Avance de obra', 'cerca de todo']) {
    assert.equal(isStreetLike(text), false, text);
  }
});

test('counts each card once per place, for text split by inline elements and for attributes', () => {
  const report = surveyOf(`
    <article class="card">
      <div data-test="location"><b>Av.</b> Inventada 123</div>
      <div data-test="location">Calle Ficticia 4</div>
    </article>
    <article class="card"><img alt="Cuarto en Jr. Falso"><a title="x" href="/av falsa">Cuarto</a></article>
    <article class="card">Sin datos<script>var a = "Av. Oculta 1";</script></article>
  `);

  assert.equal(report.cards, 3);
  assert.equal(report.cardsWithStreet, 2);
  assert.deepEqual(report.cardPlaces, [
    { place: 'div[data-test="location"]', cards: 1 },
    { place: 'img @alt', cards: 1 },
  ]);
});

test('a line break separates the words around it', () => {
  const report = surveyOf('<article><p>Miraflores<br>Av. Inventada 1</p></article>');

  assert.equal(report.cardsWithStreet, 1);
});

test('counts street-like JSON-LD values per key and every filled streetAddress', () => {
  const block = JSON.stringify({
    about: [
      { address: { streetAddress: 'Av. Inventada 1' } },
      { address: { streetAddress: 'Los Inventos 250' } },
      { address: { streetAddress: ' ' }, name: 'Cuarto en Calle Falsa' },
    ],
  });
  const report = surveyOf(`<script type="application/ld+json">${block}</script>
    <script type="application/ld+json">not json</script>`);

  assert.deepEqual(report.jsonLdKeys, [
    { key: 'about.address.streetAddress', values: 1, pages: 1 },
    { key: 'about.name', values: 1, pages: 1 },
  ]);
  assert.equal(report.streetAddressesFilled, 2);
  assert.equal(report.unreadableJsonLd, 1);
});

test('the printed report holds no page text, not even through class, attribute or key names', () => {
  const block = JSON.stringify({ 'Av. Secreta 9': 'Calle Secreta 9' });
  const report = surveyOf(`
    <article class="card secreta@mail 987654321">
      <span data-test="Av. Secreta 9" data-phone987654321="Av. Secreta 9">Av. Secreta 9</span>
    </article>
    <script type="application/ld+json">${block}</script>`);
  const output = formatAddressSurvey('invented.example', report).join('\n');

  assert.doesNotMatch(output, /secreta|987654321/i);
  assert.match(output, /span\[data-test="\(hidden\)"\]/);
});

test('an empty survey says none', () => {
  const output = formatAddressSurvey('invented.example', surveyOf('<p>nada</p>'));
  assert.equal(output.filter((line) => line === '- (none)').length, 2);
});
