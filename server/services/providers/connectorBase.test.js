import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  sanitizeCatalogTerm,
  parseRetryAfter,
  createHostCoolOff,
  isChallengeHtml,
  classifyHttpFailure,
  COOL_OFF_DEFAULT_MS,
  COOL_OFF_MAX_MS,
} from './connectorBase.js';
import { createRefusalLatch } from './refusalLatch.js';
import { abortableSleep, clearHttpCache, getText, operationDeadline, request, withCatalogOperation } from './http.js';
import { createCatalogLookup, createHostGuard, createLookupRecorder, PLATFORMS } from '../catalog-lookup/index.js';
import { errorCodeFor, reasonForError } from '../catalog-lookup/outcome.js';

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
  clearHttpCache();
});

test('sanitizeCatalogTerm strips query-parser operators while keeping apostrophes, inner hyphens, and Indic Unicode', () => {
  assert.equal(sanitizeCatalogTerm('Midnight\'s Children'), 'Midnight\'s Children');
  assert.equal(sanitizeCatalogTerm('Spider-Man: No Way Home?'), 'Spider-Man No Way Home');
  assert.equal(sanitizeCatalogTerm('title:"Kinney" -wimpy (test) [a] {b} foo* bar~1 !bang ^2 \\pipe|'), 'title Kinney wimpy test a b foo bar 1 bang 2 pipe');
  assert.equal(sanitizeCatalogTerm('गोदान : प्रेमचंद'), 'गोदान प्रेमचंद');
  assert.equal(sanitizeCatalogTerm('பொன்னியின் செல்வன்!'), 'பொன்னியின் செல்வன்');
  assert.equal(sanitizeCatalogTerm('వేయి పడగలు (నవల)'), 'వేయి పడగలు నవల');
  assert.equal(sanitizeCatalogTerm('To kil\u00adl a \u00admock\u00ading\u00adbird'), 'To kill a mockingbird');
  assert.equal(sanitizeCatalogTerm('Angels & Demons'), 'Angels and Demons');
  assert.equal(sanitizeCatalogTerm('The Watsons go to Birmingham--1963'), 'The Watsons go to Birmingham 1963');
  assert.equal(sanitizeCatalogTerm('Kalki\'s Parthiban kanavu ='), 'Kalki\'s Parthiban kanavu');
});

test('createHostCoolOff parses Retry-After seconds and HTTP dates, clamps to 5m max, and throws CATALOG_HOST_BUSY:COOL_OFF', () => {
  let clock = 1_000_000;
  const now = () => clock;
  assert.equal(parseRetryAfter(null, COOL_OFF_DEFAULT_MS, COOL_OFF_MAX_MS, now), 30_000);
  assert.equal(parseRetryAfter('45', COOL_OFF_DEFAULT_MS, COOL_OFF_MAX_MS, now), 45_000);
  assert.equal(parseRetryAfter('9999', COOL_OFF_DEFAULT_MS, COOL_OFF_MAX_MS, now), 300_000);
  const futureDate = new Date(clock + 60_000).toUTCString();
  assert.equal(parseRetryAfter(futureDate, COOL_OFF_DEFAULT_MS, COOL_OFF_MAX_MS, now), 60_000);

  const coolOff = createHostCoolOff({ now });
  assert.equal(coolOff.has('example.org'), false);
  assert.equal(coolOff.record('example.org', '20'), 20_000);
  assert.equal(coolOff.has('example.org'), true);
  assert.equal(coolOff.remainingMs('example.org'), 20_000);
  assert.throws(() => coolOff.assertOpen('example.org'), error => {
    assert.equal(error.code, 'CATALOG_HOST_BUSY');
    assert.equal(errorCodeFor(error), 'CATALOG_HOST_BUSY:COOL_OFF');
    assert.equal(reasonForError(error), 'busy');
    return true;
  });
  clock += 20_001;
  assert.equal(coolOff.has('example.org'), false);
  assert.doesNotThrow(() => coolOff.assertOpen('example.org'));
});

test('classifyHttpFailure maps 401/403/challenge, 429 cool-off, and 5xx cleanly', () => {
  const latch = createRefusalLatch();
  const coolOff = createHostCoolOff();

  assert.equal(classifyHttpFailure({ ok: true, status: 200 }, '<html>ok</html>', { host: 'a.test', latch, coolOff }), null);

  const f403 = classifyHttpFailure({ ok: false, status: 403 }, 'Forbidden', { host: 'a.test', latch, coolOff });
  assert.equal(f403.code, 'CATALOG_PROVIDER_BLOCKED');
  assert.equal(latch.has('a.test'), true);

  const challenge200 = classifyHttpFailure({ ok: true, status: 200 }, '<title>Just a moment...</title><script src="/cdn-cgi/challenge-platform/x"></script>', { host: 'b.test', latch, coolOff });
  assert.equal(challenge200.code, 'CATALOG_PROVIDER_BLOCKED');
  assert.equal(isChallengeHtml('<title>Just a moment...</title>'), true);
  assert.equal(latch.has('b.test'), true);

  const f429 = classifyHttpFailure({ ok: false, status: 429, headers: new Headers({ 'retry-after': '15' }) }, 'Too many requests', { host: 'c.test', latch, coolOff });
  assert.equal(f429.code, 'CATALOG_HOST_BUSY');
  assert.equal(errorCodeFor(f429), 'CATALOG_HOST_BUSY:COOL_OFF');
  assert.equal(coolOff.has('c.test'), true);
  assert.equal(latch.has('c.test'), false);

  const f429Challenge = classifyHttpFailure({ ok: false, status: 429, headers: new Headers() }, 'anubis_version challenge', { host: 'd.test', latch, coolOff });
  assert.equal(f429Challenge.code, 'CATALOG_PROVIDER_BLOCKED');
  assert.equal(latch.has('d.test'), true);

  const f503 = classifyHttpFailure({ ok: false, status: 503 }, 'Service Unavailable', { host: 'e.test', latch, coolOff });
  assert.equal(f503.code, 'CATALOG_UNAVAILABLE');
  assert.equal(errorCodeFor(f503), 'CATALOG_UNAVAILABLE:HTTP_503');
});

test('operationDeadline uses active operation deadlineAt and falls back to defaultMs outside an operation', async () => {
  const fixed = Date.now() + 12_345;
  await withCatalogOperation({ deadlineAt: fixed }, async () => {
    assert.equal(operationDeadline(60_000), fixed);
  });
  const before = Date.now();
  const fallback = operationDeadline(5_000);
  assert.ok(fallback >= before + 4_900 && fallback <= Date.now() + 5_100);
});

test('abortableSleep and retry backoff abort cleanly when operation signal fires', async () => {
  const ac = new AbortController();
  const sleepPromise = abortableSleep(5_000, ac.signal);
  setTimeout(() => ac.abort(), 15);
  const started = Date.now();
  await assert.rejects(sleepPromise, { code: 'CATALOG_ABORTED' });
  assert.ok(Date.now() - started < 500);

  let attempts = 0;
  global.fetch = async url => {
    attempts += 1;
    return { ok: false, status: 503, url, headers: new Headers(), text: async () => 'busy' };
  };
  const retryAc = new AbortController();
  setTimeout(() => retryAc.abort(), 40);
  const t0 = Date.now();
  await assert.rejects(
    withCatalogOperation({ signal: retryAc.signal, deadlineAt: Date.now() + 5_000 }, () => request('https://retry-abort.example.invalid/x', { retries: 2 })),
    { code: 'CATALOG_ABORTED' },
  );
  assert.equal(attempts, 1, 'aborted during backoff sleep before second attempt');
  assert.ok(Date.now() - t0 < 500);
});

test('catalog-lookup forwards platform hostConcurrency to http:<host> so parallel lookups on one host do not serialize at 1', async () => {
  let active = 0;
  let peak = 0;
  global.fetch = async url => {
    active += 1;
    peak = Math.max(peak, active);
    await new Promise(resolve => setTimeout(resolve, 40));
    active -= 1;
    return { ok: true, status: 200, url, headers: new Headers(), text: async () => 'ok' };
  };
  const platforms = {
    ...PLATFORMS,
    koha: { ...PLATFORMS.koha, hostConcurrency: 2, minIntervalMs: 0, perMinute: 0 },
  };
  const providerFor = () => ({
    search: async term => {
      await getText(`https://parallel-host.example.invalid/search?q=${encodeURIComponent(term)}`, { retries: 0 });
      return [{ recordId: '1', title: term, authors: ['Author'], catalogUrl: 'https://parallel-host.example.invalid/1', catalogLinkKind: 'record' }];
    },
  });
  const lookup = createCatalogLookup({
    providerFor,
    guard: createHostGuard(),
    hostGate: null,
    robots: null,
    platforms,
    recorder: createLookupRecorder({ defer: () => {} }),
  });
  const library = { id: 'koha:parallel-test', platform: 'koha', baseUrl: 'https://parallel-host.example.invalid', catalogUrl: 'https://parallel-host.example.invalid' };
  const [a, b] = await Promise.all([
    lookup.lookupBook({ library, storedChecked: true, book: { bookKey: 'v1:openlibrary:OL1W', title: 'Book One' } }),
    lookup.lookupBook({ library, storedChecked: true, book: { bookKey: 'v1:openlibrary:OL2W', title: 'Book Two' } }),
  ]);
  assert.equal(a.outcome, 'found');
  assert.equal(b.outcome, 'found');
  assert.equal(peak, 2, 'hostRequests forwarded hostConcurrency=2 to http:<host> lane');
});
