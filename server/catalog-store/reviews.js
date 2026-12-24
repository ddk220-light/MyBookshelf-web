import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { parsePublicBookKey } from '../public-v2/contracts.js';
import { validateAndNormalize } from '../services/isbn.js';
import { CONTROL, LIBRARY_ID, createMemoryBuckets, createPgBuckets } from './requests.js';
import { LOCAL_SAMPLE_REVIEWS } from './reviewSeeds.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_LOCAL_REVIEWS_SQLITE = path.join(__dirname, '..', '.local-data', 'reviews.sqlite');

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

function safeHashEquals(a, b) {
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

function parseArrayColumn(value) {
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

function isoStringOf(value) {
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

function ownedTokenMap(ownedTokens = []) {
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
function isRowAuthorized(row, { editToken = null, tokenHashes = null, ownerUserId = null }) {
  if (row.owner_user_id) {
    return Boolean(ownerUserId && String(row.owner_user_id) === String(ownerUserId));
  }
  if (editToken) {
    return safeHashEquals(hashEditToken(editToken), row.edit_token_hash);
  }
  const expected = tokenHashes?.get(String(row.id).toLowerCase());
  return expected ? safeHashEquals(expected, row.edit_token_hash) : false;
}

function createRateGuard({ buckets, fallbackBuckets = createMemoryBuckets(), secret, now = () => Date.now() }) {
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

// ---------------------------------------------------------------------------
// SQLite Durable Local / Test Store (Node 22 built-in `node:sqlite`)
// ---------------------------------------------------------------------------

const SQLITE_SCHEMA = `
  CREATE TABLE IF NOT EXISTS book_reviews (
    id TEXT PRIMARY KEY,
    book_key TEXT NOT NULL CHECK (length(book_key) BETWEEN 4 AND 512),
    work_id TEXT NULL,
    edition_isbn13 TEXT NULL,
    book_title TEXT NOT NULL CHECK (length(book_title) BETWEEN 1 AND 300),
    book_authors TEXT NOT NULL DEFAULT '[]',
    book_cover_url TEXT NULL CHECK (book_cover_url IS NULL OR length(book_cover_url) <= 500),
    rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 10),
    reviewer_name TEXT NULL CHECK (reviewer_name IS NULL OR length(reviewer_name) BETWEEN 1 AND 60),
    review_body TEXT NULL CHECK (review_body IS NULL OR length(review_body) BETWEEN 1 AND 2500),
    highlight_quote TEXT NULL CHECK (highlight_quote IS NULL OR length(highlight_quote) BETWEEN 1 AND 280),
    vibe_tags TEXT NOT NULL DEFAULT '[]',
    has_spoilers INTEGER NOT NULL DEFAULT 0,
    borrowed_library_id TEXT NULL,
    borrowed_library_name TEXT NULL,
    helpful_count INTEGER NOT NULL DEFAULT 0 CHECK (helpful_count >= 0),
    edit_token_hash BLOB NOT NULL,
    owner_user_id TEXT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_sqlite_reviews_work ON book_reviews (work_id, helpful_count DESC, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_sqlite_reviews_book ON book_reviews (book_key, helpful_count DESC, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_sqlite_reviews_recent ON book_reviews (created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_sqlite_reviews_reviewer_name
    ON book_reviews (lower(reviewer_name), created_at DESC, id DESC)
    WHERE reviewer_name IS NOT NULL;
  CREATE INDEX IF NOT EXISTS idx_sqlite_reviews_owner ON book_reviews (owner_user_id, updated_at DESC);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_sqlite_owner_work_uniq
    ON book_reviews (owner_user_id, work_id)
    WHERE owner_user_id IS NOT NULL AND work_id IS NOT NULL;
  CREATE UNIQUE INDEX IF NOT EXISTS idx_sqlite_owner_book_nowork_uniq
    ON book_reviews (owner_user_id, book_key)
    WHERE owner_user_id IS NOT NULL AND work_id IS NULL;
  CREATE TABLE IF NOT EXISTS book_review_helpful (
    review_id TEXT NOT NULL REFERENCES book_reviews(id) ON DELETE CASCADE,
    voter_hash BLOB NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (review_id, voter_hash)
  );
`;

export function createSqliteReviewStore({
  filename = ':memory:',
  seedIfEmpty = false,
  buckets = createMemoryBuckets(),
  secret = '',
  now = () => Date.now(),
} = {}) {
  if (filename !== ':memory:') {
    fs.mkdirSync(path.dirname(filename), { recursive: true });
  }
  const sqlite = new DatabaseSync(filename);
  sqlite.exec('PRAGMA foreign_keys = ON;');
  if (filename !== ':memory:') {
    sqlite.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 3000;');
  }
  sqlite.exec(SQLITE_SCHEMA);

  if (seedIfEmpty) {
    const existing = sqlite.prepare('SELECT COUNT(*) AS total FROM book_reviews').get();
    if (Number(existing?.total || 0) === 0) {
      const insertSeed = sqlite.prepare(`
        INSERT INTO book_reviews (
          id, book_key, work_id, edition_isbn13, book_title, book_authors, book_cover_url,
          rating, reviewer_name, review_body, highlight_quote, vibe_tags, has_spoilers,
          borrowed_library_id, borrowed_library_name, helpful_count, edit_token_hash,
          owner_user_id, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)
      `);
      sqlite.exec('BEGIN');
      try {
        for (const seed of LOCAL_SAMPLE_REVIEWS) {
          const seedHash = hashEditToken('seed-unowned:' + seed.id);
          insertSeed.run(
            seed.id,
            seed.bookKey,
            seed.workId || null,
            seed.editionIsbn13 || null,
            seed.bookTitle,
            JSON.stringify(seed.bookAuthors || []),
            seed.bookCoverUrl || null,
            seed.ratingSteps,
            seed.reviewerName || null,
            seed.reviewBody || null,
            seed.highlightQuote || null,
            JSON.stringify(seed.vibeTags || []),
            seed.hasSpoilers ? 1 : 0,
            seed.borrowedLibraryId || null,
            seed.borrowedLibraryName || null,
            seed.helpfulCount || 0,
            seedHash,
            seed.createdAt,
            seed.createdAt,
          );
        }
        sqlite.exec('COMMIT');
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    } else {
      // Repair legacy seeded library IDs in existing local dev SQLite files if present.
      sqlite.prepare("UPDATE book_reviews SET borrowed_library_id = 'egranthalaya:publiclibraries-hkmslib' WHERE borrowed_library_id = 'egranthalaya:harekrushna-mahtab-state-library'").run();
      sqlite.prepare("UPDATE book_reviews SET borrowed_library_id = 'bc:seattle' WHERE borrowed_library_id = 'bibliocommons:seattle'").run();
      sqlite.prepare("UPDATE book_reviews SET reviewer_name = 'Meenakshi R.' WHERE id = '0193e4a0-1012-7000-8000-000000000012' AND reviewer_name = 'Harishankar P.'").run();
    }
  }

  const allow = createRateGuard({ buckets, secret, now });
  const nowIso = () => new Date(now()).toISOString();

  function rowsMatchingTarget(bookKey, workId) {
    if (workId) {
      return sqlite
        .prepare('SELECT * FROM book_reviews WHERE work_id = ? OR book_key = ?')
        .all(workId, bookKey);
    }
    return sqlite.prepare('SELECT * FROM book_reviews WHERE book_key = ?').all(bookKey);
  }

  function helpfulSetFor(reviewIds, voterToken) {
    const matched = new Set();
    if (!voterToken || !reviewIds.length) return matched;
    const stmt = sqlite.prepare('SELECT 1 AS hit FROM book_review_helpful WHERE review_id = ? AND voter_hash = ?');
    for (const id of reviewIds) {
      const hit = stmt.get(id, hashVoter(id, voterToken));
      if (hit) matched.add(id);
    }
    return matched;
  }

  function reviewerCountsFor(rows) {
    const names = [...new Set(rows.map(r => (r.reviewer_name ? String(r.reviewer_name).toLowerCase() : '')).filter(Boolean))];
    const map = new Map();
    if (!names.length) return map;
    const stmt = sqlite.prepare('SELECT COUNT(*) AS total FROM book_reviews WHERE reviewer_name IS NOT NULL AND lower(reviewer_name) = ?');
    for (const lowerName of names) {
      const hit = stmt.get(lowerName);
      map.set(lowerName, Number(hit?.total || 0));
    }
    return map;
  }

  function findOwnerConflict(ownerUserId, workId, bookKey, excludeId = null) {
    if (!ownerUserId) return null;
    if (workId) {
      return sqlite
        .prepare('SELECT * FROM book_reviews WHERE owner_user_id = ? AND (work_id = ? OR book_key = ?) AND (? IS NULL OR id != ?) LIMIT 1')
        .get(String(ownerUserId), workId, bookKey, excludeId, excludeId);
    }
    return sqlite
      .prepare('SELECT * FROM book_reviews WHERE owner_user_id = ? AND book_key = ? AND (? IS NULL OR id != ?) LIMIT 1')
      .get(String(ownerUserId), bookKey, excludeId, excludeId);
  }

  return Object.freeze({
    kind: 'sqlite',
    async summarize(items) {
      const summaries = {};
      for (const item of items) {
        const rows = rowsMatchingTarget(item.bookKey, item.workId);
        summaries[item.bookKey] = computeSummaryFromRows(rows);
      }
      return summaries;
    },

    async listForBook({ bookKey, workId, sort = 'helpful', ratingTier = null, tag = null, offset = 0, limit = 15, voterToken = null, ownedTokens = [], ownerUserId = null }) {
      const allRows = rowsMatchingTarget(bookKey, workId);
      const summary = computeSummaryFromRows(allRows);

      let filtered = allRows;
      if (ratingTier !== null) {
        const [minStep, maxStep] = tierStepsRange(ratingTier);
        filtered = filtered.filter(row => Number(row.rating) >= minStep && Number(row.rating) <= maxStep);
      }
      if (tag !== null) {
        filtered = filtered.filter(row => parseArrayColumn(row.vibe_tags).includes(tag));
      }

      const sorted = [...filtered].sort((a, b) => {
        if (sort === 'recent') return String(b.created_at).localeCompare(String(a.created_at)) || String(b.id).localeCompare(String(a.id));
        if (sort === 'highest') return Number(b.rating) - Number(a.rating) || Number(b.helpful_count) - Number(a.helpful_count) || String(b.created_at).localeCompare(String(a.created_at)) || String(b.id).localeCompare(String(a.id));
        if (sort === 'lowest') return Number(a.rating) - Number(b.rating) || Number(b.helpful_count) - Number(a.helpful_count) || String(b.created_at).localeCompare(String(a.created_at)) || String(b.id).localeCompare(String(a.id));
        const aHasText = a.review_body || a.highlight_quote ? 1 : 0;
        const bHasText = b.review_body || b.highlight_quote ? 1 : 0;
        return bHasText - aHasText || Number(b.helpful_count) - Number(a.helpful_count) || String(b.created_at).localeCompare(String(a.created_at)) || String(b.id).localeCompare(String(a.id));
      });

      const slice = sorted.slice(offset, offset + limit);
      const helpful = helpfulSetFor(slice.map(r => String(r.id)), voterToken);
      const nameCounts = reviewerCountsFor(slice);
      const tokenHashes = ownedTokenMap(ownedTokens);
      const reviews = slice.map(row => formatReviewRow(row, {
        helpfulByMe: helpful.has(String(row.id)),
        ownedByMe: isRowAuthorized(row, { tokenHashes, ownerUserId }),
        reviewerReviewCount: row.reviewer_name ? (nameCounts.get(String(row.reviewer_name).toLowerCase()) || 1) : null,
      }));

      return { summary, total: filtered.length, reviews, hasMore: offset + slice.length < filtered.length };
    },

    async listRecent({ offset = 0, limit = 20, reviewerName = null, voterToken = null, ownedTokens = [], ownerUserId = null } = {}) {
      const hasNameFilter = Boolean(reviewerName);
      const lowerFilter = hasNameFilter ? reviewerName.toLowerCase() : null;
      const totalRow = hasNameFilter
        ? sqlite.prepare('SELECT COUNT(*) AS total FROM book_reviews WHERE reviewer_name IS NOT NULL AND lower(reviewer_name) = ?').get(lowerFilter)
        : sqlite.prepare('SELECT COUNT(*) AS total FROM book_reviews').get();
      const total = Number(totalRow?.total || 0);
      const rows = hasNameFilter
        ? sqlite
          .prepare('SELECT * FROM book_reviews WHERE reviewer_name IS NOT NULL AND lower(reviewer_name) = ? ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?')
          .all(lowerFilter, limit, offset)
        : sqlite
          .prepare('SELECT * FROM book_reviews ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?')
          .all(limit, offset);
      const helpful = helpfulSetFor(rows.map(r => String(r.id)), voterToken);
      const nameCounts = reviewerCountsFor(rows);
      const tokenHashes = ownedTokenMap(ownedTokens);
      return {
        total,
        hasMore: offset + rows.length < total,
        reviews: rows.map(row => formatReviewRow(row, {
          helpfulByMe: helpful.has(String(row.id)),
          ownedByMe: isRowAuthorized(row, { tokenHashes, ownerUserId }),
          reviewerReviewCount: row.reviewer_name ? (nameCounts.get(String(row.reviewer_name).toLowerCase()) || 1) : null,
        })),
      };
    },

    async listByTokens(tokens, { voterToken = null } = {}) {
      if (!tokens.length) return [];
      const stmt = sqlite.prepare('SELECT * FROM book_reviews WHERE id = ?');
      const matched = [];
      for (const pair of tokens) {
        const row = stmt.get(pair.reviewId);
        // Pure anonymous token lookup never returns account-owned reviews.
        if (row && !row.owner_user_id && safeHashEquals(hashEditToken(pair.editToken), row.edit_token_hash)) {
          matched.push(row);
        }
      }
      matched.sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)) || String(b.id).localeCompare(String(a.id)));
      const helpful = helpfulSetFor(matched.map(r => String(r.id)), voterToken);
      const nameCounts = reviewerCountsFor(matched);
      return matched.map(row => formatReviewRow(row, {
        helpfulByMe: helpful.has(String(row.id)),
        ownedByMe: true,
        reviewerReviewCount: row.reviewer_name ? (nameCounts.get(String(row.reviewer_name).toLowerCase()) || 1) : null,
      }));
    },

    async listByOwner(ownerUserId, { voterToken = null } = {}) {
      if (!ownerUserId) return [];
      const rows = sqlite
        .prepare('SELECT * FROM book_reviews WHERE owner_user_id = ? ORDER BY updated_at DESC, id DESC LIMIT 200')
        .all(String(ownerUserId));
      const helpful = helpfulSetFor(rows.map(r => String(r.id)), voterToken);
      const nameCounts = reviewerCountsFor(rows);
      return rows.map(row => formatReviewRow(row, {
        helpfulByMe: helpful.has(String(row.id)),
        ownedByMe: true,
        reviewerReviewCount: row.reviewer_name ? (nameCounts.get(String(row.reviewer_name).toLowerCase()) || 1) : null,
      }));
    },

    async save(input, { address = 'unknown', ownerUserId = null, borrowedLibrary = null } = {}) {
      if (!(await allow('write', address, REVIEW_LIMITS.writesPerHour))) return { status: 'limited' };
      const timestamp = nowIso();
      const libraryId = borrowedLibrary?.id || null;
      const libraryName = borrowedLibrary?.name || null;

      if (input.reviewId) {
        const existing = sqlite.prepare('SELECT * FROM book_reviews WHERE id = ?').get(input.reviewId);
        if (!existing) return { status: 'not_found' };
        if (existing.book_key !== input.bookKey) throw new ReviewValidationError();
        if (!isRowAuthorized(existing, { editToken: input.editToken, ownerUserId })) {
          return { status: 'forbidden' };
        }

        const candidateWorkId = existing.work_id || input.workId || null;
        const nextIsbn13 = existing.edition_isbn13 || input.editionIsbn13 || null;
        let nextOwner = existing.owner_user_id || null;
        if (!nextOwner && ownerUserId && !findOwnerConflict(ownerUserId, candidateWorkId, existing.book_key, existing.id)) {
          nextOwner = String(ownerUserId);
        }
        const nextWorkId = nextOwner && candidateWorkId !== existing.work_id && findOwnerConflict(nextOwner, candidateWorkId, existing.book_key, existing.id)
          ? existing.work_id
          : candidateWorkId;

        sqlite.prepare(`
          UPDATE book_reviews SET
            work_id = ?, edition_isbn13 = ?, book_title = ?, book_authors = ?, book_cover_url = ?,
            rating = ?, reviewer_name = ?, review_body = ?, highlight_quote = ?, vibe_tags = ?,
            has_spoilers = ?, borrowed_library_id = ?, borrowed_library_name = ?,
            owner_user_id = ?, updated_at = ?
          WHERE id = ?
        `).run(
          nextWorkId,
          nextIsbn13,
          input.bookTitle,
          JSON.stringify(input.bookAuthors),
          input.bookCoverUrl,
          input.ratingSteps,
          input.reviewerName,
          input.reviewBody,
          input.highlightQuote,
          JSON.stringify(input.vibeTags),
          input.hasSpoilers ? 1 : 0,
          libraryId,
          libraryName,
          nextOwner,
          timestamp,
          existing.id,
        );
        const updated = sqlite.prepare('SELECT * FROM book_reviews WHERE id = ?').get(existing.id);
        const nameCounts = reviewerCountsFor([updated]);
        return {
          status: 'updated',
          review: formatReviewRow(updated, {
            ownedByMe: true,
            reviewerReviewCount: updated.reviewer_name ? (nameCounts.get(String(updated.reviewer_name).toLowerCase()) || 1) : null,
          }),
        };
      }

      const existingOwned = ownerUserId ? findOwnerConflict(String(ownerUserId), input.workId, input.bookKey) : null;
      if (existingOwned) {
        sqlite.prepare(`
          UPDATE book_reviews SET
            work_id = COALESCE(work_id, ?), edition_isbn13 = COALESCE(edition_isbn13, ?),
            book_title = ?, book_authors = ?, book_cover_url = ?,
            rating = ?, reviewer_name = ?, review_body = ?, highlight_quote = ?, vibe_tags = ?,
            has_spoilers = ?, borrowed_library_id = ?, borrowed_library_name = ?,
            updated_at = ?
          WHERE id = ?
        `).run(
          input.workId,
          input.editionIsbn13,
          input.bookTitle,
          JSON.stringify(input.bookAuthors),
          input.bookCoverUrl,
          input.ratingSteps,
          input.reviewerName,
          input.reviewBody,
          input.highlightQuote,
          JSON.stringify(input.vibeTags),
          input.hasSpoilers ? 1 : 0,
          libraryId,
          libraryName,
          timestamp,
          existingOwned.id,
        );
        const updated = sqlite.prepare('SELECT * FROM book_reviews WHERE id = ?').get(existingOwned.id);
        const nameCounts = reviewerCountsFor([updated]);
        return {
          status: 'updated',
          review: formatReviewRow(updated, {
            ownedByMe: true,
            reviewerReviewCount: updated.reviewer_name ? (nameCounts.get(String(updated.reviewer_name).toLowerCase()) || 1) : null,
          }),
        };
      }

      const id = randomUUID();
      const editToken = randomBytes(32).toString('base64url');
      const tokenHash = hashEditToken(editToken);
      sqlite.prepare(`
        INSERT INTO book_reviews (
          id, book_key, work_id, edition_isbn13, book_title, book_authors, book_cover_url,
          rating, reviewer_name, review_body, highlight_quote, vibe_tags, has_spoilers,
          borrowed_library_id, borrowed_library_name, helpful_count, edit_token_hash,
          owner_user_id, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)
      `).run(
        id,
        input.bookKey,
        input.workId,
        input.editionIsbn13,
        input.bookTitle,
        JSON.stringify(input.bookAuthors),
        input.bookCoverUrl,
        input.ratingSteps,
        input.reviewerName,
        input.reviewBody,
        input.highlightQuote,
        JSON.stringify(input.vibeTags),
        input.hasSpoilers ? 1 : 0,
        libraryId,
        libraryName,
        tokenHash,
        ownerUserId ? String(ownerUserId) : null,
        timestamp,
        timestamp,
      );
      const created = sqlite.prepare('SELECT * FROM book_reviews WHERE id = ?').get(id);
      const nameCounts = reviewerCountsFor([created]);
      return {
        status: 'created',
        review: formatReviewRow(created, {
          ownedByMe: true,
          reviewerReviewCount: created.reviewer_name ? (nameCounts.get(String(created.reviewer_name).toLowerCase()) || 1) : null,
        }),
        ...(ownerUserId ? {} : { editToken }),
      };
    },

    async remove({ reviewId, editToken = null }, { address = 'unknown', ownerUserId = null } = {}) {
      if (!(await allow('write', address, REVIEW_LIMITS.writesPerHour))) return { status: 'limited' };
      const existing = sqlite.prepare('SELECT * FROM book_reviews WHERE id = ?').get(reviewId);
      if (!existing) return { status: 'not_found' };
      if (!isRowAuthorized(existing, { editToken, ownerUserId })) return { status: 'forbidden' };
      sqlite.prepare('DELETE FROM book_reviews WHERE id = ?').run(reviewId);
      return { status: 'deleted', reviewId };
    },

    async removeAllForOwner(ownerUserId) {
      if (!ownerUserId) return 0;
      const info = sqlite.prepare('DELETE FROM book_reviews WHERE owner_user_id = ?').run(String(ownerUserId));
      return Number(info?.changes || 0);
    },

    async claim(tokens, { ownerUserId, voterToken = null, address = 'unknown' }) {
      if (!(await allow('claim', address, REVIEW_LIMITS.claimsPerHour))) return { status: 'limited' };
      if (!ownerUserId || !tokens.length) {
        return { status: 'ok', claimedCount: 0, reviews: await this.listByOwner(ownerUserId, { voterToken }) };
      }
      let claimedCount = 0;
      const selectStmt = sqlite.prepare('SELECT * FROM book_reviews WHERE id = ?');
      const updateStmt = sqlite.prepare('UPDATE book_reviews SET owner_user_id = ? WHERE id = ? AND owner_user_id IS NULL');
      for (const pair of tokens) {
        const row = selectStmt.get(pair.reviewId);
        if (!row || row.owner_user_id !== null) continue;
        if (!safeHashEquals(hashEditToken(pair.editToken), row.edit_token_hash)) continue;
        if (findOwnerConflict(String(ownerUserId), row.work_id, row.book_key, row.id)) continue;
        try {
          const info = updateStmt.run(String(ownerUserId), row.id);
          if (info.changes > 0) claimedCount += 1;
        } catch { /* skip concurrent conflict */ }
      }
      return { status: 'ok', claimedCount, reviews: await this.listByOwner(ownerUserId, { voterToken }) };
    },

    async toggleHelpful({ reviewId, voterToken }, { address = 'unknown' } = {}) {
      if (!(await allow('helpful', address, REVIEW_LIMITS.helpfulPerHour))) return { status: 'limited' };
      if (!(await allow(`helpful-item:${reviewId}`, address, REVIEW_LIMITS.helpfulPerItemPerHour))) return { status: 'limited' };
      const existing = sqlite.prepare('SELECT id, helpful_count FROM book_reviews WHERE id = ?').get(reviewId);
      if (!existing) return { status: 'not_found' };
      const voterHash = hashVoter(reviewId, voterToken);
      const timestamp = nowIso();
      sqlite.exec('BEGIN');
      try {
        const vote = sqlite
          .prepare('SELECT 1 AS hit FROM book_review_helpful WHERE review_id = ? AND voter_hash = ?')
          .get(reviewId, voterHash);
        let helpfulByMe;
        if (vote) {
          sqlite.prepare('DELETE FROM book_review_helpful WHERE review_id = ? AND voter_hash = ?').run(reviewId, voterHash);
          sqlite.prepare('UPDATE book_reviews SET helpful_count = MAX(0, helpful_count - 1) WHERE id = ?').run(reviewId);
          helpfulByMe = false;
        } else {
          sqlite.prepare('INSERT INTO book_review_helpful (review_id, voter_hash, created_at) VALUES (?, ?, ?)').run(reviewId, voterHash, timestamp);
          sqlite.prepare('UPDATE book_reviews SET helpful_count = helpful_count + 1 WHERE id = ?').run(reviewId);
          helpfulByMe = true;
        }
        const updated = sqlite.prepare('SELECT helpful_count FROM book_reviews WHERE id = ?').get(reviewId);
        sqlite.exec('COMMIT');
        return {
          status: 'ok',
          reviewId,
          helpfulCount: Math.max(0, Number(updated?.helpful_count) || 0),
          helpfulByMe,
        };
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    },

    close() {
      try { sqlite.close(); } catch { /* ignore */ }
    },
  });
}

// ---------------------------------------------------------------------------
// PostgreSQL Production Store (`007-book-reviews.sql`)
// ---------------------------------------------------------------------------

const PG_PUBLIC_COLS = `
  id, book_key, work_id, edition_isbn13, book_title, book_authors, book_cover_url,
  rating, reviewer_name, review_body, highlight_quote, vibe_tags, has_spoilers,
  borrowed_library_id, borrowed_library_name, helpful_count, edit_token_hash,
  owner_user_id, created_at, updated_at
`;

export function createPgReviewStore(
  db,
  { buckets = undefined, secret = '', now = () => Date.now() } = {},
) {
  const memoryFallback = createMemoryBuckets({ now });
  const activeBuckets = buckets || (secret ? createPgBuckets(db) : memoryFallback);
  const allow = createRateGuard({ buckets: activeBuckets, fallbackBuckets: memoryFallback, secret, now });

  async function helpfulSetFor(reviewIds, voterToken) {
    const matched = new Set();
    if (!voterToken || !reviewIds.length) return matched;
    const hashes = reviewIds.map(id => hashVoter(id, voterToken));
    const { rows } = await db.query(
      `SELECT review_id FROM book_review_helpful
       WHERE (review_id, voter_hash) IN (
         SELECT u.id::uuid, u.vh FROM unnest($1::text[], $2::bytea[]) AS u(id, vh)
       )`,
      [reviewIds, hashes],
    );
    for (const row of rows) matched.add(String(row.review_id));
    return matched;
  }

  async function reviewerCountsFor(rows) {
    const names = [...new Set(rows.map(r => (r.reviewer_name ? String(r.reviewer_name).toLowerCase() : '')).filter(Boolean))];
    const map = new Map();
    if (!names.length) return map;
    const { rows: countRows } = await db.query(
      `SELECT lower(reviewer_name) AS lname, COUNT(*)::int AS total
       FROM book_reviews
       WHERE reviewer_name IS NOT NULL AND lower(reviewer_name) = ANY($1::text[])
       GROUP BY lower(reviewer_name)`,
      [names],
    );
    for (const r of countRows) map.set(String(r.lname), Number(r.total || 0));
    return map;
  }

  async function findOwnerConflict(ownerUserId, workId, bookKey, excludeId = null) {
    if (!ownerUserId) return null;
    if (workId) {
      const { rows } = await db.query(
        `SELECT ${PG_PUBLIC_COLS} FROM book_reviews
         WHERE owner_user_id = $1 AND (work_id = $2 OR book_key = $3) AND ($4::uuid IS NULL OR id != $4::uuid)
         LIMIT 1`,
        [String(ownerUserId), workId, bookKey, excludeId],
      );
      return rows[0] || null;
    }
    const { rows } = await db.query(
      `SELECT ${PG_PUBLIC_COLS} FROM book_reviews
       WHERE owner_user_id = $1 AND book_key = $2 AND ($3::uuid IS NULL OR id != $3::uuid)
       LIMIT 1`,
      [String(ownerUserId), bookKey, excludeId],
    );
    return rows[0] || null;
  }

  return Object.freeze({
    kind: 'postgres',
    async summarize(items) {
      const bookKeys = [...new Set(items.map(i => i.bookKey))];
      const workIds = [...new Set(items.map(i => i.workId).filter(Boolean))];
      const { rows } = await db.query(
        `SELECT book_key, work_id, rating,
                (review_body IS NOT NULL OR highlight_quote IS NOT NULL) AS has_text,
                vibe_tags
         FROM book_reviews
         WHERE book_key = ANY($1::text[])
            OR ($2::text[] != '{}'::text[] AND work_id = ANY($2::text[]))`,
        [bookKeys, workIds],
      );
      const summaries = {};
      for (const item of items) {
        const matching = rows.filter(row => row.book_key === item.bookKey || (item.workId && row.work_id === item.workId));
        summaries[item.bookKey] = computeSummaryFromRows(matching);
      }
      return summaries;
    },

    async listForBook({ bookKey, workId, sort = 'helpful', ratingTier = null, tag = null, offset = 0, limit = 15, voterToken = null, ownedTokens = [], ownerUserId = null }) {
      const summaryRes = await db.query(
        `SELECT rating, (review_body IS NOT NULL OR highlight_quote IS NOT NULL) AS has_text, vibe_tags
         FROM book_reviews
         WHERE book_key = $1 OR ($2::text IS NOT NULL AND work_id = $2)`,
        [bookKey, workId || null],
      );
      const summary = computeSummaryFromRows(summaryRes.rows);

      const params = [bookKey, workId || null];
      const clauses = ['(book_key = $1 OR ($2::text IS NOT NULL AND work_id = $2))'];
      if (ratingTier !== null) {
        const [minStep, maxStep] = tierStepsRange(ratingTier);
        params.push(minStep, maxStep);
        clauses.push(`rating BETWEEN $${params.length - 1} AND $${params.length}`);
      }
      if (tag !== null) {
        params.push(tag);
        clauses.push(`$${params.length}::text = ANY(vibe_tags)`);
      }
      const whereSql = clauses.join(' AND ');

      const countRes = await db.query(`SELECT COUNT(*)::int AS total FROM book_reviews WHERE ${whereSql}`, params);
      const total = Number(countRes.rows[0]?.total || 0);

      const orderSql = sort === 'recent'
        ? 'created_at DESC, id DESC'
        : sort === 'highest'
          ? 'rating DESC, helpful_count DESC, created_at DESC, id DESC'
          : sort === 'lowest'
            ? 'rating ASC, helpful_count DESC, created_at DESC, id DESC'
            : '(CASE WHEN review_body IS NOT NULL OR highlight_quote IS NOT NULL THEN 1 ELSE 0 END) DESC, helpful_count DESC, created_at DESC, id DESC';

      const listParams = [...params, limit, offset];
      const { rows: slice } = await db.query(
        `SELECT ${PG_PUBLIC_COLS} FROM book_reviews
         WHERE ${whereSql}
         ORDER BY ${orderSql}
         LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
        listParams,
      );

      const helpful = await helpfulSetFor(slice.map(r => String(r.id)), voterToken);
      const nameCounts = await reviewerCountsFor(slice);
      const tokenHashes = ownedTokenMap(ownedTokens);
      const reviews = slice.map(row => formatReviewRow(row, {
        helpfulByMe: helpful.has(String(row.id)),
        ownedByMe: isRowAuthorized(row, { tokenHashes, ownerUserId }),
        reviewerReviewCount: row.reviewer_name ? (nameCounts.get(String(row.reviewer_name).toLowerCase()) || 1) : null,
      }));

      return { summary, total, reviews, hasMore: offset + slice.length < total };
    },

    async listRecent({ offset = 0, limit = 20, reviewerName = null, voterToken = null, ownedTokens = [], ownerUserId = null } = {}) {
      const hasNameFilter = Boolean(reviewerName);
      const lowerFilter = hasNameFilter ? reviewerName.toLowerCase() : null;
      const countRes = hasNameFilter
        ? await db.query('SELECT COUNT(*)::int AS total FROM book_reviews WHERE reviewer_name IS NOT NULL AND lower(reviewer_name) = $1', [lowerFilter])
        : await db.query('SELECT COUNT(*)::int AS total FROM book_reviews');
      const total = Number(countRes.rows[0]?.total || 0);
      const { rows } = hasNameFilter
        ? await db.query(
          `SELECT ${PG_PUBLIC_COLS} FROM book_reviews
           WHERE reviewer_name IS NOT NULL AND lower(reviewer_name) = $1
           ORDER BY created_at DESC, id DESC
           LIMIT $2 OFFSET $3`,
          [lowerFilter, limit, offset],
        )
        : await db.query(
          `SELECT ${PG_PUBLIC_COLS} FROM book_reviews
           ORDER BY created_at DESC, id DESC
           LIMIT $1 OFFSET $2`,
          [limit, offset],
        );
      const helpful = await helpfulSetFor(rows.map(r => String(r.id)), voterToken);
      const nameCounts = await reviewerCountsFor(rows);
      const tokenHashes = ownedTokenMap(ownedTokens);
      return {
        total,
        hasMore: offset + rows.length < total,
        reviews: rows.map(row => formatReviewRow(row, {
          helpfulByMe: helpful.has(String(row.id)),
          ownedByMe: isRowAuthorized(row, { tokenHashes, ownerUserId }),
          reviewerReviewCount: row.reviewer_name ? (nameCounts.get(String(row.reviewer_name).toLowerCase()) || 1) : null,
        })),
      };
    },

    async listByTokens(tokens, { voterToken = null } = {}) {
      if (!tokens.length) return [];
      const ids = tokens.map(t => t.reviewId);
      const { rows } = await db.query(
        `SELECT ${PG_PUBLIC_COLS} FROM book_reviews WHERE id = ANY($1::uuid[]) AND owner_user_id IS NULL`,
        [ids],
      );
      const tokenHashes = ownedTokenMap(tokens);
      const matched = rows
        .filter(row => {
          const expected = tokenHashes.get(String(row.id).toLowerCase());
          return expected && safeHashEquals(expected, row.edit_token_hash);
        })
        .sort((a, b) => new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime() || String(b.id).localeCompare(String(a.id)));
      const helpful = await helpfulSetFor(matched.map(r => String(r.id)), voterToken);
      const nameCounts = await reviewerCountsFor(matched);
      return matched.map(row => formatReviewRow(row, {
        helpfulByMe: helpful.has(String(row.id)),
        ownedByMe: true,
        reviewerReviewCount: row.reviewer_name ? (nameCounts.get(String(row.reviewer_name).toLowerCase()) || 1) : null,
      }));
    },

    async listByOwner(ownerUserId, { voterToken = null } = {}) {
      if (!ownerUserId) return [];
      const { rows } = await db.query(
        `SELECT ${PG_PUBLIC_COLS} FROM book_reviews WHERE owner_user_id = $1 ORDER BY updated_at DESC, id DESC LIMIT 200`,
        [String(ownerUserId)],
      );
      const helpful = await helpfulSetFor(rows.map(r => String(r.id)), voterToken);
      const nameCounts = await reviewerCountsFor(rows);
      return rows.map(row => formatReviewRow(row, {
        helpfulByMe: helpful.has(String(row.id)),
        ownedByMe: true,
        reviewerReviewCount: row.reviewer_name ? (nameCounts.get(String(row.reviewer_name).toLowerCase()) || 1) : null,
      }));
    },

    async save(input, { address = 'unknown', ownerUserId = null, borrowedLibrary = null } = {}) {
      if (!(await allow('write', address, REVIEW_LIMITS.writesPerHour))) return { status: 'limited' };
      const libraryId = borrowedLibrary?.id || null;
      const libraryName = borrowedLibrary?.name || null;

      if (input.reviewId) {
        const { rows } = await db.query(`SELECT ${PG_PUBLIC_COLS} FROM book_reviews WHERE id = $1::uuid`, [input.reviewId]);
        const existing = rows[0];
        if (!existing) return { status: 'not_found' };
        if (existing.book_key !== input.bookKey) throw new ReviewValidationError();
        if (!isRowAuthorized(existing, { editToken: input.editToken, ownerUserId })) {
          return { status: 'forbidden' };
        }

        const candidateWorkId = existing.work_id || input.workId || null;
        const nextIsbn13 = existing.edition_isbn13 || input.editionIsbn13 || null;
        let nextOwner = existing.owner_user_id || null;
        if (!nextOwner && ownerUserId && !(await findOwnerConflict(ownerUserId, candidateWorkId, existing.book_key, existing.id))) {
          nextOwner = String(ownerUserId);
        }
        const nextWorkId = nextOwner && candidateWorkId !== existing.work_id && (await findOwnerConflict(nextOwner, candidateWorkId, existing.book_key, existing.id))
          ? existing.work_id
          : candidateWorkId;

        const updatedRes = await db.query(
          `UPDATE book_reviews SET
             work_id = $1, edition_isbn13 = $2, book_title = $3, book_authors = $4::text[], book_cover_url = $5,
             rating = $6, reviewer_name = $7, review_body = $8, highlight_quote = $9, vibe_tags = $10::text[],
             has_spoilers = $11, borrowed_library_id = $12, borrowed_library_name = $13,
             owner_user_id = $14, updated_at = now()
           WHERE id = $15::uuid
           RETURNING ${PG_PUBLIC_COLS}`,
          [
            nextWorkId, nextIsbn13, input.bookTitle, input.bookAuthors, input.bookCoverUrl,
            input.ratingSteps, input.reviewerName, input.reviewBody, input.highlightQuote, input.vibeTags,
            input.hasSpoilers, libraryId, libraryName, nextOwner, existing.id,
          ],
        );
        const saved = updatedRes.rows[0];
        const nameCounts = await reviewerCountsFor([saved]);
        return {
          status: 'updated',
          review: formatReviewRow(saved, {
            ownedByMe: true,
            reviewerReviewCount: saved.reviewer_name ? (nameCounts.get(String(saved.reviewer_name).toLowerCase()) || 1) : null,
          }),
        };
      }

      const upsertOwned = async existingRow => {
        const updatedRes = await db.query(
          `UPDATE book_reviews SET
             work_id = COALESCE(work_id, $1), edition_isbn13 = COALESCE(edition_isbn13, $2),
             book_title = $3, book_authors = $4::text[], book_cover_url = $5,
             rating = $6, reviewer_name = $7, review_body = $8, highlight_quote = $9, vibe_tags = $10::text[],
             has_spoilers = $11, borrowed_library_id = $12, borrowed_library_name = $13,
             updated_at = now()
           WHERE id = $14::uuid
           RETURNING ${PG_PUBLIC_COLS}`,
          [
            input.workId, input.editionIsbn13, input.bookTitle, input.bookAuthors, input.bookCoverUrl,
            input.ratingSteps, input.reviewerName, input.reviewBody, input.highlightQuote, input.vibeTags,
            input.hasSpoilers, libraryId, libraryName, existingRow.id,
          ],
        );
        const saved = updatedRes.rows[0];
        const nameCounts = await reviewerCountsFor([saved]);
        return {
          status: 'updated',
          review: formatReviewRow(saved, {
            ownedByMe: true,
            reviewerReviewCount: saved.reviewer_name ? (nameCounts.get(String(saved.reviewer_name).toLowerCase()) || 1) : null,
          }),
        };
      };

      const existingOwned = ownerUserId ? await findOwnerConflict(String(ownerUserId), input.workId, input.bookKey) : null;
      if (existingOwned) return upsertOwned(existingOwned);

      const id = randomUUID();
      const editToken = randomBytes(32).toString('base64url');
      const tokenHash = hashEditToken(editToken);
      try {
        const inserted = await db.query(
          `INSERT INTO book_reviews (
             id, book_key, work_id, edition_isbn13, book_title, book_authors, book_cover_url,
             rating, reviewer_name, review_body, highlight_quote, vibe_tags, has_spoilers,
             borrowed_library_id, borrowed_library_name, helpful_count, edit_token_hash, owner_user_id
           ) VALUES (
             $1::uuid, $2, $3, $4, $5, $6::text[], $7,
             $8, $9, $10, $11, $12::text[], $13,
             $14, $15, 0, $16, $17
           ) RETURNING ${PG_PUBLIC_COLS}`,
          [
            id, input.bookKey, input.workId, input.editionIsbn13, input.bookTitle, input.bookAuthors, input.bookCoverUrl,
            input.ratingSteps, input.reviewerName, input.reviewBody, input.highlightQuote, input.vibeTags, input.hasSpoilers,
            libraryId, libraryName, tokenHash, ownerUserId ? String(ownerUserId) : null,
          ],
        );
        const saved = inserted.rows[0];
        const nameCounts = await reviewerCountsFor([saved]);
        return {
          status: 'created',
          review: formatReviewRow(saved, {
            ownedByMe: true,
            reviewerReviewCount: saved.reviewer_name ? (nameCounts.get(String(saved.reviewer_name).toLowerCase()) || 1) : null,
          }),
          ...(ownerUserId ? {} : { editToken }),
        };
      } catch (error) {
        if (error?.code === '23505' && ownerUserId) {
          const raced = await findOwnerConflict(String(ownerUserId), input.workId, input.bookKey);
          if (raced) return upsertOwned(raced);
        }
        throw error;
      }
    },

    async remove({ reviewId, editToken = null }, { address = 'unknown', ownerUserId = null } = {}) {
      if (!(await allow('write', address, REVIEW_LIMITS.writesPerHour))) return { status: 'limited' };
      const { rows } = await db.query(`SELECT id, edit_token_hash, owner_user_id FROM book_reviews WHERE id = $1::uuid`, [reviewId]);
      const existing = rows[0];
      if (!existing) return { status: 'not_found' };
      if (!isRowAuthorized(existing, { editToken, ownerUserId })) return { status: 'forbidden' };
      await db.query('DELETE FROM book_reviews WHERE id = $1::uuid', [reviewId]);
      return { status: 'deleted', reviewId };
    },

    async removeAllForOwner(ownerUserId) {
      if (!ownerUserId) return 0;
      const res = await db.query('DELETE FROM book_reviews WHERE owner_user_id = $1', [String(ownerUserId)]);
      return Number(res.rowCount || 0);
    },

    async claim(tokens, { ownerUserId, voterToken = null, address = 'unknown' }) {
      if (!(await allow('claim', address, REVIEW_LIMITS.claimsPerHour))) return { status: 'limited' };
      if (!ownerUserId || !tokens.length) {
        return { status: 'ok', claimedCount: 0, reviews: await this.listByOwner(ownerUserId, { voterToken }) };
      }
      let claimedCount = 0;
      const ids = tokens.map(t => t.reviewId);
      const { rows } = await db.query(`SELECT ${PG_PUBLIC_COLS} FROM book_reviews WHERE id = ANY($1::uuid[]) AND owner_user_id IS NULL`, [ids]);
      const tokenHashes = ownedTokenMap(tokens);
      for (const row of rows) {
        const expected = tokenHashes.get(String(row.id).toLowerCase());
        if (!expected || !safeHashEquals(expected, row.edit_token_hash)) continue;
        if (await findOwnerConflict(String(ownerUserId), row.work_id, row.book_key, row.id)) continue;
        try {
          const res = await db.query(
            'UPDATE book_reviews SET owner_user_id = $1 WHERE id = $2::uuid AND owner_user_id IS NULL',
            [String(ownerUserId), row.id],
          );
          if (res.rowCount > 0) claimedCount += 1;
        } catch (error) {
          if (error?.code === '23505') continue;
          throw error;
        }
      }
      return { status: 'ok', claimedCount, reviews: await this.listByOwner(ownerUserId, { voterToken }) };
    },

    async toggleHelpful({ reviewId, voterToken }, { address = 'unknown' } = {}) {
      if (!(await allow('helpful', address, REVIEW_LIMITS.helpfulPerHour))) return { status: 'limited' };
      if (!(await allow(`helpful-item:${reviewId}`, address, REVIEW_LIMITS.helpfulPerItemPerHour))) return { status: 'limited' };
      const voterHash = hashVoter(reviewId, voterToken);

      const runTx = typeof db.transaction === 'function'
        ? fn => db.transaction(fn)
        : fn => fn(db);

      return runTx(async client => {
        const locked = await client.query('SELECT id FROM book_reviews WHERE id = $1::uuid FOR UPDATE', [reviewId]);
        if (!locked.rows[0]) return { status: 'not_found' };

        const deleted = await client.query(
          'DELETE FROM book_review_helpful WHERE review_id = $1::uuid AND voter_hash = $2 RETURNING review_id',
          [reviewId, voterHash],
        );
        if (deleted.rowCount > 0) {
          const updated = await client.query(
            'UPDATE book_reviews SET helpful_count = GREATEST(0, helpful_count - 1) WHERE id = $1::uuid RETURNING helpful_count',
            [reviewId],
          );
          return { status: 'ok', reviewId, helpfulCount: Number(updated.rows[0]?.helpful_count || 0), helpfulByMe: false };
        }

        await client.query(
          'INSERT INTO book_review_helpful (review_id, voter_hash) VALUES ($1::uuid, $2) ON CONFLICT DO NOTHING',
          [reviewId, voterHash],
        );
        const updated = await client.query(
          'UPDATE book_reviews SET helpful_count = helpful_count + 1 WHERE id = $1::uuid RETURNING helpful_count',
          [reviewId],
        );
        return { status: 'ok', reviewId, helpfulCount: Number(updated.rows[0]?.helpful_count || 0), helpfulByMe: true };
      });
    },

    close() {},
  });
}

export function createReviewStore({ db = null, env = process.env, secret = '', sqlitePath = undefined, seedLocal = undefined } = {}) {
  if (db) return createPgReviewStore(db, { secret });
  const isTest = env?.NODE_ENV === 'test' || Boolean(process.env.NODE_TEST_CONTEXT);
  const resolvedPath = sqlitePath !== undefined
    ? sqlitePath
    : env?.LOCAL_REVIEWS_SQLITE
      ? env.LOCAL_REVIEWS_SQLITE
      : isTest || env?.VERCEL
        ? ':memory:'
        : DEFAULT_LOCAL_REVIEWS_SQLITE;
  const shouldSeed = seedLocal !== undefined
    ? Boolean(seedLocal)
    : resolvedPath !== ':memory:' && !isTest && env?.SEED_LOCAL_REVIEWS !== 'off';
  return createSqliteReviewStore({ filename: resolvedPath, seedIfEmpty: shouldSeed, secret });
}
