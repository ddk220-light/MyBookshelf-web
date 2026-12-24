import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { parsePublicBookKey } from '../../public-v2/contracts.js';
import { validateAndNormalize } from '../../services/isbn.js';
import { CONTROL, LIBRARY_ID, createMemoryBuckets } from '../requests.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_LOCAL_REVIEWS_SQLITE = path.join(__dirname, '..', '..', '.local-data', 'reviews.sqlite');

export const REVIEW_VIBE_TAGS = Object.freeze([
  'worth_the_trip',
  'page_turner',
  'stayed_with_me',
  'great_for_study',
  'comfort_read',
  'slow_burn',
  'dense_rewarding',
  'read_in_one_sitting',
]);
const VIBE_TAG_SET = new Set(REVIEW_VIBE_TAGS);

export const REVIEW_SORTS = Object.freeze(['helpful', 'recent', 'highest', 'lowest']);
const SORT_SET = new Set(REVIEW_SORTS);

export const REVIEW_LIMITS = Object.freeze({
  writesPerHour: 30,
  helpfulPerHour: 90,
  helpfulPerItemPerHour: 4,
  claimsPerHour: 30,
  maxSummaryItems: 40,
  maxMineTokens: 100,
  maxBodyLength: 2500,
  maxQuoteLength: 280,
  maxNameLength: 60,
  maxTags: 3,
});

const HOUR_S = 60 * 60;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const WORK_ID_RE = /^OL\d{1,12}W$/;
const TOKEN_RE = /^[A-Za-z0-9_-]{24,64}$/;
const LONE_SURROGATE = /[\uD800-\uDFFF]/u;
const BODY_CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/u;
const EMAIL_IN_TEXT = /[^\s@]+@[^\s@]+\.[^\s@]+/;
const URL_IN_TEXT = /(?:https?:\/\/|www\.)/i;
const DOMAIN_IN_NAME = /\b[\p{L}\p{N}-]+\.(?:com|org|net|in|io|co|gov|edu|info|me|app|dev|uk|us|jp|cloud)\b/iu;
const SENSITIVE_QUERY_KEY = /(?:key|token|signature|sig|credential|auth|password|secret)/i;

export class ReviewValidationError extends Error {
  constructor(code = 'INVALID_REQUEST', message = 'The review request is invalid.') {
    super(message);
    this.code = code;
  }
}

function plainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ReviewValidationError();
  return value;
}

export function hashEditToken(token) {
  return createHash('sha256').update('mbs-review-token:v1:' + token).digest();
}

export function hashVoter(reviewId, voterToken) {
  return createHash('sha256').update('mbs-review-helpful:v1:' + reviewId + ':' + voterToken).digest();
}

export function safeHashEquals(a, b) {
  if (!a || !b) return false;
  const bufA = Buffer.isBuffer(a) ? a : Buffer.from(a);
  const bufB = Buffer.isBuffer(b) ? b : Buffer.from(b);
  return bufA.length === 32 && bufB.length === 32 && timingSafeEqual(bufA, bufB);
}

/**
 * Maps half-star integer steps (1..10 => 0.5..5.0) to whole-star histogram &
 * filter tiers (5, 4, 3, 2, 1):
 *   5★ = 10 (5.0)
 *   4★ = 8..9 (4.0, 4.5)
 *   3★ = 6..7 (3.0, 3.5)
 *   2★ = 4..5 (2.0, 2.5)
 *   1★ = 1..3 (0.5, 1.0, 1.5)
 */
export function starTierOf(ratingSteps) {
  if (ratingSteps >= 10) return 5;
  if (ratingSteps <= 3) return 1;
  return Math.floor(ratingSteps / 2);
}

export function tierStepsRange(tier) {
  if (tier === 5) return [10, 10];
  if (tier === 1) return [1, 3];
  return [tier * 2, tier * 2 + 1];
}

/**
 * Strict CSP-aligned cover URL sanitizer matching `shared/security-policy.mjs`:
 * - `https:` only, no username/password/custom port, no sensitive query tokens
 * - `covers.openlibrary.org`, `books.google.com`, `books.googleusercontent.com`
 * - `archive.org` strictly under `/download/`
 * - `*.us.archive.org` strictly under `/view_archive.php`
 * - serialized URL length checked <= 500 after percent-encoding
 */
export function sanitizeCoverUrl(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || LONE_SURROGATE.test(value)) return null;
  try {
    const parsed = new URL(value.trim());
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port) return null;
    const host = parsed.hostname.toLowerCase();
    const directCoverHost =
      host === 'covers.openlibrary.org' ||
      host === 'books.google.com' ||
      host === 'books.googleusercontent.com';
    const archiveDownload = host === 'archive.org' && parsed.pathname.startsWith('/download/');
    const archiveUsView = /^[a-z0-9-]+\.us\.archive\.org$/.test(host) && parsed.pathname === '/view_archive.php';
    if (!directCoverHost && !archiveDownload && !archiveUsView) return null;

    for (const key of parsed.searchParams.keys()) {
      if (SENSITIVE_QUERY_KEY.test(key)) return null;
    }
    parsed.hash = '';
    const serialized = parsed.toString();
    return serialized.length <= 500 ? serialized : null;
  } catch {
    return null;
  }
}

export function parseBookTarget(rawBookKey, rawWorkId, rawIsbn13) {
  if (typeof rawBookKey !== 'string' || rawBookKey.length < 4 || rawBookKey.length > 512 || LONE_SURROGATE.test(rawBookKey)) {
    throw new ReviewValidationError();
  }
  const parsed = parsePublicBookKey(rawBookKey);
  if (!parsed) throw new ReviewValidationError();

  let workId = null;
  let workFromKey = false;
  if (parsed.kind === 'source' && parsed.source === 'openlibrary' && WORK_ID_RE.test(parsed.sourceRecordId)) {
    workId = parsed.sourceRecordId;
    workFromKey = true;
    if (rawWorkId !== undefined && rawWorkId !== null && rawWorkId !== '' && rawWorkId !== workId) {
      throw new ReviewValidationError();
    }
  } else if (rawWorkId !== undefined && rawWorkId !== null && rawWorkId !== '') {
    if (typeof rawWorkId !== 'string' || !WORK_ID_RE.test(rawWorkId.trim())) throw new ReviewValidationError();
    workId = rawWorkId.trim();
  }

  let editionIsbn13 = null;
  if (parsed.kind === 'isbn') {
    editionIsbn13 = parsed.isbn13;
  } else if (rawIsbn13 !== undefined && rawIsbn13 !== null && rawIsbn13 !== '') {
    if (typeof rawIsbn13 !== 'string') throw new ReviewValidationError();
    const normalized = validateAndNormalize(rawIsbn13.trim());
    if (!normalized || normalized.length !== 13) throw new ReviewValidationError();
    editionIsbn13 = normalized;
  }

  return { bookKey: rawBookKey, workId, workFromKey, editionIsbn13 };
}

export function parseRatingSteps(ratingValue) {
  if (typeof ratingValue !== 'number' || !Number.isFinite(ratingValue)) throw new ReviewValidationError();
  const doubled = ratingValue * 2;
  const rounded = Math.round(doubled);
  if (Math.abs(doubled - rounded) > 1e-6 || rounded < 1 || rounded > 10) {
    throw new ReviewValidationError();
  }
  return rounded;
}

function parseOptionalName(raw) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string' || LONE_SURROGATE.test(raw)) throw new ReviewValidationError();
  if (CONTROL.test(raw.replace(/[\t ]/g, ' '))) throw new ReviewValidationError();
  const cleaned = raw.normalize('NFC').replace(/\s+/g, ' ').trim();
  if (!cleaned) return null;
  if (cleaned.length > REVIEW_LIMITS.maxNameLength) throw new ReviewValidationError();
  if (EMAIL_IN_TEXT.test(cleaned) || URL_IN_TEXT.test(cleaned) || DOMAIN_IN_NAME.test(cleaned)) {
    throw new ReviewValidationError();
  }
  return cleaned;
}

function parseOptionalBody(raw) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string' || LONE_SURROGATE.test(raw)) throw new ReviewValidationError();
  if (BODY_CONTROL.test(raw)) throw new ReviewValidationError();
  const cleaned = raw
    .normalize('NFC')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  if (!cleaned) return null;
  if (cleaned.length > REVIEW_LIMITS.maxBodyLength) throw new ReviewValidationError();
  if (EMAIL_IN_TEXT.test(cleaned) || URL_IN_TEXT.test(cleaned)) throw new ReviewValidationError();
  return cleaned;
}

function parseOptionalQuote(raw) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string' || LONE_SURROGATE.test(raw)) throw new ReviewValidationError();
  if (CONTROL.test(raw.replace(/[\t\n\r ]/g, ' '))) throw new ReviewValidationError();
  const cleaned = raw
    .normalize('NFC')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[“"']+\s*|\s*[”"']+$/g, '')
    .trim();
  if (!cleaned) return null;
  if (cleaned.length > REVIEW_LIMITS.maxQuoteLength) throw new ReviewValidationError();
  if (EMAIL_IN_TEXT.test(cleaned) || URL_IN_TEXT.test(cleaned)) throw new ReviewValidationError();
  return cleaned;
}

function parseVibeTags(raw) {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.length > REVIEW_LIMITS.maxTags) throw new ReviewValidationError();
  const unique = [];
  for (const item of raw) {
    if (typeof item !== 'string' || !VIBE_TAG_SET.has(item)) throw new ReviewValidationError();
    if (!unique.includes(item)) unique.push(item);
  }
  return unique;
}

function parseBookSnapshot(body) {
  if (typeof body.bookTitle !== 'string' || LONE_SURROGATE.test(body.bookTitle)) throw new ReviewValidationError();
  if (CONTROL.test(body.bookTitle.replace(/[\t ]/g, ' '))) throw new ReviewValidationError();
  const bookTitle = body.bookTitle.normalize('NFC').replace(/\s+/g, ' ').trim();
  if (!bookTitle || bookTitle.length > 300) throw new ReviewValidationError();

  let bookAuthors = [];
  if (body.bookAuthors !== undefined && body.bookAuthors !== null) {
    if (!Array.isArray(body.bookAuthors) || body.bookAuthors.length > 20) throw new ReviewValidationError();
    bookAuthors = body.bookAuthors
      .map(author => {
        if (typeof author !== 'string' || LONE_SURROGATE.test(author) || CONTROL.test(author.replace(/[\t ]/g, ' '))) {
          throw new ReviewValidationError();
        }
        return author.normalize('NFC').replace(/\s+/g, ' ').trim();
      })
      .filter(Boolean)
      .slice(0, 8);
    if (bookAuthors.some(a => a.length > 160)) throw new ReviewValidationError();
  }

  const bookCoverUrl = sanitizeCoverUrl(body.bookCoverUrl);
  return { bookTitle, bookAuthors, bookCoverUrl };
}

function parseTokenPairs(raw, max = REVIEW_LIMITS.maxMineTokens) {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.length > max) throw new ReviewValidationError();
  const pairs = [];
  const seen = new Set();
  for (const entry of raw) {
    const obj = plainObject(entry);
    if (typeof obj.reviewId !== 'string' || !UUID_RE.test(obj.reviewId)) continue;
    if (typeof obj.editToken !== 'string' || !TOKEN_RE.test(obj.editToken)) continue;
    const id = obj.reviewId.toLowerCase();
    if (seen.has(id)) continue;
    seen.add(id);
    pairs.push({ reviewId: id, editToken: obj.editToken });
  }
  return pairs;
}

export function parseReviewSave(rawBody) {
  const body = plainObject(rawBody);
  const allowed = new Set([
    'reviewId', 'editToken', 'bookKey', 'workId', 'editionIsbn13',
    'bookTitle', 'bookAuthors', 'bookCoverUrl',
    'rating', 'reviewerName', 'reviewBody', 'highlightQuote',
    'vibeTags', 'hasSpoilers', 'borrowedLibraryId',
  ]);
  for (const key of Object.keys(body)) if (!allowed.has(key)) throw new ReviewValidationError();

  let reviewId = null;
  if (body.reviewId !== undefined && body.reviewId !== null && body.reviewId !== '') {
    if (typeof body.reviewId !== 'string' || !UUID_RE.test(body.reviewId)) throw new ReviewValidationError();
    reviewId = body.reviewId.toLowerCase();
  }
  let editToken = null;
  if (body.editToken !== undefined && body.editToken !== null && body.editToken !== '') {
    if (typeof body.editToken !== 'string' || !TOKEN_RE.test(body.editToken)) throw new ReviewValidationError();
    editToken = body.editToken;
  }

  const target = parseBookTarget(body.bookKey, body.workId, body.editionIsbn13);
  const snapshot = parseBookSnapshot(body);
  const ratingSteps = parseRatingSteps(body.rating);
  const reviewerName = parseOptionalName(body.reviewerName);
  const reviewBody = parseOptionalBody(body.reviewBody);
  const highlightQuote = parseOptionalQuote(body.highlightQuote);
  const vibeTags = parseVibeTags(body.vibeTags);
  if (body.hasSpoilers !== undefined && typeof body.hasSpoilers !== 'boolean') throw new ReviewValidationError();
  const hasSpoilers = Boolean(body.hasSpoilers);

  let borrowedLibraryId = null;
  if (body.borrowedLibraryId !== undefined && body.borrowedLibraryId !== null && body.borrowedLibraryId !== '') {
    if (typeof body.borrowedLibraryId !== 'string' || !LIBRARY_ID.test(body.borrowedLibraryId)) {
      throw new ReviewValidationError();
    }
    borrowedLibraryId = body.borrowedLibraryId;
  }

  return {
    reviewId,
    editToken,
    ...target,
    ...snapshot,
    ratingSteps,
    reviewerName,
    reviewBody,
    highlightQuote,
    vibeTags,
    hasSpoilers,
    borrowedLibraryId,
  };
}

/**
 * Verifies non-OL-work `workId` and enriches book display snapshot using the
 * server's own book metadata service (with a short bounded timeout so offline
 * dev/tests never block). Prevents untrusted `workId` spoofing across books.
 */
export async function verifyReviewBookInput(parsed, bookService, { timeoutMs = 1000 } = {}) {
  if (!bookService || typeof bookService.resolve !== 'function') {
    return {
      ...parsed,
      workId: parsed.workFromKey ? parsed.workId : null,
    };
  }

  let resolved = null;
  try {
    resolved = await Promise.race([
      Promise.resolve(bookService.resolve(parsed.bookKey)),
      new Promise((_, reject) => setTimeout(() => reject(new Error('timeout')), timeoutMs)),
    ]);
  } catch {
    resolved = null;
  }

  if (!resolved || resolved.metadataStatus === 'missing') {
    return {
      ...parsed,
      workId: parsed.workFromKey ? parsed.workId : null,
    };
  }

  const authoritativeWorkId = parsed.workFromKey
    ? parsed.workId
    : typeof resolved.workId === 'string' && WORK_ID_RE.test(resolved.workId)
      ? resolved.workId
      : null;

  const authoritativeTitle = typeof resolved.title === 'string' && resolved.title.trim()
    ? resolved.title.normalize('NFC').replace(/\s+/g, ' ').trim().slice(0, 300)
    : parsed.bookTitle;

  const authoritativeAuthors = Array.isArray(resolved.authors) && resolved.authors.some(Boolean)
    ? resolved.authors
      .map(a => (typeof a === 'string' ? a.normalize('NFC').replace(/\s+/g, ' ').trim() : ''))
      .filter(Boolean)
      .slice(0, 8)
      .map(a => a.slice(0, 160))
    : parsed.bookAuthors;

  const authoritativeCover = sanitizeCoverUrl(resolved.coverUrl) ?? parsed.bookCoverUrl;
  const authoritativeIsbn = parsed.editionIsbn13 || validateAndNormalize(resolved.isbn13) || null;

  return {
    ...parsed,
    workId: authoritativeWorkId,
    editionIsbn13: authoritativeIsbn && authoritativeIsbn.length === 13 ? authoritativeIsbn : parsed.editionIsbn13,
    bookTitle: authoritativeTitle,
    bookAuthors: authoritativeAuthors,
    bookCoverUrl: authoritativeCover,
  };
}

export function parseReviewSummaryRequest(rawBody) {
  const body = plainObject(rawBody);
  if (Object.keys(body).some(key => key !== 'items')) throw new ReviewValidationError();
  if (!Array.isArray(body.items) || body.items.length === 0 || body.items.length > REVIEW_LIMITS.maxSummaryItems) {
    throw new ReviewValidationError();
  }
  return body.items.map(item => {
    const obj = plainObject(item);
    if (Object.keys(obj).some(key => key !== 'bookKey' && key !== 'workId')) throw new ReviewValidationError();
    const { bookKey, workId } = parseBookTarget(obj.bookKey, obj.workId);
    return { bookKey, workId };
  });
}

export function parseReviewListRequest(rawBody) {
  const body = plainObject(rawBody);
  const allowed = new Set(['bookKey', 'workId', 'sort', 'ratingTier', 'tag', 'offset', 'limit', 'voterToken', 'ownedTokens']);
  for (const key of Object.keys(body)) if (!allowed.has(key)) throw new ReviewValidationError();
  const { bookKey, workId } = parseBookTarget(body.bookKey, body.workId);

  const sort = body.sort === undefined ? 'helpful' : body.sort;
  if (typeof sort !== 'string' || !SORT_SET.has(sort)) throw new ReviewValidationError();

  let ratingTier = null;
  if (body.ratingTier !== undefined && body.ratingTier !== null) {
    if (!Number.isInteger(body.ratingTier) || body.ratingTier < 1 || body.ratingTier > 5) throw new ReviewValidationError();
    ratingTier = body.ratingTier;
  }

  let tag = null;
  if (body.tag !== undefined && body.tag !== null && body.tag !== '') {
    if (typeof body.tag !== 'string' || !VIBE_TAG_SET.has(body.tag)) throw new ReviewValidationError();
    tag = body.tag;
  }

  const offset = body.offset === undefined ? 0 : body.offset;
  const limit = body.limit === undefined ? 15 : body.limit;
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > 10_000) throw new ReviewValidationError();
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new ReviewValidationError();

  let voterToken = null;
  if (body.voterToken !== undefined && body.voterToken !== null && body.voterToken !== '') {
    if (typeof body.voterToken !== 'string' || !TOKEN_RE.test(body.voterToken)) throw new ReviewValidationError();
    voterToken = body.voterToken;
  }

  const ownedTokens = parseTokenPairs(body.ownedTokens, 20);
  return { bookKey, workId, sort, ratingTier, tag, offset, limit, voterToken, ownedTokens };
}

export function parseReviewRecentRequest(rawBody) {
  const body = plainObject(rawBody || {});
  const allowed = new Set(['offset', 'limit', 'reviewerName', 'voterToken', 'ownedTokens']);
  for (const key of Object.keys(body)) if (!allowed.has(key)) throw new ReviewValidationError();
  const offset = body.offset === undefined ? 0 : body.offset;
  const limit = body.limit === undefined ? 20 : body.limit;
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > 1_000) throw new ReviewValidationError();
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new ReviewValidationError();

  const reviewerName = parseOptionalName(body.reviewerName);

  let voterToken = null;
  if (body.voterToken !== undefined && body.voterToken !== null && body.voterToken !== '') {
    if (typeof body.voterToken !== 'string' || !TOKEN_RE.test(body.voterToken)) throw new ReviewValidationError();
    voterToken = body.voterToken;
  }
  const ownedTokens = parseTokenPairs(body.ownedTokens, REVIEW_LIMITS.maxMineTokens);
  return { offset, limit, reviewerName, voterToken, ownedTokens };
}

export function parseReviewMineRequest(rawBody) {
  const body = plainObject(rawBody || {});
  const allowed = new Set(['tokens', 'voterToken']);
  for (const key of Object.keys(body)) if (!allowed.has(key)) throw new ReviewValidationError();
  const tokens = parseTokenPairs(body.tokens, REVIEW_LIMITS.maxMineTokens);
  let voterToken = null;
  if (body.voterToken !== undefined && body.voterToken !== null && body.voterToken !== '') {
    if (typeof body.voterToken !== 'string' || !TOKEN_RE.test(body.voterToken)) throw new ReviewValidationError();
    voterToken = body.voterToken;
  }
  return { tokens, voterToken };
}

export function parseReviewDeleteRequest(rawBody) {
  const body = plainObject(rawBody);
  const allowed = new Set(['reviewId', 'editToken']);
  for (const key of Object.keys(body)) if (!allowed.has(key)) throw new ReviewValidationError();
  if (typeof body.reviewId !== 'string' || !UUID_RE.test(body.reviewId)) throw new ReviewValidationError();
  let editToken = null;
  if (body.editToken !== undefined && body.editToken !== null && body.editToken !== '') {
    if (typeof body.editToken !== 'string' || !TOKEN_RE.test(body.editToken)) throw new ReviewValidationError();
    editToken = body.editToken;
  }
  return { reviewId: body.reviewId.toLowerCase(), editToken };
}

export function parseReviewHelpfulRequest(rawBody) {
  const body = plainObject(rawBody);
  const allowed = new Set(['reviewId', 'voterToken']);
  for (const key of Object.keys(body)) if (!allowed.has(key)) throw new ReviewValidationError();
  if (typeof body.reviewId !== 'string' || !UUID_RE.test(body.reviewId)) throw new ReviewValidationError();
  if (typeof body.voterToken !== 'string' || !TOKEN_RE.test(body.voterToken)) throw new ReviewValidationError();
  return { reviewId: body.reviewId.toLowerCase(), voterToken: body.voterToken };
}

export function emptySummary() {
  return {
    count: 0,
    writtenCount: 0,
    ratingAvg: null,
    histogram: { 5: 0, 4: 0, 3: 0, 2: 0, 1: 0 },
    topTags: [],
  };
}

export function computeSummaryFromRows(rows) {
  if (!rows.length) return emptySummary();
  let sumSteps = 0;
  let writtenCount = 0;
  const histogram = { 5: 0, 4: 0, 3: 0, 2: 0, 1: 0 };
  const tagCounts = new Map();

  for (const row of rows) {
    const steps = Number(row.rating);
    sumSteps += steps;
    const tier = starTierOf(steps);
    histogram[tier] = (histogram[tier] || 0) + 1;
    if (row.has_text || row.review_body || row.highlight_quote) writtenCount += 1;
    const tags = parseArrayColumn(row.vibe_tags);
    for (const tag of tags) {
      if (VIBE_TAG_SET.has(tag)) tagCounts.set(tag, (tagCounts.get(tag) || 0) + 1);
    }
  }

  const count = rows.length;
  const ratingAvg = Math.round(((sumSteps / count) / 2) * 100) / 100;
  const topTags = [...tagCounts.entries()]
    .sort((a, b) => b[1] - a[1] || REVIEW_VIBE_TAGS.indexOf(a[0]) - REVIEW_VIBE_TAGS.indexOf(b[0]))
    .slice(0, 4)
    .map(([tag, tagCount]) => ({ tag, count: tagCount }));

  return { count, writtenCount, ratingAvg, histogram, topTags };
}

export function parseArrayColumn(value) {
  if (Array.isArray(value)) return value;
  if (typeof value === 'string' && value.startsWith('[')) {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

export function isoStringOf(value) {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? new Date(parsed).toISOString() : value;
  }
  return new Date().toISOString();
}

export function formatReviewRow(row, { helpfulByMe = false, ownedByMe = false, reviewerReviewCount = null } = {}) {
  const steps = Number(row.rating);
  return {
    id: String(row.id),
    bookKey: String(row.book_key),
    workId: row.work_id ? String(row.work_id) : null,
    editionIsbn13: row.edition_isbn13 ? String(row.edition_isbn13) : null,
    bookTitle: String(row.book_title),
    bookAuthors: parseArrayColumn(row.book_authors).map(String),
    bookCoverUrl: row.book_cover_url ? String(row.book_cover_url) : null,
    rating: steps / 2,
    ratingSteps: steps,
    reviewerName: row.reviewer_name ? String(row.reviewer_name) : null,
    ...(typeof reviewerReviewCount === 'number' && reviewerReviewCount > 0 ? { reviewerReviewCount } : {}),
    reviewBody: row.review_body ? String(row.review_body) : null,
    highlightQuote: row.highlight_quote ? String(row.highlight_quote) : null,
    vibeTags: parseArrayColumn(row.vibe_tags).filter(tag => VIBE_TAG_SET.has(tag)),
    hasSpoilers: Boolean(row.has_spoilers),
    borrowedLibraryId: row.borrowed_library_id ? String(row.borrowed_library_id) : null,
    borrowedLibraryName: row.borrowed_library_name ? String(row.borrowed_library_name) : null,
    helpfulCount: Math.max(0, Number(row.helpful_count) || 0),
    helpfulByMe: Boolean(helpfulByMe),
    ownedByMe: Boolean(ownedByMe),
    createdAt: isoStringOf(row.created_at),
    updatedAt: isoStringOf(row.updated_at),
  };
}

export function ownedTokenMap(ownedTokens = []) {
  const map = new Map();
  for (const pair of ownedTokens) {
    map.set(pair.reviewId.toLowerCase(), hashEditToken(pair.editToken));
  }
  return map;
}

/**
 * Strict account-precedence ownership rule:
 * - Once `row.owner_user_id` is set, ONLY that authenticated `ownerUserId` owns it
 *   (a leftover browser `editToken` after sign-out or under another signed-in user
 *   cannot view/edit/delete an account-owned review).
 * - Anonymous reviews (`row.owner_user_id == null`) are owned by matching `editToken`.
 */
export function isRowAuthorized(row, { editToken = null, tokenHashes = null, ownerUserId = null }) {
  if (row.owner_user_id) {
    return Boolean(ownerUserId && String(row.owner_user_id) === String(ownerUserId));
  }
  if (editToken) {
    return safeHashEquals(hashEditToken(editToken), row.edit_token_hash);
  }
  const expected = tokenHashes?.get(String(row.id).toLowerCase());
  return expected ? safeHashEquals(expected, row.edit_token_hash) : false;
}

export function createRateGuard({ buckets, fallbackBuckets = createMemoryBuckets(), secret, now = () => Date.now() }) {
  const key = secret || randomBytes(32);
  const digest = value => createHmac('sha256', key).update(value).digest();
  return async function allow(scope, address, max) {
    const windowId = Math.floor(now() / (HOUR_S * 1000));
    const bucket = digest(`reviews:${scope}:${windowId}:${address || 'unknown'}`);
    try {
      return await buckets.take(bucket, { max, seconds: HOUR_S });
    } catch {
      return fallbackBuckets.take(bucket, { max, seconds: HOUR_S });
    }
  };
}

