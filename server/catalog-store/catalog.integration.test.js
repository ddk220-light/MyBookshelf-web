import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile, readdir } from 'node:fs/promises';
import express from 'express';
import request from 'supertest';
import { Pool } from 'pg';
import { migrateCatalog } from './migrate.js';
import { createCatalogDatabase } from './pool.js';
import { createPgAnswerStore } from './holdings.js';
import { createPgHealthRecord } from './health.js';
import { createUsageLog, dailyUsage } from './usageLog.js';
import { createSubmissions } from './requests.js';
import { createPgHostGate } from './hostGate.js';
import { createCatalogPolicy } from './policy.js';
import { rollUpUsage, runCatalogMaintenance } from './maintenance.js';
import { createCatalogMaintenanceMiddleware } from './cron.js';
import { createCheckBudget } from './checkBudget.js';
import { createCatalogLookup, createLookupRecorder } from '../services/catalog-lookup/index.js';
import { withTestSetupLock } from '../accounts/test-database.js';
import { createBookAlerts, readBookAlertConfig } from './alerts.js';
import { createPgAlertRows, runAlertChecks } from './alertChecks.js';

// Runs only against a disposable local database whose name ends in _test,
// e.g. CATALOG_TEST_DATABASE_URL=postgres://postgres:...@127.0.0.1:5432/catalog_test
const connectionString = process.env.CATALOG_TEST_DATABASE_URL;
const ROLES = ['runtime', 'worker', 'admin'];
const roleURL = role => { const url = new URL(connectionString); url.username = `catalog_${role}`; url.password = `local-isolated-catalog-${role}-tests`; return url.href; };
const DAY = 24 * 60 * 60 * 1000;
// Shared with admin/role.integration.test.js.
const CATALOG_SETUP_LOCK = 'mybookshelf-catalog-test-setup';
const TABLES = 'holdings_answers, library_profiles, library_check_events, library_health, usage_events, usage_daily_totals, library_requests, library_request_contacts, problem_reports, submission_buckets, host_request_windows, host_request_slots, book_alerts, book_reviews, book_review_helpful';

async function prepare(t) {
  const url = new URL(connectionString);
  assert.ok(['localhost', '127.0.0.1'].includes(url.hostname) && url.pathname.endsWith('_test'), 'a disposable local *_test database only');
  const admin = new Pool({ connectionString, max: 2 });
  await migrateCatalog(admin);
  assert.equal(await migrateCatalog(admin), (await readdir(new URL('./migrations/', import.meta.url))).filter(f => f.endsWith('.sql')).length, 'migrations are idempotent');
  const grants = await readFile(new URL('./runtime-grants.sql', import.meta.url), 'utf8');
  // admin/role.integration.test.js changes grants on the same tables at the same time.
  await withTestSetupLock(admin, CATALOG_SETUP_LOCK, async c => {
    await c.query(`DO $$ BEGIN
      ${ROLES.map(role => `IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='catalog_${role}') THEN CREATE ROLE catalog_${role} LOGIN PASSWORD 'local-isolated-catalog-${role}-tests' NOSUPERUSER NOBYPASSRLS NOCREATEROLE; END IF;`).join('\n')}
    END $$`);
    await c.query(grants);
    await c.query(`TRUNCATE ${TABLES} RESTART IDENTITY`);
  });
  const dbs = Object.fromEntries(ROLES.map(role => [role, createCatalogDatabase(roleURL(role), { statementTimeoutMs: 10_000 })]));
  t.after(async () => { await Promise.all(Object.values(dbs).map(db => db.end())); await admin.end(); });
  // `admin` is the owner pool used to arrange and inspect rows; the
  // catalog_admin role's database is `adminRole`.
  return { admin, runtime: dbs.runtime, worker: dbs.worker, adminRole: dbs.admin };
}

const skip = !connectionString && 'Set disposable local CATALOG_TEST_DATABASE_URL.';

test('stored answers: TTL filter, upsert strength, opt-out and no repeat catalog request', { skip, timeout: 60_000 }, async t => {
  const { admin, runtime } = await prepare(t);
  const answers = createPgAnswerStore(runtime);
  const id = (kind, value) => ({ kind, value });
  const row = (value, answer, evidence, extra = {}) => ({ libraryId: 'koha:a', kind: 'isbn13', value, answer, evidence, ...extra });
  await answers.writeAnswers([row('9788173711466', 'found', 'exact_isbn', { catalogUrl: 'https://c.example/r/1' }), row('9780140328721', 'not_found', 'isbn_not_listed'),
    { libraryId: 'koha:a', kind: 'ol_work', value: 'OL1W', answer: 'found', evidence: 'work_isbn', matchedIsbn13: '9788173711466' }]);
  const read = await answers.readAnswers('koha:a', [id('isbn13', '9788173711466'), id('isbn13', '9780140328721'), id('ol_work', 'OL1W'), id('ol_work', 'OL2W')]);
  assert.deepEqual(read.map(r => [r.kind, r.value, r.answer]).sort(), [['isbn13', '9780140328721', 'not_found'], ['isbn13', '9788173711466', 'found'], ['ol_work', 'OL1W', 'found']]);
  // The link keeps where it goes (migration 004); a row without a kind has none.
  await answers.writeAnswers([row('9780000000002', 'found', 'exact_isbn', { catalogUrl: 'https://c.example/r/2', catalogLinkKind: 'record' }),
    row('9780000000019', 'found', 'exact_isbn', { catalogUrl: 'https://c.example/search?q=1', catalogLinkKind: 'search' }),
    row('9780000000026', 'found', 'exact_isbn', { catalogLinkKind: 'record' })]);
  const kinds = await answers.readAnswers('koha:a', [id('isbn13', '9780000000002'), id('isbn13', '9780000000019'), id('isbn13', '9780000000026'), id('isbn13', '9788173711466')]);
  assert.deepEqual(kinds.map(r => [r.value, r.catalogUrl, r.catalogLinkKind]).sort(), [['9780000000002', 'https://c.example/r/2', 'record'],
    ['9780000000019', 'https://c.example/search?q=1', 'search'], ['9780000000026', undefined, undefined], ['9788173711466', 'https://c.example/r/1', undefined]]);
  await admin.query(`DELETE FROM holdings_answers WHERE identity_value IN ('9780000000002', '9780000000019', '9780000000026')`);
  // Both kinds of answer expire 30 days after the check.
  const { rows: ttl } = await admin.query(`SELECT DISTINCT round(extract(epoch FROM expires_at - checked_at) / 86400) AS days FROM holdings_answers`);
  assert.deepEqual(ttl.map(r => Number(r.days)), [30]);
  // not_found never overwrites an unexpired found; found overwrites not_found.
  await answers.writeAnswers([row('9788173711466', 'not_found', 'isbn_not_listed'), row('9780140328721', 'found', 'exact_isbn')]);
  const after = await answers.readAnswers('koha:a', [id('isbn13', '9788173711466'), id('isbn13', '9780140328721')]);
  assert.deepEqual(after.map(r => r.answer), ['found', 'found']);
  // An expired answer is never read, and may then be replaced by not_found.
  await admin.query(`UPDATE holdings_answers SET expires_at = now() - interval '1 second' WHERE identity_value = '9788173711466'`);
  assert.deepEqual(await answers.readAnswers('koha:a', [id('isbn13', '9788173711466')]), []);
  await answers.writeAnswers([row('9788173711466', 'not_found', 'isbn_not_listed')]);
  assert.equal((await answers.readAnswers('koha:a', [id('isbn13', '9788173711466')]))[0].answer, 'not_found');
  assert.ok(Number((await admin.query(`SELECT answers_stored FROM library_profiles WHERE library_id = 'koha:a'`)).rows[0].answers_stored) >= 4);

  // Through the lookup layer: the second open makes no catalog request, and
  // an opted-out library gets no rows.
  const pending = [];
  let calls = 0;
  const policy = createCatalogPolicy({ policies: { schemaVersion: 1, libraries: { 'vega:out': { storeAnswers: false, reason: 'Test', reviewedOn: '2026-11-12' } } } });
  const lookup = createCatalogLookup({ env: {}, robots: null,
    providerFor: () => ({ checkAvailability: async () => { calls += 1; return { outcome: 'available', matchKind: 'exact_isbn', recognizedExact: true }; } }),
    recorder: createLookupRecorder({ answers, health: createPgHealthRecord(runtime), policyFor: policy.policyFor, defer: task => pending.push(task()) }) });
  const book = { bookKey: 'v1:isbn:9780439023528', isbn13: '9780439023528' };
  for (const libraryId of ['vega:in', 'vega:in', 'vega:out', 'vega:out']) {
    await lookup.lookupBook({ library: { id: libraryId, platform: 'vega', catalogUrl: 'https://v.example' }, book, editionScope: 'exact' });
    await Promise.all(pending.splice(0));
  }
  assert.equal(calls, 3);
  assert.equal((await admin.query(`SELECT count(*)::int AS n FROM holdings_answers WHERE library_id = 'vega:out'`)).rows[0].n, 0);
  assert.ok((await admin.query(`SELECT last_success_at FROM library_health WHERE library_id = 'vega:out'`)).rows[0].last_success_at, 'health is still written');
  // The runtime role cannot delete answers or read the log.
  await assert.rejects(runtime.query('DELETE FROM holdings_answers'), { code: '42501' });

  // Shelf suggestions ask about their own candidates only: a library's other
  // "found" answers, and other libraries' answers, are never read back.
  await admin.query(`TRUNCATE holdings_answers`);
  await answers.writeAnswers([{ libraryId: 'koha:a', kind: 'ol_work', value: 'OL1W', answer: 'found', evidence: 'work_isbn', matchedIsbn13: '9788173711466' },
    { libraryId: 'koha:a', kind: 'ol_work', value: 'OL9W', answer: 'found', evidence: 'work_isbn', matchedIsbn13: '9780439023528' }, row('9780439023528', 'found', 'exact_isbn'),
    { libraryId: 'koha:b', kind: 'ol_work', value: 'OL2W', answer: 'found', evidence: 'work_isbn', matchedIsbn13: '9780545010221' }]);
  assert.deepEqual((await answers.readAnswers('koha:a', [id('ol_work', 'OL1W'), id('ol_work', 'OL2W'), id('isbn13', '9788173711466')])).map(r => [r.libraryId, r.kind, r.value, r.answer]),
    [['koha:a', 'ol_work', 'OL1W', 'found']]);
});

test('health record: failure events, the flag rule (3 attempts, 2 UTC days, 7 days) and a success clears it', { skip, timeout: 60_000 }, async t => {
  const { admin, runtime, worker } = await prepare(t);
  const health = createPgHealthRecord(runtime);
  await health.recordOutcome({ libraryId: 'koha:slow', platform: 'koha', host: 'slow.example', ok: false, reason: 'timeout', durationMs: 20_000, requests: 3 });
  const { rows: events } = await admin.query('SELECT library_id, host, platform, operation, failure, duration_ms, requests FROM library_check_events');
  assert.deepEqual(events, [{ library_id: 'koha:slow', host: 'slow.example', platform: 'koha', operation: 'book_check', failure: 'timeout', duration_ms: 20000, requests: 3 }]);
  // Not a failure: no event.
  await health.recordOutcome({ libraryId: 'koha:slow', platform: 'koha', host: 'slow.example', ok: false, reason: 'unconfirmed' });
  assert.equal((await admin.query('SELECT count(*)::int AS n FROM library_check_events')).rows[0].n, 1);
  assert.equal((await health.libraryHealth('koha:slow')).flagged, false);
  // A retry 5 minutes later counts as the same attempt; yesterday's failure is
  // a second day; a third attempt now flags the library.
  await admin.query(`INSERT INTO library_check_events (library_id, host, platform, operation, failure, duration_ms, requests, occurred_at)
    VALUES ('koha:slow', 'slow.example', 'koha', 'book_check', 'timeout', 1, 1, now() - interval '5 minutes')`);
  await health.recordOutcome({ libraryId: 'koha:slow', platform: 'koha', host: 'slow.example', ok: false, reason: 'unavailable' });
  assert.equal((await health.libraryHealth('koha:slow')).flagged, false, 'retries within 30 minutes count once');
  await admin.query(`INSERT INTO library_check_events (library_id, host, platform, operation, failure, duration_ms, requests, occurred_at)
    VALUES ('koha:slow', 'slow.example', 'koha', 'book_check', 'timeout', 1, 1, now() - interval '2 days'),
           ('koha:slow', 'slow.example', 'koha', 'book_check', 'timeout', 1, 1, now() - interval '1 day')`);
  await health.recordOutcome({ libraryId: 'koha:slow', platform: 'koha', host: 'slow.example', ok: false, reason: 'blocked', operation: 'marks' });
  const flagged = await health.libraryHealth('koha:slow');
  assert.equal(flagged.flagged, true);
  assert.match(flagged.flagReason, /failed attempts on \d days/);
  assert.deepEqual(await health.flaggedLibraries(), ['koha:slow']);
  // The owner acknowledges; a success clears the flag and keeps the note.
  await admin.query(`UPDATE library_health SET acknowledged_at = now(), owner_note = 'Seen' WHERE library_id = 'koha:slow'`);
  await health.recordOutcome({ libraryId: 'koha:slow', platform: 'koha', host: 'slow.example', ok: true });
  const cleared = await health.libraryHealth('koha:slow');
  assert.deepEqual([cleared.flagged, cleared.failuresSinceSuccess, cleared.ownerNote, Boolean(cleared.acknowledgedAt)], [false, 0, 'Seen', true]);
  // Old failures alone do not flag after the window: the daily refresh clears.
  await admin.query(`UPDATE library_health SET flagged_at = now(), last_success_at = NULL WHERE library_id = 'koha:slow'`);
  await admin.query(`UPDATE library_check_events SET occurred_at = occurred_at - interval '8 days' WHERE library_id = 'koha:slow'`);
  await createPgHealthRecord(worker).refreshFlags();
  assert.equal((await health.libraryHealth('koha:slow')).flagged, false);
});

test('anonymous log, submissions and the host gate as the runtime role', { skip, timeout: 60_000 }, async t => {
  const { admin, runtime } = await prepare(t);
  // Writes run after the response; the test waits for each one to settle
  // instead of guessing how long a new pool connection takes.
  const writes = [];
  const defer = task => { writes.push(task()); };
  const settled = () => Promise.all(writes.splice(0));
  const log = createUsageLog({ enabled: true, db: runtime, defer });
  log.record({ kind: 'book_search', queryText: 'wings of fire reader@example.com', outcome: 'results', resultCount: 9, source: 'public_data', durationMs: 900 });
  log.record({ kind: 'near_me', outcome: 'results', resultCount: 4 });
  await settled();
  // Shelf suggestions (migration 002): a book key and opened/saved only (the
  // table also still accepts "shown", which the app no longer reports).
  log.record({ kind: 'suggestion', bookKey: 'v1:openlibrary:OL1W', outcome: 'opened', queryText: 'never kept', libraryId: 'koha:a' });
  log.record({ kind: 'suggestion', bookKey: 'v1:openlibrary:OL1W', outcome: 'saved' });
  await settled();
  const { rows } = await admin.query('SELECT kind, query_text, occurred_hour = date_trunc(\'hour\', occurred_hour, \'UTC\') AS hour FROM usage_events ORDER BY kind, id');
  assert.deepEqual(rows, [{ kind: 'book_search', query_text: 'wings of fire [removed]', hour: true }, { kind: 'near_me', query_text: null, hour: true },
    { kind: 'suggestion', query_text: null, hour: true }, { kind: 'suggestion', query_text: null, hour: true }]);
  // The two writes are not awaited one after the other, so either may land first.
  assert.deepEqual((await admin.query(`SELECT book_key, outcome, library_id FROM usage_events WHERE kind = 'suggestion' ORDER BY outcome`)).rows,
    [{ book_key: 'v1:openlibrary:OL1W', outcome: 'opened', library_id: null }, { book_key: 'v1:openlibrary:OL1W', outcome: 'saved', library_id: null }]);
  // The table refuses anything else for a suggestion row, and book keys on other kinds stay refused.
  for (const values of [`'suggestion', 'x', NULL, 'v1:openlibrary:OL1W', 'shown'`, `'suggestion', NULL, 'koha:a', 'v1:openlibrary:OL1W', 'shown'`,
    `'suggestion', NULL, NULL, 'v1:openlibrary:OL1W', 'clicked'`, `'suggestion', NULL, NULL, NULL, 'shown'`, `'book_search', 'x', NULL, 'v1:openlibrary:OL1W', 'none'`]) {
    await assert.rejects(runtime.query(`INSERT INTO usage_events (occurred_hour, kind, query_text, library_id, book_key, outcome) VALUES (now(), ${values})`), { code: '23514' }, values);
  }
  await assert.rejects(runtime.query('SELECT * FROM usage_events'), { code: '42501' });
  // No column can hold a reader's address, agent, device, account or location.
  const { rows: columns } = await admin.query(`SELECT column_name FROM information_schema.columns WHERE table_name = 'usage_events'`);
  for (const { column_name: name } of columns) assert.ok(!/ip|agent|device|account|session|cookie|lat|lon|coord|referr|user/.test(name), name);
  assert.deepEqual((await dailyUsage(admin, { kind: 'book_search' })).map(r => r.events), [1]);

  const submissions = createSubmissions({ db: runtime, secret: 'x'.repeat(40), defer });
  const text = { displayText: 'Anna Centenary Library', requestKey: 'anna centenary library' };
  assert.equal(await submissions.libraryRequest(text, { address: '203.0.113.1' }), 'accepted');
  assert.equal(await submissions.libraryRequest(text, { address: '203.0.113.1' }), 'duplicate');
  assert.equal(await submissions.libraryRequest(text, { address: '203.0.113.2' }), 'accepted');
  await settled();
  assert.deepEqual((await admin.query('SELECT request_key, display_text, request_count FROM library_requests')).rows,
    [{ request_key: 'anna centenary library', display_text: 'Anna Centenary Library', request_count: 2 }]);
  const outcomes = [];
  for (let i = 0; i < 6; i += 1) outcomes.push(await submissions.problemReport({ body: `report ${i}`, screen: 'book' }, { address: '203.0.113.9' }));
  assert.deepEqual(outcomes.filter(o => o === 'limited').length, 1);
  await settled();
  assert.equal((await admin.query('SELECT count(*)::int AS n FROM problem_reports')).rows[0].n, 5);
  // Buckets are digests, never the address.
  const { rows: buckets } = await admin.query('SELECT bucket FROM submission_buckets');
  assert.ok(buckets.length && buckets.every(b => b.bucket.length === 32 && !b.bucket.toString('latin1').includes('203.0.113')));
  await assert.rejects(runtime.query('SELECT body FROM problem_reports'), { code: '42501' });
  // Optional contact details (migration 003): on the report, and a row per reader for a merged request.
  const email = 'reader@example.org';
  assert.equal(await submissions.problemReport({ body: 'please reply', contact: { name: 'Asha', email } }, { address: '203.0.113.10' }), 'accepted');
  assert.equal(await submissions.libraryRequest({ ...text, contact: { email } }, { address: '203.0.113.1' }), 'duplicate');
  assert.equal(await submissions.libraryRequest({ ...text, contact: { name: 'Ravi' } }, { address: '203.0.113.3' }), 'accepted');
  await settled();
  assert.deepEqual((await admin.query(`SELECT contact_name, contact_email FROM problem_reports WHERE body = 'please reply'`)).rows, [{ contact_name: 'Asha', contact_email: email }]);
  assert.deepEqual((await admin.query('SELECT request_key, name, email FROM library_request_contacts ORDER BY created_at, name NULLS FIRST')).rows,
    [{ request_key: 'anna centenary library', name: null, email }, { request_key: 'anna centenary library', name: 'Ravi', email: null }]);
  assert.equal((await admin.query('SELECT request_count FROM library_requests')).rows[0].request_count, 3, 'a same-day repeat with details is not counted again');
  await assert.rejects(runtime.query('SELECT email FROM library_request_contacts'), { code: '42501' });
  await assert.rejects(admin.query(`INSERT INTO library_request_contacts (request_key) VALUES ('anna centenary library')`), { code: '23514' }, 'a row holds a name or an email');

  // Two instances share the host's spacing and per-minute cap.
  const [one, two] = [createPgHostGate(runtime), createPgHostGate(runtime)];
  const startedAt = Date.now();
  await one.reserve('vpl.example', { spacingMs: 400, deadlineAt: Date.now() + 5_000 });
  await two.reserve('vpl.example', { spacingMs: 400, deadlineAt: Date.now() + 5_000 });
  assert.ok(Date.now() - startedAt >= 350, 'the second instance waited for the slot');
  await assert.rejects(one.reserve('vpl.example', { spacingMs: 60_000, deadlineAt: Date.now() + 100 }).then(() => two.reserve('vpl.example', { spacingMs: 60_000, deadlineAt: Date.now() + 100 })),
    { code: 'CATALOG_HOST_BUSY' });
  // Per-minute pacing: 2 a minute is one slot every 30 s after a burst of
  // four, shared by both instances; the fifth slot is 30 s away.
  for (const gate of [one, two, one, two]) await gate.reserve('koha.example', { perMinute: 2, deadlineAt: Date.now() + 1_000 });
  await assert.rejects(one.reserve('koha.example', { perMinute: 2, deadlineAt: Date.now() + 500 }), { code: 'CATALOG_HOST_BUSY' });
});

test('daily maintenance as the worker: expiry, opt-out purge, retention, rollup without text', { skip, timeout: 60_000 }, async t => {
  const { admin, worker } = await prepare(t);
  await admin.query(`INSERT INTO holdings_answers (library_id, identity_kind, identity_value, answer, evidence, expires_at) VALUES
    ('koha:a', 'isbn13', '9788173711466', 'found', 'exact_isbn', now() - interval '1 day'),
    ('koha:a', 'isbn13', '9780140328721', 'found', 'exact_isbn', now() + interval '1 day'),
    ('bc:out', 'isbn13', '9780140328721', 'found', 'exact_isbn', now() + interval '100 days')`);
  await admin.query(`INSERT INTO submission_buckets VALUES (decode(repeat('ab', 32), 'hex'), 1, now() - interval '1 hour'), (decode(repeat('cd', 32), 'hex'), 1, now() + interval '1 hour')`);
  await admin.query(`INSERT INTO problem_reports (body, status, created_at, resolved_at) VALUES
    ('old resolved', 'resolved', now() - interval '100 days', now() - interval '95 days'),
    ('ancient', 'new', now() - interval '13 months', NULL), ('fresh', 'new', now(), NULL)`);
  await admin.query(`INSERT INTO library_requests (request_key, display_text, status, updated_at) VALUES
    ('spam text', 'spam text', 'spam', now() - interval '91 days'), ('added lib', 'Added lib', 'added', now() - interval '13 months'),
    ('open lib', 'Open lib', 'open', now() - interval '2 years')`);
  // Optional contact details: removed 90 days after they were left, whatever the report's or request's status.
  await admin.query(`INSERT INTO problem_reports (body, created_at, contact_name, contact_email) VALUES
    ('old contact', now() - interval '91 days', 'Old', 'old@example.org'), ('new contact', now() - interval '89 days', 'New', 'new@example.org')`);
  await admin.query(`INSERT INTO library_request_contacts (request_key, name, email, created_at) VALUES
    ('open lib', 'Old', 'old@example.org', now() - interval '91 days'), ('open lib', NULL, 'new@example.org', now() - interval '89 days'),
    ('spam text', 'Spam', NULL, now())`);
  await admin.query(`INSERT INTO usage_events (occurred_hour, kind, query_text, library_id, outcome, result_count, duration_ms) VALUES
    (date_trunc('day', now() - interval '13 months', 'UTC'), 'book_search', 'private words', '', 'results', 9, 100),
    (date_trunc('day', now() - interval '13 months', 'UTC') + interval '23 hours', 'book_search', 'other words', '', 'results', 3, 300),
    (date_trunc('hour', now(), 'UTC'), 'book_search', 'recent words', NULL, 'none', 0, 50)`);
  await admin.query(`INSERT INTO library_check_events (library_id, host, platform, operation, failure, duration_ms, requests, occurred_at) VALUES
    ('koha:a', 'a.example', 'koha', 'book_check', 'timeout', 1, 1, now() - interval '91 days')`);
  await admin.query(`INSERT INTO host_request_windows VALUES ('a.example', now() - interval '2 hours', 3), ('a.example', date_trunc('minute', now()), 1)`);
  const policy = createCatalogPolicy({ policies: { schemaVersion: 1, libraries: { 'bc:out': { storeAnswers: false, reason: 'Asked', reviewedOn: '2026-11-12' } } } });
  const localTimeWorker = {
    ...worker,
    query: (sql, args) => worker.transaction(async client => {
      await client.query("SET LOCAL TIME ZONE 'America/Los_Angeles'");
      return client.query(sql, args);
    }),
  };
  const [result, concurrentRollup] = await Promise.all([
    runCatalogMaintenance(localTimeWorker, { policy }),
    rollUpUsage(localTimeWorker),
  ]);
  assert.deepEqual([result.expiredAnswers, result.purgedAnswers, result.buckets, result.reports, result.requests, result.contacts, result.usage.events + concurrentRollup.events, result.checkEvents, result.hostWindows],
    [1, 1, 1, 2, 2, 2, 2, 1, 1]);
  assert.deepEqual((await admin.query('SELECT library_id, identity_value FROM holdings_answers')).rows, [{ library_id: 'koha:a', identity_value: '9780140328721' }]);
  assert.deepEqual((await admin.query('SELECT body, contact_name, contact_email FROM problem_reports ORDER BY created_at')).rows, [
    { body: 'old contact', contact_name: null, contact_email: null }, { body: 'new contact', contact_name: 'New', contact_email: 'new@example.org' },
    { body: 'fresh', contact_name: null, contact_email: null }]);
  // The spam request's contact went with the request.
  assert.deepEqual((await admin.query('SELECT request_key, email FROM library_request_contacts')).rows, [{ request_key: 'open lib', email: 'new@example.org' }]);
  assert.deepEqual((await admin.query('SELECT request_key FROM library_requests')).rows, [{ request_key: 'open lib' }]);
  assert.deepEqual((await admin.query('SELECT query_text FROM usage_events')).rows, [{ query_text: 'recent words' }]);
  const { rows: totals } = await admin.query('SELECT kind, library_id, outcome, events, results_sum, p50_ms, p95_ms FROM usage_daily_totals');
  assert.deepEqual(totals, [{ kind: 'book_search', library_id: '', outcome: 'results', events: 2, results_sum: '12', p50_ms: 200, p95_ms: 290 }]);
  const { rows: totalColumns } = await admin.query(`SELECT column_name FROM information_schema.columns WHERE table_name = 'usage_daily_totals'`);
  assert.ok(!totalColumns.some(c => /query|text|book/.test(c.column_name)), 'totals keep no text and no book keys');
  // The worker role cannot write answers or reports.
  await assert.rejects(worker.query(`INSERT INTO holdings_answers (library_id, identity_kind, identity_value, answer, evidence, expires_at) VALUES ('x:y', 'isbn13', '9780140328721', 'found', 'exact_isbn', now())`), { code: '42501' });
});

test('the check budget as the runtime role: keyed digests in the existing table, no address', { skip, timeout: 60_000 }, async t => {
  const { admin, runtime } = await prepare(t);
  // The budget's buckets are keyed digests in the existing table.
  const budget = createCheckBudget({ db: runtime, secret: 'b'.repeat(32), limits: { perLibraryPerMinute: 2, perClientPerMinute: 10, perClientPerDay: 10 } });
  assert.deepEqual([await budget.take({ libraryId: 'bc:sfpl', address: '203.0.113.9' }), await budget.take({ libraryId: 'bc:sfpl', address: '203.0.113.9' }),
    await budget.take({ libraryId: 'bc:sfpl', address: '203.0.113.9' })], ['ok', 'ok', 'library']);
  const buckets = await admin.query(`SELECT bucket, count FROM submission_buckets`);
  assert.equal(buckets.rows.length, 3);
  assert.ok(buckets.rows.every(row => row.bucket.length === 32 && !row.bucket.toString('latin1').includes('203.0.113.9')));
});

test('the maintenance route runs with the worker role and refuses the owner role', { skip, timeout: 60_000 }, async t => {
  await prepare(t);
  const secret = 'a synthetic cron secret that is long enough for tests';
  for (const [url, status] of [[roleURL('worker'), 200], [connectionString, 503]]) {
    const middleware = createCatalogMaintenanceMiddleware({ env: { CRON_SECRET: secret, CATALOG_WORKER_DATABASE_URL: url }, policy: createCatalogPolicy() });
    t.after(() => middleware.close());
    const response = await request(express().use(middleware)).get('/api/internal/catalog-maintenance').set('Authorization', `Bearer ${secret}`);
    assert.equal(response.status, status, url === connectionString ? 'owner' : 'worker');
    if (status === 200) assert.equal(typeof response.body.expiredAnswers, 'number');
  }
});

test('admin view queries as the catalog_admin role: grouped requests, reports, health, usage and the role guard', { skip, timeout: 60_000 }, async t => {
  const { admin, runtime, worker, adminRole } = await prepare(t);
  const queries = await import('../admin/queries.js');
  await admin.query(`INSERT INTO library_requests (request_key, display_text, request_count, last_requested_on) VALUES
    ('pune central library', 'Pune Central Library', 4, current_date), ('pune library', 'pune library', 2, current_date - 1),
    ('kozhikode public library', 'Kozhikode Public Library', 2, current_date), ('kozhicode', 'Kozhicode', 1, current_date)`);
  await admin.query(`INSERT INTO problem_reports (id, body, screen, library_id, book_key, contact_email) VALUES
    ('11111111-2222-4333-8444-555555555555', '<script>alert(1)</script> wrong answer', 'book', 'koha:a', 'v1:isbn:9780140328721', 'reader@example.org')`);
  await admin.query(`INSERT INTO library_request_contacts (request_key, name, email) VALUES ('pune library', 'Asha', NULL)`);
  await admin.query(`INSERT INTO library_health (library_id, platform, last_failure_at, last_failure, failures_since_success, flagged_at, flag_reason)
    VALUES ('koha:slow', 'koha', now(), 'timeout', 3, now(), '3 failed attempts on 2 days within 7 days'), ('koha:ok', 'koha', NULL, NULL, 0, NULL, NULL)`);
  await admin.query(`UPDATE library_health SET last_success_at = now() WHERE library_id = 'koha:ok'`);
  await admin.query(`INSERT INTO library_check_events (library_id, host, platform, operation, failure, error_code, duration_ms, requests, occurred_at) VALUES
    ('koha:slow', 'slow.example', 'koha', 'book_check', 'timeout', 'CATALOG_TIMEOUT', 20000, 3, now() - interval '1 day'),
    ('koha:slow', 'slow.example', 'koha', 'marks', 'unavailable', NULL, 900, 1, now() - interval '2 hours'),
    ('koha:slow', 'slow.example', 'koha', 'book_check', 'timeout', 'CATALOG_TIMEOUT', 20000, 3, now())`);
  await admin.query(`INSERT INTO holdings_answers (library_id, identity_kind, identity_value, answer, evidence, expires_at) VALUES
    ('koha:a', 'isbn13', '9780140328721', 'found', 'exact_isbn', now() + interval '1 day'), ('koha:a', 'isbn13', '9788173711466', 'not_found', 'isbn_not_listed', now() + interval '1 day')`);

  // The role guard: admin passes; runtime, worker and owner are refused.
  await queries.assertAdminRole(adminRole);
  for (const db of [runtime, worker]) await assert.rejects(queries.assertAdminRole(db), { code: 'STORE_ROLE_REJECTED' });
  const owner = createCatalogDatabase(connectionString);
  t.after(() => owner.end());
  await assert.rejects(queries.assertAdminRole(owner), { code: 'STORE_ROLE_REJECTED' });

  const requests = await queries.listLibraryRequests(adminRole);
  assert.equal(requests.total, 4);
  assert.deepEqual(requests.groups.map(g => [g.label, g.totalCount, g.requests.length]), [['Pune Central Library', 6, 2], ['Kozhikode Public Library', 3, 2]]);
  assert.match(requests.groups[0].requests[1].lastRequestedOn, /^\d{4}-\d{2}-\d{2}$/);
  assert.deepEqual(requests.groups[0].requests.map(r => r.contacts.map(c => [c.name, c.email])), [[], [['Asha', null]]]);
  const changed = await queries.updateLibraryRequest(adminRole, 'pune library', { status: 'added', note: 'Same as Pune Central' });
  assert.deepEqual([changed.status, changed.statusNote], ['added', 'Same as Pune Central']);
  assert.equal((await queries.updateLibraryRequest(adminRole, 'pune library', { note: '' })).statusNote, null);
  assert.equal(await queries.updateLibraryRequest(adminRole, 'missing', { status: 'spam' }), null);

  const { reports } = await queries.listProblemReports(adminRole);
  assert.equal(reports[0].body, '<script>alert(1)</script> wrong answer', 'stored and returned as plain text');
  assert.deepEqual([reports[0].contactName, reports[0].contactEmail], [null, 'reader@example.org']);
  const resolved = await queries.updateProblemReport(adminRole, reports[0].id, { status: 'resolved' });
  assert.ok(resolved.resolvedAt);
  assert.equal((await queries.updateProblemReport(adminRole, reports[0].id, { status: 'read' })).resolvedAt, null);

  const health = await queries.libraryHealth(adminRole);
  assert.deepEqual(health.libraries.map(l => [l.libraryId, l.flagged]), [['koha:slow', true], ['koha:ok', false]]);
  const slow = health.libraries[0];
  assert.deepEqual([slow.failures7d, slow.failuresByClass.timeout, slow.failuresByClass.unavailable, slow.host, slow.checks7d], [3, 2, 1, 'slow.example', null]);
  assert.deepEqual(slow.recentFailures.map(f => f.failure), ['timeout', 'unavailable', 'timeout']);
  assert.equal(health.checkTotalsFromLog, false, 'no totals without the log');
  const ack = await queries.acknowledgeLibraryHealth(adminRole, 'koha:slow', { acknowledged: true, note: 'Catalog moved' });
  assert.ok(ack.acknowledgedAt);
  assert.equal(ack.ownerNote, 'Catalog moved');
  assert.match(queries.libraryHealthCsv(await queries.libraryHealth(adminRole)), /koha:slow,.*Catalog moved/);

  // Usage: empty, then with log rows.
  let usage = await queries.usage(adminRole);
  assert.deepEqual([usage.hasData, usage.daily.length], [false, 0]);
  await admin.query(`INSERT INTO usage_events (occurred_hour, kind, query_text, library_id, book_key, outcome, result_count, found_count, duration_ms) VALUES
    (date_trunc('hour', now(), 'UTC'), 'book_search', 'rare title', NULL, NULL, 'none', 0, NULL, 300),
    (date_trunc('hour', now(), 'UTC'), 'book_search', 'wings of fire', NULL, NULL, 'results', 9, NULL, 300),
    (date_trunc('hour', now(), 'UTC'), 'book_check', NULL, 'koha:slow', 'v1:isbn:9780140328721', 'found', NULL, NULL, 1200),
    (date_trunc('hour', now(), 'UTC'), 'result_marks', 'wings of fire', 'koha:slow', NULL, 'done', 9, 2, 4000),
    (date_trunc('hour', now(), 'UTC'), 'library_finder', 'nowhere town', NULL, NULL, 'results', 0, NULL, 20)`);
  usage = await queries.usage(adminRole);
  assert.equal(usage.hasData, true);
  assert.deepEqual([usage.daily[0].book_search, usage.daily[0].searchesWithoutResults, usage.daily[0].book_check], [2, 1, 1]);
  assert.deepEqual(usage.noResultSearches, [{ text: 'rare title', count: 1 }]);
  assert.deepEqual(usage.marking, { runs: 1, booksShown: 9, booksMarked: 2 });
  assert.deepEqual(usage.libraryFinderWithoutResults, [{ text: 'nowhere town', count: 1 }]);
  assert.ok(!JSON.stringify(usage).includes('v1:isbn'), 'no book keys in the usage view');
  for (const [section, fields] of Object.entries(queries.USAGE_VIEW_FIELDS)) {
    for (const row of [usage[section]].flat()) for (const key of Object.keys(row)) assert.ok(fields.includes(key), `${section}.${key}`);
  }
  assert.equal((await queries.libraryHealth(adminRole)).libraries[0].checks7d, 3, 'totals from the log, never below failures');

  const summary = await queries.summary(adminRole, { policy: createCatalogPolicy({ policies: { schemaVersion: 1, libraries: { 'bc:out': { storeAnswers: false, reason: 'Asked', reviewedOn: '2026-11-12' } } } }) });
  assert.deepEqual(summary.answersByLibrary, [{ libraryId: 'koha:a', name: null, found: 1, notFound: 1 }]);
  assert.deepEqual(summary.optedOut.map(o => o.libraryId), ['bc:out']);
  assert.equal(summary.counts.flaggedLibraries, 1);
  assert.match(summary.newestAnswerAt, /^\d{4}-\d{2}-\d{2}T/, 'the newest stored answer’s time');

  // The admin role changes only status, notes and acknowledgements.
  await assert.rejects(adminRole.query(`UPDATE library_requests SET display_text = 'x'`), { code: '42501' });
  await assert.rejects(adminRole.query(`UPDATE problem_reports SET body = 'x'`), { code: '42501' });
  await assert.rejects(adminRole.query(`UPDATE problem_reports SET contact_email = NULL`), { code: '42501' });
  await assert.rejects(adminRole.query(`DELETE FROM library_request_contacts`), { code: '42501' });
  await assert.rejects(adminRole.query(`UPDATE library_health SET flagged_at = NULL`), { code: '42501' });
  await assert.rejects(adminRole.query(`DELETE FROM library_requests`), { code: '42501' });
  await assert.rejects(adminRole.query(`INSERT INTO usage_events (occurred_hour, kind, outcome) VALUES (now(), 'near_me', 'x')`), { code: '42501' });
  await assert.rejects(adminRole.query(`DELETE FROM holdings_answers`), { code: '42501' });
});

// The whole path with real accounts: Better Auth session, verified email,
// ADMIN_ACCOUNT_IDS, CSRF, and the catalog_admin role.
const accountURL = process.env.ACCOUNT_TEST_DATABASE_URL;
test('admin HTTP routes with a real account session: 404 until listed, then reads and CSRF-checked changes', { skip: skip || (!accountURL && 'Set disposable local ACCOUNT_TEST_DATABASE_URL.'), timeout: 60_000 }, async t => {
  const { admin } = await prepare(t);
  const { randomUUID } = await import('node:crypto');
  const { createApplication } = await import('../application.js');
  const { createAccountMiddleware } = await import('../accounts/middleware.js');
  const { createAccountService } = await import('../accounts/service.js');
  const { createAdminMiddleware } = await import('../admin/middleware.js');
  const { migrate } = await import('../db/migrate.js');
  const { prepareTestRoles, testRoleURL } = await import('../accounts/test-database.js');
  const { decryptMail } = await import('../jobs/mail.js');
  const url = new URL(accountURL);
  assert.ok(['localhost', '127.0.0.1'].includes(url.hostname) && url.pathname.endsWith('_test'));
  const accountsDb = new Pool({ connectionString: accountURL });
  const email = randomUUID() + '@example.test';
  let service, server;
  t.after(async () => {
    if (server) await new Promise(resolve => server.close(resolve));
    if (service) await service.close();
    const ids = (await accountsDb.query('SELECT id FROM "user" WHERE email=$1', [email])).rows.map(r => r.id);
    await accountsDb.query('DELETE FROM account_mail_jobs WHERE "authUserId"=ANY($1::text[])', [ids]);
    await accountsDb.query('DELETE FROM account_email_challenges WHERE "authUserId"=ANY($1::text[])', [ids]);
    await accountsDb.query('DELETE FROM "user" WHERE email=$1', [email]);
    await accountsDb.end();
  });
  await migrate(accountsDb);
  await prepareTestRoles(accountsDb);
  await admin.query(`INSERT INTO library_requests (request_key, display_text) VALUES ('setagaya', 'Setagaya')`);
  const env = { NODE_ENV: 'test', ACCOUNTS_ENABLED: 'true', ACCOUNTS_ENVIRONMENT: 'development', BETTER_AUTH_URL: 'http://localhost:3000',
    BETTER_AUTH_SECRET: 'test-only-secret-longer-than-32-characters' + randomUUID(), ACCOUNTS_AUTH_DATABASE_URL: testRoleURL(accountURL, 'auth'),
    ACCOUNTS_READING_DATABASE_URL: testRoleURL(accountURL, 'reading'), ACCOUNTS_JOB_SECRET: 'test-only-jobs-secret-longer-than-32-characters',
    RESEND_API_KEY: 'test-transport-not-called', ACCOUNTS_MAIL_FROM: 'accounts@example.test',
    ADMIN_ACCOUNT_IDS: '', CATALOG_ADMIN_DATABASE_URL: roleURL('admin') };
  const accounts = createAccountMiddleware({ env, initialize: async config => { service = await createAccountService(config); return service; } });
  const adminRoutes = createAdminMiddleware({ env, identify: accounts.identify });
  t.after(() => adminRoutes.close());
  const app = createApplication({ accounts, admin: adminRoutes });
  server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const base = 'http://127.0.0.1:' + server.address().port;
  const call = (path, { method = 'GET', body, cookie = '', csrf = '', origin = env.BETTER_AUTH_URL } = {}) => fetch(base + path, { method,
    headers: { ...(origin ? { Origin: origin } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}), ...(csrf ? { 'X-Account-CSRF': csrf } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}) });

  assert.equal((await call('/api/admin/summary')).status, 410, 'signed out');
  assert.equal((await call('/api/account/sign-up', { method: 'POST', body: { name: 'Synthetic owner', email, password: 'a long synthetic password ' + randomUUID() } })).status, 202);
  const job = (await accountsDb.query(`SELECT payload FROM account_mail_jobs j JOIN "user" u ON u.id=j."authUserId" WHERE u.email=$1 AND kind='verify'`, [email])).rows[0];
  const { token } = decryptMail(job.payload, env.ACCOUNTS_JOB_SECRET);
  assert.equal((await call('/api/account/verify-email', { method: 'POST', body: { token } })).status, 200);
  const context = await service.auth.$context;
  const authUser = (await accountsDb.query('SELECT id FROM "user" WHERE email=$1', [email])).rows[0];
  const password = 'another long synthetic password ' + randomUUID();
  await context.internalAdapter.updatePassword(authUser.id, await context.password.hash(password));
  const signIn = await call('/api/account/sign-in', { method: 'POST', body: { email, password } });
  assert.equal(signIn.status, 200);
  const cookie = signIn.headers.getSetCookie().map(c => c.split(';')[0]).join('; ');
  const session = await (await call('/api/account/session', { cookie })).json();
  assert.equal(session.status, 'authenticated');

  // Signed in and verified, but not listed: the same answer as any unknown path, with no admin headers.
  let response = await call('/api/admin/summary', { cookie });
  assert.equal(response.status, 410);
  assert.notEqual(response.headers.get('cache-control'), 'private, no-store');
  env.ADMIN_ACCOUNT_IDS = randomUUID();
  assert.equal((await call('/api/admin/summary', { cookie })).status, 410, 'another account listed');
  env.ADMIN_ACCOUNT_IDS = session.user.id;
  response = await call('/api/admin/summary', { cookie });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('x-robots-tag'), 'noindex');
  assert.equal((await response.json()).store.state, 'ok');
  const groups = (await (await call('/api/admin/library-requests', { cookie })).json()).groups;
  assert.equal(groups[0].label, 'Setagaya');
  assert.equal((await call('/api/admin/library-requests/setagaya', { method: 'PATCH', body: { status: 'added' }, cookie })).status, 403, 'no CSRF token');
  assert.equal((await call('/api/admin/library-requests/setagaya', { method: 'PATCH', body: { status: 'added' }, cookie, csrf: session.csrfToken, origin: 'https://evil.example' })).status, 403);
  response = await call('/api/admin/library-requests/setagaya', { method: 'PATCH', body: { status: 'added', note: 'In the directory' }, cookie, csrf: session.csrfToken });
  assert.equal(response.status, 200);
  assert.equal((await admin.query(`SELECT status FROM library_requests WHERE request_key = 'setagaya'`)).rows[0].status, 'added');
  // Signed out again: the unknown-path answer.
  assert.equal((await call('/api/admin/summary')).status, 410);
});

test('book alerts: request, confirm and stop as the runtime role (never reading the address); the weekly check and expiry as the worker', { skip, timeout: 60_000 }, async t => {
  const { admin, runtime, worker } = await prepare(t);
  const config = readBookAlertConfig({ BOOK_ALERTS: 'on', RESEND_API_KEY: 're_test', ACCOUNTS_MAIL_FROM: 'MyBookshelf <alerts@example.org>' },
    { durable: true, bucketSecret: 'k'.repeat(40) });
  const sent = [];
  const send = async (message, options) => { sent.push({ message, options }); };
  const alerts = createBookAlerts({ db: runtime, config, policyFor: () => ({}), defer: task => task(), send });
  const context = { address: '203.0.113.9', libraryName: 'Anna Centenary Library', title: 'Wings of Fire', bookPath: '/app/books/x' };
  const book = { email: 'reader@example.org', libraryId: 'koha:a', bookKey: 'v1:isbn:9788173711466' };
  assert.equal(await alerts.request(book, context), 'sent');
  assert.equal(sent.length, 1);
  const token = /#token=([A-Za-z0-9_-]{43})/.exec(sent[0].message.text)[1];
  const stored = (await admin.query('SELECT email, email_digest, status, confirm_digest, next_check_at FROM book_alerts')).rows;
  assert.equal(stored.length, 1);
  assert.equal(stored[0].status, 'pending');
  assert.equal(stored[0].next_check_at, null);
  assert.ok(!stored[0].email_digest.includes('reader') && stored[0].confirm_digest !== token);
  // The runtime role writes the address but can never read it back.
  await assert.rejects(runtime.query('SELECT email FROM book_alerts'), { code: '42501' });
  await assert.rejects(runtime.query('SELECT * FROM book_alerts'), { code: '42501' });
  // The limit buckets are keyed digests: no address in them.
  const buckets = (await admin.query('SELECT bucket FROM submission_buckets')).rows;
  assert.ok(buckets.length >= 2 && buckets.every(row => !row.bucket.toString('latin1').includes('reader') && !row.bucket.toString('latin1').includes('203.0.113.9')));

  // Asking again for the same book while pending: a fresh link, one row.
  assert.equal(await alerts.request(book, context), 'sent');
  assert.equal(sent.length, 2);
  const fresh = /#token=([A-Za-z0-9_-]{43})/.exec(sent[1].message.text)[1];
  assert.deepEqual(await alerts.preview(token), { status: 'expired' }, 'the first link was replaced');
  assert.deepEqual(await alerts.confirm(token), { status: 'expired' }, 'the first link was replaced');
  // Opening the link (the page's preview) reads only: the alert stays pending.
  assert.deepEqual(await alerts.preview(fresh), { status: 'pending', title: 'Wings of Fire', library: 'Anna Centenary Library' });
  assert.deepEqual(await alerts.preview(fresh), { status: 'pending', title: 'Wings of Fire', library: 'Anna Centenary Library' });
  assert.deepEqual((await admin.query('SELECT status, confirmed_at, next_check_at FROM book_alerts')).rows, [{ status: 'pending', confirmed_at: null, next_check_at: null }]);
  assert.deepEqual(await alerts.confirm(fresh), { status: 'confirmed', title: 'Wings of Fire', library: 'Anna Centenary Library' });
  assert.deepEqual(await alerts.preview(fresh), { status: 'confirmed', title: 'Wings of Fire', library: 'Anna Centenary Library' }, 'opened again once on');
  assert.deepEqual(await alerts.confirm(fresh), { status: 'confirmed', title: 'Wings of Fire', library: 'Anna Centenary Library' }, 'a second tap says on again');
  const active = (await admin.query(`SELECT status, next_check_at > now() + interval '6 days' AS week, expires_at > now() + interval '5 months' AS months FROM book_alerts`)).rows[0];
  assert.deepEqual(active, { status: 'active', week: true, months: true });
  // An alert already on: no new email.
  assert.equal(await alerts.request(book, context), 'sent');
  assert.equal(sent.length, 2);

  // The weekly check, with a fake lookup: never a real catalog.
  await admin.query(`UPDATE book_alerts SET next_check_at = now() - interval '1 minute'`);
  const rows = createPgAlertRows(worker);
  const asked = [];
  const result = await runAlertChecks({ rows, check: async alert => { asked.push(alert); return { answer: 'not_found' }; }, library: () => ({ capabilities: { publicAvailability: true } }),
    bookPath: () => '/app/books/x', policyFor: () => ({}), config, send });
  assert.deepEqual(result, { due: 1, checked: 1, found: 0, mailed: 0, skipped: 0 });
  assert.deepEqual(asked, [{ libraryId: 'koha:a', bookKey: 'v1:isbn:9788173711466' }]);
  assert.equal((await admin.query(`SELECT next_check_at > now() + interval '6 days' AS week FROM book_alerts`)).rows[0].week, true);
  await admin.query(`UPDATE book_alerts SET next_check_at = now() - interval '1 minute'`);
  const found = await runAlertChecks({ rows, check: async () => ({ answer: 'found' }), library: () => ({ capabilities: { publicAvailability: true } }),
    bookPath: () => '/app/books/x', policyFor: () => ({}), config, send });
  assert.deepEqual(found, { due: 1, checked: 1, found: 1, mailed: 1, skipped: 0 });
  assert.equal(sent.length, 3);
  assert.equal(sent[2].message.to, 'reader@example.org');
  assert.equal(sent[2].message.subject, 'Wings of Fire is now at Anna Centenary Library');
  assert.equal((await admin.query('SELECT count(*)::int AS n FROM book_alerts')).rows[0].n, 0, 'found: the alert is gone');
  // The worker cannot add alerts or change who gets them.
  await assert.rejects(worker.query(`UPDATE book_alerts SET email = 'x@example.org'`), { code: '42501' });

  // Stop: one alert, then all of an address. (A new hour for the limit of three confirm emails an hour per address.)
  await admin.query('DELETE FROM submission_buckets');
  for (const bookKey of ['v1:openlibrary:OL1W', 'v1:openlibrary:OL2W']) assert.equal(await alerts.request({ ...book, bookKey }, context), 'sent');
  const stopOne = /Stop this alert: \S+#token=(\S+)/.exec(sent.at(-1).message.text)[1];
  const stopAll = /Stop all my alerts: \S+#token=(\S+)/.exec(sent.at(-1).message.text)[1];
  assert.deepEqual(await alerts.stop(decodeURIComponent(stopOne)), { status: 'stopped', scope: 'one' });
  assert.equal((await admin.query('SELECT count(*)::int AS n FROM book_alerts')).rows[0].n, 1);
  assert.deepEqual(await alerts.stop(decodeURIComponent(stopAll)), { status: 'stopped', scope: 'all' });
  assert.equal((await admin.query('SELECT count(*)::int AS n FROM book_alerts')).rows[0].n, 0);

  // Expiry: the daily maintenance deletes alerts past their end, silently.
  assert.equal(await alerts.request({ ...book, bookKey: 'v1:openlibrary:OL3W' }, context), 'sent');
  assert.equal(await alerts.request({ ...book, bookKey: 'v1:openlibrary:OL4W' }, context), 'limited', 'a fourth confirm email in the hour');
  await admin.query('DELETE FROM submission_buckets');
  assert.equal(await alerts.request(book, context), 'sent');
  await admin.query(`UPDATE book_alerts SET expires_at = now() - interval '1 minute'`);
  const maintenance = await runCatalogMaintenance(worker, { policy: createCatalogPolicy() });
  assert.equal(maintenance.alerts, 2);
  assert.ok(!(maintenance.failed || []).includes('alerts'));
  assert.equal((await admin.query('SELECT count(*)::int AS n FROM book_alerts')).rows[0].n, 0);
});
