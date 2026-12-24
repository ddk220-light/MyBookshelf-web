import fetch from 'node-fetch';
import { ISO3_TO_ISO1, normalizeLanguageCode } from './bookQuery.js';

const GOOGLE_BOOKS_ORIGIN = 'https://www.googleapis.com/books/v1/volumes';
const GOOGLE_TIMEOUT_MS = 8_000;
const MAX_METADATA_BYTES = 2 * 1024 * 1024;
const COOL_OFF_DEFAULT_MS = 60_000;
const COOL_OFF_MAX_MS = 300_000;
let coolOffUntil = 0;

export function resetGoogleBooksCoolOff() {
  coolOffUntil = 0;
}

function retryAfterMs(response) {
  const raw = response.headers.get('retry-after');
  if (!raw) return COOL_OFF_DEFAULT_MS;
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds > 0) return Math.min(COOL_OFF_MAX_MS, Math.max(5_000, seconds * 1000));
  const at = Date.parse(raw);
  if (Number.isFinite(at) && at > Date.now()) return Math.min(COOL_OFF_MAX_MS, Math.max(5_000, at - Date.now()));
  return COOL_OFF_DEFAULT_MS;
}

function assertSuccessful(response) {
  if (response.ok) return;
  if (response.status === 429) coolOffUntil = Date.now() + retryAfterMs(response);
  const error = new Error(`Google Books request failed (${response.status})`);
  error.code = 'BOOK_METADATA_UNAVAILABLE';
  error.upstream = 'google_books';
  error.status = response.status;
  throw error;
}

async function googleJson(url, { allowNotFound = false } = {}) {
  if (Date.now() < coolOffUntil) {
    const error = new Error('Google Books rate limit cool-off active');
    error.code = 'BOOK_METADATA_UNAVAILABLE';
    error.upstream = 'google_books';
    error.status = 429;
    throw error;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), GOOGLE_TIMEOUT_MS);
  try {
    const response = await fetch(url, { signal: controller.signal });
    if (allowNotFound && response.status === 404) return null;
    assertSuccessful(response);
    const contentLength = Number(response.headers.get('content-length'));
    if (Number.isFinite(contentLength) && contentLength > MAX_METADATA_BYTES) {
      const error = new Error('Google Books response was too large');
      error.code = 'BOOK_METADATA_UNAVAILABLE';
      error.upstream = 'google_books';
      throw error;
    }
    return response.json();
  } catch (error) {
    if (error?.name === 'AbortError') {
      const timeout = new Error('Google Books request timed out');
      timeout.code = 'BOOK_METADATA_UNAVAILABLE';
      timeout.upstream = 'google_books';
      throw timeout;
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

export function bookFromVolume(item) {
  const info = item?.volumeInfo || {};
  const rawTitle = typeof info.title === 'string' ? info.title.trim() : '';
  const rawSubtitle = typeof info.subtitle === 'string' ? info.subtitle.trim() : '';
  const title = rawSubtitle && rawTitle && !rawTitle.toLowerCase().includes(rawSubtitle.toLowerCase())
    ? `${rawTitle}: ${rawSubtitle}`
    : (rawTitle || undefined);
  const authors = Array.isArray(info.authors)
    ? info.authors.filter(a => typeof a === 'string' && a.trim()).map(a => a.trim())
    : [];
  const language = normalizeLanguageCode(info.language) || undefined;
  return {
    source: 'googlebooks',
    title,
    ...(rawSubtitle ? { subtitle: rawSubtitle } : {}),
    authors,
    author: authors.join(', '),
    isbn: info.industryIdentifiers?.find((identifier) => identifier.type === 'ISBN_13')?.identifier ||
          info.industryIdentifiers?.find((identifier) => identifier.type === 'ISBN_10')?.identifier,
    cover_image_url: info.imageLinks?.thumbnail?.replace('http:', 'https:') ||
                     info.imageLinks?.smallThumbnail?.replace('http:', 'https:'),
    description: info.description,
    page_count: info.pageCount,
    publish_year: info.publishedDate ? parseInt(info.publishedDate.slice(0, 4), 10) : null,
    publisher: info.publisher,
    published_date: info.publishedDate,
    categories: info.categories,
    ...(language ? { language, languages: [language] } : {}),
    average_rating: info.averageRating,
    ratings_count: info.ratingsCount,
    source_id: item?.id,
  };
}

function withKey(url) {
  const apiKey = process.env.GOOGLE_BOOKS_API_KEY || '';
  return apiKey ? `${url}&key=${encodeURIComponent(apiKey)}` : url;
}

export async function searchGoogleBooks({ isbn, title, author }) {
  let query;
  if (isbn) {
    query = `isbn:${isbn}`;
  } else {
    const parts = [];
    if (title) parts.push(`intitle:${title}`);
    if (author) parts.push(`inauthor:${author}`);
    query = parts.join('+');
  }

  const url = withKey(`${GOOGLE_BOOKS_ORIGIN}?q=${encodeURIComponent(query)}&maxResults=1`);
  const data = await googleJson(url);
  const item = data.items?.[0];
  if (!item) return null;
  return bookFromVolume(item);
}

// Multi-result variant for the manual-entry lookup picker.
export async function searchGoogleBooksMulti({ title, author, max = 5 }) {
  const parts = [];
  if (title) parts.push(`intitle:${title}`);
  if (author) parts.push(`inauthor:${author}`);
  const query = parts.join('+');
  if (!query) return [];

  const url = withKey(`${GOOGLE_BOOKS_ORIGIN}?q=${encodeURIComponent(query)}&maxResults=${Math.max(1, Math.min(max, 10))}`);
  const data = await googleJson(url);
  return (data.items || []).map(bookFromVolume);
}

// The public discovery box accepts title words and author names together.
// Relevance is checked against returned titles/authors by workDiscovery.
export async function searchGoogleBooksByQuery({ query, max = 40, offset = 0 }) {
  if (!query?.trim()) return [];
  const url = withKey(`${GOOGLE_BOOKS_ORIGIN}?q=${encodeURIComponent(query)}&maxResults=${Math.max(1, Math.min(max, 40))}&startIndex=${offset}`);
  const data = await googleJson(url);
  return (data.items || []).map(bookFromVolume);
}

// Structured query builder for Advanced Search filters and cross-script queries.
export function buildGoogleBooksStructuredUrl({ query = '', title = '', author = '', subject = '', language = '', isbn = '', max = 40, offset = 0 } = {}) {
  const parts = [];
  if (isbn && String(isbn).trim()) parts.push(`isbn:${String(isbn).trim()}`);
  if (title && String(title).trim()) parts.push(`intitle:${String(title).trim()}`);
  if (author && String(author).trim()) parts.push(`inauthor:${String(author).trim()}`);
  if (subject && String(subject).trim()) parts.push(`subject:${String(subject).trim()}`);
  if (query && String(query).trim()) parts.push(String(query).trim());
  if (!parts.length && !language) return null;
  const q = parts.length ? parts.join('+') : 'books';
  const lang3 = normalizeLanguageCode(language);
  const lang1 = lang3 ? ISO3_TO_ISO1[lang3] : null;
  const langParam = lang1 ? `&langRestrict=${encodeURIComponent(lang1)}` : '';
  return withKey(`${GOOGLE_BOOKS_ORIGIN}?q=${encodeURIComponent(q)}${langParam}&maxResults=${Math.max(1, Math.min(max, 40))}&startIndex=${Math.max(0, offset)}`);
}

export async function searchGoogleBooksStructured(params = {}) {
  const url = buildGoogleBooksStructuredUrl(params);
  if (!url) return [];
  const data = await googleJson(url);
  return (data.items || []).map(bookFromVolume);
}

export async function getGoogleBookByVolumeId(volumeId) {
  if (typeof volumeId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(volumeId)) return null;
  const url = withKey(`${GOOGLE_BOOKS_ORIGIN}/${encodeURIComponent(volumeId)}?projection=full`);
  const data = await googleJson(url, { allowNotFound: true });
  return data?.volumeInfo?.title ? bookFromVolume(data) : null;
}

export async function searchRelatedBooks(author) {
  try {
    const url = withKey(`${GOOGLE_BOOKS_ORIGIN}?q=inauthor:${encodeURIComponent(author)}&maxResults=4`);
    const data = await googleJson(url);
    return (data.items || []).map(bookFromVolume);
  } catch {
    return [];
  }
}
