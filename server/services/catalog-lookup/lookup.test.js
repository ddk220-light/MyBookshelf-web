import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createCatalogLookup, createLookupRecorder, createMemoryAnswerStore, createMemoryHealthRecord, createHostGuard, PLATFORMS } from './index.js';
import { cachedTask, catalogOperation, clearHttpCache, getText } from '../providers/http.js';
import { clearEgranthalayaRefusals } from '../providers/egranthalaya.js';
import { createPublicAvailabilityService } from '../../public-v2/availability.js';

const originalFetch = global.fetch;
afterEach(() => { global.fetch = originalFetch; clearHttpCache(); clearEgranthalayaRefusals(); });
const read = (dir, name) => fs.readFileSync(new URL(`../../test/fixtures/${dir}/${name}`, import.meta.url), 'utf8');
const response = (url, body, { status = 200, headers = {} } = {}) => ({ ok: status >= 200 && status < 300, status, url,
  headers: new Headers(headers), text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) });
const coded = (message, code) => Object.assign(new Error(message), { code });

// Platform descriptors without pacing, so budget tests run quickly. Pacing has
// its own test in providers/robots.test.js.
const UNPACED = Object.fromEntries(Object.entries(PLATFORMS).map(([id, value]) => [id, { ...value, minIntervalMs: 0 }]));

// `clock`: the answer store's time (when answers are written and read), so a
// test can stand after WORK_ABSENCE_RULE_SINCE whatever today's date is.
function harness({ providerFor, clock, answers = createMemoryAnswerStore(clock ? { now: clock } : {}), health = createMemoryHealthRecord(), robots = null, guard = createHostGuard(),
  platforms = UNPACED, log } = {}) {
  const pending = [];
  const recorder = createLookupRecorder({ answers, health, defer: task => pending.push(task()), ...(clock ? { now: clock } : {}), ...(log ? { log } : {}) });
  const lookup = createCatalogLookup({ providerFor, recorder, robots, guard, platforms, env: { CATALOG_LOOKUP_V2: 'all' } });
  return { lookup, answers, health, guard, settle: () => Promise.all(pending) };
}

async function collect(iterable) {
  const items = [];
  for await (const item of iterable) items.push(item);
  return items;
}

const profileOf = ({ isbn13, isbns = [isbn13], title, authors = [], complete = true }) => ({
  book: { isbn13, title, authors }, isbns, titles: [title], authors, language: '', complete, expansionFailed: false });

// --- Book page: one interface, three outcomes --------------------------------

test('lookupBook projects provider observations to found, not found and couldn’t check', async () => {
  const cases = [
    [{ outcome: 'available', matchKind: 'exact_isbn', recognizedExact: true }, 'found'],
    [{ outcome: 'not_found', matchKind: 'none', recognizedExact: true }, 'not_found'],
    // A negative without parser proof is not an answer.
    [{ outcome: 'not_found', matchKind: 'none' }, 'couldnt_check'],
    [{ status: 'not_found' }, 'couldnt_check'],
    [{ outcome: 'available', matchKind: 'possible_match' }, 'couldnt_check'],
    [{ outcome: 'unknown', matchKind: null }, 'couldnt_check'],
  ];
  for (const [observation, outcome] of cases) {
    const { lookup } = harness({ providerFor: () => ({ checkAvailability: async () => observation }) });
    const answer = await lookup.lookupBook({ library: { id: 'koha:x', platform: 'koha', catalogUrl: 'https://c.example' },
      book: { bookKey: 'v1:isbn:9788173711466', isbn13: '9788173711466' }, editionScope: 'exact' });
    assert.equal(answer.outcome, outcome, JSON.stringify(observation));
    assert.equal(answer.source, 'live');
  }
});

test('timeouts, refusals, unreadable pages and outages are couldn’t check, never not found, and count as health failures', async () => {
  const failures = {
    timeout: () => new Promise(() => {}),
    blocked: async () => { throw coded('refused', 'CATALOG_PROVIDER_BLOCKED'); },
    unrecognized: async () => { throw coded('page changed', 'CATALOG_UNRECOGNIZED'); },
    unavailable: async () => { throw new Error('ECONNRESET'); },
    configuration: async () => { throw coded('no key', 'CATALOG_CONFIGURATION_REQUIRED'); },
  };
  for (const [reason, checkAvailability] of Object.entries(failures)) {
    const { lookup, health, settle } = harness({ providerFor: () => ({ checkAvailability }) });
    const entry = { id: `vega:${reason}`, platform: 'vega', catalogUrl: 'https://v.example' };
    const answer = await lookup.lookupBook({ library: entry, book: { bookKey: 'k', isbn13: '9788173711466' }, editionScope: 'exact',
      deadlineAt: Date.now() + 50 });
    assert.deepEqual([answer.outcome, answer.reason], ['couldnt_check', reason]);
    await settle();
    assert.equal((await health.libraryHealth(entry.id)).failuresSinceSuccess, 1, reason);
  }
  // Unsupported is not a failure of the catalog.
  const { lookup, health, settle } = harness({ providerFor: () => ({ checkAvailability: async () => { throw coded('ISBN needed', 'CATALOG_EXACT_ISBN_REQUIRED'); } }) });
  assert.equal((await lookup.lookupBook({ library: { id: 'vega:u', platform: 'vega' }, book: { bookKey: 'k' } })).reason, 'unsupported');
  await settle();
  assert.equal(await health.libraryHealth('vega:u'), null);
});

// Owner decision, 20 November 2026: a reader's own check has no request cap.
// It ends at its answer or its deadline; the shared host pacing (perMinute)
// is the only limit on how fast it asks.
const NO_PACING = Object.fromEntries(Object.entries(PLATFORMS).map(([id, value]) => [id, { ...value, minIntervalMs: 0, perMinute: 0 }]));
const tick = () => new Promise(resolve => setTimeout(resolve, 1));

test('a reader’s book check on any platform is not stopped by a request count: past 15 requests it ends only at its deadline, as a timeout', async () => {
  for (const id of Object.keys(PLATFORMS)) {
    let fetches = 0;
    global.fetch = async url => { fetches++; await tick(); return response(url, 'page'); };
    const provider = { checkAvailability: async () => {
      for (let i = 0; ; i++) await getText(`https://catalog.example/${id}/${i}`, { retries: 0 });
    } };
    const { lookup } = harness({ providerFor: () => provider, platforms: NO_PACING });
    const answer = await lookup.lookupBook({ library: { id: `${id}:lib`, platform: id, catalogUrl: 'https://catalog.example' },
      book: { bookKey: 'k', isbn13: '9788173711466' }, editionScope: 'exact', deadlineAt: Date.now() + 120 });
    assert.ok(fetches > 15, `${id}: ${fetches} requests`);
    assert.ok(answer.requests > 15, `${id}: ${answer.requests}`);
    assert.deepEqual([answer.outcome, answer.reason], ['couldnt_check', 'timeout'], id);
    clearHttpCache();
  }
});

test('a reader’s check that needs more than 15 requests completes with its answer', async () => {
  for (const id of ['libman', 'koha', 'indcat', 'egranthalaya', 'discovery-academic']) {
    let fetches = 0;
    global.fetch = async url => { fetches++; await tick(); return response(url, 'page'); };
    const provider = { checkAvailability: async () => {
      for (let i = 0; i < 20; i++) await getText(`https://catalog.example/${id}/${i}`, { retries: 0 });
      return { outcome: 'available', matchKind: 'exact_isbn', recognizedExact: true };
    } };
    const { lookup } = harness({ providerFor: () => provider, platforms: NO_PACING });
    const answer = await lookup.lookupBook({ library: { id: `${id}:twenty`, platform: id, catalogUrl: 'https://catalog.example' },
      book: { bookKey: 'v1:isbn:9788173711466', isbn13: '9788173711466' }, editionScope: 'exact' });
    assert.equal(fetches, 20, id);
    assert.deepEqual([answer.outcome, answer.requests], ['found', 20], id);
    clearHttpCache();
  }
});

test('the library’s deadline counts from the reader’s tap (askedAt): time spent resolving the book is not added to it', async () => {
  const provider = { checkAvailability: () => new Promise(() => {}) };
  const { lookup } = harness({ providerFor: () => provider, platforms: { ...NO_PACING, vega: { ...NO_PACING.vega, book: { deadlineMs: 300 } } } });
  const library = { id: 'vega:asked', platform: 'vega', catalogUrl: 'https://catalog.example' };
  // The reader asked 250 ms ago (the book's details took that long): 50 ms are left.
  const started = Date.now();
  const answer = await lookup.lookupBook({ library, book: { bookKey: 'v1:isbn:9788173711466', isbn13: '9788173711466' }, editionScope: 'exact',
    askedAt: started - 250, storedChecked: true });
  const waited = Date.now() - started;
  assert.deepEqual([answer.outcome, answer.reason], ['couldnt_check', 'timeout']);
  assert.ok(waited < 200, `${waited} ms`);
  // Without askedAt the check has its whole deadline from its own start.
  const full = Date.now();
  await lookup.lookupBook({ library, book: { bookKey: 'v1:isbn:9780140328721', isbn13: '9780140328721' }, editionScope: 'exact', storedChecked: true });
  assert.ok(Date.now() - full >= 280, `${Date.now() - full} ms`);
});

// The one library search (owner decision, 20 November 2026), through the
// lookup layer: one request per check, what is stored, the shared rows cache.
function rowsCatalog(rows = [], extra = {}) {
  const asked = [];
  return { asked, provider: { checkAvailability: async () => assert.fail('a work check uses the search'), ...extra,
    search: async term => { asked.push(term); await getText(`https://rows.example/search?q=${encodeURIComponent(term)}`, { retries: 0 }); return rows; } } };
}
const row = (title, extra = {}) => ({ title, authors: ['Someone'], ...extra });

test('a library check is one search request, whatever the key; an answered search without a match is a stored not found', async () => {
  global.fetch = async url => { await tick(); return response(url, 'page'); };
  const library = { id: 'koha:rows', platform: 'koha', catalogUrl: 'https://rows.example' };
  for (const book of [{ bookKey: 'v1:isbn:9788173711466', isbn13: '9788173711466', workId: 'OL1W', title: 'Wings of Fire: An Autobiography' },
    { bookKey: 'v1:openlibrary:OL2W', workId: 'OL2W', title: 'Wings of Fire' }]) {
    const catalog = rowsCatalog([row('Wing Of Fire')]);
    const { lookup, settle } = harness({ providerFor: () => catalog.provider, platforms: NO_PACING });
    const answer = await lookup.lookupBook({ library, book });
    assert.deepEqual([answer.outcome, answer.evidence, answer.requests, catalog.asked], ['not_found', 'work_no_match', 1, ['Wings of Fire']]);
    await settle();
    assert.equal((await lookup.lookupBook({ library, book })).source, 'stored');
  }
  // A catalog asked only by ISBN, about a work: the latest edition's ISBN.
  const isbnOnly = rowsCatalog([], { searchBy: 'isbn' });
  const { lookup } = harness({ providerFor: () => isbnOnly.provider, platforms: NO_PACING });
  const books = { latestIsbn: async workId => (workId === 'OL3W' ? '9780140328721' : null) };
  const latest = await lookup.lookupBook({ library: { ...library, id: 'vega:rows', platform: 'vega' }, books,
    book: { bookKey: 'v1:openlibrary:OL3W', workId: 'OL3W', title: 'Matilda' } });
  assert.deepEqual([latest.outcome, latest.requests, isbnOnly.asked], ['not_found', 1, ['9780140328721']]);
});

test('a find is found with the catalog\'s rows, and stored without them for 30 days', async () => {
  global.fetch = async url => { await tick(); return response(url, 'page'); };
  const library = { id: 'koha:titles', platform: 'koha', catalogUrl: 'https://rows.example' };
  const { provider } = rowsCatalog([row('Wings of Fire: An Autobiography', { catalogUrl: 'https://rows.example/1', catalogLinkKind: 'record' }), row('Wings of Fire 7')]);
  const { lookup, settle, answers } = harness({ providerFor: () => provider, platforms: NO_PACING });
  const book = { bookKey: 'v1:isbn:9788173711466', isbn13: '9788173711466', workId: 'OL4W', title: 'Wings of Fire' };
  const answer = await lookup.lookupBook({ library, book });
  assert.deepEqual([answer.outcome, answer.evidence, answer.catalogUrl, answer.requests], ['found', 'title_match', 'https://rows.example/1', 1]);
  assert.deepEqual(answer.matches, [{ title: 'Wings of Fire: An Autobiography', author: 'Someone', url: 'https://rows.example/1' }, { title: 'Wings of Fire 7', author: 'Someone' }]);
  await settle();
  const stored = await answers.readAnswers(library.id, [{ kind: 'ol_work', value: 'OL4W' }, { kind: 'isbn13', value: '9788173711466' }]);
  assert.deepEqual(stored.map(item => [item.kind, item.answer, item.evidence]), [['ol_work', 'found', 'catalog_record'], ['isbn13', 'found', 'catalog_record']]);
  const again = await lookup.lookupBook({ library, book });
  assert.deepEqual([again.outcome, again.source, again.requests, again.matches], ['found', 'stored', 0, undefined]);
});

test('marks and book checks share the rows of one search: opening a book whose title is the typed text costs no request', async () => {
  global.fetch = async url => { await tick(); return response(url, 'page'); };
  const library = { id: 'koha:shared-rows', platform: 'koha', catalogUrl: 'https://rows.example' };
  const catalog = rowsCatalog([row('Malgudi Days', { catalogUrl: 'https://rows.example/7', catalogLinkKind: 'record' })]);
  const { lookup } = harness({ providerFor: () => catalog.provider, platforms: NO_PACING });
  const items = await collect(lookup.markResults({ library, query: 'malgudi days', books: [{ bookKey: 'v1:openlibrary:OL5W', title: 'Malgudi Days' }] }));
  assert.deepEqual(items[0], { bookKey: 'v1:openlibrary:OL5W', outcome: 'found', evidence: 'title_match', catalogUrl: 'https://rows.example/7', catalogLinkKind: 'record',
    matches: [{ title: 'Malgudi Days', author: 'Someone', url: 'https://rows.example/7' }], source: 'live' });
  const answer = await lookup.lookupBook({ library, book: { bookKey: 'v1:openlibrary:OL5W', workId: 'OL5W', title: 'Malgudi Days' } });
  assert.deepEqual([answer.outcome, answer.requests, catalog.asked], ['found', 0, ['malgudi days']]);
});

// Owner decision, 23 November 2026: a catalog whose terms forbid storing
// availability (BiblioCommons; server/data/catalog-policies.json) is checked
// live every time. Nothing is written to or read from the answer store, and
// the rows cache keeps nothing; other libraries are unchanged.
test('a no-store library (BiblioCommons): every check and mark is one live request, and nothing is stored or served from the store', async () => {
  global.fetch = async url => { await tick(); return response(url, 'page'); };
  const bc = { id: 'bc:sfpl', platform: 'bc', slug: 'sfpl', catalogUrl: 'https://sfpl.bibliocommons.com' };
  const koha = { id: 'koha:store-rows', platform: 'koha', catalogUrl: 'https://rows.example' };
  const book = { bookKey: 'v1:openlibrary:OL25382083W', workId: 'OL25382083W', isbn13: '9780063204157', title: 'Remarkably Bright Creatures' };
  const found = [row('Remarkably Bright Creatures', { catalogUrl: 'https://rows.example/1', catalogLinkKind: 'record' })];
  const runs = {};
  for (const library of [bc, koha]) {
    const catalog = rowsCatalog(found);
    // The reviewed policy file: the harness passes no policy of its own.
    const { lookup, answers, settle } = harness({ providerFor: () => catalog.provider, platforms: NO_PACING });
    const marks = await collect(lookup.markResults({ library, query: 'remarkably bright creatures', books: [{ bookKey: book.bookKey, title: book.title }] }));
    const first = await lookup.lookupBook({ library, book });
    await settle();
    const again = await lookup.lookupBook({ library, book });
    await settle();
    const stored = await answers.readAnswers(library.id, [{ kind: 'ol_work', value: book.workId }, { kind: 'isbn13', value: book.isbn13 }]);
    runs[library.platform] = { mark: marks[0].outcome, first: [first.outcome, first.source, first.requests], again: [again.outcome, again.source, again.requests],
      searches: catalog.asked.length, stored: stored.length };
  }
  // BiblioCommons: the mark, then two book checks, three live searches; nothing stored.
  assert.deepEqual(runs.bc, { mark: 'found', first: ['found', 'live', 1], again: ['found', 'live', 1], searches: 3, stored: 0 });
  // Koha, as before: the book check reuses the mark's rows, the second check is the stored answer.
  assert.deepEqual(runs.koha, { mark: 'found', first: ['found', 'live', 0], again: ['found', 'stored', 0], searches: 1, stored: 2 });

  // An answer stored before the rule (or written by an older release) is never served.
  const answers = createMemoryAnswerStore();
  await answers.writeAnswers([{ libraryId: bc.id, kind: 'ol_work', value: book.workId, answer: 'not_found', evidence: 'work_no_match', expiresAt: Date.now() + 60_000 }]);
  const catalog = rowsCatalog(found);
  const { lookup } = harness({ providerFor: () => catalog.provider, platforms: NO_PACING, answers });
  assert.deepEqual([(await lookup.lookupBook({ library: bc, book })).source, catalog.asked.length], ['live', 1]);
  assert.equal(await lookup.storedFor({ library: bc, book }), null);
  const marks = await collect(lookup.markResults({ library: bc, query: 'remarkably bright creatures', books: [{ bookKey: book.bookKey, workId: book.workId, title: book.title }] }));
  assert.deepEqual([marks[0].source, catalog.asked.length], ['live', 2]);
});

// --- Result marking: per-platform strategies on saved catalog pages ----------

const kalamProfile = (isbns = ['9788173711466', '8173711461']) => profileOf({ isbn13: isbns[0], isbns, title: 'Wings of fire: an autobiography', authors: ['A. P. J. Abdul Kalam'] });

test('e-Granthalaya: one member search (the form, then one ALL search: 2 requests) marks the result whose title matches', async () => {
  const calls = [];
  global.fetch = async (url, options = {}) => {
    calls.push([url, options.body]);
    return response(url, read('egranthalaya', options.method === 'POST' ? 'search-hit.html' : 'form.html'),
      { headers: options.method === 'POST' ? {} : { 'Set-Cookie': 'ASP.NET_SessionId=anonymous-fixture; path=/' } });
  };
  const library = { id: 'egranthalaya:publiclibraries-hkmslib', platform: 'egranthalaya', name: 'Harekrushna Mahtab State Library', capabilities: ['availability'],
    baseUrl: 'https://eg4.nic.in', catalogUrl: 'https://eg4.nic.in/OPAC/Default.aspx?CL_NAME=PUBLICLIBRARIES', egranthalayaCluster: 'PUBLICLIBRARIES', egranthalayaLibraryCode: 'HKMSLIB' };
  const { lookup, answers, settle } = harness({ providerFor: undefined });
  const books = [
    { bookKey: 'a', isbn13: '9788131313459', workId: 'OL9W', title: '101 Great Lives' },
    { bookKey: 'b', isbn13: '9788173711466', title: 'Wings of Fire' },
  ];
  const items = await collect(lookup.markResults({ library, query: '101 great lives', books }));
  assert.equal(calls.length, 2);
  assert.match(String(calls[1][1]), /DDL_SearchIn=ALL|ALL/);
  assert.deepEqual(items.filter(item => !item.done).map(item => [item.bookKey, item.outcome, item.evidence]), [['a', 'found', 'title_match']]);
  assert.deepEqual(items.at(-1), { done: true, notAttempted: [], unmatched: ['b'], failed: [] });
  await settle();
  // Marks are not stored answers.
  assert.equal(answers.size(), 0);
  // The same text within ten minutes reuses the rows.
  await collect(lookup.markResults({ library, query: '101  GREAT lives', books }));
  assert.equal(calls.length, 2);
});

const anna = { id: 'koha:anna-centenary-library', platform: 'koha', name: 'Anna Centenary Library', capabilities: ['availability'],
  baseUrl: 'http://118.185.210.241:8001', catalogUrl: 'http://118.185.210.241:8001', publicCatalogCapabilities: { titleSearch: true }, publicCatalogTimeoutMs: 45_000 };

test('Koha: one keyword search page (1 request) marks every book whose title matches a row, with that row\'s record link', async () => {
  const calls = [];
  global.fetch = async url => { calls.push(url); return response(url, read('koha', 'chennai-wings-search.html')); };
  const { lookup } = harness();
  const books = [
    { bookKey: 'kalam', isbn13: '9788173711466', title: 'Wings of Fire: An Autobiography' },
    { bookKey: 'sutherland', title: 'Wings of Fire' },
    { bookKey: 'other', title: 'Wing Of Fire' },
  ];
  const items = await collect(lookup.markResults({ library: anna, query: 'wings of fire', books }));
  assert.equal(calls.length, 1);
  assert.equal(new URL(calls[0]).searchParams.get('idx'), 'kw');
  assert.deepEqual(items.filter(item => !item.done).map(item => [item.bookKey, item.outcome]), [['kalam', 'found'], ['sutherland', 'found']]);
  // "Wings of Fire: The dark secret" has the exact main title and comes first in the catalog.
  assert.equal(items.find(item => item.bookKey === 'sutherland').catalogUrl, 'http://118.185.210.241:8001/cgi-bin/koha/opac-detail.pl?biblionumber=479740');
  assert.deepEqual(items.at(-1), { done: true, notAttempted: [], unmatched: ['other'], failed: [] });
});

test('the IIT Hyderabad API (ISBN only) is not searched with the typed text', async () => {
  global.fetch = async () => assert.fail('no catalog request');
  const { lookup } = harness();
  const library = { ...anna, id: 'koha:iith', publicCatalogApi: 'iith-opac-v1', publicCatalogCapabilities: {} };
  assert.deepEqual(await collect(lookup.markResults({ library, query: 'wings', books: [{ bookKey: 'k', title: 'Wings' }] })),
    [{ done: true, notAttempted: ['k'], unmatched: [], failed: [] }]);
});

test('VuFind, LIBMAN and BiblioCommons: one search request marks by title', async () => {
  const calls = [];
  global.fetch = async url => { calls.push(url); return response(url, read('vufind', 'somaiya-search.html')); };
  const vufind = { id: 'vufind:somaiya', platform: 'vufind', name: 'The Somaiya School Library', capabilities: ['availability'], baseUrl: 'https://koha-opac.somaiya.edu',
    catalogUrl: 'https://koha-opac.somaiya.edu', vufindInstitution: 'TSS', vufindInstitutionLabel: 'The Somaiya School Library' };
  let items = await collect(harness().lookup.markResults({ library: vufind, query: 'wings of fire', books: [{ bookKey: 'k', title: 'Wings of Fire' }] }));
  assert.deepEqual([calls.length, new URL(calls[0]).searchParams.get('type'), items[0].outcome], [1, 'AllFields', 'found']);
  calls.length = 0;
  const libmanRows = JSON.parse(read('libman', 'search-known.json'));
  global.fetch = async url => { calls.push(url); return response(url, libmanRows); };
  const libman = { id: 'libman:22', platform: 'libman', name: 'Arka Jain University Library', capabilities: ['availability'], baseUrl: 'https://libcloud.mastersofterp.in/OPAC_V3',
    libmanLibraryId: '22', catalogUrl: 'https://libcloud.mastersofterp.in/OPAC_V3/?library=Arka+Jain+University+Library' };
  items = await collect(harness().lookup.markResults({ library: libman, query: 'a better india', books: [{ bookKey: 'm', title: 'A Better India: A Better World' }] }));
  assert.deepEqual([calls.length, items[0].outcome], [1, 'found']);
  calls.length = 0;
  global.fetch = async url => { calls.push(url); return response(url, { catalogSearch: { pagination: { count: 2 }, results: [{ representative: 'S1' }, { representative: 'S2' }] },
    entities: { bibs: { S1: { briefInfo: { title: 'Wings of Fire', subtitle: 'An Autobiography', authors: ['Kalam, A. P. J. Abdul'], isbns: ['8173711461'], format: 'BK' } },
      S2: { briefInfo: { title: 'Wings of Fire', authors: ['Sutherland, Tui T.'], isbns: [], format: 'BK' } } } } }); };
  const bc = { id: 'bc:smcl', platform: 'bc', slug: 'smcl', capabilities: ['availability'], catalogUrl: 'https://smcl.bibliocommons.com' };
  items = await collect(harness().lookup.markResults({ library: bc, query: 'wings of fire', books: [{ bookKey: 'k', title: 'Wings of Fire' }] }));
  assert.deepEqual([calls.length, items[0].bookKey, items[0].outcome], [1, 'k', 'found']);
});

test('marks follow the book check\'s rule and ranking: any matching row marks a book, films and soundtracks too, and the mark links the best-ranked row', async () => {
  global.fetch = async url => response(url, { catalogSearch: { pagination: { count: 4 }, results: ['S1', 'S2', 'S3', 'S4'].map(representative => ({ representative })) },
    entities: { bibs: {
      S1: { briefInfo: { title: 'Killers of the Flower Moon', format: 'DVD' } },
      S2: { briefInfo: { title: 'Killers of the Flower Moon', subtitle: 'Original Motion Picture Soundtrack', format: 'MUSIC_CD' } },
      S3: { briefInfo: { title: 'Killers of the Flower Moon', subtitle: 'A Study Guide', authors: ['Guides, Gale'], format: 'BK' } },
      S4: { briefInfo: { title: 'Killers of the Flower Moon', subtitle: 'The Osage Murders', authors: ['Grann, David'], format: 'BK' } } } } });
  const bc = { id: 'bc:smcl', platform: 'bc', slug: 'smcl', capabilities: ['availability'], catalogUrl: 'https://smcl.bibliocommons.com' };
  const items = await collect(harness().lookup.markResults({ library: bc, query: 'killers of the flower moon',
    books: [{ bookKey: 'k', title: 'Killers of the Flower Moon', authors: ['David Grann'] }, { bookKey: 'film', title: 'Original Motion Picture Soundtrack' }] }));
  // The book: the print row by its author before the study guide, and before the film titled exactly the same (films last).
  // The soundtrack's words match the second book's title: found too ("wrongly saying something is found is okay").
  assert.deepEqual(items.filter(item => item.outcome === 'found').map(item => [item.bookKey, item.catalogUrl]),
    [['k', 'https://smcl.bibliocommons.com/v2/record/S4'], ['film', 'https://smcl.bibliocommons.com/v2/record/S2']]);
  assert.deepEqual(items.at(-1).unmatched, []);
});

// San Mateo, 23 November 2026 (a 14.1 s tap): a BiblioCommons check sends
// every request to the shared gateway, but the robots.txt read started while
// the book resolves went to the library's own site, so the gateway's was read
// in series before the first search on a cold instance.
test('a check reads robots.txt early for the host it will ask: the BiblioCommons gateway, never the library\'s own site', async () => {
  const read = [];
  const robots = { check: async url => { read.push(new URL(url).origin); return { allowed: true, delayMs: 0 }; } };
  const { lookup } = harness({ robots });
  lookup.prepare({ id: 'bc:smcl', platform: 'bc', slug: 'smcl', catalogUrl: 'https://smcl.bibliocommons.com' });
  lookup.prepare({ id: 'koha:anna', platform: 'koha', catalogUrl: 'https://opac.example.org/cgi-bin/koha/opac-main.pl' });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(read, ['https://gateway.bibliocommons.com', 'https://opac.example.org']);
});

test('aborting a book check stops further catalog requests', async () => {
  const calls = [];
  const controller = new AbortController();
  global.fetch = async (url, options) => {
    calls.push(url);
    if (calls.length === 2) controller.abort();
    return new Promise((resolve, reject) => {
      if (options.signal.aborted) reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
      options.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
      setTimeout(() => resolve(response(url, 'page')), 5);
    });
  };
  const provider = { checkAvailability: async () => { for (let i = 0; i < 10; i++) await getText(`https://k.example/${i}`, { retries: 0 }); return { outcome: 'unknown' }; } };
  const { lookup, health, settle } = harness({ providerFor: () => provider });
  const answer = await lookup.lookupBook({ library: { id: 'koha:abort', platform: 'koha', catalogUrl: 'https://k.example' },
    book: { bookKey: 'k', isbn13: '9788173711466' }, editionScope: 'exact', signal: controller.signal });
  assert.deepEqual([answer.outcome, answer.reason], ['couldnt_check', 'cancelled']);
  await new Promise(resolve => setTimeout(resolve, 30));
  assert.equal(calls.length, 2);
  await settle();
  // A reader leaving is not the catalog's failure.
  assert.equal(await health.libraryHealth('koha:abort'), null);
});

test('robots rules are checked before any catalog request', async () => {
  let fetches = 0;
  global.fetch = async url => { fetches++; return response(url, 'page'); };
  const provider = { checkAvailability: async () => { await getText('https://k.example/cgi-bin/koha/opac-search.pl?q=1'); return { outcome: 'unknown' }; } };
  const { lookup } = harness({ providerFor: () => provider, robots: { check: async () => ({ allowed: false, delayMs: 0 }) } });
  const answer = await lookup.lookupBook({ library: { id: 'koha:r', platform: 'koha', catalogUrl: 'https://k.example' }, book: { bookKey: 'k', isbn13: '9788173711466' }, editionScope: 'exact' });
  assert.deepEqual([answer.outcome, answer.reason, fetches], ['couldnt_check', 'blocked', 0]);
});

test('Calil: one batch call answers every result ISBN separately; a missing ISBN is never not found', async () => {
  const previous = process.env.CALIL_APP_KEY;
  process.env.CALIL_APP_KEY = 'fixture-key';
  try {
    const calls = [];
    const held = '9784103534228', absent = '9780593135204', missing = '9780140328721';
    global.fetch = async url => {
      calls.push(new URL(url));
      return response(url, { continue: 0, books: {
        [held]: { Tokyo_Setagaya: { status: 'OK', libkey: { '中央図書館': '貸出可' } } },
        [absent]: { Tokyo_Setagaya: { status: 'OK', libkey: {} } },
        [missing]: { Tokyo_Setagaya: { status: 'Running' } } } });
    };
    const library = { id: 'calil:Tokyo_Setagaya', platform: 'calil', slug: 'Tokyo_Setagaya', capabilities: ['availability'], baseUrl: 'https://api.calil.jp', catalogUrl: 'https://calil.jp/' };
    const { lookup, answers, settle } = harness();
    const items = await collect(lookup.markResults({ library, query: 'x', books: [
      { bookKey: 'held', isbn13: held }, { bookKey: 'absent', isbn13: absent }, { bookKey: 'missing', isbn13: missing }] }));
    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0].searchParams.get('isbn').split(','), [held, absent, missing]);
    assert.deepEqual(items.filter(item => !item.done).map(item => [item.bookKey, item.outcome]), [['held', 'found'], ['absent', 'not_found']]);
    assert.deepEqual(items.at(-1), { done: true, notAttempted: [], unmatched: [], failed: ['missing'] });
    await settle();
    const stored = await answers.readAnswers(library.id, [held, absent, missing].map(value => ({ kind: 'isbn13', value })));
    assert.deepEqual(stored.map(row => [row.value, row.answer]), [[held, 'found'], [absent, 'not_found']]);
    // The app key never appears in what the lookup layer returns.
    assert.ok(!JSON.stringify(items).includes('fixture-key'));
  } finally {
    if (previous === undefined) delete process.env.CALIL_APP_KEY; else process.env.CALIL_APP_KEY = previous;
  }
});

test('Vega checks the top results one ISBN at a time within the results budget', async () => {
  for (const [id, top] of [['vega', 9]]) {
    let calls = 0;
    const provider = { checkAvailability: async isbn => { calls++; return isbn.endsWith('6') ? { outcome: 'available', matchKind: 'exact_isbn', recognizedExact: true }
      : { outcome: 'not_found', matchKind: 'none', recognizedExact: true }; } };
    const { lookup } = harness({ providerFor: () => provider });
    const books = Array.from({ length: 12 }, (_, i) => ({ bookKey: `b${i}`, isbn13: i === 0 ? '9788173711466' : '9780140328721' }));
    const items = await collect(lookup.markResults({ library: { id: `${id}:x`, platform: id, catalogUrl: 'https://v.example' }, query: 'q', books }));
    assert.equal(calls, top, id);
    assert.deepEqual(items[0], { bookKey: 'b0', outcome: 'found', evidence: 'exact_isbn', source: 'live' });
    assert.equal(items.at(-1).notAttempted.length, 12 - top, id);
  }
});

test('platforms without a results strategy, an open circuit, or a second run on the same host make no request', async () => {
  global.fetch = async () => assert.fail('no catalog request');
  const book = { bookKey: 'k', isbn13: '9788173711466', profile: kalamProfile() };
  for (const platform of ['indcat', 'vpl', 'chamo', 'libsys', 'aspen']) {
    const items = await collect(harness().lookup.markResults({ library: { id: `${platform}:x`, platform, catalogUrl: 'https://x.example' }, query: 'wings', books: [book] }));
    assert.deepEqual(items, [{ done: true, notAttempted: ['k'], unmatched: [], failed: [] }], platform);
  }
  const guard = createHostGuard();
  for (let i = 0; i < 3; i++) guard.recordFailure('118.185.210.241:8001');
  assert.deepEqual(await collect(harness({ guard }).lookup.markResults({ library: anna, query: 'wings', books: [book] })), [{ done: true, notAttempted: ['k'], unmatched: [], failed: [] }]);
  const busy = createHostGuard();
  const finish = busy.tryStartMarking('118.185.210.241:8001');
  assert.deepEqual(await collect(harness({ guard: busy }).lookup.markResults({ library: anna, query: 'wings', books: [book] })), [{ done: true, notAttempted: ['k'], unmatched: [], failed: [] }]);
  finish();
});

test('result marking never exceeds the platform’s results budget, and a failed search marks nothing and is a health event (running out of budget is not)', async () => {
  for (const [id, platform] of Object.entries(PLATFORMS).filter(([, value]) => value.results.strategy === 'search')) {
    let fetches = 0;
    global.fetch = async url => { fetches++; return response(url, 'page'); };
    const search = async () => { for (let i = 0; ; i++) await getText(`https://s.example/${id}/${i}`, { retries: 0 }); };
    const { lookup, health, settle } = harness({ providerFor: () => ({ checkAvailability: async () => ({}), search }) });
    const items = await collect(lookup.markResults({ library: { id: `${id}:b`, platform: id, catalogUrl: 'https://s.example' }, query: 'wings', books: [{ bookKey: 'k', profile: kalamProfile() }] }));
    assert.equal(fetches, platform.results.maxRequests, id);
    // The search did not finish within our cap: "couldn't check" for the reader, never "not found".
    assert.deepEqual(items, [{ done: true, notAttempted: [], unmatched: [], failed: ['k'] }], id);
    await settle();
    // Our own request cap ran out: not the library's failure.
    assert.equal(await health.libraryHealth(`${id}:b`), null, id);
    // A catalog that fails is.
    const failing = harness({ providerFor: () => {
      const fail = async () => { throw coded('Catalog down', 'CATALOG_UNAVAILABLE'); };
      return { checkAvailability: async () => ({}), search: fail };
    } });
    const failed = await collect(failing.lookup.markResults({ library: { id: `${id}:f`, platform: id, catalogUrl: 'https://f.example' }, query: 'wings', books: [{ bookKey: 'k', profile: kalamProfile() }] }));
    assert.deepEqual(failed, [{ done: true, notAttempted: [], unmatched: [], failed: ['k'] }], id);
    await failing.settle();
    assert.equal((await failing.health.libraryHealth(`${id}:f`)).failuresSinceSuccess, 1, id);
    clearHttpCache();
  }
});

test('aborting result marking stops further requests and marks nothing', async () => {
  const controller = new AbortController();
  const calls = [];
  global.fetch = async (url, options) => {
    calls.push(url);
    controller.abort();
    return new Promise((_, reject) => { options.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }))); if (options.signal.aborted) reject(new Error('aborted')); });
  };
  const items = await collect(harness().lookup.markResults({ library: anna, query: 'wings of fire', signal: controller.signal, books: [{ bookKey: 'k', profile: kalamProfile() }] }));
  assert.deepEqual(items, [{ done: true, notAttempted: ['k'], unmatched: [], failed: [] }]);
  assert.equal(calls.length, 1);
});

// --- Plan A2, step 3: a check that runs out of time finishes in the background

function backgroundHarness({ provider, deadlineMs = 100, hostConcurrency = UNPACED.vega.hostConcurrency }) {
  const deferred = [];
  const defer = task => { deferred.push(Promise.resolve().then(task)); };
  const answers = createMemoryAnswerStore(), health = createMemoryHealthRecord();
  const platforms = { ...UNPACED, vega: { ...UNPACED.vega, hostConcurrency, book: { ...UNPACED.vega.book, deadlineMs } } };
  const recorder = createLookupRecorder({ answers, health, defer });
  const lookup = createCatalogLookup({ providerFor: () => provider, recorder, robots: null, platforms, env: {}, defer });
  const settle = async () => { while (deferred.length) await Promise.all(deferred.splice(0)); };
  return { lookup, answers, health, settle };
}
const slowLibrary = { id: 'vega:slow', platform: 'vega', catalogUrl: 'https://slow.example/' };
const slowBook = { bookKey: 'v1:isbn:9788173711466', isbn13: '9788173711466' };

test('a book-page check still running at its deadline answers "couldn’t check", then finishes and stores its answer for the next look', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  let requests = 0;
  const started = Promise.withResolvers();
  const observation = Promise.withResolvers();
  const provider = { checkAvailability: () => { requests++; started.resolve(); return observation.promise; } };
  const { lookup, answers, health, settle } = backgroundHarness({ provider });
  const reply = lookup.lookupBook({ library: slowLibrary, book: slowBook, editionScope: 'exact', background: true });
  await started.promise;
  t.mock.timers.tick(100);
  const first = await reply;
  assert.deepEqual([first.outcome, first.reason], ['couldnt_check', 'timeout']);
  assert.equal((await answers.readAnswers(slowLibrary.id, [{ kind: 'isbn13', value: slowBook.isbn13 }])).length, 0);
  observation.resolve({ outcome: 'available', matchKind: 'exact_isbn', recognizedExact: true });
  await settle();
  // The same check finished within its own (longer) deadline and stored "found".
  assert.equal(requests, 1, 'one check, not a second one');
  const stored = await lookup.lookupBook({ library: slowLibrary, book: slowBook, editionScope: 'exact', background: true });
  assert.deepEqual([stored.outcome, stored.source], ['found', 'stored']);
  assert.equal(requests, 1);
  // The late success is the health record's only event: no timeout was recorded.
  const record = await health.libraryHealth(slowLibrary.id);
  assert.equal(record.failuresSinceSuccess, 0);
  assert.ok(record.lastSuccessAt);
});

test('a reader leaving does not cancel a started background check; a check that still fails stores nothing', async () => {
  const provider = { checkAvailability: async () => { await new Promise(resolve => setTimeout(resolve, 60));
    return { outcome: 'not_found', matchKind: 'none', recognizedExact: true }; } };
  const { lookup, answers, settle } = backgroundHarness({ provider });
  const controller = new AbortController();
  const pending = lookup.lookupBook({ library: slowLibrary, book: slowBook, editionScope: 'exact', background: true, signal: controller.signal });
  setTimeout(() => controller.abort(), 20);
  assert.equal((await pending).reason, 'cancelled');
  await settle();
  const rows = await answers.readAnswers(slowLibrary.id, [{ kind: 'isbn13', value: slowBook.isbn13 }]);
  assert.deepEqual(rows.map(row => row.answer), ['not_found'], 'the definite answer was stored after the reader left');

  // Never answers: at its own deadline the background check ends, a timeout
  // in the health record and no stored answer.
  const silent = backgroundHarness({ provider: { checkAvailability: () => new Promise(() => {}) } });
  const answer = await silent.lookup.lookupBook({ library: slowLibrary, book: slowBook, editionScope: 'exact', background: true });
  assert.equal(answer.reason, 'timeout');
  await silent.settle();
  assert.equal(silent.answers.size(), 0);
  assert.deepEqual((await silent.health.libraryHealth(slowLibrary.id)).failures7dByReason, { timeout: 1 });
});

// --- One check per book and library; checks nobody waits for give way -------

const catalogOperationSignal = () => catalogOperation()?.signal;
const otherBook = { bookKey: 'v1:isbn:9780140328721', isbn13: '9780140328721' };
const found = { outcome: 'available', matchKind: 'exact_isbn', recognizedExact: true };

test('a second request for the same book and library joins the running check instead of starting another', async () => {
  const observation = Promise.withResolvers();
  let requests = 0;
  const provider = { checkAvailability: () => { requests++; return observation.promise; } };
  const { lookup, answers, settle } = backgroundHarness({ provider, deadlineMs: 1_000 });
  const first = lookup.lookupBook({ library: slowLibrary, book: slowBook, editionScope: 'exact', background: true, storedChecked: true });
  const second = lookup.lookupBook({ library: slowLibrary, book: slowBook, editionScope: 'exact', background: true, storedChecked: true });
  await new Promise(resolve => setTimeout(resolve, 10));
  observation.resolve(found);
  const answers2 = await Promise.all([first, second]);
  assert.deepEqual(answers2.map(answer => answer.outcome), ['found', 'found']);
  assert.equal(requests, 1, 'one catalog check for both readers');
  assert.equal(answers2[1].requests, 0, 'the joined reader is not charged the requests');
  await settle();
  assert.equal((await answers.readAnswers(slowLibrary.id, [{ kind: 'isbn13', value: slowBook.isbn13 }])).length, 1);

  // Try again after "couldn't check": the check still running in the
  // background is joined, and its late answer reaches the reader.
  const late = Promise.withResolvers();
  let calls = 0;
  const slow = backgroundHarness({ provider: { checkAvailability: () => { calls++; return late.promise; } }, deadlineMs: 60 });
  const timedOut = await slow.lookup.lookupBook({ library: slowLibrary, book: slowBook, editionScope: 'exact', background: true, storedChecked: true });
  assert.equal(timedOut.reason, 'timeout');
  const retry = slow.lookup.lookupBook({ library: slowLibrary, book: slowBook, editionScope: 'exact', background: true, storedChecked: true });
  late.resolve(found);
  assert.equal((await retry).outcome, 'found');
  assert.equal(calls, 1, 'Try again started no second check');
  await slow.settle();
});

test('a check whose reader has gone gives way to a reader waiting for the host, and stores nothing', async () => {
  const pending = new Map();
  let aborted = 0;
  const provider = { checkAvailability: isbn => new Promise((resolve, reject) => {
    pending.set(isbn, resolve);
    catalogOperationSignal()?.addEventListener('abort', () => { aborted++; reject(coded('stopped', 'CATALOG_ABORTED')); }, { once: true });
  }) };
  const { lookup, answers, settle } = backgroundHarness({ provider, deadlineMs: 60, hostConcurrency: 1 });
  // Reader A is answered "couldn't check" and leaves; A's check runs on alone.
  const a = await lookup.lookupBook({ library: slowLibrary, book: slowBook, editionScope: 'exact', background: true, storedChecked: true });
  assert.equal(a.reason, 'timeout');
  // Reader B asks for another book on the same host (one check at a time).
  const b = lookup.lookupBook({ library: slowLibrary, book: otherBook, editionScope: 'exact', background: true, storedChecked: true });
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.ok(pending.has(otherBook.isbn13), 'B did not wait behind the abandoned check');
  assert.equal(aborted, 1, 'the abandoned check was stopped');
  pending.get(slowBook.isbn13)(found); // too late: it was cancelled
  pending.get(otherBook.isbn13)(found);
  assert.equal((await b).outcome, 'found');
  await settle();
  assert.deepEqual((await answers.readAnswers(slowLibrary.id, [{ kind: 'isbn13', value: slowBook.isbn13 }])), [], 'a cancelled check stores nothing');
  assert.equal((await answers.readAnswers(slowLibrary.id, [{ kind: 'isbn13', value: otherBook.isbn13 }])).length, 1);
});

test('at most one check per host runs on without a reader', async () => {
  let aborted = 0;
  const provider = { checkAvailability: () => new Promise((resolve, reject) => {
    catalogOperationSignal()?.addEventListener('abort', () => { aborted++; reject(coded('stopped', 'CATALOG_ABORTED')); }, { once: true });
  }) };
  const { lookup, settle } = backgroundHarness({ provider, deadlineMs: 60, hostConcurrency: 4 });
  const [a, b] = await Promise.all([slowBook, otherBook].map(book =>
    lookup.lookupBook({ library: slowLibrary, book, editionScope: 'exact', background: true, storedChecked: true })));
  assert.deepEqual([a.reason, b.reason], ['timeout', 'timeout']);
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(aborted, 1, 'the second reader-less check was cancelled; the first runs on');
  await settle();
});

test('a reader-less check that has ended leaves no entry behind: a later one still runs on and stores its answer', async () => {
  const resolvers = new Map();
  const provider = { checkAvailability: isbn => new Promise(resolve => { resolvers.set(isbn, resolve); }) };
  const { lookup, answers, settle } = backgroundHarness({ provider, deadlineMs: 40 });
  const hostless = { id: 'vega:hostless', platform: 'vega' };
  const first = await lookup.lookupBook({ library: hostless, book: slowBook, editionScope: 'exact', background: true, storedChecked: true });
  assert.equal(first.reason, 'timeout');
  resolvers.get(slowBook.isbn13)(found);
  await settle();
  // The first check has ended. A second reader-less check is not mistaken for
  // the host's second one (it would be cancelled and store nothing).
  const second = await lookup.lookupBook({ library: hostless, book: otherBook, editionScope: 'exact', background: true, storedChecked: true });
  assert.equal(second.reason, 'timeout');
  await new Promise(resolve => setTimeout(resolve, 5));
  resolvers.get(otherBook.isbn13)(found);
  await settle();
  assert.equal((await answers.readAnswers(hostless.id, [{ kind: 'isbn13', value: otherBook.isbn13 }])).length, 1);
});

test('a reader who joined a check that was cancelled asks again within its own first deadline, not a fresh one', async () => {
  const provider = { checkAvailability: () => new Promise((_resolve, reject) => {
    catalogOperationSignal()?.addEventListener('abort', () => reject(coded('stopped', 'CATALOG_ABORTED')), { once: true });
  }) };
  const { lookup, settle } = backgroundHarness({ provider, deadlineMs: 120 });
  const leaving = new AbortController();
  const first = lookup.lookupBook({ library: slowLibrary, book: slowBook, editionScope: 'exact', signal: leaving.signal, storedChecked: true });
  await new Promise(resolve => setTimeout(resolve, 5));
  const joinedAt = Date.now();
  const second = lookup.lookupBook({ library: slowLibrary, book: slowBook, editionScope: 'exact', storedChecked: true });
  await new Promise(resolve => setTimeout(resolve, 80));
  // The first reader leaves; the check it ran stops, so the second asks again.
  leaving.abort();
  await first.catch(() => {});
  const answer = await second;
  assert.equal(answer.reason, 'timeout');
  const took = Date.now() - joinedAt;
  assert.ok(took < 170, `answered at ${took} ms, within its own 120 ms deadline (not 80 + 120 ms)`);
  await settle();
});

test('Try again that joins a background check about to time out starts a new check within the reader’s own deadline', async () => {
  let calls = 0;
  const provider = { checkAvailability: () => { calls++; return calls === 1 ? new Promise(() => {}) : Promise.resolve(found); } };
  const { lookup, answers, settle } = backgroundHarness({ provider, deadlineMs: 60 });
  const first = await lookup.lookupBook({ library: slowLibrary, book: slowBook, editionScope: 'exact', background: true, storedChecked: true });
  assert.equal(first.reason, 'timeout');
  // The background check ends at 120 ms; the reader presses Try again just before.
  await new Promise(resolve => setTimeout(resolve, 45));
  const retry = await lookup.lookupBook({ library: slowLibrary, book: slowBook, editionScope: 'exact', background: true, storedChecked: true });
  assert.equal(retry.outcome, 'found', 'not the old check’s timeout');
  assert.equal(calls, 2, 'one new check, after the old one settled');
  await settle();
  assert.equal((await answers.readAnswers(slowLibrary.id, [{ kind: 'isbn13', value: slowBook.isbn13 }])).length, 1);
  // With too little of the reader's own time left, the old timeout is the answer.
  let late = 0;
  const tight = backgroundHarness({ provider: { checkAvailability: () => { late++; return new Promise(() => {}); } }, deadlineMs: 60 });
  await tight.lookup.lookupBook({ library: slowLibrary, book: slowBook, editionScope: 'exact', background: true, storedChecked: true });
  await new Promise(resolve => setTimeout(resolve, 45));
  const short = await tight.lookup.lookupBook({ library: slowLibrary, book: slowBook, editionScope: 'exact', background: true, storedChecked: true,
    deadlineAt: Date.now() + 25 });
  assert.equal(short.reason, 'timeout');
  assert.equal(late, 1);
  await tight.settle();
});

test('a book-page check, background included, ends by the caller’s finishBy', async () => {
  const provider = { checkAvailability: () => new Promise(() => {}) };
  const { lookup, settle } = backgroundHarness({ provider, deadlineMs: 100 });
  const startedAt = Date.now();
  const answer = await lookup.lookupBook({ library: slowLibrary, book: slowBook, editionScope: 'exact', background: true, storedChecked: true,
    finishBy: startedAt + 130 });
  assert.equal(answer.reason, 'timeout');
  await settle();
  // Without finishBy it would run on until twice its deadline (200 ms).
  assert.ok(Date.now() - startedAt < 190, `ended at ${Date.now() - startedAt} ms`);
  // finishBy before the reader's own deadline also brings the answer forward.
  const early = Date.now();
  await lookup.lookupBook({ library: slowLibrary, book: otherBook, editionScope: 'exact', background: true, storedChecked: true, finishBy: early + 40 });
  await settle();
  assert.ok(Date.now() - early < 90);
});

test('without background the deadline ends the check, as for /availability', async () => {
  let finished = false;
  const provider = { checkAvailability: async () => { await new Promise(resolve => setTimeout(resolve, 150)); finished = true;
    return { outcome: 'available', matchKind: 'exact_isbn', recognizedExact: true }; } };
  const { lookup, answers, settle } = backgroundHarness({ provider });
  const answer = await lookup.lookupBook({ library: slowLibrary, book: slowBook, editionScope: 'exact' });
  assert.equal(answer.reason, 'timeout');
  await settle();
  await new Promise(resolve => setTimeout(resolve, 200));
  assert.equal(answers.size(), 0);
  assert.equal(finished, true, 'the adapter call itself settles, but nothing is stored');
});

// --- /availability: old and new paths agree ---------------------------------

const publicLibrary = { id: 'koha:example', catalogUrl: 'https://catalog.example.test',
  capabilities: { catalogLookup: true, publicAvailability: true, copyCounts: true, locationAvailability: true, callNumber: true, catalogLink: true } };
const publicEntry = { id: 'koha:example', platform: 'koha', catalogUrl: 'https://catalog.example.test' };
const publicBook = { bookKey: 'v1:isbn:9781625275868', isbn13: '9781625275868', workId: 'OL5W', title: 'Example', authors: ['Author'] };

function availabilityPair(provider, books) {
  const directory = { resolve: id => (id === publicLibrary.id ? publicLibrary : null), entry: id => (id === publicLibrary.id ? publicEntry : null) };
  const old = createPublicAvailabilityService({ directory, books, providerFor: () => provider });
  const { lookup, settle } = harness({ providerFor: () => provider });
  const next = createPublicAvailabilityService({ directory, books, providerFor: () => provider, lookup });
  return { old, next, settle };
}

test('/availability gives the same response on the old and new paths for every observation shape', async () => {
  const observations = [
    { outcome: 'available', matchKind: 'exact_isbn', recognizedExact: true, availableCopies: 2, totalCopies: 3, callNumber: '920 KAL', catalogUrl: 'https://catalog.example.test/r/1' },
    { outcome: 'none_available', matchKind: 'exact_isbn', recognizedExact: true, totalCopies: 1 },
    { outcome: 'in_catalog', matchKind: 'exact_isbn', recognizedExact: true },
    { outcome: 'unknown', matchKind: 'exact_isbn', recognizedExact: true, totalCopies: 2 },
    { outcome: 'unknown', matchKind: 'exact_isbn', recognizedExact: true, loanRestriction: 'not_for_loan', totalCopies: 1, availableCopies: 0 },
    { outcome: 'not_found', matchKind: 'none', recognizedExact: true },
    { outcome: 'not_found', matchKind: 'none' },
    { outcome: 'available', matchKind: 'possible_match' },
    { status: 'available', copies: 2, availableCopies: 1 },
    { status: 'not_found' },
    null,
  ];
  const strip = ({ attemptedAt, observedAt, ...rest }) => rest;
  for (const observation of observations) {
    for (const scope of ['exact', 'work']) {
      const profile = { book: publicBook, isbns: [publicBook.isbn13], titles: [publicBook.title], authors: publicBook.authors, complete: true };
      const books = { resolve: async () => publicBook, ...(scope === 'work' ? { searchProfile: async () => profile } : {}) };
      const provider = { checkAvailability: async () => observation };
      const { old, next } = availabilityPair(provider, books);
      const input = { libraryId: publicLibrary.id, bookKey: publicBook.bookKey, editionScope: scope };
      const before = await old.check(input);
      const after = await next.check(input);
      const clean = value => strip(value.response);
      assert.deepEqual(clean(after), clean(before), `${scope} ${JSON.stringify(observation)}`);
    }
  }
  // Failures keep the same error codes.
  for (const code of ['CATALOG_TIMEOUT', 'CATALOG_PROVIDER_BLOCKED', 'CATALOG_UNRECOGNIZED']) {
    const books = { resolve: async () => publicBook };
    const { old, next } = availabilityPair({ checkAvailability: async () => { throw coded(code, code); } }, books);
    const input = { libraryId: publicLibrary.id, bookKey: publicBook.bookKey, editionScope: 'exact' };
    assert.equal((await next.check(input)).response.errorCode, (await old.check(input)).response.errorCode);
  }
});

test('/availability on real saved pages: e-Granthalaya ISBN record, old and new paths agree', async () => {
  const library = { id: 'egranthalaya:publiclibraries-hkmslib', catalogUrl: 'https://eg4.nic.in/OPAC/Default.aspx?CL_NAME=PUBLICLIBRARIES',
    capabilities: { catalogLookup: true, publicAvailability: true, copyCounts: true, locationAvailability: true, callNumber: true, catalogLink: true } };
  const entry = { id: library.id, platform: 'egranthalaya', name: 'Harekrushna Mahtab State Library', capabilities: ['availability'], baseUrl: 'https://eg4.nic.in',
    catalogUrl: library.catalogUrl, egranthalayaCluster: 'PUBLICLIBRARIES', egranthalayaLibraryCode: 'HKMSLIB', egranthalayaReferenceOnly: true };
  const book = { bookKey: 'v1:isbn:9788131313459', isbn13: '9788131313459', title: '101 great lives', authors: [] };
  const calls = [];
  global.fetch = async (url, options = {}) => {
    calls.push(url);
    if (url.includes('Details.aspx')) return response(url, read('egranthalaya', 'holdings-available.html'));
    return response(url, read('egranthalaya', options.method === 'POST' ? 'search-hit.html' : 'form.html'),
      { headers: options.method === 'POST' ? {} : { 'Set-Cookie': 'ASP.NET_SessionId=anonymous-fixture; path=/; HttpOnly; Secure' } });
  };
  const directory = { resolve: id => (id === library.id ? library : null), entry: id => (id === library.id ? entry : null) };
  const books = { resolve: async () => book };
  const old = await createPublicAvailabilityService({ directory, books }).check({ libraryId: library.id, bookKey: book.bookKey, editionScope: 'exact' });
  const oldCalls = calls.length;
  clearHttpCache(); clearEgranthalayaRefusals();
  const { lookup, settle, answers } = harness();
  const next = await createPublicAvailabilityService({ directory, books, lookup }).check({ libraryId: library.id, bookKey: book.bookKey, editionScope: 'exact' });
  const strip = ({ attemptedAt, observedAt, ...rest }) => rest;
  assert.deepEqual(strip(next.response), strip(old.response));
  assert.ok(['available', 'in_catalog', 'none_available', 'unknown'].includes(old.response.outcome));
  // No request cap on the new path, and no more requests than the old one.
  assert.ok(calls.length - oldCalls <= oldCalls, `${calls.length - oldCalls} vs ${oldCalls}`);
  await settle();
  if (['available', 'in_catalog', 'none_available'].includes(old.response.outcome)) assert.equal(answers.size(), 1);
});

test('without CATALOG_LOOKUP_V2 the new layer is not used', async () => {
  let used = false;
  const lookup = { enabledFor: () => false, checkBook: async () => { used = true; } };
  const directory = { resolve: () => publicLibrary, entry: () => publicEntry };
  const service = createPublicAvailabilityService({ directory, books: { resolve: async () => publicBook }, providerFor: () => ({ checkAvailability: async () => ({ outcome: 'in_catalog', matchKind: 'exact_isbn', recognizedExact: true }) }), lookup });
  assert.equal((await service.check({ libraryId: publicLibrary.id, bookKey: publicBook.bookKey, editionScope: 'exact' })).response.outcome, 'in_catalog');
  assert.equal(used, false);
});

// --- Checker findings ---------------------------------------------------------

test('an exact-edition lookup is not answered by a stored work-level found from another ISBN', async () => {
  const answers = createMemoryAnswerStore();
  await answers.writeAnswers([{ libraryId: 'vega:exact', kind: 'ol_work', value: 'OL9W', answer: 'found', evidence: 'work_isbn',
    matchedIsbn13: '9780140328721', expiresAt: Date.now() + 60_000 }]);
  let calls = 0;
  const { lookup } = harness({ answers, providerFor: () => ({ checkAvailability: async () => { calls++; return { outcome: 'not_found', matchKind: 'none', recognizedExact: true }; } }) });
  const library = { id: 'vega:exact', platform: 'vega', catalogUrl: 'https://v.example' };
  const book = { bookKey: 'k', isbn13: '9788173711466', workId: 'OL9W' };
  const exact = await lookup.lookupBook({ library, book, editionScope: 'exact' });
  assert.deepEqual([exact.outcome, exact.source, calls], ['not_found', 'live', 1]);
  // The work-level question may still use it.
  assert.deepEqual([(await lookup.lookupBook({ library, book })).source, calls], ['stored', 1]);
});

test('a reader who leaves does not cancel the request another reader is sharing', async () => {
  // The first catalog request waits until the first reader leaves; any later
  // one answers at once. No timer decides the order.
  let fetches = 0, fetched;
  const requested = new Promise(resolve => { fetched = resolve; });
  global.fetch = async (url, options) => new Promise((resolve, reject) => {
    fetches++;
    options.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
    if (fetches > 1) resolve(response(url, 'page'));
    fetched();
  });
  const provider = { checkAvailability: isbn => cachedTask(`shared:${isbn}`, async () => {
    await getText('https://k.example/shared', { retries: 0 });
    return { outcome: 'available', matchKind: 'exact_isbn', recognizedExact: true };
  }) };
  const { lookup, health, settle } = harness({ providerFor: () => provider });
  const library = { id: 'koha:shared', platform: 'koha', catalogUrl: 'https://k.example' };
  const book = { bookKey: 'k', isbn13: '9788173711466' };
  const leaving = new AbortController();
  const first = lookup.lookupBook({ library, book, editionScope: 'exact', signal: leaving.signal });
  await requested;
  const second = lookup.lookupBook({ library, book, editionScope: 'exact' });
  await new Promise(resolve => setImmediate(resolve));
  leaving.abort();
  const [left, stayed] = await Promise.all([first, second]);
  assert.deepEqual([left.outcome, left.reason], ['couldnt_check', 'cancelled']);
  assert.equal(stayed.outcome, 'found');
  await settle();
  assert.equal((await health.libraryHealth('koha:shared')).failuresSinceSuccess, 0);
});

test('a per-ISBN marking run whose answers were all unreadable is a failure, not a success', async () => {
  const guard = createHostGuard();
  const { lookup, health, settle } = harness({ guard, providerFor: () => ({ checkAvailability: async () => ({ outcome: 'unknown', matchKind: null }) }) });
  for (let i = 0; i < 3; i++) {
    await collect(lookup.markResults({ library: { id: 'vega:unread', platform: 'vega', catalogUrl: 'https://unread.example' }, query: 'q',
      books: [{ bookKey: 'a', isbn13: '9788173711466' }] }));
  }
  await settle();
  const state = await health.libraryHealth('vega:unread');
  assert.deepEqual([state.lastSuccessAt, state.failuresSinceSuccess], [null, 3]);
  assert.equal(guard.circuitOpen('unread.example'), true);
});

test('result marking ends by its deadline when an edition profile never arrives, and frees the host', async () => {
  let searched = 0;
  const provider = { checkAvailability: async () => ({}), search: async () => { searched++; return []; }, checkMany: async () => assert.fail('no catalog call') };
  const { lookup, guard, health, settle } = harness({ providerFor: () => provider });
  // The title-search strategy never waits for a profile; Calil (ISBN batch) does, until the deadline.
  for (const [platform, host, done] of [['vufind', 'slow-profile.example', { done: true, notAttempted: [], unmatched: ['a'], failed: [] }],
    ['calil', 'api.calil.jp', { done: true, notAttempted: ['a'], unmatched: [], failed: [] }]]) {
    const library = { id: `${platform}:slow`, platform, slug: 'S', catalogUrl: `https://${host}` };
    const run = collect(lookup.markResults({ library, query: 'q', books: [{ bookKey: 'a', title: 'A', profile: new Promise(() => {}) }], deadlineAt: Date.now() + 50 }));
    const settled = await Promise.race([run, new Promise(resolve => setTimeout(() => resolve('still waiting'), 1_000))]);
    assert.deepEqual(settled, [done], platform);
    const slot = guard.tryStartMarking(host);
    assert.ok(slot, platform);
    slot();
  }
  assert.equal(searched, 1);
  await settle();
  // Waiting on Open Library is not the Calil catalog's failure.
  assert.equal(await health.libraryHealth('calil:slow'), null);
});

test('a reader who stops reading marks does not hold the host’s marking slot', async () => {
  const provider = { checkAvailability: async () => ({}), search: async () => [{ recordId: '1', title: 'Wings of fire', isbn: '9788173711466' }] };
  const { lookup, guard } = harness({ providerFor: () => provider });
  const iterator = lookup.markResults({ library: { id: 'vufind:walk', platform: 'vufind', catalogUrl: 'https://walk.example' }, query: 'wings',
    books: [{ bookKey: 'a', title: 'Wings of Fire' }] })[Symbol.asyncIterator]();
  assert.equal((await iterator.next()).value.outcome, 'found');
  const slot = guard.tryStartMarking('walk.example');
  assert.ok(slot);
  slot();
});

// 15 November 2026: a slow academic catalog's timed-out cold lookup was
// recorded with `requests: 0` although its request had been sent and was
// cancelled at the deadline. A timeout must report what actually went out.
test('a lookup that times out still reports the catalog requests it sent', async () => {
  let sent = 0;
  global.fetch = (url, options) => { sent++; return new Promise((_, reject) => options.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })))); };
  const provider = { checkAvailability: async () => { await getText('https://slow.example/search?q=1', { retries: 0 }); return { outcome: 'available', matchKind: 'exact_isbn', recognizedExact: true }; } };
  const { lookup } = harness({ providerFor: () => provider });
  const answer = await lookup.lookupBook({ library: { id: 'vega:slow', platform: 'vega', catalogUrl: 'https://slow.example' },
    book: { bookKey: 'k', isbn13: '9788173711466' }, editionScope: 'exact', deadlineAt: Date.now() + 60 });
  assert.deepEqual([answer.outcome, answer.reason], ['couldnt_check', 'timeout']);
  assert.equal(sent, 1);
  assert.equal(answer.requests, 1);
});

test('Open Library failing to name a work\'s latest ISBN is not counted against an ISBN-only catalog', async () => {
  let catalogCalls = 0;
  const provider = { checkAvailability: async () => assert.fail('unused'), searchBy: 'isbn', search: async () => { catalogCalls++; return []; } };
  const guard = createHostGuard();
  const { lookup, health, settle } = harness({ guard, providerFor: () => provider });
  const entry = { id: 'vega:profile', platform: 'vega', catalogUrl: 'https://profile.example' };
  const book = { workId: 'OL5W', title: 'Wings of fire', authors: [] };
  const failing = { latestIsbn: async () => { throw coded('Open Library is down', 'METADATA_UNAVAILABLE'); } };
  for (let i = 0; i < 3; i++) {
    const down = await lookup.checkBook({ entry, book, bookKey: 'v1:openlibrary:OL5W', lookupKind: 'verified_work', books: failing, attemptedAt: 'now' });
    assert.equal(down.answer.outcome, 'couldnt_check');
  }
  await settle();
  assert.equal(catalogCalls, 0);
  assert.equal(await health.libraryHealth(entry.id), null);
  assert.equal(guard.circuitOpen('profile.example'), false);
});

test('waiting for a busy host slot on this instance is couldn’t check, but not the catalog’s failure', async () => {
  const guard = createHostGuard();
  const { lookup, health, settle } = harness({ guard, providerFor: () => ({ checkAvailability: async () => assert.fail('no catalog request') }) });
  const entry = { id: 'evergreen:busy', platform: 'evergreen', catalogUrl: 'https://busy.example' };
  const release = await guard.acquire('busy.example', 1);
  for (let i = 0; i < 3; i++) {
    const answer = await lookup.lookupBook({ library: entry, book: { bookKey: 'k', isbn13: '9788173711466' }, editionScope: 'exact', deadlineAt: Date.now() + 20 });
    assert.deepEqual([answer.outcome, answer.reason], ['couldnt_check', 'timeout']);
  }
  release();
  await settle();
  assert.equal(await health.libraryHealth(entry.id), null);
  assert.equal(guard.circuitOpen('busy.example'), false);
});

test('every book check writes one library_check log line with its reason, never the book', async () => {
  const lines = [];
  const pending = [];
  const answers = createMemoryAnswerStore();
  const recorder = createLookupRecorder({ answers, health: createMemoryHealthRecord(), defer: task => pending.push(task()), log: line => lines.push(line) });
  let mode = 'found';
  const provider = { checkAvailability: async () => {
    if (mode === 'blocked') throw Object.assign(new Error('robots'), { code: 'CATALOG_ROBOTS_DISALLOWED' });
    return mode === 'found' ? { outcome: 'available', matchKind: 'exact_isbn', recognizedExact: true } : { outcome: 'not_found', matchKind: 'none', recognizedExact: true };
  } };
  const lookup = createCatalogLookup({ providerFor: () => provider, recorder, platforms: UNPACED, env: { CATALOG_LOOKUP_V2: 'all' } });
  const library = { id: 'koha:log', platform: 'koha', catalogUrl: 'https://k.example' };
  const book = { bookKey: 'v1:isbn:9788173711466', isbn13: '9788173711466', title: 'Wings of Fire', authors: ['Kalam'] };
  await lookup.lookupBook({ library, book, editionScope: 'exact' });
  await Promise.all(pending);
  // The stored answer: the same line, stored, no request.
  await lookup.lookupBook({ library, book, editionScope: 'exact' });
  mode = 'blocked';
  await lookup.lookupBook({ library: { ...library, id: 'koha:log2' }, book, editionScope: 'exact' });
  assert.equal(lines.length, 3);
  assert.deepEqual(lines.map(line => [line.event, line.outcome, line.reason, line.stored, line.bookKeyKind]), [
    ['library_check', 'found', null, false, 'isbn'],
    ['library_check', 'found', null, true, 'isbn'],
    ['library_check', 'couldnt_check', 'blocked', false, 'isbn'],
  ]);
  assert.deepEqual(Object.keys(lines[0]).sort(), ['afterReply', 'bookKeyKind', 'durationMs', 'errorCode', 'event', 'evidence', 'foundBy', 'host', 'libraryId', 'lookupKind',
    'outcome', 'platform', 'reason', 'requests', 'stored', 'matchCount'].sort());
  // An exact-edition check is not a work search: no search to name.
  assert.deepEqual([lines[0].foundBy, lines[0].matchCount], [null, 0]);
  assert.equal(lines[0].evidence, 'exact_isbn');
  assert.equal(lines[0].lookupKind, 'exact_isbn');
  assert.equal(lines[0].host, 'k.example');
  assert.equal(lines[2].errorCode, 'CATALOG_ROBOTS_DISALLOWED');
  const text = JSON.stringify(lines);
  assert.ok(!/Wings|Kalam|9788173711466|OL\d+W/.test(text), 'no title, author, ISBN or work ID');
});

test('the log line names the term that found the book (foundBy) and how many rows it lists, never the book', async () => {
  const library = { id: 'koha:found-by', platform: 'koha', catalogUrl: 'https://k.example' };
  const run = async (book, rows) => {
    const lines = [];
    const { lookup } = harness({ providerFor: () => ({ checkAvailability: async () => assert.fail('unused'), search: async () => rows }), log: line => lines.push(line) });
    const answer = await lookup.lookupBook({ library, book, storedChecked: true });
    assert.equal(answer.outcome, 'found');
    assert.equal(Object.keys(answer).includes('foundBy'), false, 'never on the answer itself');
    return lines.at(-1);
  };
  const viaTitle = await run({ bookKey: 'v1:isbn:9788173711466', isbn13: '9788173711466', workId: 'OL1037811W', title: 'Wings of Fire', authors: ['A. P. J. Abdul Kalam'] },
    [{ title: 'Wings of Fire' }, { title: 'Wings of fire: an autobiography' }]);
  assert.deepEqual([viaTitle.foundBy, viaTitle.matchCount, viaTitle.evidence, viaTitle.bookKeyKind], ['title', 2, 'title_match', 'isbn']);
  const viaIsbn = await run({ bookKey: 'v1:isbn:9788173711466', isbn13: '9788173711466', title: '' }, [{ title: 'Wings of fire', isbn: '9788173711466' }]);
  assert.deepEqual([viaIsbn.foundBy, viaIsbn.matchCount, viaIsbn.evidence], ['isbn', 1, 'exact_isbn']);
  assert.ok(!/Wings|Kalam|9788173|OL1037811W/.test(JSON.stringify([viaIsbn, viaTitle])));
});

test('a failed work search writes the adapter\'s own cause beside its code (CODE:CAUSE) in the log line and the health record, never in the answer', async () => {
  const library = { id: 'polaris:cause', platform: 'polaris', catalogUrl: 'https://p.example' };
  const book = { bookKey: 'v1:isbn:9788173711466', isbn13: '9788173711466', workId: 'OL1037811W', title: 'Wings of Fire', authors: ['A. P. J. Abdul Kalam'] };
  const lines = [], recorded = [], pending = [];
  const health = { recordOutcome: async outcome => { recorded.push(outcome); }, libraryHealth: async () => null };
  const recorder = createLookupRecorder({ answers: createMemoryAnswerStore(), health, defer: task => pending.push(task()), log: line => lines.push(line) });
  const failure = Object.assign(new Error('unreadable'), { code: 'CATALOG_UNRECOGNIZED', cause: { code: 'POLARIS_SESSION_CHANGED' } });
  const lookup = createCatalogLookup({ providerFor: () => ({ search: async () => { throw failure; } }), recorder, platforms: UNPACED, env: { CATALOG_LOOKUP_V2: 'all' } });
  const answer = await lookup.lookupBook({ library, book, storedChecked: true });
  await Promise.all(pending);
  assert.deepEqual([answer.outcome, answer.reason], ['couldnt_check', 'unrecognized']);
  assert.ok(!/POLARIS|SESSION/.test(JSON.stringify(answer)), 'the cause never reaches the reader');
  assert.equal(lines.at(-1).errorCode, 'CATALOG_UNRECOGNIZED:POLARIS_SESSION_CHANGED');
  assert.equal(recorded.length, 1);
  assert.deepEqual([recorded[0].ok, recorded[0].reason, recorded[0].errorCode], [false, 'unrecognized', 'CATALOG_UNRECOGNIZED:POLARIS_SESSION_CHANGED']);
});

test('a US library\'s /availability check always goes through the lookup layer (robots.txt and the host pacing), whatever CATALOG_LOOKUP_V2 says', async () => {
  const usEntry = { id: 'evergreen:athens-regional-ga', platform: 'evergreen', country: 'US', baseUrl: 'https://gapines.org', evergreenOrgId: 6, evergreenSite: 'ARL' };
  const usLibrary = { ...publicLibrary, id: usEntry.id };
  let layer = 0, oldPath = 0;
  const lookup = { enabledFor: () => false, checkBook: async () => { layer += 1; return { response: { outcome: 'unknown', lookupKind: 'exact_isbn', matchKind: null, freshness: 'none' } }; } };
  const directory = { resolve: id => (id === usEntry.id ? usLibrary : publicLibrary), entry: id => (id === usEntry.id ? usEntry : publicEntry) };
  const providerFor = () => ({ checkAvailability: async () => { oldPath += 1; return { outcome: 'in_catalog', matchKind: 'exact_isbn', recognizedExact: true }; } });
  const service = createPublicAvailabilityService({ directory, books: { resolve: async () => publicBook }, providerFor, lookup });
  await service.check({ libraryId: usEntry.id, bookKey: publicBook.bookKey, editionScope: 'exact' });
  assert.deepEqual([layer, oldPath], [1, 0]);
  // A library outside the US keeps the old path while the flag does not name its platform.
  await service.check({ libraryId: publicLibrary.id, bookKey: publicBook.bookKey, editionScope: 'exact' });
  assert.deepEqual([layer, oldPath], [1, 1]);
});
