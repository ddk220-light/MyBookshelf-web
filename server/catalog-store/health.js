import { flagState, FLAG_WINDOW_MS } from '../services/catalog-lookup/record.js';
import { isHealthFailure } from '../services/catalog-lookup/outcome.js';
import { polarisSite } from '../services/providers/polaris.js';

// Database-backed health record (plan 4.2, 5.5): the same calls as the lookup
// layer's in-memory record. A failed or timed-out live check inserts one
// `library_check_events` row (library, host, platform, failure class, timing;
// never a book, query, reader or IP) and updates `library_health`. A success
// only updates `library_health` and clears the flag. The flag rule is
// `flagState` in catalog-lookup/record.js, shared with the in-memory record.

const FAILURES = new Set(['timeout', 'unavailable', 'blocked', 'unrecognized', 'budget', 'configuration']);
const OPERATIONS = new Set(['book_check', 'marks', 'record_read']);
const clip = (value, max) => String(value ?? '').slice(0, max);
const flagReason = state => `${state.attempts} failed attempts on ${state.days} days within 7 days`;

const SUCCESS = `INSERT INTO library_health (library_id, platform, last_success_at, failures_since_success, flagged_at, flag_reason, updated_at)
  VALUES ($1, $2, now(), 0, NULL, NULL, now())
  ON CONFLICT (library_id) DO UPDATE SET platform = EXCLUDED.platform, last_success_at = now(), failures_since_success = 0,
    flagged_at = NULL, flag_reason = NULL, updated_at = now()`;

const FAILURE = `WITH event AS (
    INSERT INTO library_check_events (library_id, host, platform, operation, failure, error_code, duration_ms, requests)
    VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
    RETURNING occurred_at
  )
  INSERT INTO library_health AS h (library_id, platform, last_failure_at, last_failure, failures_since_success, updated_at)
  SELECT $1, $3, occurred_at, $5, 1, now() FROM event
  ON CONFLICT (library_id) DO UPDATE SET platform = EXCLUDED.platform, last_failure_at = EXCLUDED.last_failure_at,
    last_failure = EXCLUDED.last_failure, failures_since_success = h.failures_since_success + 1, updated_at = now()
  RETURNING (extract(epoch FROM h.last_success_at) * 1000)::bigint AS last_success_ms, h.flagged_at IS NOT NULL AS flagged`;

const EVENTS = `SELECT (extract(epoch FROM occurred_at) * 1000)::bigint AS at
  FROM library_check_events
  WHERE library_id = $1 AND occurred_at > now() - make_interval(secs => $2)
  ORDER BY occurred_at`;

// Whether a library page should offer its "Check" buttons (GET
// /api/v2/libraries/check-status). A catalog that has never let the app check
// (a wall, a refusal, robots rules; a page the app cannot read, failing for
// days) answers every tap with "couldn't check": its page then shows links to
// the library's own catalog instead of buttons that cannot work.
//
// Not checkable only when all of these hold:
//   - no check ever succeeded, or none in the last 14 days;
//   - the last failure is within 7 days (older than that, the buttons come
//     back by themselves and the next tap finds out);
//   - the last failure was `blocked` and at least two `blocked` failures
//     (refusals; a busy catalog's 429 is `unavailable`, and no other kind of
//     failure counts) came in the last 7 days and since the last success, or
//     the library is flagged (flagState: failures on several days of the week)
//     and its last failure was `blocked`, `unrecognized` or `configuration`
//     (never a timeout, a busy or an unavailable catalog);
//   - no other entry of the same catalog (same origin, path and context: the
//     members of a shared catalog, SHARE's 208 on one host) had a check
//     succeed in the last 7 days. One member's bad run never switches off a
//     catalog that is answering for its other members.
//
// A library without a health row is checkable. The answer carries no count,
// time or error: `{ checkable, reason, read }`. `reason` is one word
// ('blocked' or 'failing') or null, for logs and tests only; `read` says the
// health record was actually read (so the answer may be cached).
const DAY_MS = 24 * 60 * 60 * 1000;
export const CHECK_OFF = Object.freeze({ successMs: 14 * DAY_MS, failureMs: 7 * DAY_MS, siblingMs: 7 * DAY_MS, blockedFailures: 2 });
export const CHECKABLE = Object.freeze({ checkable: true, reason: null });
const FLAGGED_OFF = new Set(['blocked', 'unrecognized', 'configuration']);
// Permanent client/protocol 4xx rejections (like TLC HTTP_400) logged as
// `unavailable` will not recover on the next tap, unlike transient 429 or 5xx.
const PERMANENT_UNAVAILABLE = /:HTTP_4(?:00|04|05|10|22)$/;
const READ_CHECKABLE = Object.freeze({ ...CHECKABLE, read: true });

/**
 * The rule above for one library's health (`lastSuccessAt`, `lastFailureAt` in
 * epoch ms or null, `lastFailure`, `lastErrorCode`, `blockedFailures`, `flagged`),
 * before the shared-catalog rule.
 */
export function checkStatusFor(health, at = Date.now()) {
  if (!health) return CHECKABLE;
  const succeeded = health.lastSuccessAt != null && at - health.lastSuccessAt <= CHECK_OFF.successMs;
  const failedLately = health.lastFailureAt != null && at - health.lastFailureAt <= CHECK_OFF.failureMs;
  if (succeeded || !failedLately) return CHECKABLE;
  const blocked = health.lastFailure === 'blocked' && Number(health.blockedFailures) >= CHECK_OFF.blockedFailures;
  // A flag alone (failures on several days) switches off only a catalog whose
  // last failure says it cannot be checked at all (or rejected requests with a
  // permanent 4xx like HTTP_400); a slow, busy (429) or 5xx unavailable one
  // may answer the next tap.
  const permanentUnavailable = health.lastFailure === 'unavailable' && PERMANENT_UNAVAILABLE.test(String(health.lastErrorCode || ''));
  const failing = health.flagged && (FLAGGED_OFF.has(health.lastFailure) || permanentUnavailable);
  if (!blocked && !failing) return CHECKABLE;
  return { checkable: false, reason: blocked ? 'blocked' : 'failing' };
}

/**
 * The catalog a directory entry is checked in: its catalog origin and, for
 * Polaris, the path and context its searches carry, as the adapter reads
 * them (polarisSite: an entry without a path and one with "/polaris" on the
 * same host are one catalog). Entries with the same key are members of one
 * shared catalog. Null when the entry has no usable address.
 */
export function catalogKeyOf(entry) {
  if (entry?.platform === 'polaris') {
    try {
      const site = polarisSite(entry);
      return ['polaris', site.origin, site.path, site.ctx].join('|');
    } catch {
      return null;
    }
  }
  try {
    const url = new URL(entry?.baseUrl || entry?.catalogUrl);
    if (!['http:', 'https:'].includes(url.protocol)) return null;
    return [entry.platform || '', url.origin, entry.polarisPath ?? '', entry.polarisCtx ?? ''].join('|');
  } catch {
    return null;
  }
}

const STATUS = `SELECT (extract(epoch FROM last_success_at) * 1000)::bigint AS last_success_ms,
    (extract(epoch FROM last_failure_at) * 1000)::bigint AS last_failure_ms,
    last_failure, flagged_at IS NOT NULL AS flagged,
    (SELECT e.error_code FROM library_check_events e
      WHERE e.library_id = h.library_id
      ORDER BY e.occurred_at DESC LIMIT 1) AS last_error_code,
    (SELECT count(*) FROM library_check_events e
      WHERE e.library_id = h.library_id AND e.failure = 'blocked'
        AND e.occurred_at > to_timestamp($2::double precision / 1000)
        AND (h.last_success_at IS NULL OR e.occurred_at > h.last_success_at))::int AS blocked_failures
  FROM library_health h WHERE h.library_id = $1`;
const SIBLING_SUCCESS = `SELECT 1 FROM library_health
  WHERE library_id = ANY($1::text[]) AND last_success_at > to_timestamp($2::double precision / 1000) LIMIT 1`;
const ms = value => (value == null ? null : Number(value));

/**
 * `{ checkable, reason }` for a library, from the health record alone (two
 * small reads of our own database, never a catalog). `siblings`: the IDs of
 * the other directory entries of the same catalog.
 */
export async function checkStatus(db, libraryId, { siblings = [], now = () => Date.now() } = {}) {
  if (!db || !libraryId) return CHECKABLE;
  const at = now();
  const { rows } = await db.query(STATUS, [clip(libraryId, 200), at - CHECK_OFF.failureMs]);
  const row = rows[0];
  if (!row) return READ_CHECKABLE;
  const status = checkStatusFor({ lastSuccessAt: ms(row.last_success_ms), lastFailureAt: ms(row.last_failure_ms), lastFailure: row.last_failure,
    lastErrorCode: row.last_error_code ?? null, blockedFailures: row.blocked_failures, flagged: row.flagged === true }, at);
  const others = siblings.filter(id => typeof id === 'string' && id && id !== libraryId).slice(0, 2_000);
  if (status.checkable || !others.length) return { ...status, read: true };
  const shared = await db.query(SIBLING_SUCCESS, [others, at - CHECK_OFF.siblingMs]);
  return shared.rows.length ? READ_CHECKABLE : { ...status, read: true };
}

export function createPgHealthRecord(db, { now = () => Date.now() } = {}) {
  async function evaluate(libraryId, lastSuccessAt, wasFlagged, at = now()) {
    const { rows } = await db.query(EVENTS, [libraryId, FLAG_WINDOW_MS / 1000]);
    const state = flagState(rows.map(row => ({ at: Number(row.at) })), { lastSuccessAt, at });
    if (state.flagged && !wasFlagged) {
      await db.query('UPDATE library_health SET flagged_at = now(), flag_reason = $2, updated_at = now() WHERE library_id = $1 AND flagged_at IS NULL',
        [libraryId, flagReason(state)]);
    } else if (!state.flagged && wasFlagged) {
      await db.query('UPDATE library_health SET flagged_at = NULL, flag_reason = NULL, updated_at = now() WHERE library_id = $1', [libraryId]);
    }
    return state;
  }

  return Object.freeze({
    async recordOutcome({ libraryId, platform, host, ok, reason, operation = 'book_check', durationMs = 0, requests = 0, errorCode = null }) {
      if (!libraryId) return;
      const platformName = clip(platform || 'unknown', 40);
      if (ok) {
        await db.query(SUCCESS, [clip(libraryId, 200), platformName]);
        return;
      }
      if (!isHealthFailure(reason) || !FAILURES.has(reason)) return;
      const { rows } = await db.query(FAILURE, [clip(libraryId, 200), clip(host || 'unknown', 253), platformName,
        OPERATIONS.has(operation) ? operation : 'book_check', reason, errorCode ? clip(errorCode, 64) : null,
        Math.max(0, Math.round(durationMs || 0)), Math.min(32767, Math.max(0, Math.round(requests || 0)))]);
      const row = rows[0];
      if (row) await evaluate(libraryId, row.last_success_ms == null ? null : Number(row.last_success_ms), row.flagged);
    },
    // Re-runs the flag rule for flagged libraries and libraries with recent
    // failures, so flags age out of the 7-day window. Used by the daily job
    // with the worker role.
    async refreshFlags(at = now()) {
      const { rows } = await db.query(`SELECT library_id, (extract(epoch FROM last_success_at) * 1000)::bigint AS last_success_ms,
          flagged_at IS NOT NULL AS flagged
        FROM library_health
        WHERE flagged_at IS NOT NULL OR last_failure_at > now() - make_interval(secs => $1)`, [FLAG_WINDOW_MS / 1000]);
      let flagged = 0;
      for (const row of rows) {
        const state = await evaluate(row.library_id, row.last_success_ms == null ? null : Number(row.last_success_ms), row.flagged, at);
        if (state.flagged) flagged += 1;
      }
      return { libraries: rows.length, flagged };
    },
    async libraryHealth(libraryId) {
      const { rows } = await db.query(`SELECT h.*, (SELECT count(*) FROM library_check_events e
          WHERE e.library_id = h.library_id AND e.occurred_at > now() - interval '7 days')::int AS failures_week
        FROM library_health h WHERE library_id = $1`, [libraryId]);
      const row = rows[0];
      if (!row) return null;
      return { libraryId: row.library_id, platform: row.platform, lastSuccessAt: row.last_success_at?.getTime() ?? null,
        lastFailureAt: row.last_failure_at?.getTime() ?? null, lastFailure: row.last_failure, failuresSinceSuccess: row.failures_since_success,
        failures7d: row.failures_week, flagged: row.flagged_at != null, flaggedAt: row.flagged_at?.getTime() ?? null,
        flagReason: row.flag_reason, acknowledgedAt: row.acknowledged_at?.getTime() ?? null, ownerNote: row.owner_note };
    },
    // Whether the library's page should offer its "Check" buttons (above).
    checkStatus: (libraryId, { siblings = [] } = {}) => checkStatus(db, libraryId, { siblings, now }),
    async flaggedLibraries() {
      const { rows } = await db.query('SELECT library_id FROM library_health WHERE flagged_at IS NOT NULL ORDER BY flagged_at DESC');
      return rows.map(row => row.library_id);
    },
  });
}
