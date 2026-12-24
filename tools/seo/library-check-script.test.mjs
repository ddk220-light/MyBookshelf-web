import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import { JSDOM } from 'jsdom';
import { installLibraryChecks, libraryCheckScriptSource } from './library-check-script.mjs';
import { CHECK_OFF_NOTE, OFF_WORDS, OWN_CATALOG_TEXT, OWN_SEARCH_TEXT, checkSection, ownCatalogLink } from './check-pages.mjs';
import { catalogueSpelling } from './shelf-pages.mjs';
import { checkPages, indiaCheckPages, ownCatalogSearch } from './build-pages.mjs';
import { getAllLibraries } from '../../server/services/directory.js';
import { catalogHandoffFor } from '../../server/public-v2/catalog-handoff.js';

// A library page's "Popular books" section when the library's catalog does
// not let the app check: the buttons give way to links to the library's own
// catalog. A small page of three books, in a DOM, with a fetch the test
// answers by hand: no network, no catalog.
const escape = value => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const BOOKS = [
  { bookKey: 'v1:openlibrary:OL1W', title: 'Lessons in Chemistry', author: 'Bonnie Garmus', coverId: '1' },
  { bookKey: 'v1:openlibrary:OL2W', title: 'Oh, the Places You\'ll Go!', author: 'Dr. Seuss', coverId: '2' },
  { bookKey: 'v1:openlibrary:OL3W', title: 'Pedro Páramo', author: 'Juan Rulfo', coverId: '3' },
];
const polarisEntry = { id: 'polaris:test-walled', platform: 'polaris', catalogUrl: 'https://catalog.walled.example/', baseUrl: 'https://catalog.walled.example/', polarisPath: '' };
const tlcEntry = { id: 'tlc:test-walled', platform: 'tlc', catalogUrl: 'https://tlc.walled.example/', baseUrl: 'https://tlc.walled.example/' };
const rowFor = (entry, extra = {}) => ({ id: entry.id, books: BOOKS,
  library: { id: entry.id, name: 'Walled Public Library', country: 'US', catalogUrl: entry.catalogUrl, selectionPath: '/select/walled-public-library', ...extra } });
const sectionFor = (entry, options = {}) => checkSection(rowFor(entry, options.library), { escape, ownSearch: ownCatalogSearch([entry]), ...options.section });
const settle = () => new Promise(resolve => setTimeout(resolve, 5));
// A reader going to use a link: a press, a tap, the keyboard's focus or a click.
const use = (view, link, how = 'pointerdown') => { link.dispatchEvent(new view.window.Event(how)); return link.getAttribute('href'); };

// `status`: the reply to the page's one question about its library (an
// object, 'error' for a failed request, or a function of the fetch call).
function page(html, status = { checkable: true, reason: null }) {
  const dom = new JSDOM(`<!doctype html><html><body>${html}</body></html>`, { url: 'https://mybookshelf.example/libraries/walled-public-library' });
  const { window } = dom, doc = window.document;
  const checks = [], asked = [];
  window.fetch = (url, options) => {
    if (String(url).startsWith('/api/v2/libraries/check-status')) {
      asked.push({ url: String(url), options });
      if (status === 'error') return Promise.reject(new window.TypeError('offline'));
      return Promise.resolve(typeof status === 'function' ? status() : { ok: true, json: async () => status });
    }
    return new Promise(resolve => { checks.push({ url: String(url), body: JSON.parse(options.body), reply: body => resolve({ ok: true, json: async () => body }) }); });
  };
  const rows = () => [...doc.querySelectorAll('[data-book-key]')];
  return { window, doc, checks, asked, rows,
    install: async () => { const count = installLibraryChecks(window, doc); await settle(); return count; },
    buttons: () => rows().map(row => row.querySelector('[data-check]')),
    links: () => rows().map(row => row.querySelector('[data-own-search]')),
    note: () => doc.querySelector('[data-check-off]'), all: () => doc.querySelector('[data-check-all]'),
    answer: row => row.querySelector('[data-check-answer]').textContent };
}
const SEARCH = term => `https://catalog.walled.example/search/searchresults.aspx?ctx=1.1033.0.0.1&type=Keyword&term=${term}&by=KW&sort=RELEVANCE&limit=TOM=*&query=&page=0`;

test('a library that cannot be checked: the buttons and "Check all" are hidden, each book links the library\'s own catalog, and the note says why', async () => {
  // With the page's other words about checking, outside the section (build-pages.mjs).
  const elsewhere = `<p id="can"><span data-check-intro data-off="${escape(OFF_WORDS.canCheck)}">Check whether this library has a book: MyBookshelf searches the library’s own catalog when you open a book in the app or tap “Check” here.</span></p><p id="trust">Choose this library in the app, find a book<span data-check-intro data-off="">, and open the book for a fresh catalog check</span>. Save it to your reading shelf for later.</p>`;
  const view = page(sectionFor(polarisEntry) + elsewhere, { checkable: false, reason: 'blocked' });
  // As the HTML is, before any script: buttons, links and note all hidden, the links the catalog's front page.
  assert.ok(view.buttons().every(button => button.hidden) && view.links().every(link => link.hidden) && view.note().hidden && view.all().hidden);
  assert.deepEqual(view.links().map(link => link.getAttribute('href')), Array(3).fill('https://catalog.walled.example/'));
  assert.equal(await view.install(), 1);
  // Asked once: the library's ID, no cookie, no book.
  assert.deepEqual(view.asked.map(call => [call.url, call.options.method, call.options.credentials, call.options.body]),
    [['/api/v2/libraries/check-status?libraryId=polaris%3Atest-walled', 'GET', 'omit', undefined]]);
  assert.ok(view.buttons().every(button => button.hidden), 'no button that cannot work');
  assert.equal(view.all().hidden, true);
  assert.equal(view.note().hidden, false);
  assert.equal(view.note().textContent, 'We can’t check this library’s catalog for you right now. Use the link under each book.');
  // Each book: a keyword search of the library's own catalog for its title and its author's family name,
  // made the link's address only when the reader goes to use it (a press, the keyboard's focus, a click).
  assert.ok(view.links().every(link => !link.hidden));
  assert.deepEqual(view.links().map(link => link.getAttribute('href')), Array(3).fill('https://catalog.walled.example/'));
  assert.deepEqual(view.links().map((link, index) => use(view, link, ['pointerdown', 'focus', 'click'][index])),
    [SEARCH('Lessons%20in%20Chemistry%20Garmus'), SEARCH('Oh%20the%20Places%20You%27ll%20Go%20Seuss'), SEARCH('Pedro%20P%C3%A1ramo%20Rulfo')]);
  assert.deepEqual(view.links().map(link => link.textContent),
    ['Search for this book in the library’s catalog ↗: Lessons in Chemistry', 'Search for this book in the library’s catalog ↗: Oh, the Places You\'ll Go!', 'Search for this book in the library’s catalog ↗: Pedro Páramo']);
  assert.ok(view.links().every(link => link.querySelector('.sr-only')), 'the book\'s title is for screen readers only');
  // The note comes after the list (showing it moves no book) and stays out of search snippets.
  assert.ok(!view.note().hasAttribute('data-nosnippet') && view.note().firstElementChild.matches('span[data-nosnippet]'));
  assert.equal(view.note().previousElementSibling, view.doc.querySelector('.check-list'));
  // The app link stays, but no longer promises a check; nor do the words above the list.
  assert.deepEqual(view.rows().map(row => row.querySelector('a[href^="/select/"]').textContent),
    ['Save to your shelf: Lessons in Chemistry\u00a0→', 'Save to your shelf: Oh, the Places You\'ll Go!\u00a0→', 'Save to your shelf: Pedro Páramo\u00a0→']);
  assert.ok(view.rows().every(row => row.querySelector('a[href^="/select/"] .sr-only')));
  // Words are changed in place, never hidden above the list: the heading keeps its length, the first paragraph its honest sentence.
  assert.equal(view.doc.querySelector('h2').textContent, 'Popular books: search this library’s catalog');
  const intro = view.doc.querySelector('h2').nextElementSibling;
  assert.equal(intro.hidden, false);
  assert.equal(intro.textContent, `Three books that are popular in US public libraries. They are books to check, not books known to be in Walled Public Library. ${OFF_WORDS.intro}`);
  assert.ok([...view.doc.querySelectorAll('[data-check-intro]')].every(node => !node.hidden));
  assert.ok(Math.abs(OFF_WORDS.intro.length - 'When you tap “Check”, MyBookshelf searches the library’s own catalog for that book once, right then. Nothing is checked before you tap, and no answer is kept.'.length) < 40);
  const visible = view.doc.querySelector('[data-library-check]').cloneNode(true);
  for (const node of [...visible.querySelectorAll('[hidden]')]) node.remove();
  const shown = visible.textContent;
  assert.ok(!/“Check”|\btap\b|check looks|When you|Check in the app|Check at |Check all/i.test(shown.replace(view.note().textContent, '')), shown);
  assert.ok(shown.includes(OFF_WORDS.note));
  assert.match(shown, /Covers from Open Library\./);
  assert.equal(view.doc.getElementById('can').textContent, OFF_WORDS.canCheck);
  assert.equal(view.doc.getElementById('trust').textContent, 'Choose this library in the app, find a book. Save it to your reading shelf for later.');
  // No check was ever sent; a click on a hidden button asks nothing.
  view.buttons()[0].click();
  view.all().click();
  await settle();
  assert.equal(view.checks.length, 0);
  view.window.close();
});

test('a catalog with no search address: the link opens the library\'s catalog', async () => {
  const view = page(sectionFor(tlcEntry), { checkable: false, reason: 'blocked' });
  await view.install();
  assert.deepEqual(view.links().map(link => [link.hidden, link.getAttribute('href'), link.firstChild.textContent]), Array(3).fill([false, 'https://tlc.walled.example/', 'Open the library’s catalog ↗']));
  assert.ok(view.buttons().every(button => button.hidden) && !view.note().hidden);
  view.window.close();
});

test('a library that can be checked keeps its buttons; the first answer that the catalog does not let the app check converts the rest', async () => {
  const view = page(sectionFor(polarisEntry));
  await view.install();
  assert.ok(view.buttons().every(button => !button.hidden) && view.links().every(link => link.hidden) && view.note().hidden && !view.all().hidden);
  // An answer about this book alone, or a passing failure, changes nothing else.
  view.buttons()[2].click();
  await settle();
  view.checks[0].reply({ answer: 'unknown', reason: 'timeout' });
  await settle();
  view.buttons()[2].click();
  await settle();
  view.checks[1].reply({ answer: 'unknown', reason: 'unsupported' });
  await settle();
  view.buttons()[1].click();
  await settle();
  view.checks[2].reply({ answer: 'not_found' });
  await settle();
  assert.equal(view.buttons()[2].hidden, true, 'no Check again for this book');
  assert.ok(!view.buttons()[0].hidden && !view.buttons()[1].hidden && view.links().every(link => link.hidden) && view.note().hidden && !view.all().hidden);
  // "Check all": the first book is refused. The books still waiting are not asked for.
  view.all().click();
  await settle();
  assert.equal(view.checks.length, 4);
  view.checks[3].reply({ answer: 'unknown', reason: 'blocked', catalogUrl: 'https://catalog.walled.example/', catalogLinkKind: 'catalog' });
  await settle();
  await settle();
  assert.equal(view.checks.length, 4, 'the catalog is not asked again');
  assert.match(view.answer(view.rows()[0]), /^Couldn’t check right now.*This library does not allow outside checks of its catalog\. This does not mean the book is missing\./);
  assert.ok(view.buttons().every(button => button.hidden), 'no Check again for a library that does not allow checks, on any book');
  assert.ok(view.links().every(link => !link.hidden && /^https:\/\/catalog\.walled\.example\/search\/searchresults\.aspx\?/.test(use(view, link))));
  assert.equal(view.all().hidden, true);
  assert.equal(view.note().hidden, false);
  assert.equal(view.doc.querySelector('[data-check-progress]').textContent, '');
  // A book that was waiting its turn shows no stale "Waiting to check"; an answer already given stays.
  assert.equal(view.answer(view.rows()[1]), '');
  assert.match(view.answer(view.rows()[2]), /^Couldn’t check right now.*for this book yet/);
  view.window.close();

  // An entry the app cannot use converts the page the same way; a busy or slow catalog does not, nor does one answer the app could not read.
  for (const [reason, converts] of [['configuration', true], ['blocked', true], ['unrecognized', false], ['unsupported', false], ['timeout', false], ['unavailable', false], ['busy', false], ['details', false]]) {
    const next = page(sectionFor(polarisEntry));
    await next.install();
    next.buttons()[0].click();
    await settle();
    next.checks[0].reply({ answer: 'unknown', reason });
    await settle();
    assert.equal(next.links().every(link => !link.hidden) && next.buttons().every(button => button.hidden) && !next.note().hidden && next.all().hidden, converts, reason);
    if (!converts) assert.ok(next.links().slice(1).every(link => link.hidden) && next.note().hidden && !next.buttons()[1].hidden && !next.all().hidden, reason);
    next.window.close();
  }
});

test('an answer the app could not read gives that book its own link; two in a row from a catalog that has answered nothing convert the page', async () => {
  const unread = { answer: 'unknown', reason: 'unrecognized', catalogUrl: 'https://catalog.walled.example/', catalogLinkKind: 'catalog' };
  const tap = async (view, index, reply) => { view.buttons()[index].click(); await settle(); view.checks.at(-1).reply(reply); await settle(); };
  const view = page(sectionFor(polarisEntry));
  await view.install();
  await tap(view, 0, unread);
  // That row alone: its own search link in place of its button, and no second "Open catalog" in its answer.
  assert.deepEqual(view.links().map(link => link.hidden), [false, true, true]);
  assert.equal(use(view, view.links()[0]), SEARCH('Lessons%20in%20Chemistry%20Garmus'));
  assert.deepEqual(view.buttons().map(button => button.hidden), [true, false, false]);
  assert.equal(view.rows()[0].querySelector('.check-catalog'), null);
  assert.match(view.answer(view.rows()[0]), /^Couldn’t check right now/);
  assert.ok(view.note().hidden && !view.all().hidden);
  assert.equal(view.rows()[1].querySelector('a[href^="/select/"]').firstChild.textContent, 'Check in the app');
  assert.equal(view.doc.querySelector('h2').textContent, 'Popular books: check this library’s catalog');
  assert.match(view.doc.querySelector('h2').nextElementSibling.textContent, /When you tap “Check”/);
  // The second in a row, with no answer from the catalog in this page view: the page gives way.
  await tap(view, 1, unread);
  assert.ok(view.links().every(link => !link.hidden) && view.buttons().every(button => button.hidden) && !view.note().hidden && view.all().hidden);
  view.window.close();

  // A catalog that has answered in this page view is never switched off by answers it gave that the app could not read.
  const answering = page(sectionFor(polarisEntry));
  await answering.install();
  await tap(answering, 0, { answer: 'found' });
  await tap(answering, 1, unread);
  await tap(answering, 2, unread);
  assert.deepEqual(answering.links().map(link => link.hidden), [true, false, false]);
  assert.ok(answering.note().hidden && !answering.all().hidden && !answering.buttons()[0].hidden);
  answering.window.close();

  // Not in a row: another kind of answer between them starts the count again.
  const apart = page(sectionFor(polarisEntry));
  await apart.install();
  await tap(apart, 0, unread);
  await tap(apart, 1, { answer: 'unknown', reason: 'timeout' });
  await tap(apart, 2, unread);
  assert.deepEqual(apart.links().map(link => link.hidden), [false, true, false]);
  assert.ok(apart.note().hidden && !apart.all().hidden && !apart.buttons()[1].hidden);
  apart.window.close();

  // During "Check all": the count of checks that were never made is cleared when the page gives way.
  const all = page(sectionFor(polarisEntry));
  await all.install();
  all.all().click();
  await settle();
  assert.equal(all.doc.querySelector('[data-check-progress]').textContent, 'Checking 1 of 3…');
  all.checks[0].reply(unread);
  await settle();
  all.checks[1].reply(unread);
  await settle();
  await settle();
  assert.equal(all.checks.length, 2, 'the third book is not asked for');
  assert.equal(all.doc.querySelector('[data-check-progress]').textContent, '');
  assert.ok(all.links().every(link => !link.hidden) && all.all().hidden);
  all.window.close();
});

test('a row without its own link keeps a working button after the page gives way', async () => {
  // The second book has no link in the HTML.
  let seen = 0;
  const html = sectionFor(polarisEntry).replace(/<a class="check-own"[^>]*>.*?<\/a>/g, match => ((seen += 1) === 2 ? '' : match));
  const view = page(html, { checkable: false });
  await view.install();
  assert.deepEqual(view.buttons().map(button => button.hidden), [true, false, true]);
  assert.deepEqual(view.rows().map(row => row.querySelector('a[href^="/select/"]').firstChild.textContent), ['Save to your shelf', 'Check in the app', 'Save to your shelf']);
  // The note points to the links that are there; the words about "Check" stay, since one button still works.
  assert.equal(view.note().hidden, false);
  assert.equal(view.doc.querySelector('h2').textContent, 'Popular books: check this library’s catalog');
  assert.ok([...view.doc.querySelectorAll('[data-check-intro]')].every(node => !node.hidden));
  view.buttons()[1].click();
  await settle();
  assert.equal(view.checks.length, 1);
  assert.equal(view.checks[0].body.bookKey, 'v1:openlibrary:OL2W');
  view.checks[0].reply({ answer: 'unknown', reason: 'blocked' });
  await settle();
  assert.match(view.answer(view.rows()[1]), /^Couldn’t check right now/);
  view.window.close();
});

test('a check in flight when the page gives way does not bring "Check again" back on a row with its own link', async () => {
  for (const reply of [{ answer: 'unknown', reason: 'timeout' }, { answer: 'not_found' }]) {
    // The status is slow: the buttons are shown after the wait, a book is tapped, and only then the page learns it cannot check.
    let answer;
    const view = page(sectionFor(polarisEntry), () => new Promise(resolve => { answer = resolve; }));
    const timers = [];
    view.window.setTimeout = task => { timers.push(task); return 0; };
    await view.install();
    timers[0]();
    view.buttons()[0].click();
    await settle();
    assert.equal(view.checks.length, 1);
    answer({ ok: true, json: async () => ({ checkable: false }) });
    await settle();
    assert.ok(view.buttons().every(button => button.hidden) && view.links().every(link => !link.hidden));
    // The check's answer arrives: it is shown, beside the row's link, with no "Check again".
    view.checks[0].reply(reply);
    await settle();
    assert.equal(view.rows()[0].getAttribute('data-answer'), reply.answer);
    assert.match(view.answer(view.rows()[0]), reply.answer === 'not_found' ? /^Not found in the catalog/ : /^Couldn’t check right now/);
    assert.equal(view.buttons()[0].hidden, true, reply.answer);
    assert.equal(view.links()[0].hidden, false);
    view.window.close();
  }
});

test('"Check all" stops at a catalog that is not answering, and leaves the rest to tap', async () => {
  const progress = view => view.doc.querySelector('[data-check-progress]').textContent;
  // One answer that the catalog is not answering, or was too slow: the rest of the run is not sent.
  for (const reason of ['unavailable', 'timeout']) {
    const view = page(sectionFor(polarisEntry));
    await view.install();
    view.all().click();
    await settle();
    view.checks[0].reply({ answer: 'unknown', reason });
    await settle();
    await settle();
    assert.equal(view.checks.length, 1, reason);
    assert.equal(progress(view), 'Stopped after 1 of 3: the library’s catalog is not answering. Tap a book to check it later.');
    // The books not sent are as they were: no stale "Waiting to check", a button to tap, and the page has not given way.
    assert.deepEqual(view.rows().slice(1).map(row => [view.answer(row), row.getAttribute('data-state'), row.querySelector('[data-check]').disabled, row.querySelector('[data-check]').hidden]), Array(2).fill(['', null, false, false]));
    assert.ok(view.links().every(link => link.hidden) && view.note().hidden && !view.all().hidden && !view.all().disabled);
    view.buttons()[1].click();
    await settle();
    assert.equal(view.checks.length, 2, 'a tap still checks');
    view.window.close();
  }
  // Two checks in a row without an answer, of any kind: the same.
  const twice = page(sectionFor(polarisEntry));
  await twice.install();
  twice.all().click();
  await settle();
  twice.checks[0].reply({ answer: 'unknown', reason: 'busy' });
  await settle();
  assert.equal(twice.checks.length, 2);
  twice.checks[1].reply({ answer: 'unknown' });
  await settle();
  await settle();
  assert.equal(twice.checks.length, 2);
  assert.equal(progress(twice), 'Stopped after 2 of 3: the library’s catalog is not answering. Tap a book to check it later.');
  twice.window.close();
  // An answer between two misses starts the count again, and the run finishes.
  const apart = page(sectionFor(polarisEntry));
  await apart.install();
  apart.all().click();
  await settle();
  for (const reply of [{ answer: 'unknown', reason: 'busy' }, { answer: 'not_found' }, { answer: 'unknown', reason: 'details' }]) {
    apart.checks.at(-1).reply(reply);
    await settle();
    await settle();
  }
  assert.equal(apart.checks.length, 3);
  assert.equal(progress(apart), 'Checked 3 books.');
  apart.window.close();
});

test('the buttons wait for the status, but never longer than 0.8 s', async () => {
  let answer;
  const view = page(sectionFor(polarisEntry), () => new Promise(resolve => { answer = resolve; }));
  const timers = [];
  const setTimeout = view.window.setTimeout.bind(view.window);
  view.window.setTimeout = (task, ms) => { timers.push({ task, ms }); return setTimeout(() => {}, 0); };
  await view.install();
  // Nothing flashes while the status is on its way: the buttons hold their room, unseen (site.css), until the section is ready.
  assert.ok(view.buttons().every(button => button.hidden) && view.all().hidden);
  const section = view.doc.querySelector('[data-library-check]');
  assert.equal(section.hasAttribute('data-check-ready'), false);
  assert.ok(fs.readFileSync(new URL('../../client/public-app/site.css', import.meta.url), 'utf8')
    .includes('.check-section:not([data-check-ready]) [data-check][hidden], .check-section:not([data-check-ready]) [data-check-all][hidden] { display: inline-flex !important; visibility: hidden; }'));
  assert.deepEqual(timers.map(timer => timer.ms), [800]);
  // The wait is over: the buttons are shown, and a late "not checkable" still gives way to the links.
  timers[0].task();
  assert.ok(view.buttons().every(button => !button.hidden) && !view.all().hidden);
  assert.equal(section.hasAttribute('data-check-ready'), true);
  answer({ ok: true, json: async () => ({ checkable: false }) });
  await settle();
  assert.ok(view.buttons().every(button => button.hidden) && view.all().hidden && view.links().every(link => !link.hidden));
  view.window.close();
});

test('a status that cannot be read changes nothing', async () => {
  const unreadable = ['error', () => ({ ok: false, json: async () => ({ checkable: false }) }), () => ({ ok: true, json: async () => { throw new Error('not JSON'); } }),
    null, {}, { checkable: 'false' }, { checkable: 0 }, { reason: 'blocked' }, 'nonsense', () => null];
  for (const status of unreadable) {
    const view = page(sectionFor(polarisEntry), status);
    assert.equal(await view.install(), 1);
    assert.equal(view.asked.length, 1);
    assert.ok(view.buttons().every(button => !button.hidden) && !view.all().hidden, 'the buttons stay');
    assert.ok(view.links().every(link => link.hidden && link.getAttribute('href') === 'https://catalog.walled.example/') && view.note().hidden, 'no link or note is shown');
    // And a tap still checks.
    view.buttons()[0].click();
    await settle();
    assert.equal(view.checks.length, 1);
    view.window.close();
  }
});

test('the link is only ever on the library\'s own catalog; a library without a catalog address keeps its buttons', async () => {
  // A search address on another origin is never made the link's address.
  // The page carries the search's path and query only, never a whole address.
  assert.match(sectionFor(polarisEntry), /data-own-search="search\/searchresults\.aspx\?ctx=/);
  const withSearch = value => sectionFor(polarisEntry).replace(/data-own-search="[^"]*"/g, `data-own-search="${value}"`);
  for (const html of ['https://elsewhere.example/search?term=x', '//elsewhere.example/search?term=x', '/search?term=x', '\\\\elsewhere.example/x', 'javascript:alert(1)', 'https:elsewhere.example', ''].map(withSearch)) {
    const view = page(html, { checkable: false, reason: 'blocked' });
    await view.install();
    assert.deepEqual(view.links().map(link => [link.hidden, link.getAttribute('href'), link.firstChild.textContent]), Array(3).fill([false, 'https://catalog.walled.example/', 'Open the library’s catalog ↗']));
    view.window.close();
  }
  // No catalog address in the directory: no link in the HTML, so the buttons and "Check all" stay and no note promises a link.
  const bare = checkSection(rowFor(polarisEntry, { catalogUrl: undefined }), { escape, ownSearch: ownCatalogSearch([polarisEntry]) });
  assert.ok(!bare.includes('data-own-search'));
  const view = page(bare, { checkable: false, reason: 'blocked' });
  await view.install();
  assert.ok(view.buttons().every(button => !button.hidden) && !view.all().hidden && view.note().hidden);
  view.window.close();
  // The handoff's link is used only on the library's own catalog origin.
  const row = rowFor(polarisEntry), book = BOOKS[0];
  assert.deepEqual(ownCatalogLink(row, book, () => ({ catalogUrl: 'https://elsewhere.example/search?term=x', catalogLinkKind: 'search' })), { href: 'https://catalog.walled.example/', search: null });
  assert.deepEqual(ownCatalogLink(row, book, () => ({ catalogUrl: 'https://catalog.walled.example/find?term=x#top', catalogLinkKind: 'search' })), { href: 'https://catalog.walled.example/', search: null });
  assert.deepEqual(ownCatalogLink(row, book, () => ({ catalogUrl: 'https://catalog.walled.example/find?term=x', catalogLinkKind: 'search' })), { href: 'https://catalog.walled.example/', search: 'find?term=x' });
  assert.deepEqual(ownCatalogLink(row, book, () => ({ catalogUrl: 'https://catalog.walled.example/member?LIB=1', catalogLinkKind: 'catalog' })), { href: 'https://catalog.walled.example/member?LIB=1', search: null });
  assert.deepEqual(ownCatalogLink(row, book, () => null), { href: 'https://catalog.walled.example/', search: null });
  assert.deepEqual(ownCatalogLink(row, book), { href: 'https://catalog.walled.example/', search: null });
  assert.equal(ownCatalogLink({ library: {} }, book, () => ({ catalogUrl: 'https://catalog.walled.example/', catalogLinkKind: 'catalog' })), null);
});

test('the words: plain English, and "catalogue" on an Indian page', async () => {
  assert.equal(CHECK_OFF_NOTE, 'We can’t check this library’s catalog for you right now. Use the link under each book.');
  assert.equal(OWN_SEARCH_TEXT, 'Search for this book in the library’s catalog ↗');
  assert.equal(OWN_CATALOG_TEXT, 'Open the library’s catalog ↗');
  // The script's own words are the page's (the script file is built from the function's source).
  assert.ok(libraryCheckScriptSource().includes(OWN_SEARCH_TEXT));
  const koha = { id: 'koha:test-in', platform: 'koha', catalogUrl: 'https://opac.example.ac.in/', baseUrl: 'https://opac.example.ac.in/' };
  const html = catalogueSpelling(checkSection(rowFor(koha, { country: 'IN' }), { escape, ownSearch: ownCatalogSearch([koha]) }));
  const view = page(html, { checkable: false, reason: 'blocked' });
  await view.install();
  assert.equal(view.note().textContent, 'We can’t check this library’s catalogue for you right now. Use the link under each book.');
  assert.deepEqual(view.links().map(link => link.firstChild.textContent), Array(3).fill('Search for this book in the library’s catalogue ↗'));
  assert.equal(use(view, view.links()[0]), 'https://opac.example.ac.in/cgi-bin/koha/opac-search.pl?idx=kw&q=Lessons+in+Chemistry+Bonnie+Garmus');
  assert.equal(view.doc.querySelector('h2').textContent, 'Popular books: search this library’s catalogue');
  assert.match(view.doc.querySelector('h2').nextElementSibling.textContent, /can’t check this library’s catalogue for you right now, so each book has a link to search the library’s own catalogue yourself\./);
  // English only: nothing in Tamil or Hindi script in the section or the script.
  assert.ok(!/[ऀ-ॿ஀-௿]/.test(html + libraryCheckScriptSource()));
  view.window.close();
});

test('every row of every library page carries a link on the entry\'s own catalog origin, and no page links a search', () => {
  const entries = new Map(getAllLibraries().map(entry => [entry.id, entry]));
  const ownSearch = ownCatalogSearch();
  const rows = [...checkPages().libraries, ...indiaCheckPages().libraries];
  assert.ok(rows.length > 500, `${rows.length} pages`);
  const kinds = { search: 0, catalog: 0 }, platforms = new Set();
  for (const row of rows) {
    const entry = entries.get(row.id);
    const route = entry.alternateCatalogs?.find(item => item.preferForLookup) || entry;
    const origin = new URL(route.catalogUrl || entry.catalogUrl).origin;
    const html = checkSection(row, { escape, ownSearch });
    const links = [...html.matchAll(/<a class="check-own" data-own-search="([^"]*)" href="([^"]*)" rel="nofollow" hidden>([^<]*)<span class="sr-only">/g)];
    assert.equal(links.length, row.books.length, row.id);
    assert.equal(html.split('data-own-search').length - 1, row.books.length, row.id);
    assert.ok(html.includes(`</ul><p class="note check-off" data-check-off hidden><span data-nosnippet>${CHECK_OFF_NOTE}</span></p>`), row.id);
    for (const [index, [, search, href, words]] of links.entries()) {
      const unescape = value => value.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
      // The link itself: the catalog's own front page, never a search address.
      assert.equal(new URL(unescape(href)).origin, origin, row.id);
      assert.ok(!/[?&](q|query|search|term|lookfor)=[^&]/i.test(unescape(href)), `${row.id}: ${href}`);
      assert.equal(words, OWN_CATALOG_TEXT);
      if (search) {
        // The search the script may make it: the same catalog, the app's own handoff, never an ISBN.
        assert.match(unescape(search), /^[^\/\\#][^#]*$/, row.id);
        const url = new URL(`/${unescape(search)}`, origin);
        assert.equal(url.origin, origin, row.id);
        const book = row.books[index];
        assert.equal(url.href, catalogHandoffFor({ entry, library: row.library, book: { title: book.title, authors: [book.author] } }).catalogUrl, row.id);
        assert.ok(!/97[89]\d{10}/.test(url.href), row.id);
        kinds.search += 1;
      } else kinds.catalog += 1;
      if (entry.platform === 'polaris') {
        assert.match(`/${unescape(search)}`, new RegExp(`^${entry.polarisPath ?? '/polaris'}/search/searchresults\\.aspx\\?ctx=[\\d.]+&type=Keyword&term=`), row.id);
      }
      if (['tlc', 'apollo'].includes(entry.platform)) assert.deepEqual([search, unescape(href)], ['', new URL(entry.catalogUrl).href], row.id);
    }
    platforms.add(entry.platform);
  }
  assert.ok(kinds.search > 0 && kinds.catalog > 0);
  for (const platform of ['polaris', 'tlc', 'apollo', 'koha']) assert.ok(platforms.has(platform), platform);
});
