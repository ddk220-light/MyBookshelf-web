// Book query analyzer & rewriter (Phase 1 Book Search Engine).
// Pure, deterministic functions — never talks to the network or merges
// distinct book identities. Extracts ISBNs, expands fused/dotted author
// initials, splits "<title> by <author>" patterns, strips soft helper words
// into ranking boosts, builds South-Asian phonetic comparison keys, detects
// Unicode scripts, and proposes sub-phrases for mixed queries.
import { validateAndNormalize } from './isbn.js';

// Words that must NEVER be split as fused initials ("my", "us", "in", "let", etc.).
const COMMON_SHORT_WORDS = new Set([
  'my', 'us', 'in', 'on', 'of', 'to', 'by', 'for', 'the', 'and', 'but', 'nor', 'yet', 'so', 'or', 'as', 'at', 'if', 'is', 'it', 'be', 'we', 'he', 'me', 'no', 'go', 'up', 'do', 'an', 'am', 'oh', 'ok',
  'art', 'war', 'god', 'man', 'men', 'sun', 'sea', 'sky', 'old', 'new', 'big', 'red', 'one', 'two', 'six', 'ten', 'all', 'out', 'day', 'way', 'boy', 'his', 'her', 'not', 'how', 'who', 'why', 'you', 'are', 'can', 'had', 'has', 'was', 'our', 'its', 'let', 'set', 'get', 'run', 'cat', 'dog', 'hat', 'cup', 'box', 'car', 'bus', 'law', 'tax', 'eat', 'see', 'say', 'ask', 'try', 'use', 'act', 'age', 'air', 'end', 'eye', 'far', 'few', 'fun', 'key', 'map', 'mix', 'pay', 'top', 'win', 'yes', 'zoo', 'bad', 'mad', 'sad', 'ice', 'ink', 'sin', 'joy', 'lie', 'die', 'buy', 'cry', 'dry', 'fly', 'own', 'two', 'low', 'raw', 'hot', 'wet', 'fit', 'hit', 'sit', 'bit', 'cut', 'put', 'van', 'ran', 'sat', 'got', 'may', 'did', 'she', 'him', 'now', 'own', 'too', 'six', 'son', 'mom', 'dad', 'sir', 'mrs', 'ace', 'syd', 'dan', 'ana', 'raj', 'ram', 'dev', 'jai', 'sri', 'om', 'sai', 'das', 'roy', 'sen', 'ray', 'pal', 'rao', 'ali', 'kim', 'lee', 'joe', 'bob', 'sam', 'tom', 'ben', 'max', 'tim', 'jim', 'dan', 'ann', 'amy', 'eva', 'zoe', 'leo', 'ian', 'kai', 'ivy', 'ada', 'mae', 'fox', 'owl', 'ant', 'bee', 'cow', 'pig', 'pet', 'toy', 'bed', 'bag', 'pen', 'cap', 'mat', 'jar', 'pan', 'pot', 'cup', 'tea', 'pie', 'jam', 'egg', 'nut', 'oat', 'oil', 'gem', 'oak', 'elm', 'ash', 'fig', 'bay', 'dam', 'bay', 'pit', 'dot', 'web', 'net', 'app', 'pro', 'vol', 'std', 'non', 'pre', 'sub', 'per', 'via', 'mid', 'end', 'out', 'off', 'yes', 'due', 'raw', 'fix', 'fan', 'gas', 'gun', 'guy', 'kid', 'lab', 'lip', 'log', 'lot', 'mud', 'odd', 'oil', 'pad', 'pop', 'pub', 'row', 'rug', 'shy', 'spy', 'sum', 'tab', 'tag', 'tip', 'toe', 'ton', 'two', 'won', 'bar', 'bat', 'bet', 'bid', 'bow', 'bud', 'cab', 'cop', 'dig', 'dip', 'ear', 'era', 'fed', 'fin', 'fog', 'fur', 'gap', 'gym', 'hen', 'hip', 'hop', 'hug', 'jaw', 'jet', 'job', 'jog', 'kit', 'lap', 'leg', 'lid', 'mad', 'mob', 'mop', 'mug', 'nap', 'nod', 'nun', 'orb', 'ore', 'pan', 'paw', 'pea', 'peg', 'pin', 'pod', 'rag', 'rap', 'rat', 'rib', 'rid', 'rim', 'rip', 'rob', 'rod', 'rot', 'rub', 'rye', 'saw', 'sew', 'sip', 'ski', 'sob', 'spa', 'tab', 'tan', 'tap', 'tar', 'tin', 'tub', 'tug', 'urn', 'vet', 'vow', 'wax', 'wig', 'wit', 'yak', 'yam', 'yap', 'zen', 'zip',
  'mba', 'phd', 'bsc', 'msc', 'bba', 'bca', 'mca', 'llb', 'llm', 'jee', 'cat', 'mat', 'sat', 'gre', 'nda', 'cds', 'ssc', 'ibps', 'iit', 'nit', 'iim', 'pdf', 'txt', 'faq', 'diy', 'usa', 'uk', 'dna', 'rna', 'sql', 'css', 'php', 'api', 'xml', 'git', 'aws', 'ios',
  'de', 'la', 'le', 'el', 'du', 'un', 'al', 'da', 'di', 'do', 'en', 'es', 'et', 'ex', 'ha', 'hi', 'ho', 'id', 'ii', 'iv', 'ix', 'lo', 'ma', 'na', 'pa', 'pi', 're', 'si', 'st', 'ta', 'te', 'ti', 'un', 'vi', 'xi', 'yo', 'mr', 'ms', 'dr',
]);

// Known high-signal fused author initial patterns (always split when followed by a word).
const KNOWN_INITIAL_TOKENS = new Set([
  'hc', 'rd', 'rs', 'rk', 'sl', 'op', 'ac', 'bd', 'kd', 'bm', 'jk', 'jrr', 'cs', 'apj', 'grr',
  'mt', 'pl', 'eb', 'hg', 'jh', 'vs', 'sk', 'vk', 'pk', 'nk', 'ak', 'mk', 'dk', 'bk', 'gk',
  'rp', 'sp', 'kp', 'vp', 'mp', 'jp', 'sn', 'bn', 'kn', 'rn', 'dn', 'vn', 'pn', 'mn', 'sr',
  'kr', 'br', 'ar', 'cr', 'er', 'fr', 'gr', 'hr', 'jr', 'lr', 'nr', 'pr', 'tr', 'vr', 'wr',
  'ab', 'bc', 'cb', 'dc', 'ec', 'fc', 'gc', 'jc', 'kc', 'lc', 'mc', 'nc', 'pc', 'rc', 'sc',
  'tc', 'vc', 'wc', 'jd', 'ld', 'md', 'nd', 'pd', 'sd', 'td', 'vd', 'wd', 'ae', 'be', 'ce',
  'ee', 'fe', 'ge', 'je', 'ke', 'ne', 'pe', 'se', 've', 'af', 'bf', 'cf', 'df', 'ef', 'ff',
  'gf', 'hf', 'jf', 'kf', 'lf', 'mf', 'nf', 'pf', 'rf', 'sf', 'tf', 'vf', 'wf', 'ag', 'bg',
  'cg', 'dg', 'eg', 'fg', 'gg', 'jg', 'kg', 'lg', 'mg', 'ng', 'pg', 'rg', 'sg', 'tg', 'vg',
  'wg', 'ah', 'bh', 'ch', 'dh', 'eh', 'fh', 'gh', 'hh', 'kh', 'lh', 'mh', 'nh', 'ph', 'rh',
  'sh', 'th', 'vh', 'wh', 'aj', 'bj', 'cj', 'dj', 'ej', 'fj', 'gj', 'hj', 'jj', 'kj', 'lj',
  'mj', 'nj', 'pj', 'rj', 'sj', 'tj', 'vj', 'wj', 'ck', 'ek', 'fk', 'hk', 'kk', 'lk', 'tk',
  'wk', 'al', 'bl', 'cl', 'dl', 'fl', 'gl', 'hl', 'jl', 'kl', 'll', 'ml', 'nl', 'rl', 'tl',
  'vl', 'wl', 'cm', 'dm', 'em', 'fm', 'gm', 'hm', 'jm', 'km', 'lm', 'mm', 'nm', 'rm', 'sm',
  'tm', 'vm', 'wm', 'cn', 'fn', 'gn', 'hn', 'jn', 'ln', 'nn', 'tn', 'wn', 'ap', 'bp', 'cp',
  'dp', 'ep', 'fp', 'gp', 'hp', 'lp', 'np', 'pp', 'tp', 'wp', 'aq', 'bq', 'dr', 'rr', 'ds',
  'fs', 'gs', 'hs', 'js', 'ks', 'ls', 'ms', 'ns', 'ps', 'ss', 'ts', 'ws', 'at', 'bt', 'ct',
  'dt', 'et', 'ft', 'gt', 'ht', 'jt', 'kt', 'lt', 'nt', 'pt', 'rt', 'tt', 'vt', 'wt', 'av',
  'bv', 'cv', 'dv', 'ev', 'fv', 'gv', 'hv', 'jv', 'kv', 'lv', 'mv', 'nv', 'pv', 'rv', 'sv',
  'tv', 'vv', 'wv', 'aw', 'bw', 'cw', 'dw', 'ew', 'fw', 'gw', 'hw', 'jw', 'kw', 'lw', 'mw',
  'nw', 'pw', 'rw', 'sw', 'tw', 'vw', 'ww', 'ts', 'wh', 'wp', 'jl', 'jm', 'rl', 'eb', 'em',
  'dh', 'hg', 'pg', 'pk', 'gk', 'ag', 'ac', 'ap', 'al', 'rk', 'rs', 'rd', 'hc', 'bm', 'kb',
  'bs', 'hk', 'nk', 'mv', 'nv', 'pv', 'sv', 'tv', 'uv', 'kv', 'vv', 'cv', 'ss', 'ms', 'hs',
  'ts', 'ns', 'ps', 'ds', 'js', 'ks', 'ls', 'gs', 'fs', 'ws', 'bs', 'cs', 'es',
]);

// Familiar author aliases for high-frequency initial queries where upstream
// records sometimes store the full name or initials differently.
const INITIAL_AUTHOR_ALIASES = new Map([
  ['hc verma', 'H. C. Verma'],
  ['h c verma', 'H. C. Verma'],
  ['rd sharma', 'R. D. Sharma'],
  ['r d sharma', 'R. D. Sharma'],
  ['rs aggarwal', 'R. S. Aggarwal'],
  ['r s aggarwal', 'R. S. Aggarwal'],
  ['rs agarwal', 'R. S. Aggarwal'],
  ['r s agarwal', 'R. S. Aggarwal'],
  ['ac kapur', 'A. C. Kapur'],
  ['a c kapur', 'A. C. Kapur'],
  ['sl arora', 'S. L. Arora'],
  ['s l arora', 'S. L. Arora'],
  ['op tandon', 'O. P. Tandon'],
  ['o p tandon', 'O. P. Tandon'],
  ['op gauba', 'O. P. Gauba'],
  ['o p gauba', 'O. P. Gauba'],
  ['bm hegde', 'B. M. Hegde'],
  ['b m hegde', 'B. M. Hegde'],
  ['bd chaurasia', 'B. D. Chaurasia'],
  ['b d chaurasia', 'B. D. Chaurasia'],
  ['kd tripathi', 'K. D. Tripathi'],
  ['k d tripathi', 'K. D. Tripathi'],
  ['bs grewal', 'B. S. Grewal'],
  ['b s grewal', 'B. S. Grewal'],
  ['rk narayan', 'R. K. Narayan'],
  ['r k narayan', 'R. K. Narayan'],
  ['apj kalam', 'A. P. J. Abdul Kalam'],
  ['apj abdul kalam', 'A. P. J. Abdul Kalam'],
  ['dd basu', 'D. D. Basu'],
  ['d d basu', 'D. D. Basu'],
  ['jk rowling', 'J. K. Rowling'],
  ['jrr tolkien', 'J. R. R. Tolkien'],
  ['cs lewis', 'C. S. Lewis'],
  ['grr martin', 'George R. R. Martin'],
  ['m laxmikanth', 'M. Laxmikanth'],
  ['m laxmikant', 'M. Laxmikanth'],
  ['mt vasudevan nair', 'M. T. Vasudevan Nair'],
  ['sl bhyrappa', 'S. L. Bhyrappa'],
  ['pl deshpande', 'P. L. Deshpande'],
]);

// Language names & ISO-639-1 -> ISO-639-2/3 mapping.
export const LANGUAGE_CODES = new Map([
  ['en', 'eng'], ['eng', 'eng'], ['english', 'eng'],
  ['hi', 'hin'], ['hin', 'hin'], ['hindi', 'hin'],
  ['ta', 'tam'], ['tam', 'tam'], ['tamil', 'tam'],
  ['mr', 'mar'], ['mar', 'mar'], ['marathi', 'mar'],
  ['bn', 'ben'], ['ben', 'ben'], ['bengali', 'ben'], ['bangla', 'ben'],
  ['te', 'tel'], ['tel', 'tel'], ['telugu', 'tel'],
  ['ml', 'mal'], ['mal', 'mal'], ['malayalam', 'mal'],
  ['kn', 'kan'], ['kan', 'kan'], ['kannada', 'kan'],
  ['gu', 'guj'], ['guj', 'guj'], ['gujarati', 'guj'],
  ['or', 'ori'], ['ori', 'ori'], ['odia', 'ori'], ['oriya', 'ori'],
  ['pa', 'pan'], ['pan', 'pan'], ['punjabi', 'pan'],
  ['as', 'asm'], ['asm', 'asm'], ['assamese', 'asm'],
  ['sa', 'san'], ['san', 'san'], ['sanskrit', 'san'],
  ['ur', 'urd'], ['urd', 'urd'], ['urdu', 'urd'],
  ['es', 'spa'], ['spa', 'spa'], ['spanish', 'spa'],
  ['ja', 'jpn'], ['jpn', 'jpn'], ['japanese', 'jpn'],
  ['th', 'tha'], ['tha', 'tha'], ['thai', 'tha'],
  ['fr', 'fre'], ['fre', 'fre'], ['fra', 'fre'], ['french', 'fre'],
]);

export const ISO3_TO_ISO1 = Object.freeze({
  eng: 'en', hin: 'hi', tam: 'ta', mar: 'mr', ben: 'bn', tel: 'te', mal: 'ml',
  kan: 'kn', guj: 'gu', ori: 'or', pan: 'pa', asm: 'as', san: 'sa', urd: 'ur',
  spa: 'es', jpn: 'ja', tha: 'th', fre: 'fr',
});

export const SUPPORTED_LANGUAGES = Object.freeze(new Set(Object.keys(ISO3_TO_ISO1)));

// Helper/format/exam words that act as soft ranking boosts instead of mandatory title words.
// NOTE: "book"/"books"/"novel"/"novels" are only stripped when trailing on 3+ word or
// "<author> books" style queries so titles like "The Book Thief" are preserved intact!
const SOFT_FORMAT_WORDS = new Set([
  'textbook', 'textbooks', 'pdf', 'ebook', 'hardcover', 'paperback',
  'edition', 'ed', 'copy', 'download', 'free', 'online', 'read', 'latest', 'new', 'revised', 'related',
  'cengage', 'cenage', 'pearson', 'mcgraw', 'wiley', 'springer', 'oxford', 'cambridge', 'schand', 'arihant', 'learning', 'publishing', 'publications', 'press',
]);
const TRAILING_FORMAT_WORDS = new Set(['book', 'books', 'novel', 'novels', 'ebooks']);

// Known "by" titles that must NOT be split as "<title> by <author>".
const KEEP_BY_TITLES = new Set([
  'stand by me', 'stop by me', 'side by side', 'day by day', 'one by one', 'step by step', 'little by little',
  'bit by bit', 'word by word', 'year by year', 'death by black hole', 'death by meeting', 'death by design',
  'guided by voices', 'driven by data', 'saved by the bell', 'built by hand', 'caught by the river',
  'touched by fire', 'marked by fire', 'divided by zero', 'bound by honor', 'kissed by fire', 'struck by lightning',
  'loved by you', 'lost by design', 'saved by grace', 'taken by storm', 'torn by fire', 'born by the river',
  'raised by wolves', 'raised by a village', 'raised by dragons', 'sworn by the sword', 'stand by you', 'stand by your man',
  'pass by me', 'walk by me', 'drop by drop', 'page by page', 'line by line', 'piece by piece', 'inch by inch',
  'hand by hand', 'play by play', 'blow by blow', 'face by face', 'week by week', 'month by month',
]);

const STOP_WORDS = new Set(['a', 'an', 'the', 'and', 'of', 'to', 'in', 'on', 'for', 'by', 'with', 'dr', 'prof', 'mr', 'mrs', 'ms', 'shri', 'sri']);

const SCRIPT_PATTERNS = [
  ['Devanagari', /\p{Script=Devanagari}/u],
  ['Tamil', /\p{Script=Tamil}/u],
  ['Bengali', /\p{Script=Bengali}/u],
  ['Telugu', /\p{Script=Telugu}/u],
  ['Malayalam', /\p{Script=Malayalam}/u],
  ['Kannada', /\p{Script=Kannada}/u],
  ['Gujarati', /\p{Script=Gujarati}/u],
  ['Oriya', /\p{Script=Oriya}/u],
  ['Gurmukhi', /\p{Script=Gurmukhi}/u],
  ['Thai', /\p{Script=Thai}/u],
  ['Arabic', /\p{Script=Arabic}/u],
  ['Han', /\p{Script=Han}/u],
  ['Hiragana', /\p{Script=Hiragana}/u],
  ['Katakana', /\p{Script=Katakana}/u],
  ['Hangul', /\p{Script=Hangul}/u],
  ['Cyrillic', /\p{Script=Cyrillic}/u],
  ['Greek', /\p{Script=Greek}/u],
  ['Latin', /\p{Script=Latin}/u],
];

export function normalizeLanguageCode(value) {
  if (!value) return null;
  const key = String(value).trim().toLowerCase();
  return LANGUAGE_CODES.get(key) || null;
}

export function detectScripts(value) {
  const text = String(value || '');
  return SCRIPT_PATTERNS.filter(([, re]) => re.test(text)).map(([name]) => name);
}

export function hasNonLatinScript(value) {
  return detectScripts(value).some(name => name !== 'Latin');
}

export function tokenizeRaw(value) {
  return String(value || '')
    .normalize('NFKD')
    .replace(/(\p{Script=Latin})\p{M}+/gu, '$1')
    .normalize('NFC')
    .toLowerCase()
    .replace(/['’‘“”"]/g, '')
    .match(/[\p{L}\p{M}\p{N}]+/gu) || [];
}

/**
 * Deterministic ~40-line South-Asian phonetic skeleton for Latin words.
 * Collapses common Indian Romanization differences so:
 *   "chinamalai" == "chinnamalai"
 *   "aggarwal" == "agarwal" == "agrawal"
 *   "subramaniya" == "subramania" == "subramanya"
 *   "siva" == "shiva"
 *   "kosh" == "kosa"
 *   "brajbhasha" == "brajabhasha"
 *   "krishna" == "krushna"
 *   "maadhorubaagan" == "mathorubagan"
 *   "youg" == "yog", "yoge" == "yog"
 * Short (< 4 char) and non-Latin tokens are returned as-is.
 */
export function indicPhoneticKey(word) {
  const raw = String(word || '').normalize('NFKD').replace(/(\p{Script=Latin})\p{M}+/gu, '$1').toLowerCase().trim();
  if (!raw || !/^[a-z]+$/.test(raw) || raw.length < 3) return raw;
  let s = raw;
  // Trailing silent -e after consonant ("yoge" -> "yog"), trailing -a after Indic consonant clusters ("kosa" -> "kos", "braja" -> "braj")
  s = s.replace(/vraj/g, 'braj');
  // Aspirates & common Indic Roman consonant substitutions
  s = s.replace(/ph/g, 'f')
    .replace(/sh/g, 's')
    .replace(/ch/g, 'c')
    .replace(/bh/g, 'b')
    .replace(/dh/g, 'd')
    .replace(/th/g, 't')
    .replace(/gh/g, 'g')
    .replace(/kh/g, 'k')
    .replace(/zh/g, 'l')
    .replace(/w/g, 'v')
    .replace(/z/g, 'j')
    .replace(/q/g, 'k')
    .replace(/x/g, 'ks');
  // Normalize Indic vowel spellings
  s = s.replace(/ee/g, 'i')
    .replace(/oo/g, 'u')
    .replace(/ou|au/g, 'o')
    .replace(/ai|ei/g, 'e')
    .replace(/aa/g, 'a')
    .replace(/([bcdfgjklmnpqrstvwxz])r[iu](?=[bcdfgjklmnpqrstvwxz]|$)/g, '$1r')
    .replace(/iya|ia|ya/g, 'ia');
  // Collapse doubled letters ("nn"->"n", "gg"->"g", "ss"->"s")
  s = s.replace(/(.)\1+/g, '$1');
  // Soften schwa/vowel differences in long words (>= 5 chars): "aggarwal"/"agrawal", "brajbhasha"/"brajabhasha", "ratnavali"/"ratanavali"
  if (s.length >= 5) {
    s = s.replace(/a(?=[bcdfgjklmnpqrstvwxz]{1,2}[aeiou])/g, '');
  }
  // Remove trailing silent 'a' or 'e' on longer Indic names ("kosa"->"kos" == "kosh", "yoge"->"yog")
  if (s.length >= 4) s = s.replace(/[ae]$/, '');
  return s;
}

/**
 * Normalizes fused or dotted author initials when appropriate.
 * Example: "Hc verma" -> { text: "H. C. Verma", changed: true, likelyAuthor: true }
 *          "R.D.Sharma" -> { text: "R. D. Sharma", changed: true, likelyAuthor: true }
 *          "Stand by me" -> { text: "Stand by me", changed: false, likelyAuthor: false }
 */
export function expandInitials(input) {
  const original = String(input || '').trim().replace(/\s+/g, ' ');
  if (!original) return { text: '', changed: false, likelyAuthor: false };

  // Check exact known author alias table first (full query or leading 2-3 words).
  const normKey = tokenizeRaw(original).join(' ');
  if (INITIAL_AUTHOR_ALIASES.has(normKey)) {
    const alias = INITIAL_AUTHOR_ALIASES.get(normKey);
    return { text: alias, changed: alias.toLowerCase() !== original.toLowerCase(), likelyAuthor: true };
  }

  // Dotted initials glued to surname: "R.D.Sharma" or "H.C.Verma" or "A.P.J.Abdul Kalam"
  const unglued = original
    .replace(/\b([A-Za-z])\.\s*([A-Za-z])\.\s*([A-Za-z])\.\s*([A-Za-z]{2,})/g, '$1. $2. $3. $4')
    .replace(/\b([A-Za-z])\.\s*([A-Za-z])\.\s*([A-Za-z]{2,})/g, '$1. $2. $3')
    .replace(/\b([A-Za-z])\.([A-Za-z]{2,})/g, '$1. $2');
  if (unglued !== original) {
    return { text: unglued.replace(/\s+/g, ' ').trim(), changed: true, likelyAuthor: true };
  }

  // Fused 2-3 letter consonant/initial prefix before a surname word: "Hc verma", "AC Kapur", "bm hegde", "hc verma class 11 physics"
  const parts = original.split(' ');
  if (parts.length >= 2) {
    const first = parts[0].replace(/\.$/, '');
    const firstLower = first.toLowerCase();
    const rest = parts.slice(1);
    const secondLower = rest[0].toLowerCase().replace(/[^a-z]/g, '');
    const isVowelFreeOrKnown = /^[a-z]{2,3}$/.test(firstLower)
      && !COMMON_SHORT_WORDS.has(firstLower)
      && (/^[bcdfghjklmnpqrstvwxz]{2,3}$/.test(firstLower) || KNOWN_INITIAL_TOKENS.has(firstLower));
    if (isVowelFreeOrKnown && secondLower.length >= 3 && !/^(and|the|for|with|from|into|over|under|class|part|vol|book|note|notes|pdf)$/i.test(secondLower)) {
      const leadAlias = INITIAL_AUTHOR_ALIASES.get(`${firstLower} ${secondLower}`);
      const expanded = leadAlias && rest.length >= 1
        ? `${leadAlias}${rest.length > 1 ? ' ' + rest.slice(1).join(' ') : ''}`
        : `${first.toUpperCase().split('').join('. ')}. ${rest.join(' ')}`;
      return { text: expanded, changed: true, likelyAuthor: parts.length <= 3 };
    }
    // Already spaced initials like "R K Narayan" or "H C Verma"
    if (/^[a-z]\.?$/i.test(parts[0]) && /^[a-z]\.?$/i.test(parts[1]) && parts.length >= 3 && parts.length <= 4) {
      return { text: original, changed: false, likelyAuthor: true };
    }
  }

  return { text: original, changed: false, likelyAuthor: false };
}

/**
 * Extracts an embedded valid ISBN-10 or ISBN-13 from free text.
 */
export function extractEmbeddedIsbn(input) {
  const raw = String(input || '').trim();
  if (!raw) return { isbn13: null, pure: false };
  const strippedPrefix = raw.replace(/^isbn(?:-1[03])?[:\s#-]*/i, '').trim();
  if (/^[\dXx\s-]{10,20}$/.test(strippedPrefix)) {
    const normalized = validateAndNormalize(strippedPrefix);
    if (normalized) return { isbn13: normalized, pure: true };
  }
  const match = raw.match(/\b(?:97[89][\s-]*\d(?:[\s-]*\d){9}|\d(?:[\s-]*\d){8}[\s-]*[\dXx])\b/);
  if (match) {
    const normalized = validateAndNormalize(match[0]);
    if (normalized) return { isbn13: normalized, pure: false };
  }
  return { isbn13: null, pure: false };
}

/**
 * Splits "<title> by <author>" when clearly a bibliographic phrasing,
 * without mangling real titles like "Stand by me" or "Side by side".
 */
function splitTitleByAuthor(rawText) {
  const clean = String(rawText || '').trim().replace(/\s+/g, ' ');
  const lower = tokenizeRaw(clean).join(' ');
  if (KEEP_BY_TITLES.has(lower)) return null;
  const match = /^(.{3,120}?)\s+by\s+([A-Za-z.\s]{3,80})$/i.exec(clean);
  if (!match) return null;
  const left = match[1].trim();
  const right = match[2].trim();
  const leftWords = tokenizeRaw(left);
  const rightWords = tokenizeRaw(right);
  // Require at least 1 meaningful word on left and 1-4 words on right (author name),
  // avoiding "by me", "by you", "by itself", "by the sea".
  if (!leftWords.length || !rightWords.length || rightWords.length > 5) return null;
  if (/^(me|you|him|her|us|them|itself|myself|yourself|the|a|an|hand|heart|chance|accident|design|default|force|law|nature|time|night|day|fire|water|sea|river)$/i.test(rightWords[0])) {
    return null;
  }
  return { title: left, author: right };
}

/**
 * Full BookQueryPlan used by workDiscovery, localBooksIndex, googleBooks, and searchRelevance.
 */
export function analyzeBookQuery(input = {}) {
  const rawQuery = typeof input === 'string' ? input.trim().replace(/\s+/g, ' ') : String(input.query || '').trim().replace(/\s+/g, ' ');
  const rawTitle = typeof input === 'string' ? '' : String(input.title || '').trim().replace(/\s+/g, ' ');
  const rawAuthor = typeof input === 'string' ? '' : String(input.author || '').trim().replace(/\s+/g, ' ');
  const rawSubject = typeof input === 'string' ? '' : String(input.subject || '').trim().replace(/\s+/g, ' ');
  const rawIsbn = typeof input === 'string' ? '' : String(input.isbn || '').trim();
  const explicitLanguage = typeof input === 'string' ? null : normalizeLanguageCode(input.language);

  const hasExplicitFilters = Boolean(rawTitle || rawAuthor || rawSubject || rawIsbn || explicitLanguage);
  const embedded = rawIsbn ? { isbn13: validateAndNormalize(rawIsbn), pure: !rawQuery && !rawTitle && !rawAuthor && !rawSubject && !explicitLanguage }
    : extractEmbeddedIsbn(rawQuery || rawTitle);

  // Split "<title> by <author>" when no explicit author filter was given.
  const bySplit = !rawAuthor && !rawTitle ? splitTitleByAuthor(rawQuery) : null;
  // Clean citation noise: curly quotes, possessive author ("Author's Title"), trailing publisher after comma.
  let workingQuery = bySplit ? bySplit.title : rawQuery;
  let workingAuthor = rawAuthor || bySplit?.author || '';

  // Detect citation-style query: Author Name, "Book Title" 9th Edition, Publisher
  const quotedTitle = /[“"']([^“”"']{4,120})[”"']/.exec(workingQuery);
  const citationSubPhrases = [];
  if (quotedTitle && workingQuery.includes(',')) {
    const inside = quotedTitle[1].replace(/[–—]/g, ' ').replace(/\s+/g, ' ').trim();
    const beforeQuote = workingQuery.slice(0, quotedTitle.index).replace(/[,;:\s]+$/, '').trim();
    if (inside) citationSubPhrases.push(inside);
    if (beforeQuote && tokenizeRaw(beforeQuote).length >= 2 && tokenizeRaw(beforeQuote).length <= 4) {
      if (!workingAuthor) workingAuthor = beforeQuote;
      citationSubPhrases.push(beforeQuote);
    }
    workingQuery = inside;
  }

  // Detect "<Author>'s <Title>" phrasing (e.g. "Kalki's Parthiban Kanavu",
  // "R. K. Narayan's Malgudi Days", "Shakespeare's Hamlet") so the clean title
  // is searched as a high-signal sub-phrase while keeping real possessive titles
  // like "Gulliver's Travels" or "Charlotte's Web" intact.
  const POSSESSIVE_TITLE_NOUNS = /^(?:travels|web|stone|tale|tales|guide|world|game|curse|lot|anatomy|room|choice|war|child|children|son|daughter|wife|husband|diary|secret|island|adventures|return|revenge|way|life|death|dream|voice|eyes|heart|hand|house|home|book|list|club|girl|boy|man|woman|king|queen)$/i;
  const possMatch = /^([A-Z][\p{L}.]+(?:\s+[A-Z][\p{L}.]+){0,2})['’]s\s+([\p{L}\p{N}][\p{L}\p{N}\s:'’=-]{2,100})$/u.exec(workingQuery);
  if (possMatch) {
    const afterPoss = possMatch[2].replace(/\s*[=?]+\s*$/, '').trim();
    const afterTokens = tokenizeRaw(afterPoss);
    if (afterTokens.length >= 2 || (afterTokens.length === 1 && !POSSESSIVE_TITLE_NOUNS.test(afterTokens[0]))) {
      citationSubPhrases.push(afterPoss);
    }
  }

  // Strip possessive "'s" / "’s" on author names ("Bamandev Chakraborty's Ucchatara Bangla Byakaran")
  workingQuery = workingQuery
    .replace(/\b(\p{L}{3,})['’]s\b/gu, '$1')
    .replace(/\b(\d+)\s+(st|nd|rd|th)\b/gi, '$1$2')
    .replace(/[“”"]/g, ' ')
    .replace(/[–—]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  // Extract inline "in <language>" phrasing (e.g. "wings of fire in tamil").
  let languageHint = explicitLanguage;
  const inLangMatch = /\bin\s+(english|hindi|tamil|marathi|bengali|bangla|telugu|malayalam|kannada|gujarati|odia|oriya|punjabi|assamese|sanskrit|urdu|spanish|japanese|thai|french)\b/i.exec(workingQuery);
  if (inLangMatch) {
    languageHint ||= normalizeLanguageCode(inLangMatch[1]);
    workingQuery = workingQuery.replace(inLangMatch[0], ' ').replace(/\s+/g, ' ').trim();
  }

  // Extract volume/class/grade/edition hints.
  let volumeHint = null;
  let levelHint = null;
  const qualifiers = [];
  const classMatch = /\b(?:class|grade|std|standard)\s*(\d{1,2})\b/i.exec(workingQuery);
  if (classMatch) {
    levelHint = Number(classMatch[1]);
    qualifiers.push(classMatch[0]);
  }
  const volMatch = /\b(?:vol(?:ume)?|part|pt|book)\s*(\d{1,2}|[ivx]{1,4})\b/i.exec(workingQuery);
  if (volMatch) {
    volumeHint = volMatch[1];
    qualifiers.push(volMatch[0]);
  }
  const edMatch = /\b(\d+(?:st|nd|rd|th))\s*(?:edition|ed)\b/i.exec(workingQuery);
  if (edMatch) qualifiers.push(edMatch[0]);

  // Expand fused or dotted author initials (e.g. "Hc verma" -> "H. C. Verma").
  const initQ = expandInitials(workingQuery);
  const initA = workingAuthor ? expandInitials(workingAuthor) : { text: '', changed: false, likelyAuthor: false };

  const expandedQuery = initQ.text;
  const expandedAuthor = initA.text;
  const combinedSource = [expandedQuery, rawTitle, expandedAuthor, rawSubject].filter(Boolean).join(' ');
  const scripts = detectScripts(combinedSource);
  const nonLatin = scripts.some(name => name !== 'Latin');

  // Map pure non-Latin scripts to their most useful language hint when none was given.
  if (!languageHint && nonLatin) {
    if (scripts.includes('Thai')) languageHint = 'tha';
    else if (scripts.includes('Tamil')) languageHint = 'tam';
    else if (scripts.includes('Bengali')) languageHint = 'ben';
    else if (scripts.includes('Gujarati')) languageHint = 'guj';
    else if (scripts.includes('Kannada')) languageHint = 'kan';
    else if (scripts.includes('Malayalam')) languageHint = 'mal';
    else if (scripts.includes('Telugu')) languageHint = 'tel';
    else if (scripts.includes('Oriya')) languageHint = 'ori';
    else if (scripts.includes('Gurmukhi')) languageHint = 'pan';
    else if (scripts.includes('Devanagari')) languageHint = 'hin';
  }

  // Tokenize raw vs stripped core words.
  const allTokens = tokenizeRaw(rawTitle || workingQuery).filter(w => !STOP_WORDS.has(w));
  const strippedTokens = [];
  let strippedLang = null;
  for (let i = 0; i < allTokens.length; i++) {
    const w = allTokens[i];
    if (SOFT_FORMAT_WORDS.has(w)) { qualifiers.push(w); continue; }
    // Only strip trailing "book"/"books"/"novel"/"novels" on 3+ word queries or plural
    // "<author> books" queries — never strip "book" from "book thief"!
    if (i === allTokens.length - 1 && TRAILING_FORMAT_WORDS.has(w)
      && (allTokens.length >= 3 || (allTokens.length === 2 && /^(books|novels|ebooks)$/i.test(w)))) {
      qualifiers.push(w);
      continue;
    }
    if (/^(?:class|grade|std|standard|vol|volume|part|pt|edition|ed)$/.test(w)) { continue; }
    if (/^\d{1,2}(?:st|nd|rd|th)?$/.test(w) && (levelHint !== null || volumeHint !== null || edMatch !== null)) { continue; }
    if (allTokens.length >= 2 && i === allTokens.length - 1
      && /^(?:hindi|tamil|marathi|bengali|bangla|telugu|malayalam|kannada|gujarati|odia|oriya|punjabi|assamese|sanskrit|urdu|english|spanish|japanese|thai)$/.test(w)) {
      strippedLang ||= normalizeLanguageCode(w);
      continue;
    }
    strippedTokens.push(w);
  }
  // Never leave coreWords empty when user literally typed "Kannada" or "Book".
  const coreWords = [...new Set(strippedTokens.length ? strippedTokens : allTokens)];
  if (!languageHint && strippedLang && allTokens.length >= 3) languageHint = strippedLang;

  // Treat a query as a pure language browse ONLY when an explicit language filter
  // was passed (without text terms) OR when phrased like "books in <language>".
  // Bare queries like "English", "Kannada", "hindi", "marathi", "odia", "bengali",
  // "Assamese", or "Assamese literature" MUST remain normal title/subject searches!
  const isLanguageQuery = Boolean(
    (explicitLanguage && !rawQuery && !rawTitle && !rawAuthor && !rawSubject)
    || /\b(?:books?|novels?|stories|literature)\s+in\s+(english|hindi|tamil|marathi|bengali|bangla|telugu|malayalam|kannada|gujarati|odia|oriya|punjabi|assamese|sanskrit|urdu|spanish|japanese|thai|french)\b/i.test(rawQuery),
  );

  // Build sub-phrases for 3+ word mixed queries, citations, and mixed Latin + non-Latin queries.
  const subPhrases = [...citationSubPhrases];
  if (nonLatin && scripts.includes('Latin')) {
    const latinRuns = (rawQuery.match(/[A-Za-z][A-Za-z\s'-]{2,}/g) || []).map(s => s.trim()).filter(s => s.length >= 3);
    subPhrases.push(...latinRuns);
  }
  if (bySplit) {
    subPhrases.push(bySplit.title);
  }
  // Year-stripped recovery sub-phrase (e.g. "Polk county directories 2021", "பார்த்தசாரதி 1988").
  const noYear = workingQuery.replace(/\b(1[5-9]\d{2}|20\d{2})\b/g, ' ').replace(/\s+/g, ' ').trim();
  if (noYear && noYear !== workingQuery && tokenizeRaw(noYear).length >= 1) {
    subPhrases.push(noYear);
  }
  // Compound-joined pair for 2-word Indic titles ("Sati Geeta" -> "satigeeta", "Vibha Vilas" -> "vibhavilas").
  if (coreWords.length === 2 && coreWords.every(w => /^[a-z]{3,}$/.test(w)) && !initQ.likelyAuthor) {
    subPhrases.push(coreWords.join(''));
  }
  if (coreWords.length >= 3 && !rawTitle && !rawAuthor) {
    if (coreWords.length === 4) {
      subPhrases.push(coreWords.slice(2).join(' '), coreWords.slice(0, 2).join(' '));
    } else if (coreWords.length === 3) {
      subPhrases.push(coreWords.slice(0, 2).join(' '), coreWords.slice(1).join(' '));
    } else {
      subPhrases.push(coreWords.slice(0, 3).join(' '), coreWords.slice(-2).join(' '));
    }
  }

  const authorWords = [...new Set(tokenizeRaw(expandedAuthor || rawAuthor).filter(w => !STOP_WORDS.has(w)))];
  const subjectWords = [...new Set(tokenizeRaw(rawSubject).filter(w => !STOP_WORDS.has(w)))];
  const phoneticCore = coreWords.map(indicPhoneticKey);
  const effectiveTextQuery = [expandedQuery, rawTitle, rawSubject].filter(Boolean).join(' ').trim();
  const normalizedForUpstream = [
    (initQ.changed || qualifiers.length > 0) ? (strippedTokens.length ? (initQ.changed ? expandedQuery : strippedTokens.join(' ')) : expandedQuery) : rawQuery,
  ].filter(Boolean).join(' ').trim();

  // Dynamic edit budget scaled smoothly to query length.
  const coreCharCount = coreWords.reduce((sum, w) => sum + [...w].length, 0);
  const maxEdits = Math.min(5, Math.max(2, Math.floor(coreCharCount / 7)));

  // Determine whether the user asked explicitly for derivative/study/solution material.
  const askedForDerivative = /\b(summary|summaries|study guide|analysis of|workbook|exam prep|test prep|sparknotes|cliffs ?notes|classicnotes|gradesaver|solution|solutions|answer key|solved papers?|question bank|notes|key)\b/i.test(`${rawQuery} ${rawTitle} ${rawSubject}`);

  return {
    rawQuery,
    rawTitle,
    rawAuthor,
    rawSubject,
    rawIsbn,
    isbn13: embedded.isbn13,
    isPureIsbn: embedded.pure,
    hasExplicitFilters,
    explicitLanguage,
    languageHint,
    volumeHint,
    levelHint,
    qualifiers: [...new Set(qualifiers)],
    bySplit,
    titleText: rawTitle || (bySplit ? bySplit.title : workingQuery),
    authorText: expandedAuthor || rawAuthor,
    subjectText: rawSubject,
    expandedQuery,
    initialsExpanded: initQ.changed || initA.changed,
    likelyAuthorQuery: Boolean(initQ.likelyAuthor && !rawTitle && !bySplit),
    normalizedForUpstream: normalizedForUpstream || effectiveTextQuery,
    coreWords,
    allWords: allTokens,
    authorWords,
    subjectWords,
    phoneticCore,
    subPhrases: [...new Set(subPhrases)].slice(0, 2),
    scripts,
    nonLatin,
    isLanguageQuery,
    isSubjectQuery: Boolean(rawSubject && !rawTitle && !rawQuery),
    maxEdits,
    askedForDerivative,
    // Keep original plain query flag so existing 52 offline fixtures replay identically.
    isPlainQuery: !hasExplicitFilters && !bySplit && !quotedTitle && !initQ.changed && qualifiers.length === 0 && !isLanguageQuery && !inLangMatch && !(nonLatin && scripts.includes('Latin')),
  };
}
