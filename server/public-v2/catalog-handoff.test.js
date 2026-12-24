import assert from 'node:assert/strict';
import test from 'node:test';
import libraries from '../data/libraries.json' with { type: 'json' };
import { catalogHandoffFor } from './catalog-handoff.js';
import { getAllLibraries } from '../services/directory.js';

const book = {
  isbn13: '9781625275868',
  title: 'Your Strategy Needs a Strategy',
  authors: ['Martin Reeves'],
};

test('catalog handoffs use trusted, platform-specific public search routes', () => {
  assert.deepEqual(catalogHandoffFor({
    entry: { platform: 'bc', catalogUrl: 'https://burlingame.bibliocommons.com/' }, book,
  }), {
    catalogUrl: 'https://burlingame.bibliocommons.com/search?query=9781625275868&searchType=keyword',
    catalogLinkKind: 'search',
  });
  assert.deepEqual(catalogHandoffFor({
    entry: { platform: 'aspen', catalogUrl: 'https://discover.cuyahogalibrary.org/' }, book,
  }), {
    catalogUrl: 'https://discover.cuyahogalibrary.org/Search/Results?lookfor=9781625275868&searchIndex=Keyword',
    catalogLinkKind: 'search',
  });
  // Aspen links use the Keyword index for a title and author too, never ISBN or AllFields.
  assert.deepEqual(catalogHandoffFor({
    entry: { platform: 'aspen', catalogUrl: 'https://aspen.greenvillelibrary.org/' }, book: { title: 'Lessons in Chemistry', authors: ['Bonnie Garmus'] },
  }), {
    catalogUrl: 'https://aspen.greenvillelibrary.org/Search/Results?lookfor=Lessons+in+Chemistry+Bonnie+Garmus&searchIndex=Keyword',
    catalogLinkKind: 'search',
  });
  assert.deepEqual(catalogHandoffFor({
    entry: { platform: 'koha', catalogUrl: 'http://118.185.210.241:8001' }, book,
  }), {
    catalogUrl: 'http://118.185.210.241:8001/cgi-bin/koha/opac-search.pl?idx=nb&q=9781625275868',
    catalogLinkKind: 'search',
  });
});

test('catalog handoffs fall back to the trusted catalog home when no route is proven', () => {
  assert.deepEqual(catalogHandoffFor({
    entry: { platform: 'vega', catalogUrl: 'https://borrow.nypl.org/' }, book,
  }), {
    catalogUrl: 'https://borrow.nypl.org/',
    catalogLinkKind: 'catalog',
  });
  assert.equal(catalogHandoffFor({ entry: { catalogUrl: 'javascript:alert(1)' }, book }), null);
  assert.equal(catalogHandoffFor({ entry: { catalogUrl: 'https://user:password@catalog.example/' }, book }), null);
});

test('every directory entry has a browser catalog handoff', () => {
  const missing = libraries.filter((entry) => !catalogHandoffFor({ entry, book }));
  assert.deepEqual(missing, []);
});

test('e-Granthalaya handoff opens the selected member without exposing its anonymous session', () => {
  assert.deepEqual(catalogHandoffFor({ entry: {
    platform: 'egranthalaya', catalogUrl: 'https://eg4.nic.in/OPAC/Default.aspx?CL_NAME=UPLIBRARIES',
    egranthalayaCluster: 'UPLIBRARIES', egranthalayaLibraryCode: 'SCLALD',
  }, book: { isbn13: '9788173711466' } }), {
    catalogUrl: 'https://eg4.nic.in/OPAC/Default.aspx?CL_NAME=UPLIBRARIES&LIB_CODE=SCLALD', catalogLinkKind: 'catalog',
  });
});

test('a Polaris library links its own keyword search for the title and the author\'s family name, never an ISBN', () => {
  const lessons = { isbn13: '9780385547345', title: 'Lessons in Chemistry', authors: ['Bonnie Garmus'] };
  // PowerPAC at the site root (SHARE, Denver, Fairfax).
  assert.deepEqual(catalogHandoffFor({
    entry: { id: 'polaris:x', platform: 'polaris', catalogUrl: 'https://search.illinoisheartland.org/', baseUrl: 'https://search.illinoisheartland.org/', polarisPath: '' }, book: lessons,
  }), {
    catalogUrl: 'https://search.illinoisheartland.org/search/searchresults.aspx?ctx=1.1033.0.0.1&type=Keyword&term=Lessons%20in%20Chemistry%20Garmus&by=KW&sort=RELEVANCE&limit=TOM=*&query=&page=0',
    catalogLinkKind: 'search',
  });
  // PowerPAC's default path, and the site's own context.
  assert.deepEqual(catalogHandoffFor({
    entry: { id: 'polaris:y', platform: 'polaris', catalogUrl: 'https://gcpl.polarislibrary.com/polaris/', baseUrl: 'https://gcpl.polarislibrary.com/', polarisPath: '/polaris', polarisCtx: '3.1033.0.0.6' }, book: lessons,
  }), {
    catalogUrl: 'https://gcpl.polarislibrary.com/polaris/search/searchresults.aspx?ctx=3.1033.0.0.6&type=Keyword&term=Lessons%20in%20Chemistry%20Garmus&by=KW&sort=RELEVANCE&limit=TOM=*&query=&page=0',
    catalogLinkKind: 'search',
  });
  // No path on the entry is PowerPAC's default, as the adapter reads it.
  assert.match(catalogHandoffFor({ entry: { platform: 'polaris', catalogUrl: 'https://gcpl.polarislibrary.com/', baseUrl: 'https://gcpl.polarislibrary.com/' }, book: lessons }).catalogUrl,
    /^https:\/\/gcpl\.polarislibrary\.com\/polaris\/search\/searchresults\.aspx\?/);
  const denver = { platform: 'polaris', catalogUrl: 'https://catalog.denverlibrary.org/', baseUrl: 'https://catalog.denverlibrary.org/', polarisPath: '', polarisCtx: '1.1033.0.0.6' };
  const term = book => new URL(catalogHandoffFor({ entry: denver, book }).catalogUrl).searchParams.get('term');
  // Punctuation is stripped, the subtitle left out, the family name read from either order.
  assert.equal(term({ title: 'Oh, the Places You\'ll Go!', authors: ['Dr. Seuss'] }), 'Oh the Places You\'ll Go Seuss');
  assert.equal(term({ title: 'Wings of Fire: An Autobiography', authors: ['Kalam, A. P. J. Abdul', 'Arun Tiwari'] }), 'Wings of Fire Kalam');
  assert.equal(term({ title: 'Why We Can\'t Wait', authors: ['Martin Luther King Jr.'] }), 'Why We Can\'t Wait King');
  assert.equal(term({ title: '"1984" (a novel)', authors: [] }), '1984 a novel');
  assert.equal(term({ title: 'Cien años de soledad', authors: ['Gabriel García Márquez'] }), 'Cien años de soledad Márquez');
  // Never the ISBN, with a title or without: a book known only by ISBN gets the catalog's front page.
  for (const book of [lessons, { isbn13: '9780385547345' }, { isbn13: '9780385547345', title: 'ISBN 9780385547345' }, { title: '9780385547345' }, undefined]) {
    const handoff = catalogHandoffFor({ entry: denver, book });
    assert.ok(!handoff.catalogUrl.includes('9780385547345'), JSON.stringify(book));
    if (book !== lessons) assert.deepEqual(handoff, { catalogUrl: 'https://catalog.denverlibrary.org/', catalogLinkKind: 'catalog' });
  }
  // An entry the adapter could not use, or whose search would leave its catalog's origin: the front page.
  for (const bad of [{ polarisPath: '/Polaris' }, { polarisCtx: '1&x=1' }, { baseUrl: 'https://elsewhere.example/' }, { baseUrl: 'http://catalog.denverlibrary.org/' }]) {
    assert.deepEqual(catalogHandoffFor({ entry: { ...denver, ...bad }, book: lessons }), { catalogUrl: 'https://catalog.denverlibrary.org/', catalogLinkKind: 'catalog' }, JSON.stringify(bad));
  }
  // Every Polaris entry in the directory: a search on its own origin.
  const polaris = getAllLibraries().filter(entry => entry.platform === 'polaris');
  assert.ok(polaris.length > 300);
  for (const entry of polaris) {
    const handoff = catalogHandoffFor({ entry, book: lessons });
    assert.equal(handoff.catalogLinkKind, 'search', entry.id);
    assert.equal(new URL(handoff.catalogUrl).origin, new URL(entry.baseUrl).origin, entry.id);
    assert.ok(new URL(handoff.catalogUrl).pathname === `${entry.polarisPath ?? '/polaris'}/search/searchresults.aspx`, entry.id);
  }
});

test('TLC and Apollo have no search a browser can open: the catalog\'s front page', () => {
  const lessons = { isbn13: '9780385547345', title: 'Lessons in Chemistry', authors: ['Bonnie Garmus'] };
  assert.deepEqual(catalogHandoffFor({ entry: { platform: 'tlc', catalogUrl: 'https://ls2pac.lapl.org/', baseUrl: 'https://ls2pac.lapl.org/', tlcConfig: 'LAPL' }, book: lessons }),
    { catalogUrl: 'https://ls2pac.lapl.org/', catalogLinkKind: 'catalog' });
  assert.deepEqual(catalogHandoffFor({ entry: { platform: 'apollo', catalogUrl: 'https://cllibrary.biblionix.com/catalog/', baseUrl: 'https://cllibrary.biblionix.com/' }, book: lessons }),
    { catalogUrl: 'https://cllibrary.biblionix.com/catalog/', catalogLinkKind: 'catalog' });
  for (const entry of getAllLibraries().filter(item => ['tlc', 'apollo'].includes(item.platform))) {
    assert.deepEqual(catalogHandoffFor({ entry, book: lessons }), { catalogUrl: new URL(entry.catalogUrl).toString(), catalogLinkKind: 'catalog' }, entry.id);
  }
});
