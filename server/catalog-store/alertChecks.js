import { sendMail } from '../mail/send.js';
import { alertsAllowedFor, createAlertKeys, mailTitle } from './alerts.js';
import { alertLinks, foundMail } from './alertMail.js';

// The weekly re-check for book alerts (remember-us plan, pick 1, PR D). Runs
// inside the daily catalog-maintenance cron, in production only, with the
// worker role (catalog-store/cron.js), beside the front-page check.
//
// Each run takes the confirmed alerts that are due, oldest first: at most
// MAX_CHECKS checks, at most PER_LIBRARY for any one library, and only at
// libraries whose rules allow background checks (policy.js) and whose catalog
// the app can read. Each check is one ordinary book check: the same lookup,
// the same request budget and the same "found" rule as a reader's tap on the
// book page (`check` is that handler; holdings.js). Then:
//   found          send the one found email, then delete the alert
//   not found, or couldn't check   check again in 7 days, no email
//   over budget, or the email failed   check again tomorrow
// An alert is taken (moved a day on) just before its check starts, so an
// overlapping run cannot check it or mail it twice. New checks start only in
// the first START_WINDOW_MS of the run, so every check (60 s at most) ends
// inside the function's 120 s.
// Nothing about an alert (address, book or library) is logged; the run
// returns counts only.

export const ALERT_CHECK_LIMITS = Object.freeze({ maxChecks: 25, perLibrary: 3, concurrency: 3, startWindowMs: 45_000 });
const CANDIDATES = 200;
export const RECHECK_DAYS = 7;

/** The worker role's queries (migration 005). */
export function createPgAlertRows(db) {
  return Object.freeze({
    async due(limit) {
      const { rows } = await db.query(`SELECT id, library_id, book_key FROM book_alerts
        WHERE status = 'active' AND next_check_at <= now() AND expires_at > now() ORDER BY next_check_at, id LIMIT $1`, [limit]);
      return rows.map(row => ({ id: row.id, libraryId: row.library_id, bookKey: row.book_key }));
    },
    // Takes one due alert for this run: its next check moves a day on, so it
    // is not taken again today. Returns what the email needs, or null when
    // another run took it first.
    async take(id) {
      const { rows } = await db.query(`UPDATE book_alerts SET next_check_at = now() + interval '1 day'
        WHERE id = $1 AND status = 'active' AND next_check_at <= now() AND expires_at > now()
        RETURNING id, email, email_digest, library_id, library_name, book_key, book_title`, [id]);
      const row = rows[0];
      return row ? { id: row.id, email: row.email, emailDigest: row.email_digest, libraryId: row.library_id, libraryName: row.library_name,
        bookKey: row.book_key, title: row.book_title } : null;
    },
    async later(id, days) {
      await db.query(`UPDATE book_alerts SET next_check_at = now() + make_interval(days => $2) WHERE id = $1`, [id, days]);
    },
    async remove(id) {
      await db.query('DELETE FROM book_alerts WHERE id = $1', [id]);
    },
  });
}

/** The alerts this run checks, in order: per-library cap, total cap, allowed libraries only. */
export function chooseDue(due, { allowed, maxChecks = ALERT_CHECK_LIMITS.maxChecks, perLibrary = ALERT_CHECK_LIMITS.perLibrary }) {
  const chosen = [], skipped = [], perLib = new Map();
  for (const alert of due) {
    if (!allowed(alert.libraryId)) { skipped.push(alert); continue; }
    if (chosen.length >= maxChecks) continue;
    const taken = perLib.get(alert.libraryId) || 0;
    if (taken >= perLibrary) continue;
    perLib.set(alert.libraryId, taken + 1);
    chosen.push(alert);
  }
  return { chosen, skipped };
}

/**
 * One run. `check({ libraryId, bookKey })` answers like the book page:
 * { answer: 'found' | 'not_found' | 'unconfirmed' | 'unknown', reason? }.
 * `library(libraryId)` is the public directory entry (or null);
 * `bookPath({ libraryId, bookKey })` the site path the found email links to.
 */
export async function runAlertChecks({ rows, check, library, bookPath, policyFor, config, send = sendMail, now = () => Date.now(),
  limits = ALERT_CHECK_LIMITS }) {
  const startedAt = now();
  const result = { due: 0, checked: 0, found: 0, mailed: 0, skipped: 0 };
  const keys = createAlertKeys(config.secret);
  const due = await rows.due(CANDIDATES);
  result.due = due.length;
  const allowed = libraryId => alertsAllowedFor({ policyFor, libraryId, library: library(libraryId) });
  const { chosen, skipped } = chooseDue(due, { allowed, maxChecks: limits.maxChecks, perLibrary: limits.perLibrary });
  // A library whose rules no longer allow it: no check, look again in a week.
  for (const alert of skipped) {
    try { await rows.later(alert.id, RECHECK_DAYS); result.skipped += 1; } catch { /* Next run. */ }
  }
  const queue = [...chosen];
  async function worker() {
    while (queue.length && now() - startedAt < limits.startWindowMs) {
      const next = queue.shift();
      let alert;
      try { alert = await rows.take(next.id); } catch { continue; }
      if (!alert) continue;
      let answer;
      try { answer = await check({ libraryId: alert.libraryId, bookKey: alert.bookKey }); } catch { answer = { answer: 'unknown' }; }
      result.checked += 1;
      try {
        if (answer?.answer === 'found') {
          result.found += 1;
          const links = alertLinks(config.siteUrl, { stopToken: keys.stopOne(alert.id), stopAllToken: keys.stopAll(alert.emailDigest),
            bookPath: bookPath({ libraryId: alert.libraryId, bookKey: alert.bookKey }) });
          const message = foundMail({ id: alert.id, title: mailTitle(alert.title), library: mailTitle(alert.libraryName), links });
          try {
            await send({ ...message, to: alert.email }, { resendKey: config.resendKey, from: config.mailFrom, idempotencyKey: `book-alert/${alert.id}/found` });
          } catch {
            continue; // Taken for a day: tomorrow's run tries again.
          }
          result.mailed += 1;
          await rows.remove(alert.id);
        } else if (answer?.answer === 'unknown' && answer.reason === 'busy') {
          // Our own budget, not the library: already a day on.
        } else {
          await rows.later(alert.id, RECHECK_DAYS);
        }
      } catch { /* The alert stays taken for a day; the next run looks again. */ }
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, limits.concurrency) }, worker));
  return result;
}
