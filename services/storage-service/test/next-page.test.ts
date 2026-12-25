import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hasNextPage } from '../src/services/next-page';

const PAGE_2 = 'https://listings.example.test/search?page=2';
const linkTo = (href: string) => `<a href="${href}">3</a>`;

test('finds the next page by its rel, with or without a page parameter', () => {
  for (const html of ['<link rel="next" href="/x">', '<a rel="nofollow next" href="/x">Siguiente</a>']) {
    assert.equal(hasNextPage(html, PAGE_2, 2, 'page'), true);
    assert.equal(hasNextPage(html, PAGE_2, 2), true);
  }
});

test('finds a link of the same search to a higher page number', () => {
  for (const href of ['?page=3', '/search?order=new&page=10', 'https://listings.example.test/search?page=3']) {
    assert.equal(hasNextPage(linkTo(href), PAGE_2, 2, 'page'), true, href);
  }
});

test('any other link is not a next page', () => {
  const others = [
    '?page=1',
    '?page=2',
    '?page=last',
    '?offset=3',
    '/other-search?page=3',
    'https://other.example.test/search?page=3',
    'https://[broken?page=3',
    'javascript:void(0)',
  ];

  for (const href of others) assert.equal(hasNextPage(linkTo(href), PAGE_2, 2, 'page'), false, href);
  assert.equal(hasNextPage('<a>3</a>', PAGE_2, 2, 'page'), false);
});

test('without a page parameter, any higher whole number in a link of the same search is a next page', () => {
  const first = 'https://listings.example.test/search';

  for (const href of ['?page=2', '?order=new&offset=20', '/search?p=2']) {
    assert.equal(hasNextPage(linkTo(href), first, 1), true, href);
  }
  for (const href of ['/search', '?page=1', '?order=new', '?area=1.5', '/other-search?page=2']) {
    assert.equal(hasNextPage(linkTo(href), first, 1), false, href);
  }
});
