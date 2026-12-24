import assert from 'node:assert/strict';
import test from 'node:test';
import request from 'supertest';
import { makeTestApp } from '../test/helpers.js';
import { CHECK_STATUS_CACHE, createCatalogSiblings, createPublicV2Router } from './router.js';
import { createRedactedTelemetrySink } from './telemetry.js';

const library = {
  id: 'koha:example', name: 'Example Library', city: 'Chennai', region: 'Tamil Nadu', country: 'India',
  capabilities: { catalogLookup: true, publicAvailability: true, copyCounts: false, locationAvailability: false, callNumber: false, catalogLink: false },
  health: 'operational',
};
const book = { bookKey: 'v1:isbn:9781625275868', isbn13: '9781625275868', title: 'Example', authors: ['Author'] };

function app(telemetry) {
  const directory = { search: () => [library], resolve: (id) => id === library.id ? library : null, browse: ({ country, region }) => ({ libraries: country === 'IN' && region === 'Tamil Nadu' ? [library] : [], total: country === 'IN' && region === 'Tamil Nadu' ? 1 : 0, nextOffset: null }) };
  const books = {
    search: async ({ isbnLike, isbn13 }) => isbnLike && !isbn13 ? { kind: 'invalid' } : { kind: 'exact', book },
    resolve: async (key) => key === book.bookKey ? book : null,
  };
  const availability = { check: async () => ({ kind: 'result', response: { outcome: 'available', lookupKind: 'exact_isbn', matchKind: 'exact_isbn', freshness: 'fresh', observedAt: '2026-08-03T12:00:00.000Z', attemptedAt: '2026-08-03T12:00:00.000Z' } }) };
  return makeTestApp((expressApp) => expressApp.use('/api/v2', createPublicV2Router({ directory, books, availability, telemetry, rateLimit: { limit: 100 } })));
}

test('public v2 routes work without consuming or setting an identity cookie', async () => {
  const telemetry = createRedactedTelemetrySink();
  const response = await request(app(telemetry))
    .post('/api/v2/books/search')
    .set('Cookie', ['mb_session=old-session', 'mb_key=old-key'])
    .send({ query: '9781625275868' });
  assert.equal(response.status, 200);
  assert.deepEqual(response.body, { kind: 'exact', book });
  assert.equal(response.headers['set-cookie'], undefined);
  assert.equal(response.headers['referrer-policy'], 'no-referrer');
  assert.equal(response.headers['cache-control'], 'no-store');
  assert.deepEqual(telemetry.events(), [{ operation: 'book_search', outcome: '200', durationMs: telemetry.events()[0].durationMs }]);
});

test('public v2 returns bounded structured errors and public-only results', async () => {
  const target = app();
  assert.equal((await request(target).post('/api/v2/libraries/resolve').send({ libraryId: library.id })).body.library.id, library.id);
  assert.equal((await request(target).post('/api/v2/libraries/resolve').send({ libraryId: 'koha:missing' })).status, 404);
  const invalid = await request(target).post('/api/v2/books/search').send({ query: '9781625275869' });
  assert.equal(invalid.status, 400);
  assert.equal(invalid.body.error.code, 'INVALID_REQUEST');
  const missing = await request(target).post('/api/v2/books/resolve').send({ bookKey: 'v1:isbn:9781625275869' });
  assert.equal(missing.status, 404);
  assert.equal((await request(target).post('/api/v2/availability').send({ libraryId: library.id, bookKey: book.bookKey })).status, 404);
});

test('library discovery is anonymous and returns public-only headers', async () => {
  const response = await request(app()).post('/api/v2/libraries/discover').set('Cookie', 'mb_session=old-session').send({ country: 'IN', region: 'Tamil Nadu' });
  assert.equal(response.status, 200);
  assert.equal(response.headers['set-cookie'], undefined);
  assert.equal((await request(app()).post('/api/v2/libraries/discover').send({ country: 'INVALID' })).status, 400);
});

test('catalog timeouts survive search response boundaries', async () => {
  const timeout = async () => { throw Object.assign(new Error('upstream timed out'), { code: 'CATALOG_TIMEOUT' }); };
  const target = makeTestApp(app => app.use('/api/v2', createPublicV2Router({ books: { search: timeout } })));
  const response = await request(target).post('/api/v2/books/search').send({ query: 'Wings of Fire' });
  assert.equal(response.status, 503);
  assert.equal(response.body.error.code, 'CATALOG_TIMEOUT');
});

test('a native-script query a catalog cannot run is a 400 explanation, not a 503 outage', async () => {
  const unsupported = async () => { throw Object.assign(new Error('Latin letters only'), { code: 'CATALOG_QUERY_UNSUPPORTED' }); };
  const target = makeTestApp(app => app.use('/api/v2', createPublicV2Router({ books: { search: unsupported }, availability: { check: unsupported } })));
  const response = await request(target).post('/api/v2/books/search').send({ query: 'వేయి పడగలు' });
  assert.equal(response.status, 400);
  assert.equal(response.body.error.code, 'CATALOG_QUERY_UNSUPPORTED');
  assert.match(response.body.error.message, /romanised spelling/);
});

// Plan 4.6.2: search text reaches storage only through the anonymous
// operational log, scrubbed, and never with an address, agent or position.
test('the anonymous log receives scrubbed search text and never the IP, user agent or coordinates', async () => {
  const { createCatalogStore } = await import('../catalog-store/index.js');
  const rows = [];
  // The log is written after the response is sent: wait for each row itself.
  let rowWritten = () => {};
  const nextRow = () => new Promise(resolve => { rowWritten = resolve; });
  const catalogStore = createCatalogStore({ env: { USAGE_LOG_ENABLED: 'true' }, db: null, defer: task => task(), usageSink: row => { rows.push(row); rowWritten(); } });
  const telemetry = createRedactedTelemetrySink();
  const directory = { search: () => [library], resolve: id => id === library.id ? library : null, browse: () => ({ libraries: [], total: 0, nextOffset: null }) };
  const books = { search: async () => ({ kind: 'candidates', candidates: [book] }), resolve: async () => book };
  const target = makeTestApp(expressApp => expressApp.use('/api/v2', createPublicV2Router({ directory, books, telemetry, catalogStore, rateLimit: { limit: 100 } })));
  let written = nextRow();
  const response = await request(target).post('/api/v2/books/search')
    .set('User-Agent', 'Synthetic-Agent/1.0').set('X-Forwarded-For', '203.0.113.7')
    .send({ query: 'wings of fire reader@example.test 98765432101' });
  assert.equal(response.status, 200);
  await written;
  const search = rows.find(row => row.kind === 'book_search');
  assert.ok(search, 'one book_search row');
  assert.equal(search.queryText, 'wings of fire [removed] [removed]');
  const stored = JSON.stringify(rows);
  for (const secret of ['203.0.113.7', 'Synthetic-Agent', 'reader@example.test', '98765432101']) assert.ok(!stored.includes(secret), secret);
  // Telemetry never carries the text.
  assert.ok(!JSON.stringify(telemetry.events()).includes('wings'));
  written = nextRow();
  await request(target).post('/api/v2/libraries/discover').send({ lat: 13.08, lon: 80.27 });
  await written;
  assert.ok(rows.some(row => row.kind === 'near_me'), 'one near_me row');
  assert.ok(!JSON.stringify(rows).includes('13.08') && !JSON.stringify(rows).includes('80.27'));
});

test('check-status answers one field from the health record, cached at the CDN only when it was read, and is checkable whenever it cannot tell', async () => {
  const entries = [
    { id: 'koha:walled', platform: 'koha', baseUrl: 'https://walled.example/' },
    { id: 'polaris:share-a', platform: 'polaris', baseUrl: 'https://share.example/', polarisPath: '' },
    { id: 'polaris:share-b', platform: 'polaris', baseUrl: 'https://share.example/', polarisPath: '' },
    { id: 'polaris:share-other-profile', platform: 'polaris', baseUrl: 'https://share.example/', polarisPath: '', polarisCtx: '9.1033.0.0.1' },
    { id: 'polaris:alone', platform: 'polaris', baseUrl: 'https://share.example/', polarisPath: '/polaris' },
  ];
  const asked = [];
  const answers = { 'koha:walled': { checkable: false, reason: 'blocked', read: true, failures: 12, lastFailureAt: 1 } };
  const store = (overrides = {}) => ({ durable: true, defer: () => {}, policyFor: () => null, answers: {}, hostGate: null, usage: { record() {} }, alerts: null,
    health: { checkStatus: async (libraryId, options) => { asked.push([libraryId, options]); if (libraryId === 'polaris:alone') throw new Error('database down'); return answers[libraryId] || { checkable: true, reason: null, read: true }; } },
    ...overrides });
  const make = catalogStore => makeTestApp(expressApp => expressApp.use('/api/v2', createPublicV2Router({ catalogStore, lookup: {}, availability: {}, books: {}, rateLimit: { limit: 100 },
    catalogSiblings: createCatalogSiblings(entries) })));
  const service = make(store());

  const off = await request(service).get('/api/v2/libraries/check-status').query({ libraryId: 'koha:walled' }).expect(200);
  // Only the one field: no reason, count, time or code leaves the health record.
  assert.deepEqual(off.body, { checkable: false });
  assert.equal(off.headers['cache-control'], 'public, s-maxage=900');
  assert.equal(CHECK_STATUS_CACHE, 'public, s-maxage=900');
  assert.equal(off.headers['set-cookie'], undefined);

  // The entries of the same catalog (origin, path and context) are passed as its siblings; another profile or path is another catalog.
  const on = await request(service).get('/api/v2/libraries/check-status').query({ libraryId: 'polaris:share-a' }).expect(200);
  assert.deepEqual(on.body, { checkable: true });
  assert.equal(on.headers['cache-control'], 'public, s-maxage=900');
  assert.deepEqual(asked.at(-1), ['polaris:share-a', { siblings: ['polaris:share-b'] }]);

  // Another spelling of the same query (a bare colon, a trailing "&") is answered, but never kept at the CDN.
  for (const spelled of ['/api/v2/libraries/check-status?libraryId=koha:walled', '/api/v2/libraries/check-status?libraryId=koha%3Awalled&', '/api/v2/libraries/check-status/?libraryId=koha%3Awalled', '/api/v2/libraries/check-status?libraryId=koha%3awalled']) {
    const other = await request(service).get(spelled).expect(200);
    assert.deepEqual(other.body, { checkable: false }, spelled);
    assert.equal(other.headers['cache-control'], 'no-store', spelled);
  }
  assert.equal((await request(service).get('/api/v2/libraries/check-status?libraryId=koha%3Awalled').expect(200)).headers['cache-control'], 'public, s-maxage=900');

  // A library the directory does not know: checkable, and the database is not asked.
  const before = asked.length;
  const unknown = await request(service).get('/api/v2/libraries/check-status').query({ libraryId: 'koha:nobody' }).expect(200);
  assert.deepEqual(unknown.body, { checkable: true });
  assert.equal(asked.length, before);
  // Nothing was read, so nothing is kept at the CDN: unknown IDs cannot fill its cache.
  assert.equal(unknown.headers['cache-control'], 'no-store');
  // A failed read: checkable, and not kept at the CDN.
  const failed = await request(service).get('/api/v2/libraries/check-status').query({ libraryId: 'polaris:alone' }).expect(200);
  assert.deepEqual(failed.body, { checkable: true });
  assert.equal(failed.headers['cache-control'], 'no-store');
  // No durable store (an instance without the database): checkable, nothing read.
  const memory = make(store({ durable: false }));
  const unread = await request(memory).get('/api/v2/libraries/check-status').query({ libraryId: 'koha:walled' }).expect(200);
  assert.deepEqual(unread.body, { checkable: true });
  assert.equal(unread.headers['cache-control'], 'no-store');
  assert.equal(asked.length, before + 1);
  // No ID, or one that is not a library ID: a 400.
  // Nor any other query key: one library's answer has one address at the CDN.
  for (const query of [{}, { libraryId: '' }, { libraryId: 'x' }, { libraryId: 'koha:a b' }, { libraryId: ['koha:walled', 'koha:b'] },
    { libraryId: 'koha:walled', v: '1' }, { libraryId: 'koha:walled', utm_source: 'x' }, { libraryId: 'koha:walled', LibraryId: 'koha:walled' }]) {
    const invalid = await request(service).get('/api/v2/libraries/check-status').query(query).expect(400);
    assert.equal(invalid.body.error.code, 'INVALID_REQUEST');
  }
});

test('check-status has its own rate-limit bucket: a page view never uses up a reader\'s Check taps', async () => {
  const store = { durable: false, defer: () => {}, policyFor: () => null, answers: {}, hostGate: null, usage: { record() {} }, alerts: null, health: {} };
  const service = makeTestApp(expressApp => expressApp.use('/api/v2', createPublicV2Router({ catalogStore: store, lookup: {}, availability: {}, books: {},
    rateLimit: { limit: 2 }, checkStatusRateLimit: { limit: 3 }, catalogSiblings: createCatalogSiblings([]) })));
  const status = () => request(service).get('/api/v2/libraries/check-status').query({ libraryId: 'koha:walled' });
  const other = () => request(service).post('/api/v2/holdings/check').send({});
  // Three status reads use none of the two requests the shared bucket allows...
  for (let i = 0; i < 3; i += 1) await status().expect(200);
  assert.notEqual((await other()).status, 429);
  assert.notEqual((await other()).status, 429);
  assert.equal((await other()).status, 429);
  // ...and its own bucket ends by itself, whatever the shared one holds.
  assert.equal((await status()).status, 429);
});

test('the directory\'s SHARE members are one catalog: each has the other 207 as siblings', () => {
  const siblings = createCatalogSiblings();
  const share = siblings('polaris:share-decatur-public-library-il');
  assert.equal(share.length, 207);
  assert.ok(share.every(id => id.startsWith('polaris:') && id !== 'polaris:share-decatur-public-library-il'));
  assert.equal(siblings('koha:nobody'), null);
});
