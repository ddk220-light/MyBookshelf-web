// Search relevance is separate from work/edition identity. A spelling or
// closest-match suggestion may display a book; it must never combine its
// ISBNs or work ID with another work.
import { analyzeBookQuery, detectScripts, indicPhoneticKey, normalizeLanguageCode, tokenizeRaw } from './bookQuery.js';

const STOP_WORDS = new Set(['a', 'an', 'the', 'and', 'of', 'to', 'in', 'on', 'for', 'by', 'with', 'dr', 'prof']);
// Fold "3 am" -> "3am" so time-prefixed titles match cleanly, while keeping
// hyphen-split tokens ("NCLEX-RN" -> "nclex", "rn"; "loka-sahitya" -> "loka", "sahitya"
// which buildCompoundPool joins into "lokasahitya" on demand!).
const rawWords = value => String(value || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
  .toLowerCase().replace(/\b(\d{1,2})\s*(a\.?m\.?|p\.?m\.?)\b/gi, (_, h, ap) => `${h}${ap.replace(/\./g, '')}`)
  .replace(/['’]/g, '').match(/[\p{L}\p{M}\p{N}]+/gu) || [];

// Collapse consecutive single-letter Latin initials ("H. C. Verma" -> "hc",
// "A. C. Kapur" -> "ac", "A. P. J. Abdul Kalam" -> "apj") so spaced and fused
// author initials match in both directions without changing query URLs for
// normal words.
function collapseInitialRuns(words) {
  const out = [];
  for (let i = 0; i < words.length; i++) {
    if (/^[a-z]$/.test(words[i])) {
      let j = i;
      while (j < words.length && /^[a-z]$/.test(words[j]) && j - i < 4) j++;
      if (j - i >= 2) { out.push(words.slice(i, j).join('')); i = j - 1; continue; }
    }
    out.push(words[i]);
  }
  return out;
}

export function searchWords(value) {
  const words = rawWords(value);
  const meaningful = words.filter(word => !STOP_WORDS.has(word));
  return [...new Set(meaningful.length ? meaningful : words)];
}

// Candidate words retain both the original tokens and any collapsed 2..4-letter
// initial runs ("H. C. Verma" -> ['h', 'c', 'verma', 'hc'], "A. C. Kapur" ->
// ['c', 'kapur', 'a', 'ac']) so "Hc verma", "H. C. Verma", "H Verma", and
// "AC Kapur" all match with zero edits.
function candidateWords(value) {
  const raw = rawWords(value);
  const base = searchWords(value);
  const collapsed = collapseInitialRuns(raw);
  const extras = collapsed.filter(word => !base.includes(word) && !STOP_WORDS.has(word));
  return extras.length ? [...new Set([...base, ...extras])] : base;
}

export function scopedSearchQuery({ title, author = '' }, spelling = false) {
  const term = word => word + (spelling && [...word].length >= 4 && !/^\d+$/.test(word) ? '~2' : '');
  const titleWords = searchWords(title), authorWords = searchWords(author);
  if (spelling) {
    const words = [...titleWords, ...authorWords];
    const terms = words.flatMap(word => [word, term(word)]);
    // An adjacent swap can be lost to the provider's stemming before fuzzy
    // matching. For a single-word query, include bounded swap alternatives.
    if (words.length === 1 && words[0].length >= 4 && words[0].length <= 20 && !/^\d+$/.test(words[0])) {
      const letters = [...words[0]];
      for (let i = 0; i < letters.length - 1; i++) {
        const swapped = [...letters]; [swapped[i], swapped[i + 1]] = [swapped[i + 1], swapped[i]];
        terms.push(swapped.join(''));
      }
    }
    // Recover candidates from remaining correct keywords; local validation
    // still checks edit budget and phonetic closeness.
    return [...new Set(terms)].map(word => `(title:${word} OR author:${word} OR author_alternative_name:${word})`).join(' OR ');
  }
  if (authorWords.length) {
    return [titleWords.length && `title:(${titleWords.map(term).join(' AND ')})`,
      `(author:(${authorWords.map(term).join(' AND ')}) OR author_alternative_name:(${authorWords.map(term).join(' AND ')}))`].filter(Boolean).join(' AND ');
  }
  if (!titleWords.length) return '';
  // The same box accepts a title, author, or both. Every significant word must
  // occur in those bibliographic fields, not just in subjects or descriptions.
  const words = titleWords.map(term);
  return words.map(word => `(title:${word} OR author:${word} OR author_alternative_name:${word})`).join(' AND ');
}

// Targeted AND-scoped fallback for multi-word queries when the broad OR spelling
// pass is drowned out by a high-frequency word ("theeran chinamalai" drowned by
// "sheeran", "brajbhasha shikshapatri" drowned by plain "shikshapatri") or when
// fused author initials ("Hc verma", "AC Kapur") need spaced initials in Solr.
const COMMON_SHORT = new Set(['my', 'us', 'no', 'so', 'do', 'go', 'up', 'if', 'is', 'it', 'be', 'we', 'he', 'me', 'at', 'as', 'or', 'am']);
export function focusedFallbackQuery({ title, author = '' }) {
  const words = [...searchWords(title), ...searchWords(author)];
  if (words.length < 2) return '';
  return words.map(word => {
    const clauses = [`title:${word}`, `author:${word}`, `author_alternative_name:${word}`];
    if ([...word].length >= 4 && !/^\d+$/.test(word)) {
      clauses.push(`title:${word}~2`, `author:${word}~2`, `author_alternative_name:${word}~2`);
    } else if (/^[a-z]{2,3}$/.test(word) && !COMMON_SHORT.has(word)) {
      const spaced = [...word].join(' ');
      clauses.push(`author:"${spaced}"`, `author_alternative_name:"${spaced}"`);
    }
    return `(${clauses.join(' OR ')})`;
  }).join(' AND ');
}

export function prefixSearchQuery({ title, author = '' }) {
  const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
  const prefix = word => {
    const letters = [...segmenter.segment(word)].map(item => item.segment);
    // Preserve complete vowel signs in scripts such as Tamil. Short words and
    // numbers stay exact; every word must still occur in the retrieved record.
    const length = /^[a-z]+$/.test(word) ? 3 : 2;
    return !/^\d+$/.test(word) && letters.length > length + 1 ? `${letters.slice(0, length).join('')}*` : word;
  };
  return [...searchWords(title), ...searchWords(author)].map(prefix)
    .map(word => `(title:${word} OR author:${word} OR author_alternative_name:${word})`).join(' AND ');
}

// Optimal-string-alignment distance counts a swapped adjacent pair as one
// typo. Solr retrieves with ~2 because its analyzer may count that swap as two.
function distance(left, right) {
  const a = [...left], b = [...right];
  if (Math.abs(a.length - b.length) > 3) return 4;
  const rows = Array.from({ length: a.length + 1 }, (_, i) => [i]);
  for (let j = 0; j <= b.length; j++) rows[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      rows[i][j] = Math.min(rows[i - 1][j] + 1, rows[i][j - 1] + 1, rows[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) rows[i][j] = Math.min(rows[i][j], rows[i - 2][j - 2] + 1);
    }
  }
  return rows[a.length][b.length];
}

function wordCost(query, actual, spelling, phonetic = false) {
  if (query === actual) return 0;
  // Match ordinary plural/possessive keyword forms without calling them typos.
  const singular = word => /^[a-z]{4,}[^sui]s$/.test(word) ? word.slice(0, -1) : word;
  if (singular(query) === singular(actual)) return 0;
  if (!spelling || query.length < 4 || actual.length < 3 || /^\d+$/.test(query) || /^\d+$/.test(actual)) return Infinity;
  const edits = distance(query, actual);
  // Tighten 6-letter words (require same first letter for 2 edits) so
  // "tancet" doesn't match "dance" and "rajkavi" doesn't match unrelated words.
  const sameLead = query[0] === actual[0];
  const maxWordEdits = query.length >= 10 ? 3 : query.length >= 7 ? 2 : (query.length === 6 && sameLead ? 2 : 1);
  if (edits <= maxWordEdits) return edits;
  if (phonetic && /^[a-z]+$/.test(query) && /^[a-z]+$/.test(actual) && query.length >= 4 && actual.length >= 4) {
    const pq = indicPhoneticKey(query), pa = indicPhoneticKey(actual);
    if (pq && pa && pq.length >= 3 && pq === pa) return 0.25;
    if (pq && pa && pq.length >= 5 && sameLead && Math.abs(pq.length - pa.length) <= 1 && distance(pq, pa) <= 1) return 1.25;
  }
  return Infinity;
}

// Phonetic-only match helper (even when exact edit distance is 1-2, Indian
// Romanizations like "chinamalai" / "chinnamalai" or "kosa" / "kosh" should
// score as near-exact rather than harsh typos).
function phoneticOrEditCost(query, actual, spelling) {
  const direct = wordCost(query, actual, spelling, true);
  if (direct <= 0.25) return direct;
  if (spelling && /^[a-z]+$/.test(query) && /^[a-z]+$/.test(actual) && query.length >= 4 && actual.length >= 4) {
    const pq = indicPhoneticKey(query), pa = indicPhoneticKey(actual);
    if (pq && pa && pq.length >= 3 && pq === pa) return 0.25;
  }
  return direct;
}

function buildCompoundPool(words) {
  if (words.length <= 1) return words;
  const pairs = [];
  for (let i = 0; i + 1 < words.length; i++) pairs.push(words[i] + words[i + 1]);
  return [...words, ...pairs];
}

function coverage(query, words, spelling, { allowPhonetic = false } = {}) {
  let pool = words;
  if (spelling && words.length > 1 && query.some(word => word.length >= 6)) {
    pool = buildCompoundPool(words);
  }
  const costFn = allowPhonetic ? phoneticOrEditCost : wordCost;
  const score = terms => terms.reduce((sum, word) => sum + Math.min(Infinity, ...pool.map(actual => costFn(word, actual, spelling))), 0);
  const direct = score(query);
  if (direct === 0) return 0;
  // Also allow spaced-initial query ("h c verma") to match fused author ("hc verma").
  const collapsed = collapseInitialRuns(query);
  return collapsed.length < query.length ? Math.min(direct, score(collapsed)) : direct;
}

// Compare author initial skeletons so "Mahendra Kumar Mishra" matches
// "Mahendra K. Mishra" and "Nabin Kumar Sahu" matches "N. K. Sahu".
function authorInitialMatches(queryAuthorWords, bookAuthors) {
  if (queryAuthorWords.length < 2) return false;
  const qSurname = queryAuthorWords[queryAuthorWords.length - 1];
  const qFirst = queryAuthorWords[0][0];
  const qInit = queryAuthorWords.slice(0, -1).map(w => w[0]).join('');
  for (const name of bookAuthors) {
    const toks = rawWords(name);
    if (toks.length < 2) continue;
    const surname = toks[toks.length - 1];
    if (surname !== qSurname && indicPhoneticKey(surname) !== indicPhoneticKey(qSurname)) continue;
    const aInit = toks.slice(0, -1).map(w => w[0]).join('');
    if (aInit === qInit || (toks[0][0] === qFirst && aInit.length >= 1 && qInit.startsWith(aInit[0]))) return true;
  }
  return false;
}

// Also test splitting a long compound query word against adjacent target words
// ("chhandratanavali" <-> "chhand ratnavali") AND joining adjacent query words
// against a single candidate word ("sati geeta" <-> "satigita", "swami narayen" <-> "swaminarayan",
// "vibha vilas" <-> "vibhavilasa").
function queryCoverageWithSplit(query, words, spelling, { allowPhonetic = false } = {}) {
  const direct = coverage(query, words, spelling, { allowPhonetic });
  if (!spelling || direct === 0) return direct;
  let best = direct;
  if (allowPhonetic && query.some(w => w.length >= 8 && /^[a-z]+$/.test(w)) && words.length >= 2) {
    const pool = buildCompoundPool(words);
    const pqScore = query.reduce((sum, word) => sum + Math.min(Infinity, ...pool.map(actual => phoneticOrEditCost(word, actual, true))), 0);
    best = Math.min(best, pqScore);
  }
  if (query.length >= 2 && query.length <= 4 && words.length >= 1) {
    const joined = query.join('');
    if (/^[a-z]{6,}$/.test(joined)) {
      const joinedCost = Math.min(Infinity, ...words.map(actual => phoneticOrEditCost(joined, actual, true)));
      best = Math.min(best, joinedCost);
    }
    for (let i = 0; i + 1 < query.length; i++) {
      const pair = query[i] + query[i + 1];
      if (!/^[a-z]{6,}$/.test(pair)) continue;
      const rest = [...query.slice(0, i), ...query.slice(i + 2)];
      const pairCost = Math.min(Infinity, ...words.map(actual => phoneticOrEditCost(pair, actual, true)));
      const restCost = rest.length ? coverage(rest, words, true, { allowPhonetic: true }) : 0;
      best = Math.min(best, pairCost + restCost);
    }
  }
  return best;
}

// Character 3-gram Dice similarity for Tier-4 closest-match backfill.
function trigrams(text) {
  const s = `  ${String(text || '').toLowerCase().replace(/\s+/g, ' ').trim()}  `;
  const set = new Set();
  for (let i = 0; i + 3 <= s.length; i++) set.add(s.slice(i, i + 3));
  return set;
}
function trigramDice(left, right) {
  const a = trigrams(left), b = trigrams(right);
  if (!a.size || !b.size) return 0;
  let shared = 0;
  for (const g of a) if (b.has(g)) shared++;
  return (2 * shared) / (a.size + b.size);
}

const DERIVATIVE = /\b(summary|summaries|study guide|companion guide|analysis of|workbook|exam prep|test prep|sparknotes|cliffs ?notes|classicnotes|gradesaver|chapter\s*\d+.*solution|maths?\s+solution|solution\s+manual|answer\s+key|solved\s+papers?|question\s+bank|notes\s+for|how to draw|sticker(?:\s+book)?|gift\s+notebook|music\s+sheet|colou?ring\s+book|fake\s+news|book\s+summary)\b/i;
const EXAM_QUERY_EXEMPT = /\b(pratiyogita|darpan|upsc|gate|jee|neet|ncert|tancet|ssc|ibps|ugc|nclex|cbse|icse)\b/i;
const CORPORATE_AUTHOR = /\b(firm|inc|ltd|corp|channel|publications|publishing|press|railways|committee|department|ministry|resources|trust|co\.|company)\b/i;

const AUTHORLESS_PLACEHOLDERS = new Set(['?', 'unknown', 'anonymous', 'anon', 'none', 'n/a', 'na', 'null', 'various', 'untitled', '-']);
const AUTHORLESS_STUB_PENALTY = 340;
const BOGUS_AUTHOR_PENALTY = 240;
const OBSCURE_ALIAS_PENALTY = 220;
const BOGUS_AUTHOR_SPAM = /\b(book summary|self self help|publishing|publications|designs?|press|editoras)\b/i;
const LANG_TO_SCRIPT = Object.freeze({
  hin: 'Devanagari', mar: 'Devanagari', san: 'Devanagari',
  tam: 'Tamil', ben: 'Bengali', asm: 'Bengali',
  tel: 'Telugu', mal: 'Malayalam', kan: 'Kannada',
  guj: 'Gujarati', ori: 'Oriya', pan: 'Gurmukhi',
  tha: 'Thai', jpn: 'Han',
});
const GENERIC_TIER3_WORDS = new Set(['management', 'history', 'science', 'india', 'indian', 'story', 'stories', 'guide', 'book', 'books', 'introduction', 'principles', 'basics', 'basic', 'design', 'modern', 'world', 'life', 'love', 'study', 'studies', 'notes', 'related', 'development', 'scheme', 'schemes', 'report', 'university', 'journal', 'county', 'city', 'state', 'national', 'international']);

function realAuthorsOf(book) {
  const raw = [...(Array.isArray(book.authors) ? book.authors : [book.author])].filter(Boolean);
  return raw.map(a => String(a).trim()).filter(a => {
    const clean = a.toLowerCase().replace(/[().,:;]/g, '').trim();
    return clean.length > 0 && !AUTHORLESS_PLACEHOLDERS.has(clean);
  });
}

function isAuthorlessStub(book) {
  return realAuthorsOf(book).length === 0;
}

function isBogusAuthor(book) {
  const real = realAuthorsOf(book);
  if (!real.length) return false;
  const titleNorm = literalText(book.title).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  return real.every(a => {
    const aNorm = literalText(a).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
    return (titleNorm && aNorm === titleNorm) || BOGUS_AUTHOR_SPAM.test(a) || a.length > 90;
  });
}

function bookLanguagesOf(book) {
  const langs = new Set();
  const single = normalizeLanguageCode(book?.language);
  if (single) langs.add(single);
  if (Array.isArray(book?.languages)) {
    for (const item of book.languages) {
      const code = normalizeLanguageCode(item);
      if (code) langs.add(code);
    }
  }
  return langs;
}

function bookSubjectsText(book) {
  return Array.isArray(book?.subjects) ? book.subjects.join(' ') : String(book?.categories || '');
}

// Ordering signals besides text. Text relevance alone decides which tier a
// record lands in; these reorder matches within a tier, and each is bounded.
const POPULARITY_CAP = 220;
const LITERAL_BONUS = 40;
const literalText = value => String(value || '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
const SOURCE_ORDER_BONUS = 40;
// Reader logs are Open Library's strongest popularity signal; edition counts
// add a little. Both are log-scaled: 10 readers and 10,000 differ by 135.
export function popularityScore(book) {
  const readers = Number(book?.popularity?.readers), editions = Number(book?.editionCount);
  const value = 45 * Math.log10(1 + (Number.isFinite(readers) && readers > 0 ? readers : 0))
    + 15 * Math.log10(1 + (Number.isFinite(editions) && editions > 0 ? editions : 0));
  return Math.min(POPULARITY_CAP, value);
}

// The provider's own relevance order (per request), when it is known.
function sourceOrderScore(book) {
  const rank = book?.sourceRank;
  return Number.isInteger(rank) && rank >= 0 ? SOURCE_ORDER_BONUS / (1 + rank / 3) : 0;
}

// The title begins with the query's words in order: a series or subtitled
// title ("Harry Potter and the Philosopher's Stone" for "harry potter").
function startsWithQuery(query, words, spelling) {
  return words.length > query.length && query.every((word, index) => wordCost(word, words[index], spelling) === 0);
}

function mainTitleOf(value) {
  return String(value || '').split(/[:/]/)[0].trim();
}

function dedupeKey(book) {
  return book.workId || book.isbn13 || book.isbn || book.source_id || book.bookKey;
}

function matchesExplicitFilters(book, { subjectWords, explicitLanguage, titleWords, authorWords }, spelling) {
  if (explicitLanguage) {
    const langs = bookLanguagesOf(book);
    // Do not drop records with unknown language on the broad pool; check positive match when known.
    if (langs.size > 0 && !langs.has(explicitLanguage)) return false;
  }
  if (subjectWords.length) {
    if (!book.matchedSubject) {
      const haystack = [...searchWords(bookSubjectsText(book)), ...searchWords(book.title)];
      if (!subjectWords.some(w => haystack.some(h => wordCost(w, h, spelling) <= 1))) return false;
    }
  }
  if (authorWords.length) {
    const authors = [...(Array.isArray(book.authors) ? book.authors : [book.author]), ...(book.searchAuthors || [])].filter(Boolean);
    const authorTokens = [...new Set(authors.flatMap(candidateWords))];
    if (coverage(authorWords, authorTokens, spelling, { allowPhonetic: true }) > Math.max(2, authorWords.length)) return false;
  }
  if (titleWords.length) {
    const variants = [...new Set([book.title, ...(book.searchTitles || [])].filter(Boolean))];
    const matched = variants.some(v => {
      const words = searchWords(v);
      return queryCoverageWithSplit(titleWords, words, spelling, { allowPhonetic: true }) <= Math.max(2, Math.floor(titleWords.length / 2) + 1);
    });
    if (!matched) return false;
  }
  return true;
}

function softQualifierBonus(book, plan) {
  let bonus = 0;
  const titleLower = String(book.title || '').toLowerCase();
  if (plan.volumeHint && new RegExp(`\\b(?:vol(?:ume)?|part|pt|book)\\s*${plan.volumeHint}\\b`, 'i').test(titleLower)) {
    bonus += 45;
  }
  if (plan.levelHint && new RegExp(`\\b(?:class|grade|std|standard)\\s*${plan.levelHint}\\b`, 'i').test(titleLower)) {
    bonus += 45;
  }
  if (plan.languageHint && plan.isLanguageQuery) {
    const langs = bookLanguagesOf(book);
    if (langs.has(plan.languageHint)) bonus += 160;
    else if (langs.size > 0 && langs.has('eng')) bonus -= 120;
    const targetScript = LANG_TO_SCRIPT[plan.languageHint];
    if (targetScript) {
      const titleScripts = detectScripts(book.title);
      if (titleScripts.includes(targetScript)) bonus += 260;
      else if (titleScripts.length > 0) bonus -= 140;
    }
  }
  return bonus;
}

export function rankSearchResultsDetailed(books, options = {}, spelling = false) {
  const {
    title = '',
    author = '',
    subject = '',
    language = '',
    max = 10,
    minResults = 0,
    authorIntent: namesAuthor = false,
    fallbackBooks = [],
  } = options || {};

  const plan = analyzeBookQuery({
    query: author ? '' : title,
    title: author ? title : '',
    author,
    subject,
    language,
  });

  // Effective query words preserve the existing exact tokenization for plain queries,
  // while benefiting from query rewriting (fused initials, "<title> by <author>", soft qualifiers)
  // for richer queries.
  const isPlain = plan.isPlainQuery && !subject && !language;
  const effectiveTitle = isPlain ? title : (plan.titleText || title);
  const effectiveAuthor = isPlain ? author : (plan.authorText || author);
  const query = isPlain ? searchWords(title) : (plan.coreWords.length ? plan.coreWords : searchWords(effectiveTitle));
  const rawLiteralQuery = isPlain ? title : effectiveTitle;
  const authorQuery = searchWords(effectiveAuthor);
  const subjectWords = plan.subjectWords;
  const explicitLanguage = plan.explicitLanguage;
  const askedForDerivative = DERIVATIVE.test(`${title} ${author} ${subject}`) || EXAM_QUERY_EXEMPT.test(`${title} ${author} ${subject}`) || plan.askedForDerivative;
  const maxEditsAllowed = spelling ? (isPlain ? 2 : plan.maxEdits) : 2;
  const allowPhonetic = spelling && !isPlain;
  const allowTier3 = minResults > 0 || Boolean(subject || language || plan.isLanguageQuery);

  // Track whether ANY candidate matches on its own title/authors within <= 1 edit
  // (used for the obscure foreign-edition alias guard: "harry poter") and whether ANY
  // candidate matches ALL query words strictly inside its title (used to stop cross-field
  // false positives like "Fifth Chinese daughter" by Jade Snow Wong beating "Chinese jade").
  const hasStrongOwnTitleMatch = spelling && books.some(book => {
    if (!book?.title || (!askedForDerivative && DERIVATIVE.test(book.title))) return false;
    const ownWords = searchWords(book.title);
    const authors = [...(Array.isArray(book.authors) ? book.authors : [book.author]), ...(book.searchAuthors || [])].filter(Boolean);
    const authorTokens = [...new Set(authors.flatMap(candidateWords))];
    const c = coverage(query, [...ownWords, ...authorTokens], true, { allowPhonetic });
    return c <= 1 && query.length > 0 && ownWords.some(w => query.some(q => wordCost(q, w, true) <= 1));
  });
  const hasExactTitleMatch = query.length >= 2 && books.some(book => {
    if (!book?.title || (!askedForDerivative && DERIVATIVE.test(book.title))) return false;
    const w = searchWords(book.title);
    return coverage(query, w, false) === 0 && (w.length === query.length || startsWithQuery(query, w, false));
  });

  const tier1to2 = [];
  const tier3 = [];
  const usedIds = new Set();

  for (const book of books) {
    if (!book?.title) continue;
    if (!askedForDerivative && DERIVATIVE.test(book.title)) continue;
    if (subjectWords.length || explicitLanguage) {
      if (!matchesExplicitFilters(book, {
        subjectWords,
        explicitLanguage,
        titleWords: authorQuery.length ? query : [],
        authorWords: authorQuery,
      }, spelling)) continue;
    }

    const authors = [...(Array.isArray(book.authors) ? book.authors : [book.author]), ...(book.searchAuthors || [])].filter(Boolean);
    const authorTokens = [...new Set(authors.flatMap(candidateWords))];
    const stubPenalty = isAuthorlessStub(book) ? AUTHORLESS_STUB_PENALTY : (isBogusAuthor(book) ? BOGUS_AUTHOR_PENALTY : 0);
    const authorInitialHit = authorQuery.length >= 2 && authorInitialMatches(authorQuery, authors);
    const authorCost = authorQuery.length
      ? (authorInitialHit ? 0 : coverage(authorQuery, authorTokens, spelling, { allowPhonetic: true }))
      : 0;

    if (authorQuery.length && authorCost > maxEditsAllowed) continue;

    // When the search names an author (decided from the returned records),
    // that author's own works come before books about them.
    // Anthologies listing dozens of contributors are not the author's own work.
    const byNamedAuthor = namesAuthor && (Array.isArray(book.authors) ? book.authors.length : 1) <= 3
      && authors.some(name => coverage(query, candidateWords(name), false) === 0);

    const variants = [...new Set([book.title, ...(book.searchTitles || [])].filter(Boolean))];
    let best = null;
    for (const variant of variants) {
      if (!askedForDerivative && DERIVATIVE.test(variant)) continue;
      const words = searchWords(variant);
      // A year in an author's dates is not evidence for a numeric book title.
      if (query.some(word => /^\d+$/.test(word) && !words.includes(word))) continue;
      const titleCost = queryCoverageWithSplit(query, words, spelling, { allowPhonetic });
      const nameCost = coverage(query, authorTokens, spelling, { allowPhonetic });
      const mixedCost = queryCoverageWithSplit(query, [...words, ...authorTokens], spelling, { allowPhonetic });
      const edits = authorCost + (authorQuery.length ? titleCost : mixedCost);
      if (!Number.isFinite(edits) || edits > maxEditsAllowed || (!query.length && !authorQuery.length)) continue;

      const sameTitle = words.length === query.length && titleCost === 0;
      const sameAuthor = authors.some(name => searchWords(name).join(' ') === query.join(' '));
      // Title words plus the author's name: the strongest evidence for one
      // book. Lone initials ("c" in "let us c") are not evidence of an author,
      // and neither is a split needing a spelling correction.
      const titleAndAuthor = mixedCost === 0 && titleCost > 2 && nameCost > 2
        && query.some(word => [...word].length > 1 && !Number.isFinite(coverage([word], words, spelling)));
      // When an exact-title book exists ("The Remains of the Day", "Chinese jade",
      // "Peter Pan", "The Two Towers"), demote cross-field title+author splits so
      // "Is canoeing destined to remain..." by Rachel Day or "Conquista Del Pan"
      // by Peter Kropotkin never outrank the actual title!
      const excess = byNamedAuthor ? 0 : words.filter(word => !query.some(expected => wordCost(expected, word, spelling, allowPhonetic) <= 2)).length;
      const literal = !authorQuery.length && literalText(variant) === literalText(rawLiteralQuery) ? LITERAL_BONUS : 0;
      const isCorpAuthor = authors.length > 0 && authors.every(a => CORPORATE_AUTHOR.test(String(a)));
      const crossFieldDemoted = titleAndAuthor && hasExactTitleMatch && (isCorpAuthor || excess >= 2 || (words.length > query.length && !startsWithQuery(query, words, false)));
      const basis = authorQuery.length ? (authorInitialHit ? 1420 : 1200)
        : byNamedAuthor ? 1400
          : crossFieldDemoted ? 1040
            : titleAndAuthor ? 1380
              : sameAuthor && query.length > 1 ? 1350
                : sameTitle ? 1300
                  : startsWithQuery(query, words, spelling) ? 1250
                    : titleCost === 0 ? 1100
                      : nameCost === 0 ? 1150 : 1000;

      // Exact Tier-1 vs Fuzzy/Phonetic Tier-2 separation (preserving exact relative order).
      // If a record matched ONLY via an alternate/edition alias where a query word matched
      // solely via plural-s stripping (e.g. Latvian "Poters" for "poter") while another
      // record matches on its own title within <= 1 edit, treat it as a spelling-tier match
      // so the canonical book ("Harry Potter and the Philosopher's Stone") ranks #1.
      const ownTitleMatchesLiterally = query.every(q => [...searchWords(book.title), ...authorTokens].includes(q));
      const aliasMatchedByStem = variant !== book.title && !ownTitleMatchesLiterally
        && query.some(q => !words.includes(q) && words.some(w => wordCost(q, w, false) === 0));
      const effectiveEdits = aliasMatchedByStem && spelling && hasStrongOwnTitleMatch ? Math.max(1, edits) : edits;
      const tierBase = effectiveEdits === 0 ? 1000 : 500;
      const isAliasOnly = effectiveEdits > 0 && variant !== book.title && hasStrongOwnTitleMatch && spelling
        && coverage(query, [...searchWords(book.title), ...authorTokens], true, { allowPhonetic }) > 1;
      const aliasPenalty = isAliasOnly ? OBSCURE_ALIAS_PENALTY : 0;

      // Boost "<title> by <author>" when authorInitialMatches succeeded ("Mahendra Kumar Mishra" == "Mahendra K. Mishra").
      const initialBonus = authorInitialHit ? 180 : 0;
      const score = tierBase + basis + literal + initialBonus + (variant === book.title ? 30 : 0)
        - effectiveEdits * 90 - Math.min(150, excess * 12) - stubPenalty - aliasPenalty;
      if (!best || score > best.score) best = { score, edits: effectiveEdits, variant, isAliasOnly };
    }

    if (best) {
      const ownCost = coverage(query, [...searchWords(book.title), ...authorTokens], true, { allowPhonetic });
      const own = /\b(adaptation|abridged|graphic novel)\b/i.test(book.title) || ownCost === 0
        || (ownCost <= 2 && !(best.edits === 0 && latinMarks(book.title) && !latinMarks(best.variant)));
      const finalScore = best.score + popularityScore(book) + sourceOrderScore(book) + softQualifierBonus(book, plan);
      tier1to2.push({
        book: {
          ...book,
          title: own ? book.title : best.variant,
          ...(best.edits ? { searchMatch: 'spelling' } : {}),
        },
        ownTitle: book.title,
        score: finalScore,
        tier: best.edits === 0 ? 1 : 2,
      });
      const id = dedupeKey(book);
      if (id) usedIds.add(id);
      continue;
    }

    // Tier 2: Google Books cross-script / ML-corrected top-18 trust (authored, non-derivative).
    if (book.source === 'googlebooks' && Number.isInteger(book.sourceRank) && book.sourceRank < 18
      && !isAuthorlessStub(book) && (plan.nonLatin || spelling)) {
      const score = 1520 + (18 - book.sourceRank) * 8 + popularityScore(book) * 0.5 + softQualifierBonus(book, plan);
      tier1to2.push({ book: { ...book, searchMatch: 'spelling' }, ownTitle: book.title, score, tier: 2 });
      const id = dedupeKey(book);
      if (id) usedIds.add(id);
      continue;
    }

    // Tier 3 (only when requested via minResults > 0 or explicit subject/language filter / catalog).
    if (allowTier3) {
      const isCatalog = book.source === 'catalog' || String(book.bookKey || '').startsWith('v1:catalog:');
      const titleTokens = searchWords(book.title);
      const allTokens = [...new Set([...titleTokens, ...authorTokens, ...searchWords(bookSubjectsText(book))])];
      const distinctiveMatched = query.filter(q => !/^\d{4}$/.test(q) && q.length >= 4 && !GENERIC_TIER3_WORDS.has(q)
        && allTokens.some(t => phoneticOrEditCost(q, t, true) <= 1)).length;
      const matchedCount = query.filter(q => allTokens.some(t => phoneticOrEditCost(q, t, true) <= 1)).length;
      const ratio = query.length ? matchedCount / query.length : 0;
      const subPhraseHit = plan.subPhrases.some(phrase => {
        const pw = searchWords(phrase).filter(w => !/^\d{4}$/.test(w));
        return pw.length > 0 && pw.some(w => w.length >= 4 && !GENERIC_TIER3_WORDS.has(w))
          && queryCoverageWithSplit(pw, [...titleTokens, ...authorTokens], true, { allowPhonetic: true }) <= 1;
      });
      const filterOnlyMatch = (explicitLanguage || subjectWords.length) && !query.length && !authorQuery.length;
      const langQueryMatch = plan.isLanguageQuery && plan.languageHint && bookLanguagesOf(book).has(plan.languageHint);

      if (filterOnlyMatch || langQueryMatch || isCatalog || subPhraseHit || (query.length >= 2 && distinctiveMatched >= 1 && (ratio >= 0.6 || matchedCount >= 2))) {
        const subjectTitleBonus = filterOnlyMatch && subjectWords.length
          && subjectWords.every(w => titleTokens.some(t => wordCost(w, t, true) <= 1)) ? 320 : 0;
        const basis = langQueryMatch ? 2180 : filterOnlyMatch ? (1250 + subjectTitleBonus) : subPhraseHit ? 1220 : isCatalog ? 1150 : 1000 + Math.round(ratio * 200);
        const authorMatchBonus = authorQuery.length >= 2 && authorInitialMatches(authorQuery, authors) ? 260 : 0;
        const score = basis + authorMatchBonus + popularityScore(book) * (langQueryMatch ? 1 : 0.7) + sourceOrderScore(book) + softQualifierBonus(book, plan) - stubPenalty;
        tier3.push({
          book: { ...book, ...(!filterOnlyMatch && !langQueryMatch ? { searchMatch: 'related' } : {}) },
          ownTitle: book.title,
          score,
          tier: langQueryMatch ? 1 : 3,
        });
        const id = dedupeKey(book);
        if (id) usedIds.add(id);
      }
    }
  }

  const combined = [...tier1to2, ...tier3];
  combined.sort((a, b) => b.score - a.score || (b.book.editionCount || 0) - (a.book.editionCount || 0));

  // For author-browse queries ("premchand", "rabindranath tagore"), diversify Top-3
  // so duplicate phonetic-title editions ("Godan" / "Godaan") don't crowd out other works ("Kafan").
  if (namesAuthor && !authorQuery.length) {
    const seenPhoneticTitles = new Map();
    for (const entry of combined) {
      const pTitle = searchWords(entry.book.title).map(indicPhoneticKey).join(' ');
      if (!pTitle) continue;
      const prev = seenPhoneticTitles.get(pTitle) || 0;
      if (prev >= 1) entry.score -= 180 * prev;
      seenPhoneticTitles.set(pTitle, prev + 1);
    }
    combined.sort((a, b) => b.score - a.score || (b.book.editionCount || 0) - (a.book.editionCount || 0));
  }

  // Deduplication is by an authoritative identity, never by fuzzy title text.
  const seen = new Set();
  const deduped = presentTitles(combined.filter(({ book }) => {
    const key = dedupeKey(book);
    if (key && seen.has(key)) return false;
    if (key) seen.add(key);
    return true;
  }), rawLiteralQuery).map(({ book }) => book);

  const tier1to3Count = deduped.length;
  let results = deduped;

  // Tier 4 backfill (ONLY when minResults > 0 — preserves strict [] unit tests).
  // Ensure BOTH raw count >= minResults AND distinct title+author groups >= min(minResults, 12)
  // so duplicate work records never push grouped shelf cards below 12.
  const groupKeyOf = book => {
    const norm = v => String(v || '').normalize('NFKD').replace(/(\p{Script=Latin})\p{M}+/gu, '$1').normalize('NFC')
      .replace(/[\u200c\u200d]/g, '').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();
    const t = norm(book.title).replace(/^(the|an|a)\s+/, '');
    const a = (Array.isArray(book.authors) ? book.authors : [book.author]).map(norm).filter(Boolean).sort().join('|');
    return t && a ? `${t}::${a}` : '';
  };
  const seenGroups = new Set(results.map(groupKeyOf).filter(Boolean));
  const targetGroups = Math.min(minResults, 12);

  if (minResults > 0 && (results.length < minResults || seenGroups.size < targetGroups)) {
    const topAuthors = new Set();
    for (const item of results.slice(0, 3)) {
      for (const a of realAuthorsOf(item)) topAuthors.add(a.toLowerCase());
    }
    const queryStr = [rawLiteralQuery, author, subject].filter(Boolean).join(' ').trim();
    const distinctiveQueryWords = query.filter(w => [...w].length >= 4 && !/^\d{4}$/.test(w) && !GENERIC_TIER3_WORDS.has(w));
    const tier4Pool = [];

    const considerTier4 = (book, fromFallback = false) => {
      if (!book?.title) return;
      if (!askedForDerivative && DERIVATIVE.test(book.title)) return;
      const key = dedupeKey(book);
      if (key && seen.has(key)) return;
      const authors = realAuthorsOf(book);
      const authorBonus = authors.some(a => topAuthors.has(a.toLowerCase())) ? 260 : 0;
      const tokens = [...searchWords(book.title), ...authors.flatMap(candidateWords)];
      const singleWordHit = distinctiveQueryWords.some(q => tokens.some(t => phoneticOrEditCost(q, t, true) <= 1));
      const dice = queryStr ? Math.max(trigramDice(queryStr, book.title), trigramDice(queryStr, `${book.title} ${authors.join(' ')}`)) : 0;
      const sourceBonus = Number.isInteger(book.sourceRank) && book.sourceRank >= 0 ? Math.max(0, 120 - book.sourceRank * 4) : 0;
      const stubPenalty = authors.length === 0 ? 300 : 0;
      const score = 400 + authorBonus + (singleWordHit ? 220 : 0) + (dice >= 0.28 ? Math.round(dice * 180) : 0)
        + sourceBonus + (fromFallback ? 20 : 0) + popularityScore(book) * 0.4 + softQualifierBonus(book, plan) - stubPenalty;
      tier4Pool.push({ book: { ...book, searchMatch: 'related' }, score, key, gKey: groupKeyOf(book) });
    };

    for (const book of books) considerTier4(book, false);
    for (const book of fallbackBooks) considerTier4(book, true);

    tier4Pool.sort((a, b) => b.score - a.score || (b.book.editionCount || 0) - (a.book.editionCount || 0));
    for (const entry of tier4Pool) {
      if (results.length >= minResults && seenGroups.size >= targetGroups) break;
      if (entry.key && seen.has(entry.key)) continue;
      // Once raw count reached minResults, only add entries that introduce a new group.
      if (results.length >= minResults && (!entry.gKey || seenGroups.has(entry.gKey))) continue;
      if (entry.key) seen.add(entry.key);
      if (entry.gKey) seenGroups.add(entry.gKey);
      results.push(entry.book);
    }
  }

  const finalBooks = results.slice(0, Math.max(max, minResults > 0 && seenGroups.size >= targetGroups ? Math.min(results.length, max) : max));
  const closestOnly = tier1to3Count === 0 && finalBooks.length > 0;
  return { books: finalBooks, closestOnly, tier1to3Count };
}

export function rankSearchResults(books, options, spelling = false) {
  return rankSearchResultsDetailed(books, options, spelling).books;
}

// Diacritics and modifier letters used in romanised titles ("Godāna", "Goʼdān").
const latinMarks = value => /[̀-ͯʰ-˿]/.test(String(value || '').normalize('NFKD'));

// Letters' scripts, for telling a reader's-language alias from a title in
// another script ("鋼の錬金術師 1" for "Fullmetal Alchemist 1").
const SCRIPTS = ['Latin', 'Cyrillic', 'Greek', 'Arabic', 'Hebrew', 'Devanagari', 'Bengali', 'Gurmukhi', 'Gujarati', 'Oriya', 'Tamil',
  'Telugu', 'Kannada', 'Malayalam', 'Sinhala', 'Thai', 'Hangul', 'Han', 'Hiragana', 'Katakana', 'Georgian', 'Armenian', 'Ethiopic']
  .map(name => [name, new RegExp(`\\p{Script=${name}}`, 'u')]);
function scriptsOf(value) {
  const text = String(value || '');
  return new Set(SCRIPTS.filter(([, pattern]) => pattern.test(text)).map(([name]) => name));
}
const sharesScript = (left, right) => [...left].some(name => right.has(name));

// A matched title that stands in for several works with different own titles
// is a series or collective name, not each book's title.
function presentTitles(ranked, query) {
  const key = value => searchWords(value).join(' ');
  const owners = new Map();
  for (const entry of ranked) {
    if (entry.book.title === entry.ownTitle) continue;
    const alias = key(entry.book.title);
    owners.set(alias, new Set([...(owners.get(alias) || []), key(entry.ownTitle)]));
  }
  const reference = scriptsOf(query).size ? scriptsOf(query) : null;
  return ranked.map(entry => {
    if (entry.book.title === entry.ownTitle || (owners.get(key(entry.book.title))?.size || 0) < 2) return entry;
    if (!sharesScript(scriptsOf(entry.ownTitle), reference || scriptsOf(entry.book.title))) return entry;
    return { ...entry, book: { ...entry.book, title: entry.ownTitle } };
  });
}

// Decide from returned records, not from a list of names, whether a free-text
// search names an author.
export function authorIntent(books, { title, author = '' }, { minWorks = 3, majority = true } = {}) {
  const query = searchWords(title);
  if (author || !query.length || query.some(word => /^\d+$/.test(word))) return null;
  const byAuthor = new Map(), seen = new Set();
  let titled = 0;
  for (const book of books) {
    const key = book?.workId || book?.bookKey || book?.source_id;
    if (!book?.title || (key && seen.has(key))) continue;
    if (key) seen.add(key);
    if ([book.title, ...(book.searchTitles || [])].some(variant => coverage(query, searchWords(variant), false) === 0)) titled++;
    const names = [...(Array.isArray(book.authors) ? book.authors : [book.author]), ...(book.searchAuthors || [])].filter(Boolean);
    const named = new Set(names.map(candidateWords)
      .filter(words => words.length <= query.length + 3 && coverage(query, words, false) === 0).map(words => [...words].sort().join(' ')));
    for (const name of named) byAuthor.set(name, (byAuthor.get(name) || 0) + 1);
  }
  const [name, works] = [...byAuthor].sort((a, b) => b[1] - a[1])[0] || [];
  return name && works >= minWorks && (!majority || works >= titled) ? name : null;
}
