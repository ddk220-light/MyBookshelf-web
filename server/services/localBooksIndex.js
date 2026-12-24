// In-memory MiniSearch BM25 index over our verified repository book pools
// (~250+ deduplicated global & Indian works from shared/*.json).
// Fast (< 2 ms), dependency-light, and never invents work IDs or ISBNs.
// Gives instant Wave-1 recall and safe Tier-4 closest-match backfill even
// when upstream providers throttle or miss South-Asian phonetic spellings.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import MiniSearch from 'minisearch';
import { indicPhoneticKey, tokenizeRaw } from './bookQuery.js';
import { validateAndNormalize } from './isbn.js';

const SHARED_DIR = new URL('../../shared/', import.meta.url);
const WORK_ID = /^OL\d+W$/;

let indexState = null;

function readShared(name) {
  try {
    return JSON.parse(readFileSync(fileURLToPath(new URL(name, SHARED_DIR)), 'utf8'));
  } catch {
    return null;
  }
}

function workIdFromKey(key) {
  const match = /^v1:openlibrary:(OL\d+W)$/.exec(String(key || ''));
  return match && WORK_ID.test(match[1]) ? match[1] : null;
}

function authorInitials(authors) {
  const out = [];
  for (const author of authors) {
    const tokens = tokenizeRaw(author);
    if (!tokens.length) continue;
    const singles = [];
    for (let i = 0; i < tokens.length; i++) {
      if (tokens[i].length === 1) singles.push(tokens[i]);
      else {
        if (singles.length >= 2) out.push(singles.join(''));
        singles.length = 0;
      }
    }
    if (singles.length >= 2) out.push(singles.join(''));
    // Also index first-two-letter initials + surname ("H. C. Verma" -> "hc verma", "hcverma")
    if (tokens.length >= 2 && tokens[0].length === 1) {
      let k = 0;
      while (k < tokens.length && tokens[k].length === 1) k++;
      if (k >= 1 && k < tokens.length) {
        const init = tokens.slice(0, k).join('');
        out.push(init, `${init} ${tokens[tokens.length - 1]}`);
      }
    }
  }
  return [...new Set(out)].join(' ');
}

function normalizePoolEntry(raw, { sourceTag = '', group = '' } = {}) {
  const title = typeof raw?.title === 'string' ? raw.title.trim() : '';
  if (!title) return null;
  const workId = workIdFromKey(raw.bookKey) || (WORK_ID.test(raw.workId || '') ? raw.workId : null);
  const isbn13 = validateAndNormalize(raw.isbn || raw.isbn13 || '') || undefined;
  if (!workId && !isbn13) return null;

  const authors = Array.isArray(raw.authors)
    ? raw.authors.filter(a => typeof a === 'string' && a.trim())
    : (typeof raw.author === 'string' && raw.author.trim() ? [raw.author.trim()] : []);
  const coverUrl = raw.coverUrl
    || (/^\d+$/.test(String(raw.coverId || '')) ? `https://covers.openlibrary.org/b/id/${raw.coverId}-M.jpg` : undefined);
  const language = group === 'spanish' ? 'spa'
    : (sourceTag === 'public-hi' ? 'hin' : undefined);
  const subjects = [group, raw.shelf, sourceTag].filter(Boolean);
  const bookKey = workId ? `v1:openlibrary:${workId}` : `v1:isbn:${isbn13}`;

  return {
    id: workId || `isbn:${isbn13}`,
    bookKey,
    source: workId ? 'openlibrary' : 'isbn',
    source_id: workId || isbn13,
    ...(workId ? { workId } : {}),
    ...(isbn13 ? { isbn13, isbn: isbn13 } : {}),
    title,
    authors,
    ...(coverUrl ? { coverUrl } : {}),
    ...(language ? { language, languages: [language] } : {}),
    subjects,
    // Curated pool items are proven popular staples.
    popularity: { readers: 1500, ratings: 50 },
    editionCount: 25,
    isLocalPool: true,
  };
}

function loadCuratedBooks() {
  const byId = new Map();
  const add = (raw, meta) => {
    const entry = normalizePoolEntry(raw, meta);
    if (!entry) return;
    const existing = byId.get(entry.id);
    if (!existing) {
      byId.set(entry.id, entry);
      return;
    }
    if (!existing.isbn13 && entry.isbn13) { existing.isbn13 = entry.isbn13; existing.isbn = entry.isbn13; }
    if (!existing.coverUrl && entry.coverUrl) existing.coverUrl = entry.coverUrl;
    if (!existing.authors.length && entry.authors.length) existing.authors = entry.authors;
    if (!existing.language && entry.language) { existing.language = entry.language; existing.languages = entry.languages; }
    existing.subjects = [...new Set([...existing.subjects, ...entry.subjects])];
  };

  for (const book of readShared('seo-book-pool.json')?.books || []) {
    add(book, { sourceTag: 'india-pool', group: book.shelf || 'general' });
  }
  for (const book of readShared('us-book-pool.json')?.books || []) {
    add(book, { sourceTag: 'us-pool', group: book.group || 'general' });
  }
  for (const book of readShared('suggestions-seed.json')?.books || []) {
    add(book, { sourceTag: 'seed', group: 'popular' });
  }
  for (const book of readShared('us-verification-books.json')?.books || []) {
    add(book, { sourceTag: 'us-verify', group: book.group || 'general' });
  }
  const indiaVerify = readShared('india-verify-lists.json');
  for (const [listName, items] of Object.entries(indiaVerify?.lists || {})) {
    for (const book of Array.isArray(items) ? items : []) add(book, { sourceTag: listName, group: listName });
  }
  for (const [overlayName, items] of Object.entries(indiaVerify?.overlays || {})) {
    for (const book of Array.isArray(items) ? items : []) add(book, { sourceTag: overlayName, group: overlayName });
  }
  return [...byId.values()];
}

function getIndex() {
  if (indexState) return indexState;
  const books = loadCuratedBooks();
  const byId = new Map(books.map(b => [b.id, b]));
  const mini = new MiniSearch({
    fields: ['title', 'authorsText', 'initialsText', 'phoneticText', 'subjectsText', 'language'],
    storeFields: ['id'],
    tokenize: text => tokenizeRaw(text),
    processTerm: term => term.toLowerCase(),
    searchOptions: {
      boost: { title: 6, authorsText: 5, initialsText: 5, phoneticText: 3, subjectsText: 2, language: 2 },
      prefix: true,
      fuzzy: term => (term.length >= 6 ? 0.28 : term.length >= 4 ? 0.22 : false),
      combineWith: 'OR',
    },
  });

  const docs = books.map(book => {
    const authorsText = book.authors.join(' ');
    const words = [...new Set([...tokenizeRaw(book.title), ...tokenizeRaw(authorsText)])];
    const phoneticText = words.map(indicPhoneticKey).join(' ');
    return {
      id: book.id,
      title: book.title,
      authorsText,
      initialsText: authorInitials(book.authors),
      phoneticText,
      subjectsText: book.subjects.join(' '),
      language: book.language || '',
    };
  });
  mini.addAll(docs);
  indexState = { mini, byId, books };
  return indexState;
}

export function getLocalPoolCount() {
  return getIndex().books.length;
}

/**
 * Searches the in-memory curated repository book pool via MiniSearch BM25.
 * Accepts either a BookQueryPlan (from analyzeBookQuery) or a plain string.
 */
export function searchLocalBooks(planOrQuery, { limit = 20 } = {}) {
  const { mini, byId, books } = getIndex();
  const plan = typeof planOrQuery === 'string'
    ? { coreWords: tokenizeRaw(planOrQuery), authorWords: [], subjectWords: [], phoneticCore: tokenizeRaw(planOrQuery).map(indicPhoneticKey), explicitLanguage: null, languageHint: null, isbn13: null, rawQuery: planOrQuery }
    : planOrQuery;

  if (plan.isbn13) {
    const exact = books.find(b => b.isbn13 === plan.isbn13);
    if (exact) return [{ ...exact, sourceRank: 0 }];
  }

  const parts = [
    ...(plan.coreWords || []),
    ...(plan.authorWords || []),
    ...(plan.subjectWords || []),
    ...(plan.phoneticCore || []),
  ].filter(Boolean);
  const queryString = [...new Set(parts)].join(' ').trim();
  const langFilter = plan.explicitLanguage || null;

  if (!queryString) {
    const pool = langFilter ? books.filter(b => b.language === langFilter) : books;
    return pool.slice(0, limit).map((b, i) => ({ ...b, sourceRank: i }));
  }

  const hits = mini.search(queryString, {
    combineWith: 'OR',
    prefix: true,
    fuzzy: term => (term.length >= 6 ? 0.28 : term.length >= 4 ? 0.22 : false),
  });

  const out = [];
  for (const hit of hits) {
    const book = byId.get(hit.id);
    if (!book) continue;
    if (langFilter && book.language && book.language !== langFilter) continue;
    out.push({ ...book, localScore: hit.score, sourceRank: out.length });
    if (out.length >= limit) break;
  }
  return out;
}

/**
 * Returns broad popular seed books for ultimate closest-match fallback when
 * even fuzzy/relaxation returned fewer than `limit` works on a valid 200 OK search.
 */
export function popularLocalFallback({ language = null, limit = 12, excludeKeys = new Set() } = {}) {
  const { books } = getIndex();
  const ordered = language
    ? [...books.filter(b => b.language === language), ...books.filter(b => b.language !== language)]
    : books;
  const out = [];
  for (const book of ordered) {
    if (excludeKeys.has(book.bookKey) || (book.workId && excludeKeys.has(book.workId))) continue;
    out.push({ ...book, sourceRank: out.length });
    if (out.length >= limit) break;
  }
  return out;
}
