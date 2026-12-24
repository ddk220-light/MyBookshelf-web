import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_CTX, polarisSite } from '../services/providers/polaris.js';
import { CHECKABLE, CHECK_OFF, catalogKeyOf, checkStatus, checkStatusFor, createPgHealthRecord } from './health.js';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 4, 12);
const ago = days => NOW - days * DAY;

// library_health as a table in memory: the two reads checkStatus makes, and nothing else.
function fakeDb(rows) {
  const queries = [];
  return {
    queries,
    async query(sql, params) {
      queries.push({ sql, params });
      if (/FROM library_health h WHERE h\.library_id = \$1/.test(sql)) {
        const row = rows[params[0]];
        return { rows: row ? [{ last_success_ms: row.lastSuccessAt == null ? null : String(row.lastSuccessAt), last_failure_ms: row.lastFailureAt == null ? null : String(row.lastFailureAt),
          last_failure: row.lastFailure ?? null, last_error_code: row.lastErrorCode ?? null, blocked_failures: row.blockedFailures ?? 0, flagged: Boolean(row.flagged) }] : [] };
      }
      if (/library_id = ANY\(\$1::text\[\]\)/.test(sql)) {
        const [ids, since] = params;
        return { rows: ids.some(id => rows[id]?.lastSuccessAt != null && rows[id].lastSuccessAt > since) ? [{ '?column?': 1 }] : [] };
      }
      throw new Error(`unexpected query: ${sql}`);
    },
  };
}
// `read` (the record was read: the route may cache the answer) is asserted on its own below.
const status = async (rows, id, siblings = []) => { const { read, ...rest } = await checkStatus(fakeDb(rows), id, { siblings, now: () => NOW }); return rest; };
const OFF_BLOCKED = { checkable: false, reason: 'blocked' };
const OFF_FAILING = { checkable: false, reason: 'failing' };

test('a catalog that never let the app check, and refused it again this week, is off', async () => {
  const never = { lastSuccessAt: null, lastFailureAt: ago(1), lastFailure: 'blocked', blockedFailures: 5 };
  assert.deepEqual(await status({ 'koha:black-hills': never }, 'koha:black-hills'), OFF_BLOCKED);
  // One refusal is not enough; two are.
  assert.deepEqual(await status({ a: { ...never, blockedFailures: 1 } }, 'a'), CHECKABLE);
  assert.deepEqual(await status({ a: { ...never, blockedFailures: 2 } }, 'a'), OFF_BLOCKED);
  // A last success more than 14 days ago counts as none; one within 14 days keeps the buttons.
  assert.deepEqual(await status({ a: { ...never, lastSuccessAt: ago(15) } }, 'a'), OFF_BLOCKED);
  assert.deepEqual(await status({ a: { ...never, lastSuccessAt: ago(13) } }, 'a'), CHECKABLE);
  // Another kind of failure switches nothing off by itself: a slow or unreadable catalog may answer the next tap...
  for (const lastFailure of ['timeout', 'unavailable', 'unrecognized', 'budget', 'configuration']) {
    assert.deepEqual(await status({ a: { ...never, lastFailure } }, 'a'), CHECKABLE, lastFailure);
  }
  // ...unless the library is flagged (failures on several days of the week).
  assert.deepEqual(await status({ a: { ...never, lastFailure: 'unrecognized', flagged: true } }, 'a'), OFF_FAILING);
  assert.deepEqual(await status({ a: { ...never, lastFailure: 'configuration', flagged: true } }, 'a'), OFF_FAILING);
  // A flagged library whose last failure was a slow, busy or transient unavailable catalog (a 429 or 5xx is `unavailable`) keeps its buttons.
  for (const lastFailure of ['timeout', 'unavailable', 'budget']) {
    assert.deepEqual(await status({ a: { ...never, lastFailure, flagged: true } }, 'a'), CHECKABLE, lastFailure);
  }
  assert.deepEqual(await status({ a: { ...never, lastFailure: 'unavailable', lastErrorCode: 'CATALOG_UNAVAILABLE:HTTP_429', flagged: true } }, 'a'), CHECKABLE);
  assert.deepEqual(await status({ a: { ...never, lastFailure: 'unavailable', lastErrorCode: 'CATALOG_UNAVAILABLE:HTTP_500', flagged: true } }, 'a'), CHECKABLE);
  // A flagged library repeatedly rejected with a permanent 4xx (such as TLC HTTP_400 on cmcpl / park-city) switches off.
  assert.deepEqual(await status({ a: { ...never, lastFailure: 'unavailable', lastErrorCode: 'CATALOG_UNAVAILABLE:HTTP_400', flagged: true } }, 'a'), OFF_FAILING);
  assert.deepEqual(await status({ a: { ...never, lastFailure: 'unavailable', lastErrorCode: 'CATALOG_UNAVAILABLE:HTTP_404', flagged: true } }, 'a'), OFF_FAILING);
  // Without a flag (e.g., a single 400), it stays checkable until flagged across multiple days.
  assert.deepEqual(await status({ a: { ...never, lastFailure: 'unavailable', lastErrorCode: 'CATALOG_UNAVAILABLE:HTTP_400', flagged: false } }, 'a'), CHECKABLE);
  assert.deepEqual(await status({ a: { ...never, blockedFailures: 1, flagged: true } }, 'a'), OFF_FAILING);
  assert.deepEqual(await status({ a: { ...never, flagged: true } }, 'a'), OFF_BLOCKED);
});

test('a shared catalog stays on while it answers for another member', async () => {
  const blocked = { lastSuccessAt: null, lastFailureAt: ago(0.5), lastFailure: 'unrecognized', blockedFailures: 9, flagged: true };
  const members = ['polaris:share-a', 'polaris:share-b', 'polaris:share-c'];
  // Another member's check succeeded this week: on.
  assert.deepEqual(await status({ 'polaris:share-a': blocked, 'polaris:share-b': { lastSuccessAt: ago(2) } }, 'polaris:share-a', members), CHECKABLE);
  // Its last success is more than 7 days old, or no member ever succeeded: off.
  assert.deepEqual(await status({ 'polaris:share-a': blocked, 'polaris:share-b': { lastSuccessAt: ago(8) } }, 'polaris:share-a', members), OFF_FAILING);
  assert.deepEqual(await status({ 'polaris:share-a': blocked, 'polaris:share-b': blocked }, 'polaris:share-a', members), OFF_FAILING);
  // The library's own old success is not a sibling's.
  assert.deepEqual(await status({ 'polaris:share-a': { ...blocked, lastSuccessAt: ago(20) } }, 'polaris:share-a', members), OFF_FAILING);
  // The siblings are read only when the library itself would be off, and never include it.
  const db = fakeDb({ 'polaris:share-a': blocked });
  await checkStatus(db, 'polaris:share-a', { siblings: members, now: () => NOW });
  assert.equal(db.queries.length, 2);
  assert.deepEqual(db.queries[1].params, [['polaris:share-b', 'polaris:share-c'], NOW - CHECK_OFF.siblingMs]);
  const healthy = fakeDb({ 'polaris:share-a': { lastSuccessAt: ago(1) } });
  await checkStatus(healthy, 'polaris:share-a', { siblings: members, now: () => NOW });
  assert.equal(healthy.queries.length, 1);
});

test('seven days without a new failure turn the buttons back on', async () => {
  const never = { lastSuccessAt: null, lastFailureAt: ago(6.9), lastFailure: 'blocked', blockedFailures: 40, flagged: true };
  assert.deepEqual(await status({ a: never }, 'a'), OFF_BLOCKED);
  assert.deepEqual(await status({ a: { ...never, lastFailureAt: ago(7.1) } }, 'a'), CHECKABLE);
  assert.deepEqual(await status({ a: { ...never, lastFailureAt: ago(60) } }, 'a'), CHECKABLE);
});

test('an unknown library, a library with no health row, and no database are checkable', async () => {
  assert.deepEqual(await status({}, 'koha:nobody'), CHECKABLE);
  assert.deepEqual(await status({ a: {} }, 'a'), CHECKABLE);
  assert.deepEqual(await checkStatus(null, 'a'), CHECKABLE);
  assert.deepEqual(await checkStatus(fakeDb({}), ''), CHECKABLE);
  assert.deepEqual(checkStatusFor(null, NOW), CHECKABLE);
});

test('the answer says whether the record was read, and the health record offers it', async () => {
  const db = fakeDb({ a: { lastSuccessAt: null, lastFailureAt: ago(1), lastFailure: 'blocked', blockedFailures: 3 } });
  const record = createPgHealthRecord(db, { now: () => NOW });
  const answer = await record.checkStatus('a');
  assert.deepEqual(answer, { ...OFF_BLOCKED, read: true });
  // A library with no row was read too; no database, or no ID, was not.
  assert.equal((await checkStatus(fakeDb({}), 'koha:nobody')).read, true);
  assert.equal((await checkStatus(null, 'a')).read, undefined);
  // Reads only: two SELECTs at most.
  for (const { sql } of db.queries) assert.match(sql, /^SELECT[\s\S]*FROM library_health/);
});

test('only refusals of the last week, since the last success, count toward switching off', async () => {
  const db = fakeDb({ a: { lastSuccessAt: null, lastFailureAt: ago(1), lastFailure: 'blocked', blockedFailures: 2 } });
  await checkStatus(db, 'a', { now: () => NOW });
  const { sql, params } = db.queries[0];
  assert.match(sql, /count\(\*\) FROM library_check_events e[\s\S]*e\.failure = 'blocked'[\s\S]*e\.occurred_at > to_timestamp\(\$2[\s\S]*e\.occurred_at > h\.last_success_at/);
  assert.deepEqual(params, ['a', NOW - CHECK_OFF.failureMs]);
  // Forty failures of other kinds and one refusal: still checkable (failures_since_success is not read).
  assert.doesNotMatch(sql, /failures_since_success/);
  assert.deepEqual(checkStatusFor({ lastSuccessAt: null, lastFailureAt: ago(1), lastFailure: 'blocked', blockedFailures: 1, failuresSinceSuccess: 40 }, NOW), CHECKABLE);
});

test('the members of one Polaris catalog share a key, however the entry spells its path', () => {
  const key = entry => catalogKeyOf({ platform: 'polaris', ...entry });
  const plain = key({ baseUrl: 'https://catalog.example.org' });
  assert.ok(plain);
  // No path in the entry is the adapter's default path, and the default context likewise.
  assert.equal(key({ baseUrl: 'https://catalog.example.org/', polarisPath: polarisSite({ platform: 'polaris', baseUrl: 'https://catalog.example.org' }).path, polarisCtx: DEFAULT_CTX }), plain);
  assert.notEqual(key({ baseUrl: 'https://catalog.example.org', polarisCtx: '3.1033.0.0.1' }), plain);
  assert.notEqual(key({ baseUrl: 'https://other.example.org' }), plain);
  assert.notEqual(catalogKeyOf({ platform: 'koha', baseUrl: 'https://catalog.example.org' }), plain);
  assert.equal(catalogKeyOf({ platform: 'polaris' }), null);
});
