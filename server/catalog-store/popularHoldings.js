import { storesAvailability, reviewedPolicy } from './policy.js';
import { validateAndNormalize } from '../services/isbn.js';
import { mainTitle, matchEntries, orderMatches, titleMatches } from '../services/libraryBookSearch.js';
import { blockedBook, collectionOrTextbook, titleKey as suggestTitleKey } from '../services/openLibrarySuggestions.js';

// Always-Hybrid pre-indexed popular books reader (migrations 006, 007, 009).
//
// Core invariant (owner decision, 22 Dec 2026):
//   - For every storable library (`storeAnswers !== false`), check Neon
//     `popular_books` + `popular_holdings` FIRST (< 20 ms) by ISBN-13,
//     Open Library work ID, and normalized title key.
//   - On a DB hit, return `found` immediately (with up to 10 ranked rows and
//     direct catalog URLs) with ZERO live OPAC requests.
//   - On a DB miss (or DB error / missing table / timeout), NEVER return
//     `not_found` from this module: always fail open so callers fall through
//     to `holdings_answers` and then the live OPAC check.

const LINK_KIND_BY_CODE = Object.freeze({ 0: 'catalog', 1: 'search', 2: 'record' });
const WORK_ID_RE = /^OL[0-9]{1,12}W$/;
const PLACEHOLDER_ISBN_TITLE_RE = /^ISBN[\s:]*[\dXx-]+$/i;
const LEADING_ARTICLE_RE = /^(?:the|an?)\s+(?=\S)/i;
const EDITION_PAREN_RE = /\s*\((?:(?:\d+(?:st|nd|rd|th)\s+ed\.?|edition|vol\.?\s*\d+|part\s*\d+|pb|hb|paperback|hardcover|illustrated|abridged|unabridged|classic|classics|penguin classics|oxford world'?s classics|twentieth-century classics|vintage classics|modern classics)[^)]*)\)\s*$/gi;
const BOOK_SUGGEST_LIMIT_DEFAULT = 30;
const SUGGEST_CANDIDATE_POOL = 2_500;
const SUGGEST_SQL_LIMIT = 80;
const BOOK_MATCH_SQL_LIMIT = 60;
const PREFIX_BATCH_MAX_BOOKS = 25;
const PREFIX_MIN_LENGTH = 3;
const LATIN_TITLE_RE = /^[\p{Script=Latin}\p{Script=Common}\p{Script=Inherited}]+$/u;
const COVER_ORIGIN = 'https://covers.openlibrary.org/b/id/';

// Indian college / syllabus textbook patterns kept off general library
// suggestion shelves so readers see engaging popular reads first.
const ACADEMIC_TEXTBOOK_RE = new RegExp([
  '^fundamentals? of\\b',
  '^principles? of\\b',
  '^elements? of\\b',
  '^essentials? of\\b',
  '^introduction to\\b',
  '^foundations? of\\b',
  '^textbook of\\b',
  '^handbook of\\b',
  '^manual of\\b',
  '^modern\\s+(?:physics|chemistry|algebra|calculus|biology|economics|accountancy)\\b',
  '^applied\\s+(?:physics|chemistry|mathematics|mechanics|economics|statistics)\\b',
  '^engineering\\s+(?:mathematics|mechanics|physics|chemistry|drawing|graphics|thermodynamics|materials)\\b',
  '\\bresearch methodology\\b',
  '\\bmarketing management\\b',
  '\\bfinancial management\\b',
  '\\bhuman resource management\\b',
  '\\bdatabase (?:system|management)\\b',
  '\\bcomputer networks?\\b',
  '\\bcomputer system architecture\\b',
  '\\boperating systems?\\b',
  '\\bdata structures?\\b',
  '\\bsoftware engineering\\b',
  '\\b(?:inorganic|organic|physical|analytical) chemistry\\b',
  '\\b(?:financial|cost|corporate|management) accounting\\b',
  '\\b(?:business|company|corporate|mercantile|constitutional|criminal|international|administrative) law\\b',
  '\\bfluid mechanics\\b',
  '\\bthermodynamics\\b',
  '\\bdigital electronics\\b',
  '\\bstrength of materials\\b',
  '\\bsignals and systems\\b',
  '\\bcontrol systems\\b',
  '\\bdiscrete mathematics\\b',
  '\\blinear algebra\\b',
  '\\bword power made easy\\b',
].join('|'), 'i');

export function isAcademicTextbookTitle(title) {
  const s = String(title || '').trim();
  if (!s) return true;
  return ACADEMIC_TEXTBOOK_RE.test(s);
}

/**
 * Exact mirror of `tools/preindex/bookNormalize.mjs`'s `normalizedTitleKey`.
 * Produces the `popular_books.title_key` format used by the B-tree index
 * `popular_books_title_author_idx`.
 */
export function normalizeTitleKey(rawTitle) {
  let s = String(rawTitle || '').normalize('NFKC').replace(/\s+/g, ' ').trim();
  if (!s || PLACEHOLDER_ISBN_TITLE_RE.test(s)) return '';
  if (/^\[[^\]]+\]$/.test(s)) s = s.slice(1, -1).trim();
  s = mainTitle(s);
  s = s.replace(EDITION_PAREN_RE, '').trim();
  s = s.replace(/[\s,;:./\\-]+$/, '').trim();
  const folded = s
    .replace(/&?#(?:39|x27);/gi, "'")
    .normalize('NFKD')
    .replace(/(\p{Script=Latin})\p{M}+/gu, '$1')
    .normalize('NFC')
    .replace(/[\u200c\u200d\u00ad]/g, '')
    .replace(/([\p{L}\p{N}])['\u2018\u2019\u02bc`](?=[\p{L}\p{N}])/gu, '$1')
    .replace(/['\u2018\u2019\u02bc`]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim();
  return folded.replace(LEADING_ARTICLE_RE, '').trim();
}

function safeCatalogUrl(value) {
  if (typeof value !== 'string' || value.length > 2000) return undefined;
  try { return ['http:', 'https:'].includes(new URL(value).protocol) ? value : undefined; } catch { return undefined; }
}

function cleanIsbnList(values) {
  const out = [];
  const seen = new Set();
  for (const value of Array.isArray(values) ? values : [values]) {
    const isbn = validateAndNormalize(typeof value === 'string' ? value.trim() : '');
    if (isbn && !seen.has(isbn)) { seen.add(isbn); out.push(isbn); }
  }
  return out;
}

function rowIsbnsOf(row) {
  return cleanIsbnList([row?.matched_isbn13, row?.primary_isbn13, ...(Array.isArray(row?.isbn13s) ? row.isbn13s : [])]);
}

function toSearchRow(row) {
  const catalogUrl = safeCatalogUrl(row.catalog_url);
  const catalogLinkKind = catalogUrl ? (LINK_KIND_BY_CODE[Number(row.catalog_link_kind)] || 'catalog') : undefined;
  const isbns = rowIsbnsOf(row);
  const matchedIsbn13 = validateAndNormalize(typeof row.matched_isbn13 === 'string' ? row.matched_isbn13.trim() : '');
  const primaryIsbn13 = validateAndNormalize(typeof row.primary_isbn13 === 'string' ? row.primary_isbn13.trim() : '');
  const bestIsbn = matchedIsbn13 || primaryIsbn13 || isbns[0] || undefined;
  const author = typeof row.author === 'string' && row.author.trim() ? row.author.trim() : '';
  return {
    recordId: `db:${row.book_id}`,
    title: String(row.title || ''),
    authors: author ? [author] : [],
    ...(bestIsbn ? { isbn: bestIsbn } : {}),
    ...(isbns.length ? { isbns } : {}),
    ...(catalogUrl ? { catalogUrl, catalogLinkKind } : {}),
    observation: {
      outcome: 'in_catalog',
      ...(catalogUrl ? { catalogUrl, catalogLinkKind } : {}),
    },
    _expiresMs: Number(row.found_expires_ms || 0),
    _olWorkId: typeof row.ol_work_id === 'string' ? row.ol_work_id : null,
    _titleKey: typeof row.title_key === 'string' ? row.title_key : '',
    _matchSource: row.match_source || null,
  };
}

function buildFoundAnswer(matchedRows, book, askedIsbns, { matchedViaIsbn = false } = {}) {
  if (!matchedRows.length) return null;
  const primaryIsbn = askedIsbns[0] || null;
  const ranked = orderMatches(matchedRows, book?.title || '', primaryIsbn, book?.authors || []);
  const first = ranked[0];
  const matches = matchEntries(ranked, book?.title || '');
  const bestIsbn = first.isbn || undefined;
  const bestExpiresMs = matchedRows.reduce((max, row) => Math.max(max, row._expiresMs || 0), 0) || undefined;
  return {
    outcome: 'found',
    evidence: matchedViaIsbn ? 'exact_isbn' : 'catalog_record',
    ...(bestIsbn ? { matchedIsbn13: bestIsbn } : {}),
    ...(first.catalogUrl ? { catalogUrl: first.catalogUrl, catalogLinkKind: first.catalogLinkKind } : {}),
    ...(matches.length ? { matches } : {}),
    ...(bestExpiresMs ? { expiresAt: bestExpiresMs } : {}),
    preindexed: true,
    foundBy: matchedViaIsbn ? 'isbn' : 'title',
  };
}

function formatSuggestionRows(rows, limit) {
  const out = [];
  const seenTitles = new Set();
  const seenWorks = new Set();
  for (const row of rows) {
    if (out.length >= limit) break;
    const workId = typeof row?.ol_work_id === 'string' && WORK_ID_RE.test(row.ol_work_id) ? row.ol_work_id : null;
    const title = typeof row?.title === 'string' ? row.title.trim().slice(0, 500) : '';
    const author = typeof row?.author === 'string' ? row.author.trim().slice(0, 240) : '';
    const coverId = Number(row?.cover_id);
    if (!workId || !title || !author || !Number.isInteger(coverId) || coverId <= 0) continue;
    if (seenWorks.has(workId)) continue;
    if (!LATIN_TITLE_RE.test(title)) continue;
    if (blockedBook(title, []) || collectionOrTextbook(title, [author]) || isAcademicTextbookTitle(title)) continue;
    const tKey = suggestTitleKey(title);
    if (!tKey || seenTitles.has(tKey)) continue;
    seenWorks.add(workId);
    seenTitles.add(tKey);
    const isbn13 = validateAndNormalize(typeof row.primary_isbn13 === 'string' ? row.primary_isbn13.trim() : '');
    out.push({
      bookKey: `v1:openlibrary:${workId}`,
      workId,
      title,
      authors: [author],
      coverUrl: `${COVER_ORIGIN}${coverId}-M.jpg`,
      ...(isbn13 ? { isbn13 } : {}),
    });
  }
  return out;
}

// Uses UNION ALL of independently-indexed branches with `char(13)[]` casts
// (matching `primary_isbn13` and `matched_isbn13` column type `bpchar(13)`)
// so Postgres never casts away the B-tree index or scans 192K+ holdings rows.
const READ_ANSWERS_SQL = `
  WITH lib AS MATERIALIZED (
    SELECT lib_pk
    FROM preindex_libraries
    WHERE library_id = $1 AND store_allowed = true
    LIMIT 1
  ),
  matched_ids AS (
    SELECT b.book_id
    FROM popular_books b
    WHERE cardinality($2::text[]) > 0 AND b.ol_work_id = ANY($2::text[])
    UNION
    SELECT b.book_id
    FROM popular_books b
    WHERE cardinality($3::text[]) > 0 AND b.primary_isbn13 = ANY($3::char(13)[])
    UNION
    SELECT b.book_id
    FROM popular_books b
    WHERE cardinality($3::text[]) > 0 AND b.isbn13s && $3::text[]
    UNION
    SELECT h.book_id
    FROM lib l
    JOIN popular_holdings h
      ON h.lib_pk = l.lib_pk
     AND h.matched_isbn13 = ANY($3::char(13)[])
     AND h.expires_at > now()
    WHERE cardinality($3::text[]) > 0
  )
  SELECT
    b.book_id,
    b.ol_work_id,
    b.primary_isbn13,
    b.isbn13s,
    h.matched_isbn13,
    h.catalog_url,
    h.catalog_link_kind,
    (extract(epoch FROM h.expires_at) * 1000)::bigint AS found_expires_ms
  FROM lib l
  JOIN matched_ids mi ON true
  JOIN popular_holdings h
    ON h.lib_pk = l.lib_pk
   AND h.book_id = mi.book_id
   AND h.expires_at > now()
  JOIN popular_books b
    ON b.book_id = h.book_id
`;

// Independently-indexed UNION ALL branches (`char(13)[]` for `bpchar(13)`
// ISBN columns, C.UTF-8 safe `' '`..`'!'` range bound for `>= 3` char title
// prefixes so "wings of fire" matches "wings of fire ..." without matching
// "wings of firewood"). Verified at ~2.7 ms on 3.4M books / 192K holdings.
// `LIMIT 60` runs AFTER joining `popular_holdings` so held editions are
// never crowded out by unheld editions of the same title.
const SEARCH_BOOK_HOLDINGS_SQL = `
  WITH lib AS MATERIALIZED (
    SELECT lib_pk
    FROM preindex_libraries
    WHERE library_id = $1 AND store_allowed = true
    LIMIT 1
  ),
  book_hits AS (
    SELECT b.book_id, 1 AS priority, 'isbn'::text AS match_source
    FROM popular_books b
    WHERE cardinality($3::text[]) > 0
      AND b.primary_isbn13 = ANY($3::char(13)[])
    UNION ALL
    SELECT b.book_id, 1 AS priority, 'isbn'::text AS match_source
    FROM popular_books b
    WHERE cardinality($3::text[]) > 0
      AND b.isbn13s && $3::text[]
    UNION ALL
    SELECT h.book_id, 1 AS priority, 'isbn'::text AS match_source
    FROM lib l
    JOIN popular_holdings h
      ON h.lib_pk = l.lib_pk
     AND h.matched_isbn13 = ANY($3::char(13)[])
     AND h.expires_at > now()
    WHERE cardinality($3::text[]) > 0
    UNION ALL
    SELECT b.book_id, 2 AS priority, 'work'::text AS match_source
    FROM popular_books b
    WHERE $2::text IS NOT NULL AND b.ol_work_id = $2::text
    UNION ALL
    SELECT b.book_id, 3 AS priority, 'title'::text AS match_source
    FROM popular_books b
    WHERE $4::text <> '' AND (
      b.title_key = $4::text
      OR ($5::boolean AND b.title_key >= ($4::text || ' ') AND b.title_key < ($4::text || '!'))
    )
  ),
  matched_pairs AS (
    SELECT bh.book_id,
      MIN(bh.priority) AS priority,
      (ARRAY_AGG(bh.match_source ORDER BY bh.priority ASC))[1] AS match_source
    FROM book_hits bh
    GROUP BY bh.book_id
  )
  SELECT
    b.book_id,
    b.ol_work_id,
    b.primary_isbn13,
    b.isbn13s,
    b.title,
    b.title_key,
    b.author,
    h.matched_isbn13,
    h.catalog_url,
    h.catalog_link_kind,
    (extract(epoch FROM h.expires_at) * 1000)::bigint AS found_expires_ms,
    mp.priority,
    mp.match_source
  FROM lib l
  JOIN matched_pairs mp ON true
  JOIN popular_holdings h
    ON h.lib_pk = l.lib_pk
   AND h.book_id = mp.book_id
   AND h.expires_at > now()
  JOIN popular_books b
    ON b.book_id = h.book_id
  ORDER BY mp.priority ASC, b.book_id ASC
  LIMIT ${BOOK_MATCH_SQL_LIMIT}
`;

// Single batched query for up to 100 shelf books (exact title keys) or up to
// 25 search-result books (also matching `>= 3` char title prefixes), using
// independently-indexed UNION branches with `char(13)[]` casts.
const SEARCH_BATCH_SQL = `
  WITH lib AS MATERIALIZED (
    SELECT lib_pk
    FROM preindex_libraries
    WHERE library_id = $1 AND store_allowed = true
    LIMIT 1
  ),
  matched_ids AS (
    SELECT b.book_id
    FROM popular_books b
    WHERE cardinality($2::text[]) > 0 AND b.ol_work_id = ANY($2::text[])
    UNION
    SELECT b.book_id
    FROM popular_books b
    WHERE cardinality($3::text[]) > 0 AND b.primary_isbn13 = ANY($3::char(13)[])
    UNION
    SELECT b.book_id
    FROM popular_books b
    WHERE cardinality($3::text[]) > 0 AND b.isbn13s && $3::text[]
    UNION
    SELECT h.book_id
    FROM lib l
    JOIN popular_holdings h
      ON h.lib_pk = l.lib_pk
     AND h.matched_isbn13 = ANY($3::char(13)[])
     AND h.expires_at > now()
    WHERE cardinality($3::text[]) > 0
    UNION
    SELECT b.book_id
    FROM popular_books b
    WHERE cardinality($4::text[]) > 0 AND b.title_key = ANY($4::text[])
    UNION
    SELECT b.book_id
    FROM unnest($5::text[]) AS p(k)
    JOIN popular_books b
      ON b.title_key >= (p.k || ' ') AND b.title_key < (p.k || '!')
    WHERE cardinality($5::text[]) > 0
  )
  SELECT
    b.book_id,
    b.ol_work_id,
    b.primary_isbn13,
    b.isbn13s,
    b.title,
    b.title_key,
    b.author,
    h.matched_isbn13,
    h.catalog_url,
    h.catalog_link_kind,
    (extract(epoch FROM h.expires_at) * 1000)::bigint AS found_expires_ms
  FROM lib l
  JOIN matched_ids mi ON true
  JOIN popular_holdings h
    ON h.lib_pk = l.lib_pk
   AND h.book_id = mi.book_id
   AND h.expires_at > now()
  JOIN popular_books b
    ON b.book_id = h.book_id
  LIMIT 400
`;

// MATERIALIZED top-2,500 CTE forces Postgres to walk the compact partial
// ranking index `popular_books_suggest_rank_idx` and probe
// `popular_holdings_pkey`, avoiding 192K-row bitmap scans on large libraries.
const LIBRARY_SUGGESTIONS_SQL = `
  WITH lib AS (
    SELECT lib_pk
    FROM preindex_libraries
    WHERE library_id = $1 AND store_allowed = true
    LIMIT 1
  ),
  top_books AS MATERIALIZED (
    SELECT
      b.book_id,
      b.ol_work_id,
      b.primary_isbn13,
      b.title,
      b.author,
      b.cover_id,
      (ln(1 + b.ol_readinglog_count::double precision) * 2.0 + ln(1 + b.found_library_count::double precision)) AS score
    FROM popular_books b
    WHERE b.cover_id IS NOT NULL
      AND b.ol_work_id IS NOT NULL
      AND b.ol_readinglog_count >= 25
    ORDER BY
      (ln(1 + b.ol_readinglog_count::double precision) * 2.0 + ln(1 + b.found_library_count::double precision)) DESC,
      b.book_id
    LIMIT ${SUGGEST_CANDIDATE_POOL}
  )
  SELECT
    tb.book_id,
    tb.ol_work_id,
    tb.primary_isbn13,
    tb.title,
    tb.author,
    tb.cover_id
  FROM lib l
  JOIN top_books tb ON true
  JOIN popular_holdings h
    ON h.lib_pk = l.lib_pk
   AND h.book_id = tb.book_id
   AND h.expires_at > now()
  ORDER BY tb.score DESC, tb.book_id
  LIMIT ${SUGGEST_SQL_LIMIT}
`;

const POPULAR_SUGGESTIONS_SQL = `
  SELECT
    b.book_id,
    b.ol_work_id,
    b.primary_isbn13,
    b.title,
    b.author,
    b.cover_id
  FROM popular_books b
  WHERE b.cover_id IS NOT NULL
    AND b.ol_work_id IS NOT NULL
    AND b.ol_readinglog_count >= 25
    AND b.found_library_count >= 10
  ORDER BY
    (ln(1 + b.ol_readinglog_count::double precision) * 2.0 + ln(1 + b.found_library_count::double precision)) DESC,
    b.book_id
  LIMIT ${SUGGEST_SQL_LIMIT}
`;

export function createPgPopularHoldingsReader(db, { policyFor = reviewedPolicy.policyFor } = {}) {
  return Object.freeze({
    /**
     * Identity-only `found` lookup (`ol_work` and `isbn13`) for `withPopularHoldingsFallback`.
     * NEVER synthesizes `not_found` — misses fail open to `holdings_answers` / live check.
     */
    async readAnswers(libraryId, identities = []) {
      if (!db || !libraryId || !Array.isArray(identities) || !identities.length) return [];
      if (!storesAvailability(libraryId, policyFor)) return [];

      const workIds = [];
      const isbn13s = [];
      const wantedWorks = new Set();
      const wantedIsbns = new Set();

      for (const id of identities) {
        if (id?.kind === 'ol_work' && typeof id.value === 'string' && WORK_ID_RE.test(id.value)) {
          if (!wantedWorks.has(id.value)) { wantedWorks.add(id.value); workIds.push(id.value); }
        } else if (id?.kind === 'isbn13' && typeof id.value === 'string') {
          const valid = validateAndNormalize(id.value);
          if (valid && !wantedIsbns.has(valid)) { wantedIsbns.add(valid); isbn13s.push(valid); }
        }
      }
      if (!workIds.length && !isbn13s.length) return [];

      let rows;
      try {
        const result = await db.query(READ_ANSWERS_SQL, [libraryId, workIds, isbn13s]);
        rows = Array.isArray(result?.rows) ? result.rows : [];
      } catch {
        return [];
      }

      const out = [];
      const seen = new Set();
      const push = item => {
        const key = `${item.kind}\u0000${item.value}`;
        if (seen.has(key)) return;
        seen.add(key);
        out.push(item);
      };

      for (const row of rows) {
        const expiresAt = Number(row.found_expires_ms || 0);
        if (!(expiresAt > 0)) continue;
        const catalogUrl = safeCatalogUrl(row.catalog_url);
        const catalogLinkKind = catalogUrl ? (LINK_KIND_BY_CODE[Number(row.catalog_link_kind)] || 'catalog') : undefined;
        const rowIsbns = rowIsbnsOf(row);
        const matchedIsbn = rowIsbns.find(isbn => wantedIsbns.has(isbn)) || rowIsbns[0] || undefined;

        const base = {
          libraryId,
          answer: 'found',
          evidence: matchedIsbn && wantedIsbns.has(matchedIsbn) ? 'exact_isbn' : 'catalog_record',
          ...(matchedIsbn ? { matchedIsbn13: matchedIsbn } : {}),
          ...(catalogUrl ? { catalogUrl, catalogLinkKind } : {}),
          expiresAt,
          preindexed: true,
        };

        if (row.ol_work_id && wantedWorks.has(row.ol_work_id)) {
          push({ ...base, kind: 'ol_work', value: row.ol_work_id });
        }
        if (wantedIsbns.size) {
          for (const isbn of rowIsbns) {
            if (wantedIsbns.has(isbn)) push({ ...base, kind: 'isbn13', value: isbn });
          }
        }
      }
      return out;
    },

    /**
     * Always-Hybrid single-book lookup (`/api/v2/holdings/check`):
     * matches by ISBN-13 (`primary_isbn13`, `isbn13s`, `matched_isbn13`),
     * `ol_work_id`, and `title_key` (with 80%-of-title-words filtering),
     * returning up to 10 ranked catalog rows on hit or `null` on miss.
     *
     * When `editionScope === 'exact'`, matches strictly by ISBN-13 only.
     */
    async searchBookHoldings(libraryId, book = {}, { editionScope = 'work' } = {}) {
      if (!db || !libraryId || !book) return null;
      if (!storesAvailability(libraryId, policyFor)) return null;

      const isbn13s = cleanIsbnList([book.isbn13, ...(Array.isArray(book.isbns) ? book.isbns : [])]);
      const exactOnly = editionScope === 'exact';
      const workId = !exactOnly && typeof book.workId === 'string' && WORK_ID_RE.test(book.workId) ? book.workId : null;
      const titleKey = !exactOnly ? normalizeTitleKey(book.title) : '';
      const usableTitleKey = titleKey.length >= 2 ? titleKey : '';
      const allowPrefix = usableTitleKey.length >= PREFIX_MIN_LENGTH;

      if (!isbn13s.length && !workId && !usableTitleKey) return null;

      let rows;
      try {
        const result = await db.query(SEARCH_BOOK_HOLDINGS_SQL, [libraryId, workId, isbn13s, usableTitleKey, allowPrefix]);
        rows = Array.isArray(result?.rows) ? result.rows : [];
      } catch {
        return null;
      }
      if (!rows.length) return null;

      const isbnSet = new Set(isbn13s);
      const searchRows = rows.map(toSearchRow);
      const survivors = searchRows.filter(row => {
        if (exactOnly) return row.isbns?.some(isbn => isbnSet.has(isbn));
        if (row._matchSource === 'isbn' || row._matchSource === 'work') return true;
        return titleMatches(row.title, book.title);
      });
      if (!survivors.length) return null;

      const matchedViaIsbn = survivors.some(row => row._matchSource === 'isbn' || row.isbns?.some(isbn => isbnSet.has(isbn)));
      return buildFoundAnswer(survivors, book, isbn13s, { matchedViaIsbn });
    },

    /**
     * Always-Hybrid batched lookup for `/api/v2/holdings/lookup` (shelf badges)
     * and `/api/v2/holdings/search` (`markResults`).
     * Returns a Map of `bookKey -> foundAnswer` for hits only; misses are absent.
     */
    async searchHoldingsBatch(libraryId, books = [], { allowTitlePrefix = undefined } = {}) {
      const hits = new Map();
      if (!db || !libraryId || !Array.isArray(books) || !books.length) return hits;
      if (!storesAvailability(libraryId, policyFor)) return hits;

      const usePrefix = allowTitlePrefix !== undefined ? Boolean(allowTitlePrefix) : books.length <= PREFIX_BATCH_MAX_BOOKS;
      const workIds = [];
      const isbn13s = [];
      const exactTitleKeys = [];
      const prefixTitleKeys = [];
      const workSet = new Set();
      const isbnSet = new Set();
      const exactTitleSet = new Set();
      const prefixTitleSet = new Set();

      const prepared = books.map(book => {
        const isbns = cleanIsbnList([book?.isbn13, ...(Array.isArray(book?.isbns) ? book.isbns : [])]);
        const workId = typeof book?.workId === 'string' && WORK_ID_RE.test(book.workId) ? book.workId : null;
        const tKey = normalizeTitleKey(book?.title);
        const usableTitle = tKey.length >= 2 ? tKey : '';
        if (workId && !workSet.has(workId)) { workSet.add(workId); workIds.push(workId); }
        for (const isbn of isbns) if (!isbnSet.has(isbn)) { isbnSet.add(isbn); isbn13s.push(isbn); }
        if (usableTitle && !exactTitleSet.has(usableTitle)) { exactTitleSet.add(usableTitle); exactTitleKeys.push(usableTitle); }
        if (usePrefix && usableTitle.length >= PREFIX_MIN_LENGTH && !prefixTitleSet.has(usableTitle)) {
          prefixTitleSet.add(usableTitle);
          prefixTitleKeys.push(usableTitle);
        }
        return { book, isbns, workId, usableTitle };
      });

      if (!workIds.length && !isbn13s.length && !exactTitleKeys.length) return hits;

      let rows;
      try {
        const result = await db.query(SEARCH_BATCH_SQL, [libraryId, workIds, isbn13s, exactTitleKeys, prefixTitleKeys]);
        rows = Array.isArray(result?.rows) ? result.rows : [];
      } catch {
        return hits;
      }
      if (!rows.length) return hits;

      const searchRows = rows.map(toSearchRow);
      for (const { book, isbns, workId, usableTitle } of prepared) {
        if (!book?.bookKey) continue;
        const ownIsbns = new Set(isbns);
        const survivors = [];
        let matchedViaIsbn = false;
        for (const row of searchRows) {
          const isbnHit = Boolean(ownIsbns.size && row.isbns?.some(isbn => ownIsbns.has(isbn)));
          const workHit = Boolean(workId && row._olWorkId === workId);
          const titleCandidate = Boolean(usableTitle && (
            row._titleKey === usableTitle
            || (usePrefix && usableTitle.length >= PREFIX_MIN_LENGTH && row._titleKey.startsWith(`${usableTitle} `))
          ));
          if (isbnHit || workHit || (titleCandidate && titleMatches(row.title, book.title))) {
            if (isbnHit) matchedViaIsbn = true;
            survivors.push(row);
          }
        }
        if (!survivors.length) continue;
        const found = buildFoundAnswer(survivors, book, isbns, { matchedViaIsbn });
        if (found) hits.set(book.bookKey, found);
      }

      return hits;
    },

    /**
     * Top popular, readable books verified to exist in `libraryId` (covered,
     * linked to Open Library work IDs, readinglog >= 25, textbooks filtered).
     */
    async listLibrarySuggestions(libraryId, { limit = BOOK_SUGGEST_LIMIT_DEFAULT } = {}) {
      if (!db || !libraryId) return [];
      if (!storesAvailability(libraryId, policyFor)) return [];
      const capped = Math.min(Math.max(1, Number(limit) || BOOK_SUGGEST_LIMIT_DEFAULT), 50);
      try {
        const result = await db.query(LIBRARY_SUGGESTIONS_SQL, [libraryId]);
        return formatSuggestionRows(Array.isArray(result?.rows) ? result.rows : [], capped);
      } catch {
        return [];
      }
    },

    /**
     * Cross-library popular, readable books held by >= 10 storable libraries.
     */
    async listPopularSuggestions({ limit = BOOK_SUGGEST_LIMIT_DEFAULT } = {}) {
      if (!db) return [];
      const capped = Math.min(Math.max(1, Number(limit) || BOOK_SUGGEST_LIMIT_DEFAULT), 50);
      try {
        const result = await db.query(POPULAR_SUGGESTIONS_SQL, []);
        return formatSuggestionRows(Array.isArray(result?.rows) ? result.rows : [], capped);
      } catch {
        return [];
      }
    },
  });
}

/**
 * Wraps the primary `holdings_answers` store so misses for storable libraries
 * automatically fall back to `popular_holdings` (found hits only; never `not_found`).
 */
export function withPopularHoldingsFallback(answerStore, popularReader, policyFor = reviewedPolicy.policyFor) {
  if (!popularReader) return answerStore;
  return Object.freeze({
    async readAnswers(libraryId, identities = []) {
      const primary = await answerStore.readAnswers(libraryId, identities);
      if (!identities.length || !storesAvailability(libraryId, policyFor)) return primary;
      const covered = new Set(primary.map(row => `${row.kind}\u0000${row.value}`));
      const missing = identities.filter(id => !covered.has(`${id.kind}\u0000${id.value}`));
      if (!missing.length) return primary;
      const preindexed = await popularReader.readAnswers(libraryId, missing);
      return preindexed.length ? [...primary, ...preindexed] : primary;
    },
    writeAnswers: values => answerStore.writeAnswers(values),
  });
}
