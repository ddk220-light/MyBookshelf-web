import { createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';
import { parsePublicBookKey } from '../public-v2/contracts.js';
import { sendMail } from '../mail/send.js';
import { alertLinks, confirmMail } from './alertMail.js';
import { CONTROL, LIBRARY_ID, ONE_EMAIL, SubmissionError, createMemoryBuckets, createPgBuckets } from './requests.js';

// Book alerts by email (remember-us plan, pick 1; migration 005). Under a
// "not found" answer a reader may leave one email address; we look for the
// book at that library about once a week for six months and send one email
// the day we find it. No account and no password; never linked to an account,
// IP address, device or log.
//
//   POST /api/v2/alerts              { email, libraryId, bookKey } -> 202, confirm email sent after the reply
//   POST /api/v2/alerts/preview      { token }  (the confirm page: which book and library; changes nothing)
//   POST /api/v2/alerts/confirm      { token }  (the confirm page's "Yes, send me this alert" button)
//   POST /api/v2/alerts/stop         { token }  (Stop this alert / Stop all my alerts)
//   POST /api/v2/alerts/unsubscribe  ?token=    (List-Unsubscribe one-click, RFC 8058)
//
// Consent: nothing is checked until the reader presses "Yes, send me this
// alert" on the page the confirm link opens, so nobody can sign someone else
// up. Opening the link only shows the book and library: a mail scanner that
// follows links and runs scripts switches nothing on. At most two emails per alert (confirm, found).
// The address is used only for that alert, never for anything else.
//
// The whole feature is behind BOOK_ALERTS=on and needs the catalog store's
// database, its bucket secret (CATALOG_BUCKET_SECRET, which also keys the
// address digests and the stop links), RESEND_API_KEY and a from address.
// Off, the routes answer as unknown endpoints and no answer offers an alert.
//
// Limits (keyed digests in submission_buckets, never a raw address):
//   10 requests an hour per client, 3 confirm emails an hour per address,
//   5 alerts per address at a time.

export const ALERT_LIMITS = Object.freeze({
  requestsPerClientPerHour: 10,
  confirmMailsPerAddressPerHour: 3,
  alertsPerAddress: 5,
});
const HOUR_S = 60 * 60;
const DEFAULT_SITE = 'https://mybookshelf.cloud';
const TITLE_MAX = 300;

const text = value => {
  const result = String(value ?? '').trim();
  return result || null;
};

function siteOrigin(value) {
  const raw = text(value);
  if (!raw) return DEFAULT_SITE;
  try {
    const url = new URL(raw);
    const local = ['localhost', '127.0.0.1'].includes(url.hostname);
    if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) return null;
    if (url.username || url.password || url.search || url.hash || url.pathname !== '/') return null;
    return url.origin;
  } catch { return null; }
}

/**
 * Settings (names only in .env.example):
 *   BOOK_ALERTS            'on' to offer alerts (off by default)
 *   BOOK_ALERTS_MAIL_FROM  sender, e.g. "MyBookshelf <alerts@…>"; else ACCOUNTS_MAIL_FROM
 *   BOOK_ALERTS_SITE_URL   origin the emails link to; default https://mybookshelf.cloud
 *   RESEND_API_KEY         the mail provider key account mail uses
 * `durable` and `bucketSecret` come from the catalog store's own settings.
 */
export function readBookAlertConfig(env = process.env, { durable = false, bucketSecret = null } = {}) {
  const switchedOn = ['on', 'true'].includes(String(env.BOOK_ALERTS ?? '').trim().toLowerCase());
  const resendKey = text(env.RESEND_API_KEY);
  const mailFrom = text(env.BOOK_ALERTS_MAIL_FROM) || text(env.ACCOUNTS_MAIL_FROM);
  const siteUrl = siteOrigin(env.BOOK_ALERTS_SITE_URL);
  const secret = typeof bucketSecret === 'string' && bucketSecret.length >= 32 ? bucketSecret : null;
  return Object.freeze({
    switchedOn,
    enabled: Boolean(switchedOn && durable && secret && resendKey && mailFrom && siteUrl),
    resendKey, mailFrom, siteUrl, secret,
  });
}

/** A request body { email, libraryId, bookKey }; throws SubmissionError. Only ISBN and Open Library keys. */
export function parseAlertRequest(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new SubmissionError();
  for (const key of Object.keys(body)) if (!['email', 'libraryId', 'bookKey'].includes(key)) throw new SubmissionError();
  const { email: rawEmail, libraryId, bookKey } = body;
  if (typeof rawEmail !== 'string' || CONTROL.test(rawEmail)) throw new SubmissionError('INVALID_EMAIL');
  const email = rawEmail.normalize('NFC').trim();
  if (email.length < 3 || email.length > 254 || !ONE_EMAIL.test(email)) throw new SubmissionError('INVALID_EMAIL');
  if (typeof libraryId !== 'string' || !LIBRARY_ID.test(libraryId)) throw new SubmissionError();
  if (typeof bookKey !== 'string' || bookKey.length > 512 || !alertableBookKey(bookKey)) throw new SubmissionError();
  return { email, libraryId, bookKey };
}

/** Alerts are for books named by an ISBN or a public source's record, never a library's own record. */
export function alertableBookKey(bookKey) {
  const parsed = parsePublicBookKey(bookKey);
  return parsed?.kind === 'isbn' || parsed?.kind === 'source';
}

/**
 * Whether the reader may be offered an alert for this library and book:
 * alerts on, a catalog the app can read, and a library whose rules allow both
 * keeping answers and checking in the background (never the live-only
 * catalogs: BiblioCommons, TLC, Aspen, PINES, ByWater Koha and the like).
 */
export function alertsAllowedFor({ policyFor, libraryId, library }) {
  if (!library?.capabilities?.publicAvailability) return false;
  try {
    const policy = policyFor(libraryId);
    return policy?.storeAnswers !== false && policy?.backgroundChecks !== false;
  } catch { return false; }
}

/** A title as it goes into an email: one line, no control characters, at most 300 characters. */
export function mailTitle(value) {
  const clean = String(value ?? '').normalize('NFC').replace(/[\p{Cc}‪-‮⁦-⁩]/gu, ' ').replace(/\s+/g, ' ').trim();
  return clean.length > TITLE_MAX ? clean.slice(0, TITLE_MAX - 1).trimEnd() + '…' : clean;
}

// Stop links: signed, so they need no column and keep working for any alert
// of the address. "o" stops one alert by its ID; "a" stops every alert of an
// address digest. The key is derived from the bucket secret.
const STOP_ONE = /^o\.([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.([A-Za-z0-9_-]{24})$/;
const STOP_ALL = /^a\.([A-Za-z0-9_-]{43})\.([A-Za-z0-9_-]{24})$/;
const CONFIRM = /^[A-Za-z0-9_-]{43}$/;

export function createAlertKeys(secret) {
  if (typeof secret !== 'string' || secret.length < 32) throw new Error('Book alerts need a 32-character secret.');
  const key = Buffer.from(hkdfSync('sha256', secret, '', 'mybookshelf-book-alerts-v1', 32));
  const mac = (...parts) => createHmac('sha256', key).update(parts.join('\n')).digest();
  const signature = (kind, value) => mac(kind, value).subarray(0, 18).toString('base64url');
  const same = (a, b) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
  return Object.freeze({
    /** A keyed digest of the address (case-insensitive), 43 characters. */
    emailDigest: email => mac('email', String(email).normalize('NFC').trim().toLowerCase()).toString('base64url'),
    stopOne: id => `o.${id}.${signature('stop-one', id)}`,
    stopAll: digest => `a.${digest}.${signature('stop-all', digest)}`,
    /** { kind: 'one', id } or { kind: 'all', digest }, or null for anything unsigned. */
    readStop(token) {
      if (typeof token !== 'string' || token.length > 120) return null;
      const one = STOP_ONE.exec(token);
      if (one) return same(one[2], signature('stop-one', one[1])) ? { kind: 'one', id: one[1] } : null;
      const all = STOP_ALL.exec(token);
      if (all) return same(all[2], signature('stop-all', all[1])) ? { kind: 'all', digest: all[1] } : null;
      return null;
    },
  });
}

/** A new confirm token, and the digest that is stored (never the token). */
export function newConfirmToken() {
  const token = randomBytes(32).toString('base64url');
  return { token, digest: confirmDigest(token) };
}
export const confirmDigest = token => createHash('sha256').update(String(token)).digest('hex');
export const isConfirmToken = token => typeof token === 'string' && CONFIRM.test(token);

// A new request, or a new confirm email for one still pending (a fresh
// token, a new 48 hours). An active alert for the same book is left alone and
// returns no row, so no email goes out. (The update takes its values from the
// parameters, not EXCLUDED: reading EXCLUDED.email would need SELECT on email,
// which the runtime role does not have.)
const UPSERT = `INSERT INTO book_alerts AS b (email, email_digest, library_id, library_name, book_key, book_title, confirm_digest, expires_at)
  VALUES ($1, $2, $3, $4, $5, $6, $7, now() + interval '48 hours')
  ON CONFLICT (email_digest, library_id, book_key) DO UPDATE SET email = $1, confirm_digest = $7,
    created_at = now(), expires_at = now() + interval '48 hours'
  WHERE b.status = 'pending'
  RETURNING id`;
const COUNT_FOR_ADDRESS = `SELECT count(*)::int AS alerts FROM book_alerts
  WHERE email_digest = $1 AND expires_at > now() AND NOT (library_id = $2 AND book_key = $3)`;
// The link works for 24 hours; following it again once on says "on" again.
const LINK_WINDOW = `confirm_digest = $1 AND (status = 'active' OR created_at > now() - interval '24 hours') AND expires_at > now()`;
const PREVIEW_SQL = `SELECT status, book_title, library_name FROM book_alerts WHERE ${LINK_WINDOW}`;
const CONFIRM_SQL = `UPDATE book_alerts SET status = 'active', confirmed_at = coalesce(confirmed_at, now()),
    next_check_at = coalesce(next_check_at, now() + interval '7 days'),
    expires_at = CASE WHEN status = 'pending' THEN now() + interval '6 months' ELSE expires_at END
  WHERE ${LINK_WINDOW}
  RETURNING book_title, library_name`;

/**
 * The service the routes use. `db` is the catalog store's runtime database;
 * without it (or with alerts switched off) `available` is false.
 */
export function createBookAlerts({ db = null, config, policyFor, buckets = null, fallbackBuckets = createMemoryBuckets(),
  defer = task => task(), send = sendMail, now = () => Date.now() } = {}) {
  const available = Boolean(config?.enabled && db);
  const keys = available ? createAlertKeys(config.secret) : null;
  const durable = buckets || (available ? createPgBuckets(db) : null);
  const bucketKey = (...parts) => createHmac('sha256', config.secret).update(['book-alert', ...parts].join('\n')).digest();
  const day = () => new Date(now()).toISOString().slice(0, 10);

  async function within(bucket, limit) {
    if (durable) {
      try { return await durable.take(bucket, limit); } catch { /* Fail open to this instance's limits. */ }
    }
    return fallbackBuckets.take(bucket, limit);
  }

  return Object.freeze({
    available,
    /** Whether an answer for this library and book may offer an alert. */
    offered({ libraryId, library, bookKey }) {
      return available && alertableBookKey(bookKey) && alertsAllowedFor({ policyFor, libraryId, library });
    },
    /**
     * Stores the request and sends the confirm email after the reply.
     * Returns 'sent' (also when nothing new was sent, so the reply never says
     * whether an address already has an alert) or 'limited'.
     */
    async request({ email, libraryId, bookKey }, { address, libraryName, title, bookPath }) {
      const client = String(address || 'unknown');
      if (!await within(bucketKey('client', client, day()), { max: ALERT_LIMITS.requestsPerClientPerHour, seconds: HOUR_S })) return 'limited';
      const emailDigest = keys.emailDigest(email);
      if (!await within(bucketKey('address', emailDigest), { max: ALERT_LIMITS.confirmMailsPerAddressPerHour, seconds: HOUR_S })) return 'limited';
      const { rows: [count] } = await db.query(COUNT_FOR_ADDRESS, [emailDigest, libraryId, bookKey]);
      if ((count?.alerts ?? 0) >= ALERT_LIMITS.alertsPerAddress) return 'limited';
      const confirm = newConfirmToken();
      const { rows } = await db.query(UPSERT, [email, emailDigest, libraryId, mailTitle(libraryName), bookKey, mailTitle(title), confirm.digest]);
      const id = rows[0]?.id;
      if (!id) return 'sent';
      const links = alertLinks(config.siteUrl, { confirmToken: confirm.token, stopToken: keys.stopOne(id), stopAllToken: keys.stopAll(emailDigest), bookPath });
      const message = confirmMail({ id, title: mailTitle(title), library: mailTitle(libraryName), links });
      // After the reply; a failed send leaves the alert pending until it
      // expires (48 hours), and asking again sends a new link.
      defer(() => send({ ...message, to: email }, { resendKey: config.resendKey, from: config.mailFrom,
        idempotencyKey: `book-alert/${id}/confirm/${confirm.digest.slice(0, 16)}` }));
      return 'sent';
    },
    /**
     * What the confirm page shows before the press; reads only, changes
     * nothing. { status: 'pending' | 'confirmed', title, library } or
     * { status: 'expired' }.
     */
    async preview(token) {
      if (!isConfirmToken(token)) return { status: 'expired' };
      const { rows: [row] } = await db.query(PREVIEW_SQL, [confirmDigest(token)]);
      return row ? { status: row.status === 'active' ? 'confirmed' : 'pending', title: row.book_title, library: row.library_name } : { status: 'expired' };
    },
    /** The press of "Yes, send me this alert": { status: 'confirmed', title, library } or { status: 'expired' }. */
    async confirm(token) {
      if (!isConfirmToken(token)) return { status: 'expired' };
      const { rows } = await db.query(CONFIRM_SQL, [confirmDigest(token)]);
      return rows[0] ? { status: 'confirmed', title: rows[0].book_title, library: rows[0].library_name } : { status: 'expired' };
    },
    /**
     * Deletes one alert, or every alert of the address. `null` for a token we
     * did not sign. Says "stopped" also when there was nothing left to stop.
     */
    async stop(token) {
      const stop = keys.readStop(token);
      if (!stop) return null;
      if (stop.kind === 'one') await db.query('DELETE FROM book_alerts WHERE id = $1', [stop.id]);
      else await db.query('DELETE FROM book_alerts WHERE email_digest = $1', [stop.digest]);
      return { status: 'stopped', scope: stop.kind };
    },
    keys,
  });
}
