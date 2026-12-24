import { parsePublicBookKey } from './contracts.js';
import { validateAndNormalize } from '../services/isbn.js';
import { normalizeLanguageCode, SUPPORTED_LANGUAGES } from '../services/bookQuery.js';

const MAX_QUERY_LENGTH = 160;
const MAX_LIBRARY_QUERY_LENGTH = 120;
// Provider system IDs are opaque directory identifiers. The platform prefix is
// normalized lowercase, while the provider segment may preserve a documented
// case-sensitive identifier such as Calil's `Tokyo_Setagaya`.
const LIBRARY_ID = /^[a-z][a-z0-9_-]{0,31}:[A-Za-z0-9_-]{1,120}$/;

export class PublicV2ValidationError extends Error {
  constructor(message = 'The request is invalid') {
    super(message);
    this.code = 'INVALID_REQUEST';
  }
}

function bodyObject(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new PublicV2ValidationError();
  return body;
}

function text(value, maximum) {
  if (typeof value !== 'string') throw new PublicV2ValidationError();
  const result = value.trim().replace(/\s+/g, ' ');
  if (!result || result.length > maximum) throw new PublicV2ValidationError();
  return result;
}

export function parseLibrarySearch(body) {
  const { query, limit } = bodyObject(body);
  const parsedLimit = limit === undefined ? 20 : Number(limit);
  if (!Number.isInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > 25) throw new PublicV2ValidationError();
  return { query: text(query, MAX_LIBRARY_QUERY_LENGTH), limit: parsedLimit };
}

export function parseLibraryResolve(body) {
  const { libraryId } = bodyObject(body);
  if (typeof libraryId !== 'string' || !LIBRARY_ID.test(libraryId)) throw new PublicV2ValidationError();
  return { libraryId };
}

export function parseLibrarySelection(body) {
  const { slug } = bodyObject(body);
  if (typeof slug !== 'string' || !slug || slug.length > 400) throw new PublicV2ValidationError();
  const normalized = slug.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  if (!/^[\p{L}\p{N}][\p{L}\p{M}\p{N}-]*$/u.test(normalized)) throw new PublicV2ValidationError();
  return { slug: normalized };
}

export function parseLibraryBrowse(body) {
  const { country, region, offset = 0, limit = 25 } = bodyObject(body);
  const countryCode = text(country, 2).toUpperCase();
  if (!/^[A-Z]{2}$/.test(countryCode)
      || !Number.isSafeInteger(offset) || offset < 0
      || !Number.isInteger(limit) || limit < 1 || limit > 25) throw new PublicV2ValidationError();
  return { country: countryCode, region: text(region, 120), offset, limit };
}

export function parseDiscovery(body) {
  const value = bodyObject(body), result = {};
  for (const field of ['query', 'region', 'district', 'placeId']) {
    if (value[field] !== undefined && value[field] !== '') result[field] = text(value[field], 120);
  }
  if (value.country) {
    result.country = text(value.country, 2).toUpperCase();
    if (!/^[A-Z]{2}$/.test(result.country)) throw new PublicV2ValidationError();
  }
  result.offset = value.offset ?? 0; result.limit = value.limit ?? 25;
  if (!Number.isSafeInteger(result.offset) || result.offset < 0 || result.offset > 100000
      || !Number.isInteger(result.limit) || result.limit < 1 || result.limit > 25) throw new PublicV2ValidationError();
  if (value.lat !== undefined || value.lon !== undefined) {
    if (!Number.isFinite(value.lat) || !Number.isFinite(value.lon) || Math.abs(value.lat) > 90 || Math.abs(value.lon) > 180) throw new PublicV2ValidationError();
    result.lat = value.lat; result.lon = value.lon;
  }
  if (value.radiusKm !== undefined) {
    if (!Number.isFinite(value.radiusKm) || value.radiusKm < 1 || value.radiusKm > 200) throw new PublicV2ValidationError();
    result.radiusKm = value.radiusKm;
  }
  if (value.bounds !== undefined) {
    const b = bodyObject(value.bounds);
    if (![b.north, b.south, b.east, b.west].every(Number.isFinite)
      || b.north > 90 || b.south < -90 || b.south > b.north
      || Math.abs(b.east) > 180 || Math.abs(b.west) > 180) throw new PublicV2ValidationError();
    result.bounds = { north: b.north, south: b.south, east: b.east, west: b.west };
  }
  return result;
}

export function parsePlaceSearch(body) {
  const query = text(bodyObject(body).query, 120);
  if (query.length < 2) throw new PublicV2ValidationError();
  const country = body.country === undefined ? undefined : text(body.country, 2).toUpperCase();
  if (country !== undefined && !/^[A-Z]{2}$/.test(country)) throw new PublicV2ValidationError();
  return { query, ...(country ? { country } : {}) };
}

function optionalText(value, maximum) {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') throw new PublicV2ValidationError();
  const result = value.trim().replace(/\s+/g, ' ');
  if (result.length > maximum) throw new PublicV2ValidationError();
  return result;
}

export function parseBookSearch(body) {
  const { query, title, author, isbn, subject, language, libraryId, preferredLibraryId, offset } = bodyObject(body);
  if (offset !== undefined && (!Number.isSafeInteger(offset) || offset < 0 || offset > 100000)) throw new PublicV2ValidationError();
  const normalizedQuery = optionalText(query, MAX_QUERY_LENGTH);
  const parsedTitle = optionalText(title, MAX_QUERY_LENGTH);
  const parsedAuthor = optionalText(author, 120);
  const parsedSubject = optionalText(subject, 120);
  const parsedIsbnRaw = optionalText(isbn, 32);
  let parsedLanguage = '';
  if (language !== undefined && language !== null && language !== '') {
    const code = normalizeLanguageCode(language);
    if (!code || !SUPPORTED_LANGUAGES.has(code)) throw new PublicV2ValidationError();
    parsedLanguage = code;
  }
  const hasFilters = Boolean(parsedTitle || parsedAuthor || parsedSubject || parsedIsbnRaw || parsedLanguage);
  if (!normalizedQuery && !hasFilters) throw new PublicV2ValidationError();

  // Pure ISBN fast-path when only an ISBN was provided (via query or isbn field).
  const isbnCandidate = parsedIsbnRaw || (!hasFilters ? normalizedQuery : '');
  const onlyIsbnField = Boolean(parsedIsbnRaw && !normalizedQuery && !parsedTitle && !parsedAuthor && !parsedSubject && !parsedLanguage);
  const isbnLike = Boolean(isbnCandidate) && (onlyIsbnField
    || (/^[\dXx\s-]+$/.test(isbnCandidate) && /\d/.test(isbnCandidate) && isbnCandidate.replace(/[\s-]/g, '').length >= 10));
  const isbn13 = isbnLike ? validateAndNormalize(isbnCandidate) : null;
  const resolvedPreferred = preferredLibraryId !== undefined && preferredLibraryId !== null && preferredLibraryId !== ''
    ? parseLibraryResolve({ libraryId: preferredLibraryId }).libraryId
    : undefined;

  return {
    query: normalizedQuery,
    ...(parsedTitle ? { title: parsedTitle } : {}),
    ...(parsedAuthor ? { author: parsedAuthor } : {}),
    ...(parsedSubject ? { subject: parsedSubject } : {}),
    ...(parsedLanguage ? { language: parsedLanguage } : {}),
    ...(parsedIsbnRaw ? { isbn: parsedIsbnRaw } : {}),
    isbnLike,
    isbn13,
    ...(offset !== undefined ? { offset } : {}),
    ...(libraryId !== undefined ? parseLibraryResolve({ libraryId }) : {}),
    ...(resolvedPreferred ? { preferredLibraryId: resolvedPreferred } : {}),
  };
}

export function parseBookResolve(body) {
  const { bookKey } = bodyObject(body);
  const parsed = parsePublicBookKey(bookKey);
  if (!parsed) return { bookKey: null, parsed: null };
  return { bookKey, parsed };
}

export function parseAvailability(body) {
  const { libraryId } = parseLibraryResolve(body);
  const { bookKey, parsed } = parseBookResolve(body);
  const { editionScope, language } = body;
  if (editionScope !== undefined && !['work', 'exact'].includes(editionScope)) throw new PublicV2ValidationError();
  if (language !== undefined && !/^[a-z]{3}$/.test(language)) throw new PublicV2ValidationError();
  if (editionScope === 'exact' && parsed?.kind !== 'isbn') throw new PublicV2ValidationError();
  if (!bookKey || !parsed) return { libraryId, bookKey: null, parsed: null };
  return { libraryId, bookKey, parsed, ...(editionScope ? { editionScope } : {}), ...(language ? { language } : {}) };
}

// Holdings routes (plan 3.5). Book identities sent by the client are used only
// to read stored answers; anything written is derived on the server.
const WORK_ID = /^OL\d+W$/;
function holdingsBooks(value, maximum) {
  if (!Array.isArray(value) || !value.length || value.length > maximum) throw new PublicV2ValidationError();
  const seen = new Set();
  return value.flatMap((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new PublicV2ValidationError();
    const { bookKey, isbn13, workId, title } = item;
    if (typeof bookKey !== 'string' || !parsePublicBookKey(bookKey)) throw new PublicV2ValidationError();
    if (isbn13 !== undefined && (typeof isbn13 !== 'string' || validateAndNormalize(isbn13) !== isbn13)) throw new PublicV2ValidationError();
    if (workId !== undefined && (typeof workId !== 'string' || !WORK_ID.test(workId))) throw new PublicV2ValidationError();
    if (title !== undefined && typeof title !== 'string') throw new PublicV2ValidationError();
    const cleanTitle = typeof title === 'string' ? title.trim().replace(/\s+/g, ' ').slice(0, 300) : '';
    if (seen.has(bookKey)) return [];
    seen.add(bookKey);
    return [{ bookKey, ...(isbn13 ? { isbn13 } : {}), ...(workId ? { workId } : {}), ...(cleanTitle ? { title: cleanTitle } : {}) }];
  });
}

export function parseHoldingsLookup(body) {
  const value = bodyObject(body);
  return { ...parseLibraryResolve(value), books: holdingsBooks(value.books, 100) };
}

export function parseHoldingsSearch(body) {
  const value = bodyObject(body);
  return { ...parseLibraryResolve(value), query: text(value.query, MAX_QUERY_LENGTH), books: holdingsBooks(value.books, 12) };
}

export function parseHoldingsCheck(body) {
  const value = bodyObject(body);
  const { libraryId } = parseLibraryResolve(value);
  const { bookKey, parsed } = parseBookResolve(value);
  if (!bookKey) throw new PublicV2ValidationError();
  return { libraryId, bookKey, parsed };
}

// Shelf suggestions (plan 2026-11-14, Part 2). Only the two kinds of key a
// suggestion can have are accepted: an ISBN edition (`v1:isbn:…`) and an Open
// Library work (`v1:openlibrary:OL…W`), never a library's own record (whose
// key names the library) or another source's. They are not stored or logged.
export const SUGGESTION_LIMITS = Object.freeze({ keyLength: 512 });
const SUGGESTION_EVENT_FIELDS = new Set(['event', 'bookKey']);
// "Shown" is no longer counted: a database write per page view was not worth it.
export const SUGGESTION_EVENTS = Object.freeze(['opened', 'saved']);
const OPEN_LIBRARY_WORK = /^OL\d+W$/;

function onlyFields(value, allowed) {
  for (const key of Object.keys(value)) if (!allowed.has(key)) throw new PublicV2ValidationError();
}

/** An ISBN key or an Open Library work key; anything else is refused. */
export function suggestionBookKey(value) {
  if (typeof value !== 'string' || value.length > SUGGESTION_LIMITS.keyLength) throw new PublicV2ValidationError();
  const parsed = parsePublicBookKey(value);
  const usable = parsed?.kind === 'isbn' || (parsed?.kind === 'source' && parsed.source === 'openlibrary' && OPEN_LIBRARY_WORK.test(parsed.sourceRecordId));
  if (!usable) throw new PublicV2ValidationError();
  return value;
}

/**
 * `GET /suggestions/related?book=<bookKey>`: exactly one `book` parameter and
 * nothing else, so the address (which the CDN and browsers cache) names one
 * public book and never carries anything about the reader.
 */
export function parseRelatedSuggestions(query) {
  const value = query && typeof query === 'object' && !Array.isArray(query) ? query : {};
  const names = Object.keys(value);
  if (names.length !== 1 || names[0] !== 'book' || typeof value.book !== 'string') throw new PublicV2ValidationError();
  return { bookKey: suggestionBookKey(value.book) };
}

/**
 * `GET /suggestions/library?libraryId=<id>`: exactly one `libraryId` parameter
 * and nothing else, so the CDN caches one public list per library.
 */
export function parseLibrarySuggestions(query) {
  const value = query && typeof query === 'object' && !Array.isArray(query) ? query : {};
  const names = Object.keys(value);
  if (names.length !== 1 || names[0] !== 'libraryId' || typeof value.libraryId !== 'string' || !LIBRARY_ID.test(value.libraryId)) {
    throw new PublicV2ValidationError();
  }
  return { libraryId: value.libraryId };
}

/** `{ event: 'opened' | 'saved', bookKey }`, returned as `{ event, bookKeys }`. */
export function parseSuggestionEvent(body) {
  const value = bodyObject(body);
  onlyFields(value, SUGGESTION_EVENT_FIELDS);
  if (!SUGGESTION_EVENTS.includes(value.event)) throw new PublicV2ValidationError();
  return { event: value.event, bookKeys: [suggestionBookKey(value.bookKey)] };
}
