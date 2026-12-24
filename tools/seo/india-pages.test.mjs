import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import indiaPages from '../../shared/seo-in-libraries.json' with { type: 'json' };
import listed from '../../server/data/india-catalogs-listed.json' with { type: 'json' };
import shelves from '../../shared/seo-shelves.json' with { type: 'json' };
import usPages from '../../shared/seo-us-libraries.json' with { type: 'json' };
import manifest from '../../shared/seo-libraries.json' with { type: 'json' };
import { getAllLibraries } from '../../server/services/directory.js';
import { toPublicLibrary } from '../../server/public-v2/directory.js';
import { libraryLinks } from '../../server/public-v2/libraryLinks.js';
import { indiaPageList, indiaBooks, indiaMix, shelfPageIds, indiaCheckPublication, MIN_SCORE, ACADEMIC_MOST } from './india-pages.mjs';
import { formatPageList } from './us-pages.mjs';
import { CHECK_BOOKS, bookMixKey } from './check-pages.mjs';
import { EXCLUDED_IDS, libraryScore, libraryKind } from './shelves-core.mjs';
import { DESCRIPTION_MAX, indiaPageClasses, indiaDescription, indiaLede } from './shelf-pages.mjs';

const entries = getAllLibraries();
const byId = new Map(entries.map(entry => [entry.id, entry]));
const books = indiaBooks();

test('the India tap-page list is generated and current (run node tools/seo/india-pages.mjs)', () => {
  const text = readFileSync('shared/seo-in-libraries.json', 'utf8');
  // A later day changes nothing: every page keeps its slug and its date.
  assert.equal(formatPageList(indiaPageList({ current: JSON.parse(text), today: '2099-01-01' })), text);
  assert.ok(indiaPages.libraries.length >= 200 && indiaPages.libraries.length <= 400, String(indiaPages.libraries.length));
  assert.deepEqual(indiaPages.leftOut, []);
});

test('India tap pages: listed, well-known, checkable Indian libraries only; never removed, excluded, a guide or a page of found books', () => {
  const ids = new Set(listed.libraryIds);
  const removed = new Set((listed.removed || []).map(item => item.id));
  const guides = new Set(manifest.map(item => item.id));
  const shelfIds = shelfPageIds();
  for (const item of indiaPages.libraries) {
    const entry = byId.get(item.id);
    assert.ok(entry && entry.country === 'IN', item.id);
    assert.ok(ids.has(item.id) && !removed.has(item.id) && !EXCLUDED_IDS.includes(item.id), item.id);
    assert.ok(!guides.has(item.id) && !shelfIds.has(item.id), item.id);
    assert.equal(entry.region, item.state, item.id);
    assert.ok(libraryScore(entry) >= MIN_SCORE, item.id);
    assert.ok(toPublicLibrary(entry).capabilities.publicAvailability, item.id);
  }
  // Uttar Pradesh's Government District Libraries are there.
  assert.ok(indiaPages.libraries.filter(item => /^egranthalaya:uplibraries-dl/.test(item.id)).length >= 60);
});

test('India tap pages: one slug per page across the guides, the shelf checker, the US pages and this list; the /select/ link still chooses the library', () => {
  const own = new Set(indiaPages.libraries.map(item => item.id));
  const sources = [
    ...manifest.map(item => [item.slug, 'guide ' + item.id]),
    ...Object.entries(shelves.libraries).filter(([id]) => !own.has(id)).map(([id, record]) => [record.slug, 'shelf ' + id]),
    ...usPages.libraries.map(item => [item.slug, 'us ' + item.id]),
    ...indiaPages.libraries.map(item => [item.slug, 'india ' + item.id]),
  ].filter(([slug]) => slug);
  const seen = new Map();
  for (const [slug, who] of sources) {
    if (seen.has(slug) && seen.get(slug).split(' ')[1] !== who.split(' ')[1]) assert.fail(`${slug}: ${seen.get(slug)} and ${who}`);
    seen.set(slug, who);
  }
  for (const item of indiaPages.libraries) {
    assert.match(item.slug, /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
    // A library the shelf checker has started keeps the slug it gave it, so the address stays when it reaches five books.
    if (shelves.libraries[item.id]?.slug) assert.equal(item.slug, shelves.libraries[item.id].slug, item.id);
    const selection = toPublicLibrary(byId.get(item.id)).selectionPath;
    assert.equal(libraryLinks.resolve(decodeURIComponent(selection.replace(/^\/select\//, ''))), item.id, item.id);
  }
});

test('India books: the pool\'s books with a cover; a public library gets ten general books, an academic one at most five of each', () => {
  assert.ok(books.length >= 60, String(books.length));
  assert.ok(books.every(book => /^v1:openlibrary:OL\d+W$/.test(book.bookKey) && /^\d+$/.test(book.coverId) && book.title && book.author));
  for (const item of indiaPages.libraries) {
    const entry = byId.get(item.id);
    const ten = indiaMix(item.id, entry.name, books);
    assert.equal(ten.length, CHECK_BOOKS, item.id);
    assert.equal(bookMixKey(ten), item.mix, item.id);
    assert.equal(new Set(ten.map(book => book.author)).size, CHECK_BOOKS, item.id);
    const academic = ten.filter(book => book.group === 'academic').length;
    if (libraryKind(entry.name) === 'academic') assert.ok(academic <= ACADEMIC_MOST && CHECK_BOOKS - academic <= ACADEMIC_MOST && academic > 0, item.id);
    else assert.equal(academic, 0, item.id);
  }
  // Stable: the same library always gets the same ten, whatever the list's order.
  const id = 'egranthalaya:uplibraries-dlaligarh';
  assert.deepEqual(indiaMix(id, 'Government District Library, Aligarh', [...books].reverse()).map(book => book.bookKey),
    indiaMix(id, 'Government District Library, Aligarh', books).map(book => book.bookKey));
});

test('the generator keeps slugs and dates, adds a library with today, drops one that gains a page of found books, and redates a changed mix', () => {
  const [first, second] = indiaPages.libraries;
  // A library that reaches five found books leaves the list.
  const shelfIds = new Set([...shelfPageIds(), first.id]);
  const next = indiaPageList({ current: indiaPages, today: '2027-01-05', shelfIds });
  assert.ok(!next.libraries.some(item => item.id === first.id));
  assert.equal(next.libraries.length, indiaPages.libraries.length - 1);
  // A new library (here: one missing from the current list) gets today and its link name.
  const without = { ...indiaPages, libraries: indiaPages.libraries.filter(item => item.id !== second.id) };
  const added = indiaPageList({ current: without, today: '2027-01-05' }).libraries.find(item => item.id === second.id);
  assert.equal(added.on, '2027-01-05');
  assert.equal(added.slug, shelves.libraries[second.id]?.slug || second.slug);
  // A changed mix fingerprint dates the page again.
  const stale = { ...indiaPages, libraries: indiaPages.libraries.map(item => item.id === second.id ? { ...item, mix: '000000000000' } : item) };
  assert.equal(indiaPageList({ current: stale, today: '2027-01-05' }).libraries.find(item => item.id === second.id).on, '2027-01-05');
  // A library left out by hand stays out.
  const left = { ...indiaPages, leftOut: [{ id: second.id, reason: 'test', on: '2027-01-05' }] };
  assert.ok(!indiaPageList({ current: left, today: '2027-01-05' }).libraries.some(item => item.id === second.id));
  // The pages refuse a stale list.
  assert.throws(() => indiaCheckPublication({ entries, toPublic: toPublicLibrary, manifest, pages: stale, books }), /books changed/);
});

test('India tap pages: plain words that say what a tap does and never claim a book is there', () => {
  const pages = indiaCheckPublication({ entries, toPublic: toPublicLibrary, manifest, pages: indiaPages, books, shelfIds: shelfPageIds() });
  assert.equal(pages.libraries.length, indiaPages.libraries.length);
  const classes = indiaPageClasses(pages.libraries);
  for (const row of pages.libraries) {
    const cls = classes.get(row.path), description = indiaDescription(row.library, cls), summary = indiaLede(row.library, cls);
    assert.ok(description.length <= DESCRIPTION_MAX, row.id);
    assert.ok(/has your book|free catalogue search/.test(description) && /MyBookshelf checks /.test(summary), row.id);
    assert.ok(!/found|available/i.test(description + summary), row.id);
    assert.equal(row.checkAll, false, row.id);
    assert.equal(row.lastmod, row.on, row.id);
  }
});
