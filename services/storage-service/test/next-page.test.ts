import assert from 'node:assert/strict';
import { test } from 'node:test';
import { hasNextPage, isFirstPageAddress, isPageOfSearch } from '../src/services/next-page';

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

test('finds the next page in a pager whose links have no page number', () => {
  const button = (name: string) => `<a data-qa="${name}" href="/buscar/inventado">3</a>`;

  for (const name of ['PAGING_3', 'PAGING_10', 'PAGING_NEXT']) {
    assert.equal(hasNextPage(button(name), PAGE_2, 2, 'page'), true, name);
  }
  for (const name of ['PAGING_1', 'PAGING_2', 'PAGING_PREVIOUS']) {
    assert.equal(hasNextPage(button(name), PAGE_2, 2, 'page'), false, name);
  }
});

test('finds the next page of the Properati and Roomver searches', () => {
  const searches = [
    ['https://www.properati.com.pe/s/miraflores/alquiler', '/s/miraflores/alquiler/2', '/s/miraflores/alquiler/{{page}}'],
    ['https://www.roomver.com/distrito/lince/', '/distrito/lince/page/2/', '/distrito/lince/page/{{page}}/'],
  ];

  for (const [search, second, pageParam] of searches) assert.equal(hasNextPage(linkTo(second), search, 1, pageParam), true, search);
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

const IN_PATH = '/search-pagina-{{page}}.html';
const SEARCH = 'https://listings.example.test/search.html';

test('finds a higher page number in the path of a link', () => {
  const second = 'https://listings.example.test/search-pagina-2.html';

  assert.equal(hasNextPage(linkTo('/search-pagina-2.html'), SEARCH, 1, IN_PATH), true);
  assert.equal(hasNextPage(linkTo('search-pagina-10.html?order=new'), second, 2, IN_PATH), true);
  assert.equal(hasNextPage(linkTo('/rooms/page/3'), 'https://listings.example.test/rooms/', 1, '/rooms/page/{{page}}/'), true);
});

test('any other path is not a next page', () => {
  const others = [
    '/search.html?page=3',
    '/search-pagina-2.html',
    '/search-pagina-last.html',
    '/search-pagina-3-q-garden.html',
    '/other-pagina-3.html',
    'https://other.example.test/search-pagina-3.html',
  ];

  for (const href of others) {
    assert.equal(hasNextPage(linkTo(href), 'https://listings.example.test/search-pagina-2.html', 2, IN_PATH), false, href);
  }
});

test('a page parameter that keeps a filter in its query still reads the page number in the path', () => {
  const search = 'https://listings.example.test/rooms?kind=home';
  const pageParam = '/rooms/{{page}}?kind=home';
  const second = 'https://listings.example.test/rooms/2?kind=home';

  assert.equal(hasNextPage(linkTo('/rooms/2?kind=home'), search, 1, pageParam), true);
  assert.equal(isPageOfSearch(second, search, pageParam), true);
  assert.equal(isFirstPageAddress(second, pageParam), false);
});

test('a page belongs to the search by the same path or by a page number in it', () => {
  const at = (path: string) => `https://listings.example.test${path}`;

  for (const path of ['/search.html', '/search.html?page=2', '/search-pagina-7.html']) {
    assert.equal(isPageOfSearch(at(path), SEARCH, IN_PATH), true, path);
  }
  for (const path of ['/', '/search-pagina-.html', '/search-pagina-2-q-garden.html', '/other.html']) {
    assert.equal(isPageOfSearch(at(path), SEARCH, IN_PATH), false, path);
  }
  assert.equal(isPageOfSearch(at('/rooms'), at('/rooms/'), 'page'), true);
  assert.equal(isPageOfSearch(at('/rooms/2'), at('/rooms'), 'page'), false);
});
