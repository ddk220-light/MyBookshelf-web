import assert from 'node:assert/strict';
import test from 'node:test';
import express from 'express';
import request from 'supertest';
import { makeTestApp } from '../test/helpers.js';
import { alertBookPath, createPublicV2Router } from './router.js';
import { createCatalogStore } from '../catalog-store/index.js';
import { readCatalogStoreConfig } from '../catalog-store/config.js';
import { createCatalogPolicy } from '../catalog-store/policy.js';
import { createCatalogMaintenanceMiddleware } from '../catalog-store/cron.js';
import { createCatalogLookup, createLookupRecorder, PLATFORMS } from '../services/catalog-lookup/index.js';

// Book-alert routes, the alert flag on a "not found" answer, and the weekly
// check's lookup. The catalog is a fake provider: no test reaches a library.

const UNPACED = Object.fromEntries(Object.entries(PLATFORMS).map(([id, value]) => [id, { ...value, minIntervalMs: 0 }]));
const vega = { id: 'vega:test', platform: 'vega', catalogUrl: 'https://catalog.example/' };
const publicOf = entry => ({ id: entry.id, name: 'Test Library', catalogUrl: entry.catalogUrl,
  capabilities: { catalogLookup: true, publicAvailability: true, copyCounts: false, locationAvailability: false, callNumber: false, catalogLink: true } });
const directory = { resolve: id => (id === vega.id ? publicOf(vega) : null), entry: id => (id === vega.id ? vega : null),
  search: () => [], browse: () => ({ libraries: [], total: 0, nextOffset: null }) };
const ISBN = '9788173711466';
const BOOK = `v1:isbn:${ISBN}`;
const known = { [BOOK]: { bookKey: BOOK, isbn13: ISBN, title: 'Wings of Fire', authors: ['A. P. J. Abdul Kalam'] } };
const books = { search: async () => ({ kind: 'candidates', candidates: [] }), resolve: async key => known[key] || null };

function stubAlerts({ available = true, offered = true, result = 'sent' } = {}) {
  const calls = [];
  return {
    calls,
    available,
    offered: args => { calls.push(['offered', args]); return offered; },
    request: async (parsed, context) => { calls.push(['request', parsed, context]); return result; },
    preview: async token => { calls.push(['preview', token]); return token === 'c'.repeat(43) ? { status: 'pending', title: 'Wings of Fire', library: 'Test Library' } : { status: 'expired' }; },
    confirm: async token => { calls.push(['confirm', token]); return token === 'c'.repeat(43) ? { status: 'confirmed', title: 'Wings of Fire', library: 'Test Library' } : { status: 'expired' }; },
    stop: async token => (token.startsWith('o.') ? { status: 'stopped', scope: 'one' } : null),
  };
}

function harness({ alerts = stubAlerts(), observe = () => ({ outcome: 'not_found', matchKind: 'none', recognizedExact: true }), bookService = books } = {}) {
  const defer = task => { Promise.resolve().then(task).catch(() => {}); };
  const config = { ...readCatalogStoreConfig({}) };
  const built = createCatalogStore({ config, db: null, defer, env: {}, policy: createCatalogPolicy({ policies: { schemaVersion: 1, libraries: {} } }) });
  const store = { ...built, alerts };
  const calls = [];
  const provider = { checkAvailability: async isbn => { calls.push(isbn); return observe(isbn); } };
  const lookup = createCatalogLookup({ providerFor: () => provider, robots: null, platforms: UNPACED, env: {},
    recorder: createLookupRecorder({ answers: store.answers, health: store.health, policyFor: store.policyFor, defer }), hostGate: store.hostGate });
  const router = createPublicV2Router({ directory, books: bookService, catalogStore: store, lookup, rateLimit: { limit: 1000 } });
  const app = makeTestApp(app => { app.set('trust proxy', 1); app.use('/api/v2', router); });
  return { app, router, calls, alerts };
}

test('a "not found" answer says an alert can be asked for; a found one, or alerts off, never does', async () => {
  const { app } = harness();
  const missing = await request(app).post('/api/v2/holdings/check').send({ libraryId: vega.id, bookKey: BOOK });
  assert.equal(missing.body.answer, 'not_found');
  assert.equal(missing.body.alert, true);
  const found = harness({ observe: () => ({ outcome: 'available', matchKind: 'exact_isbn', recognizedExact: true }) });
  const there = await request(found.app).post('/api/v2/holdings/check').send({ libraryId: vega.id, bookKey: BOOK });
  assert.equal(there.body.answer, 'found');
  assert.equal('alert' in there.body, false);
  for (const alerts of [stubAlerts({ offered: false }), stubAlerts({ available: false, offered: false }), null]) {
    const off = harness({ alerts });
    const reply = await request(off.app).post('/api/v2/holdings/check').send({ libraryId: vega.id, bookKey: BOOK });
    assert.equal(reply.body.answer, 'not_found');
    assert.equal('alert' in reply.body, false);
  }
});

test('the alert routes: off answers as an unknown endpoint', async () => {
  for (const alerts of [stubAlerts({ available: false }), null]) {
    const { app } = harness({ alerts });
    for (const path of ['/api/v2/alerts', '/api/v2/alerts/preview', '/api/v2/alerts/confirm', '/api/v2/alerts/stop', '/api/v2/alerts/unsubscribe?token=o.x']) {
      const reply = await request(app).post(path).send({ email: 'reader@example.org', libraryId: vega.id, bookKey: BOOK, token: 'x' });
      assert.equal(reply.status, 404, path);
      assert.equal(reply.body.error.code, 'NOT_FOUND');
    }
  }
  // The real service with no switch set (process env in tests) is off.
  assert.equal(createCatalogStore({ env: {} }).alerts.available, false);
});

test('asking for an alert: the server’s own title and library name, never words from the request, and a reply that says nothing about the address', async () => {
  const { app, alerts } = harness();
  const reply = await request(app).post('/api/v2/alerts').send({ email: 'reader@example.org', libraryId: vega.id, bookKey: BOOK });
  assert.equal(reply.status, 202);
  assert.deepEqual(reply.body, {});
  const [, parsed, context] = alerts.calls.find(([kind]) => kind === 'request');
  assert.deepEqual(parsed, { email: 'reader@example.org', libraryId: vega.id, bookKey: BOOK });
  assert.deepEqual({ ...context, address: undefined }, { address: undefined, libraryName: 'Test Library', title: 'Wings of Fire', bookPath: `/app/books/${encodeURIComponent(BOOK)}` });
  for (const [body, status, code] of [
    [{ email: 'not an address', libraryId: vega.id, bookKey: BOOK }, 400, 'INVALID_EMAIL'],
    [{ email: 'reader@example.org', libraryId: vega.id, bookKey: BOOK, title: 'Click here' }, 400, 'INVALID_REQUEST'],
    [{ email: 'reader@example.org', libraryId: 'vega:other', bookKey: BOOK }, 404, 'LIBRARY_NOT_FOUND'],
    [{ email: 'reader@example.org', libraryId: vega.id, bookKey: 'v1:isbn:9780140328721' }, 404, 'BOOK_NOT_FOUND'],
  ]) {
    const refused = await request(app).post('/api/v2/alerts').send(body);
    assert.deepEqual([refused.status, refused.body.error.code], [status, code], JSON.stringify(body));
    assert.ok(!JSON.stringify(refused.body).includes('reader@'), 'no address in a reply');
  }
  const notOffered = harness({ alerts: stubAlerts({ offered: false }) });
  assert.equal((await request(notOffered.app).post('/api/v2/alerts').send({ email: 'reader@example.org', libraryId: vega.id, bookKey: BOOK })).body.error.code, 'ALERT_NOT_OFFERED');
  const limited = harness({ alerts: stubAlerts({ result: 'limited' }) });
  assert.equal((await request(limited.app).post('/api/v2/alerts').send({ email: 'reader@example.org', libraryId: vega.id, bookKey: BOOK })).status, 429);
});

test('preview (changes nothing), confirm, stop and the one-click stop', async () => {
  const alerts = stubAlerts();
  const { app } = harness({ alerts });
  assert.deepEqual((await request(app).post('/api/v2/alerts/preview').send({ token: 'c'.repeat(43) })).body, { status: 'pending', title: 'Wings of Fire', library: 'Test Library' });
  assert.deepEqual((await request(app).post('/api/v2/alerts/preview').send({ token: 'old' })).body, { status: 'expired' });
  assert.deepEqual(alerts.calls.filter(call => call[0] === 'confirm'), [], 'opening the link confirms nothing');
  assert.deepEqual((await request(app).post('/api/v2/alerts/confirm').send({ token: 'c'.repeat(43) })).body, { status: 'confirmed', title: 'Wings of Fire', library: 'Test Library' });
  assert.deepEqual((await request(app).post('/api/v2/alerts/confirm').send({ token: 'old' })).body, { status: 'expired' });
  assert.deepEqual((await request(app).post('/api/v2/alerts/stop').send({ token: 'o.signed' })).body, { status: 'stopped', scope: 'one' });
  assert.equal((await request(app).post('/api/v2/alerts/stop').send({ token: 'forged' })).status, 400);
  // RFC 8058: the mail app posts a form body; the token is in the address.
  const oneClick = await request(app).post('/api/v2/alerts/unsubscribe?token=o.signed').type('form').send('List-Unsubscribe=One-Click');
  assert.deepEqual([oneClick.status, oneClick.body], [200, {}]);
  assert.equal((await request(app).post('/api/v2/alerts/unsubscribe').type('form').send('List-Unsubscribe=One-Click')).status, 400);
});

test('the found email links to the library’s own page for the book when it has one', () => {
  assert.equal(alertBookPath({ id: vega.id }, BOOK), `/app/books/${encodeURIComponent(BOOK)}`);
});

test('the weekly check is a reader’s tap that looks again past a stored "not found", but uses a stored "found"', async () => {
  let answer = { outcome: 'not_found', matchKind: 'none', recognizedExact: true };
  const { app, router, calls } = harness({ observe: () => answer });
  await request(app).post('/api/v2/holdings/check').send({ libraryId: vega.id, bookKey: BOOK });
  assert.equal(calls.length, 1);
  await request(app).post('/api/v2/holdings/check').send({ libraryId: vega.id, bookKey: BOOK });
  assert.equal(calls.length, 1, 'a reader is answered from the store');
  answer = { outcome: 'available', matchKind: 'exact_isbn', recognizedExact: true };
  assert.deepEqual(await router.bookAlerts.check({ libraryId: vega.id, bookKey: BOOK }), { answer: 'found' });
  assert.equal(calls.length, 2, 'the weekly check asked the (fake) catalog again');
  assert.deepEqual(await router.bookAlerts.check({ libraryId: vega.id, bookKey: BOOK }), { answer: 'found' });
  assert.equal(calls.length, 2, 'a stored "found" is used');
  assert.deepEqual(await router.bookAlerts.check({ libraryId: 'vega:other', bookKey: BOOK }), { answer: 'unknown' });
  assert.equal(router.bookAlerts.library(vega.id).name, 'Test Library');
});

test('the daily job runs the alert check in production only, with alerts on, after the maintenance', async () => {
  const SECRET = 'a synthetic cron secret that is long enough for tests';
  const env = { CRON_SECRET: SECRET, CATALOG_STORE_ENABLED: 'true', CATALOG_DATABASE_URL: 'postgres://runtime@example.invalid/db',
    CATALOG_WORKER_DATABASE_URL: 'postgres://worker@example.invalid/db', CATALOG_BUCKET_SECRET: 'b'.repeat(40),
    BOOK_ALERTS: 'on', RESEND_API_KEY: 're_test', ACCOUNTS_MAIL_FROM: 'MyBookshelf <a@example.org>' };
  const db = { query: async sql => ({ rows: /rolsuper/.test(sql) ? [{ rolsuper: false, rolbypassrls: false, owns: false }] : [], rowCount: 0 }), end: async () => {} };
  const bookAlerts = { check: async () => ({ answer: 'not_found' }), library: () => null, bookPath: () => '/' };
  for (const [vercelEnv, switched, expectRun] of [['production', 'on', true], ['preview', 'on', false], [undefined, 'on', false], ['production', '', false]]) {
    const runs = [];
    const middleware = createCatalogMaintenanceMiddleware({ env: { ...env, BOOK_ALERTS: switched, ...(vercelEnv ? { VERCEL_ENV: vercelEnv } : {}) },
      connect: () => db, frontPage: async () => null, bookAlerts: () => bookAlerts,
      alertChecks: async options => { runs.push(options); return { due: 2, checked: 1, found: 0, mailed: 0, skipped: 1 }; } });
    const reply = await request(express().use(middleware)).get('/api/internal/catalog-maintenance').set('Authorization', `Bearer ${SECRET}`);
    assert.equal(reply.status, 200, String(vercelEnv));
    assert.equal(runs.length, expectRun ? 1 : 0, `${vercelEnv} ${switched}`);
    if (expectRun) {
      assert.equal(runs[0].db, db, 'the verified worker connection');
      assert.equal(runs[0].check, bookAlerts.check);
      assert.deepEqual(reply.body.alertChecks, { due: 2, checked: 1, found: 0, mailed: 0, skipped: 1 });
    } else assert.equal('alertChecks' in reply.body, false);
  }
});
