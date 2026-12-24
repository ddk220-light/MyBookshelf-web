import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { Router } from 'express';
import request from 'supertest';

import { createAnonymousApp } from '../anonymousApp.js';
import { createShortLinkHandler } from './handler.js';
import { UNKNOWN_DESTINATION, RESERVED_SLUGS, isValidLink, parseLongUrl, toStoredValue } from '../../shared/short-links.mjs';

const KNOWN_CACHE = 'public, max-age=0, s-maxage=300';
const registry = readFileSync(new URL('../../testdata/short-links/link-registry.csv', import.meta.url), 'utf8')
  .trim().split('\n').slice(1).map(line => { const cells = line.split(','); return { id: cells[0], url: cells[9] }; });
const longUrl = id => registry.find(row => row.id === id).url;
const pathOf = url => url.slice('https://mybookshelf.cloud'.length);

function target({ items = {}, store, bundled, accounts } = {}) {
  const calls = { store: 0 };
  const counted = store ?? { getAll: async () => { calls.store += 1; return items; } };
  const shortLinks = createShortLinkHandler({ store: counted, ...(bundled ? { bundled } : {}) });
  return { app: createAnonymousApp({ publicRouter: Router(), shortLinks, accounts }), calls };
}

function get(app, address) {
  return request(app).get(address).set('Accept', 'text/html').set('Cookie', ['mb_session=old', 'mb_key=old']).redirects(0);
}

function assertRedirect(response, location, cache, label) {
  assert.equal(response.status, 302, label);
  assert.equal(response.headers.location, location, label);
  assert.equal(response.headers['cache-control'], cache, label);
  assert.equal(response.headers['x-robots-tag'], 'noindex', label);
  assert.equal(response.headers['set-cookie'], undefined, label);
  assert.equal(response.text, '', label);
}

test('the bundled links land on exactly the registry’s long addresses, without asking the store', async () => {
  const { app, calls } = target();
  for (const [slug, id] of [['ig', 'L110'], ['yt', 'L111'], ['ig-anna', 'L112'], ['yt-ps', 'L113'], ['ig-find', 'L114']]) {
    assertRedirect(await get(app, `/go/${slug}`), pathOf(longUrl(id)), KNOWN_CACHE, slug);
  }
  assert.equal((await get(app, '/go/ig')).headers.location, '/?utm_source=instagram&utm_medium=social&utm_campaign=2026-12_ig-organic&utm_content=bio');
  assert.equal(calls.store, 0);
});

test('a store link lands on exactly its long address, with or without utm_content', async () => {
  const { app } = target({ items: {
    iitr: toStoredValue(parseLongUrl(longUrl('L002'))),
    plain: ['/libraries', 'lis', 'email', 'lis-dec26', ''],
    four: ['/books', 'lis', 'email', 'lis-dec26'],
    _meta: { v: 1 },
  } });
  assertRedirect(await get(app, '/go/iitr'), pathOf(longUrl('L002')), KNOWN_CACHE, 'iitr');
  assertRedirect(await get(app, '/go/plain'), '/libraries?utm_source=lis&utm_medium=email&utm_campaign=lis-dec26', KNOWN_CACHE, 'plain');
  assertRedirect(await get(app, '/go/four'), '/books?utm_source=lis&utm_medium=email&utm_campaign=lis-dec26', KNOWN_CACHE, 'four');
});

test('a bundled link wins over a store item with the same slug', async () => {
  const { app } = target({ items: { ig: ['/about', 'other', 'email', 'other'] } });
  assertRedirect(await get(app, '/go/ig'), pathOf(longUrl('L110')), KNOWN_CACHE, 'ig');
});

test('capitals, a trailing slash and the short address’s own query change nothing', async () => {
  const { app } = target({ items: { iitr: toStoredValue(parseLongUrl(longUrl('L002'))) } });
  for (const address of ['/go/IG', '/go/ig/', '/go/Ig/', '/go/ig?x=1', '/go/ig?utm_source=evil&next=https://example.com', '/go/ig/?q=wings'])
    assertRedirect(await get(app, address), pathOf(longUrl('L110')), KNOWN_CACHE, address);
  assertRedirect(await get(app, '/go/IITR?x=1'), pathOf(longUrl('L002')), KNOWN_CACHE, 'store');
});

test('/go alone goes home and is never kept by a cache', async () => {
  const { app, calls } = target();
  for (const address of ['/go', '/go/', '/go?x=1']) assertRedirect(await get(app, address), '/', 'no-store', address);
  assert.equal(calls.store, 0);
});

test('unknown, reserved and malformed slugs land on the fallback, and the typed slug is not forwarded', async () => {
  const { app, calls } = target({ items: { api: ['/about', 'a', 'b', 'c'], constructor: ['/about', 'a', 'b', 'c'] } });
  const malformed = ['/go/nope', '/go/a', `/go/${'a'.repeat(33)}`, '/go/-ig', '/go/ig-', '/go/ig--x', '/go/ig_x', '/go/ig.html',
    '/go/ig/extra', '/go//example.com', '/go/%zz', '/go/%69g', '/go/ig%20', '/go/__proto__',
    '/go/_meta', '/go/https:%2F%2Fexample.com', '/go/ig%0d%0aSet-Cookie:x=1'];
  for (const address of malformed) {
    const response = await get(app, address);
    assertRedirect(response, UNKNOWN_DESTINATION, 'no-store', address);
  }
  const before = calls.store;
  for (const slug of RESERVED_SLUGS) assertRedirect(await get(app, `/go/${slug}`), UNKNOWN_DESTINATION, 'no-store', slug);
  assert.equal(calls.store, before, 'a reserved slug never asks the store');
  // A well-formed slug that only looks like an object member finds nothing.
  for (const slug of ['tostring', 'hasownproperty', 'valueof']) assertRedirect(await get(app, `/go/${slug}`), UNKNOWN_DESTINATION, 'no-store', slug);
  assert.equal(UNKNOWN_DESTINATION, '/?utm_source=short-link&utm_medium=redirect&utm_campaign=unknown');
});

// A browser (and this test client) resolves /go/%2e%2e to / before asking, so
// the handler is called directly with the paths a raw client could send.
test('dot segments sent as they are land on the fallback', async () => {
  const handler = createShortLinkHandler({ store: { getAll: async () => ({}) } });
  for (const path of ['/%2e%2e', '/..', '/%2e%2e/api/health', '/../api/health', '/.', '/%2E%2E%2Fapi']) {
    const headers = {};
    let ended = false;
    const res = { setHeader: (name, value) => { headers[name.toLowerCase()] = value; }, end: (body) => { ended = body === undefined; } };
    await handler({ method: 'GET', path }, res, () => assert.fail('not passed on'));
    assert.equal(res.statusCode, 302, path);
    assert.equal(headers.location, UNKNOWN_DESTINATION, path);
    assert.equal(headers['cache-control'], 'no-store', path);
    assert.ok(ended, path);
  }
});

test('a store value that is not a valid on-site link never leaves the site', async () => {
  const bad = {
    'off-site': ['https://example.com/', 'a', 'email', 'c'],
    'two-slash': ['//example.com', 'a', 'email', 'c'],
    'back-slash': ['/\\example.com', 'a', 'email', 'c'],
    'with-query': ['/libraries?next=https://example.com', 'a', 'email', 'c'],
    'fragment': ['/libraries#x', 'a', 'email', 'c'],
    'dots': ['/libraries/../api/health', 'a', 'email', 'c'],
    'the-api': ['/api/health', 'a', 'email', 'c'],
    'the-app': ['/app/admin', 'a', 'email', 'c'],
    'loop': ['/go/loop', 'a', 'email', 'c'],
    'capital': ['/Libraries', 'a', 'email', 'c'],
    'line-break': ['/libraries\r\nSet-Cookie: x=1', 'a', 'email', 'c'],
    'bad-source': ['/libraries', 'a b', 'email', 'c'],
    'bad-medium': ['/libraries', 'a', 'email&x=1', 'c'],
    'bad-content': ['/libraries', 'a', 'email', 'c', 'someone@example.com'],
    'too-short': ['/libraries', 'a', 'email'],
    'too-long': ['/libraries', 'a', 'email', 'c', 'd', 'e'],
    'not-text': ['/libraries', 'a', 'email', 7],
    'a-string': '/libraries',
    'an-object': { to: '/libraries', source: 'a', medium: 'email', campaign: 'c' },
    'nothing': null,
  };
  const { app } = target({ items: bad });
  for (const slug of Object.keys(bad)) assertRedirect(await get(app, `/go/${slug}`), UNKNOWN_DESTINATION, 'no-store', slug);
  // The same for a bundled entry, should a bad one ever be merged.
  const bundled = target({ bundled: { evil: { to: 'https://example.com/', source: 'a', medium: 'email', campaign: 'c' } } });
  assertRedirect(await get(bundled.app, '/go/evil'), UNKNOWN_DESTINATION, 'no-store', 'bundled');
});

test('every Location is a path of this site', async () => {
  const { app } = target({ items: { iitr: toStoredValue(parseLongUrl(longUrl('L002'))), bad: ['//example.com', 'a', 'b', 'c'] } });
  for (const address of ['/go', '/go/ig', '/go/iitr', '/go/bad', '/go/nope', '/go//example.com', '/go/%5Cexample.com']) {
    const { location } = (await get(app, address)).headers;
    assert.match(location, /^\/(?![/\\])/, address);
    assert.equal(new URL(location, 'https://mybookshelf.cloud').origin, 'https://mybookshelf.cloud', address);
  }
});

test('a store that fails or answers nothing leaves the bundled links working', async () => {
  for (const getAll of [async () => { throw new Error('edge config https://edge-config.vercel.com/ecfg_x?token=secret'); }, async () => null, async () => undefined, async () => []]) {
    const { app } = target({ store: { getAll } });
    assertRedirect(await get(app, '/go/ig'), pathOf(longUrl('L110')), KNOWN_CACHE, 'bundled');
    const response = await get(app, '/go/iitr');
    assertRedirect(response, UNKNOWN_DESTINATION, 'no-store', 'store link');
    assert.ok(!JSON.stringify(response.headers).includes('secret'));
  }
});

test('HEAD answers like GET; other methods are not short links', async () => {
  const { app } = target();
  const head = await request(app).head('/go/ig').redirects(0);
  assertRedirect({ ...head, text: head.text ?? '' }, pathOf(longUrl('L110')), KNOWN_CACHE, 'HEAD');
  const post = await request(app).post('/go/ig').redirects(0);
  assert.equal(post.status, 404);
  assert.equal(post.headers.location, undefined);
});

test('short links answer before the account routes, and never set or clear a cookie', async () => {
  let reached = 0;
  const accounts = (req, res, next) => { reached += 1; res.cookie('session', 'x'); next(); };
  const { app } = target({ accounts });
  for (const address of ['/go', '/go/ig', '/go/nope', '/go/%zz']) {
    const response = await get(app, address);
    assert.equal(response.status, 302, address);
    assert.equal(response.headers['set-cookie'], undefined, address);
  }
  assert.equal(reached, 0);
  // Other addresses are untouched: /gopher is not a short link.
  const other = await get(app, '/gopher');
  assert.equal(other.status, 404);
  assert.equal(reached, 1);
});

test('the bundled file holds only valid links with allowed slugs, sorted', async () => {
  const { isValidSlug } = await import('../../shared/short-links.mjs');
  const bundled = JSON.parse(readFileSync(new URL('../../shared/short-links.json', import.meta.url), 'utf8'));
  const slugs = Object.keys(bundled);
  assert.deepEqual(slugs, [...slugs].sort());
  assert.deepEqual(slugs, ['ig', 'ig-anna', 'ig-find', 'threads', 'tt', 'tw', 'yt', 'yt-ps']);
  for (const [slug, entry] of Object.entries(bundled)) {
    assert.ok(isValidSlug(slug), slug);
    assert.ok(isValidLink({ to: entry.to, source: entry.source, medium: entry.medium, campaign: entry.campaign, content: entry.content }), slug);
    assert.deepEqual(Object.keys(entry).filter(key => !['to', 'source', 'medium', 'campaign', 'content', 'note'].includes(key)), [], slug);
    assert.ok(!/@/.test(JSON.stringify(entry)), `${slug}: no email address in a public file`);
  }
});
