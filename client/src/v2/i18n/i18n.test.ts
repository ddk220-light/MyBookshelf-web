import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  LANGUAGE_STORAGE_KEY, addressWithoutLanguage, approvedLanguages, currentLanguage, currentMessages, draftsVisible,
  languageFromAddress, offeredLanguages, previewHost, readLanguage, resetLanguageForTests, setLanguage, startLanguage, writeLanguage,
} from './index';
import { holdingsLabel } from '../holdings';
import { en, type Messages } from './en';
import { hi } from './hi';
import { ta } from './ta';
import { te } from './te';
import { bn } from './bn';
import { mr } from './mr';
import ledger from './review.json';

class MemoryStorage {
  values = new Map<string, string>();
  getItem(key: string) { return this.values.get(key) ?? null; }
  setItem(key: string, value: string) { this.values.set(key, value); }
  removeItem(key: string) { this.values.delete(key); }
}
const broken = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); }, removeItem: () => undefined };

/** Every leaf of a catalog as [dotted key, value]. */
function leaves(catalog: object, prefix = ''): Array<[string, unknown]> {
  return Object.entries(catalog).flatMap(([key, value]) => value && typeof value === 'object'
    ? leaves(value, prefix + key + '.') : [[prefix + key, value] as [string, unknown]]);
}
/** A string from a leaf: functions are called with sample arguments of the right kind. */
function sample(value: unknown, args: unknown[]): string {
  return typeof value === 'function' ? String((value as (...a: unknown[]) => unknown)(...args)) : String(value);
}
const SAMPLE_ARGS: Record<string, unknown[]> = {
  'shelf.entryLabel': [{ title: 'The Martian', author: 'Andy Weir', mine: true, library: 'Anna Centenary Library', status: 'found', suggested: false }],
  'home.resultsAnnouncement': [12, 'Anna Centenary Library', false, true],
  'answer.checkingDescription': [true],
  'account.mergeQuestion': [3, 'reader@example.test'],
  'reviews.outOfFive': ['4.5'],
  'reviews.listSummary': ['4.5', 12],
  'reviews.starsLabel': ['4.5'],
  'reviews.borrowedLabel': ['Anna Centenary Library'],
  'reviews.borrowedVia': ['Anna Centenary Library'],
  'reviews.editionIsbn': ['9788173711466'],
  'reviews.seeReaderReviews': ['Meenakshi R.', 2],
  'reviews.filteredByReader': ['Meenakshi R.'],
};
const argsFor = (key: string, value: unknown) => SAMPLE_ARGS[key]
  || Array.from({ length: typeof value === 'function' ? value.length : 0 }, (_, index) => index === 0 ? 3 : index === 1 ? 7 : 'Chennai');

const at = (catalog: Messages, key: string) => key.split('.').reduce<unknown>((node, part) => (node as Record<string, unknown>)[part], catalog);

function setAddress(search: string) {
  window.history.replaceState(null, '', '/' + search);
}

beforeEach(() => { resetLanguageForTests(true); setAddress(''); sessionStorage.clear(); });
afterEach(() => { resetLanguageForTests(false); document.documentElement.lang = 'en'; });

describe('the stored choice', () => {
  it('round-trips, and a damaged or blocked store reads as no choice', () => {
    const storage = new MemoryStorage();
    expect(readLanguage(storage)).toBeNull();
    expect(writeLanguage('ta', storage)).toBe(true);
    expect(storage.getItem(LANGUAGE_STORAGE_KEY)).toBe('ta');
    expect(readLanguage(storage)).toBe('ta');
    storage.setItem(LANGUAGE_STORAGE_KEY, 'tamil');
    expect(readLanguage(storage)).toBeNull();
    expect(readLanguage(broken)).toBeNull();
    expect(writeLanguage('hi', broken)).toBe(false);
    expect(readLanguage(null)).toBeNull();
  });
});

describe('the address', () => {
  it('reads ?lang=en, ?lang=ta, ?lang=hi, ?lang=te, ?lang=bn and ?lang=mr only', () => {
    expect(languageFromAddress('?lang=ta')).toBe('ta');
    expect(languageFromAddress('?q=1&lang=HI')).toBe('hi');
    expect(languageFromAddress('?lang=te')).toBe('te');
    expect(languageFromAddress('?lang=bn')).toBe('bn');
    expect(languageFromAddress('?lang=mr')).toBe('mr');
    expect(languageFromAddress('?lang=en')).toBe('en');
    expect(languageFromAddress('?lang=fr')).toBeNull();
    expect(languageFromAddress('?lang=')).toBeNull();
    expect(languageFromAddress('')).toBeNull();
  });

  it('takes ?lang= and ?lang-preview out and keeps everything else', () => {
    expect(addressWithoutLanguage('https://example.test/?lang=ta&q=1#top')).toBe('/?q=1#top');
    expect(addressWithoutLanguage('https://example.test/app/books/x?lang-preview&lang=hi')).toBe('/app/books/x');
    expect(addressWithoutLanguage('https://example.test/?q=1')).toBeNull();
  });
});

describe('the release gate', () => {
  it('offers a language in production only when the ledger approves it', () => {
    expect(approvedLanguages({})).toEqual(['en']);
    expect(approvedLanguages({ ta: { approved: false }, hi: { approved: false } })).toEqual(['en']);
    expect(approvedLanguages({ ta: { approved: true } })).toEqual(['en', 'ta']);
    // Only a real true counts.
    expect(approvedLanguages({ ta: { approved: 'true' }, hi: { approved: 1 } })).toEqual(['en']);
  });

  it('keeps one approved field per language in the ledger', () => {
    for (const lang of ['ta', 'hi', 'te', 'bn', 'mr'] as const) expect(typeof ledger.languages[lang].approved).toBe('boolean');
  });

  it('shows drafts on a dev server, a preview build, with the build flag, or ?lang-preview on a preview host', () => {
    const production = { DEV: false, VITE_DEPLOYMENT_ENV: 'production' };
    expect(draftsVisible({ DEV: true }, null)).toBe(true);
    expect(draftsVisible({ DEV: false, VITE_DEPLOYMENT_ENV: 'preview' }, null)).toBe(true);
    expect(draftsVisible({ DEV: false, VITE_SHOW_DRAFT_LANGUAGES: '1' }, null)).toBe(true);
    expect(draftsVisible(production, null)).toBe(false);
    expect(draftsVisible(production, { search: '?lang-preview', hostname: 'mybookshelf-git-x.vercel.app' })).toBe(true);
    expect(draftsVisible(production, { search: '?lang-preview', hostname: '127.0.0.1' })).toBe(true);
    // On the real site ?lang-preview does nothing.
    expect(draftsVisible(production, { search: '?lang-preview', hostname: 'mybookshelf.example' })).toBe(false);
    expect(draftsVisible(production, { search: '', hostname: 'localhost' })).toBe(false);
    expect(draftsVisible(production, { search: '', hostname: 'localhost', remembered: true })).toBe(true);
    expect(draftsVisible(production, { search: '', hostname: 'mybookshelf.example', remembered: true })).toBe(false);
  });

  it('knows its preview hosts', () => {
    for (const host of ['localhost', '127.0.0.1', '[::1]', 'app.localhost', 'vercel.app', 'x-y.vercel.app']) expect(previewHost(host)).toBe(true);
    for (const host of ['vercel.app.example.com', 'myvercel.app', 'example.com']) expect(previewHost(host)).toBe(false);
  });
});

describe('start-up', () => {
  const production = { DEV: false, VITE_DEPLOYMENT_ENV: 'production' };

  const unapproved = {
    ta: { approved: false },
    hi: { approved: false },
    te: { approved: false },
    bn: { approved: false },
    mr: { approved: false },
  };

  it('in production with no language approved, ?lang=ta quietly stays English and leaves the address', async () => {
    resetLanguageForTests(false, unapproved);
    const storage = new MemoryStorage(), track = vi.fn();
    setAddress('?lang=ta&q=1');
    expect(await startLanguage({ env: production, storage, track })).toBe('en');
    expect(offeredLanguages()).toEqual(['en']);
    expect(window.location.search).toBe('?q=1');
    expect(storage.getItem(LANGUAGE_STORAGE_KEY)).toBeNull();
    expect(document.documentElement.lang).toBe('en');
    expect(track).not.toHaveBeenCalled();
  });

  it('a stored draft choice falls back to English where drafts are hidden', async () => {
    resetLanguageForTests(false, unapproved);
    const storage = new MemoryStorage();
    storage.setItem(LANGUAGE_STORAGE_KEY, 'hi');
    expect(await startLanguage({ env: production, storage })).toBe('en');
    expect(currentMessages()).toBe(en);
  });

  it('in production with all 5 Indian languages approved in review.json, ?lang=ta switches directly', async () => {
    resetLanguageForTests(false);
    const storage = new MemoryStorage(), track = vi.fn();
    setAddress('?lang=ta&q=1');
    expect(await startLanguage({ env: production, storage, track })).toBe('ta');
    expect(offeredLanguages()).toEqual(['en', 'ta', 'hi', 'te', 'bn', 'mr']);
    expect(window.location.search).toBe('?q=1');
    expect(storage.getItem(LANGUAGE_STORAGE_KEY)).toBe('ta');
    expect(document.documentElement.lang).toBe('ta');
    expect(track.mock.calls).toEqual([['language_change', { language: 'ta', previous_language: 'en', method: 'link' }]]);
  });

  it('?lang=ta with drafts shown: Tamil, stored, the page says lang="ta", one language_change', async () => {
    const storage = new MemoryStorage(), track = vi.fn();
    setAddress('?lang=ta');
    expect(await startLanguage({ env: { DEV: true }, storage, track })).toBe('ta');
    expect(currentLanguage()).toBe('ta');
    expect(currentMessages().home.readyToSearch).toBe(ta.home.readyToSearch);
    expect(document.documentElement.lang).toBe('ta');
    expect(storage.getItem(LANGUAGE_STORAGE_KEY)).toBe('ta');
    expect(window.location.search).toBe('');
    expect(track.mock.calls).toEqual([['language_change', { language: 'ta', previous_language: 'en', method: 'link' }]]);
  });

  it('?lang-preview on this machine shows drafts in a production build', async () => {
    resetLanguageForTests(false, unapproved);
    const storage = new MemoryStorage();
    setAddress('?lang=hi&lang-preview');
    expect(await startLanguage({ env: production, storage })).toBe('hi');
    expect(offeredLanguages()).toEqual(['en', 'ta', 'hi', 'te', 'bn', 'mr']);
    expect(window.location.search).toBe('');
    // A reload of the cleaned address in the same tab keeps the drafts and the choice.
    expect(await startLanguage({ env: production, storage })).toBe('hi');
    sessionStorage.clear();
    expect(await startLanguage({ env: production, storage })).toBe('en');
  });

  it('a stored choice is used without counting as a change', async () => {
    const storage = new MemoryStorage(), track = vi.fn();
    storage.setItem(LANGUAGE_STORAGE_KEY, 'hi');
    expect(await startLanguage({ env: { DEV: true }, storage, track })).toBe('hi');
    expect(track).not.toHaveBeenCalled();
  });

  it('never uses the browser’s language', async () => {
    vi.spyOn(navigator, 'language', 'get').mockReturnValue('ta-IN');
    expect(await startLanguage({ env: { DEV: true }, storage: new MemoryStorage() })).toBe('en');
    vi.restoreAllMocks();
  });
});

describe('switching', () => {
  it('refuses a language that is not offered', async () => {
    resetLanguageForTests(false, { ta: { approved: false }, hi: { approved: false } });
    const storage = new MemoryStorage();
    expect(await setLanguage('ta', 'switcher', undefined, storage)).toBe(false);
    expect(currentLanguage()).toBe('en');
    expect(storage.getItem(LANGUAGE_STORAGE_KEY)).toBeNull();
  });

  it('switches, stores and tells analytics once per change', async () => {
    const storage = new MemoryStorage(), track = vi.fn();
    expect(await setLanguage('hi', 'switcher', track, storage)).toBe(true);
    expect(await setLanguage('hi', 'switcher', track, storage)).toBe(true);
    expect(currentLanguage()).toBe('hi');
    expect(document.documentElement.lang).toBe('hi');
    expect(storage.getItem(LANGUAGE_STORAGE_KEY)).toBe('hi');
    expect(track.mock.calls).toEqual([['language_change', { language: 'hi', previous_language: 'en', method: 'switcher' }]]);
  });

  it('a later choice wins over one still loading', async () => {
    const storage = new MemoryStorage();
    const first = setLanguage('ta', 'switcher', undefined, storage);
    const second = setLanguage('hi', 'switcher', undefined, storage);
    expect(await first).toBe(false);
    expect(await second).toBe(true);
    expect(currentLanguage()).toBe('hi');
  });
});

describe('the catalogs', () => {
  const english = leaves(en);
  const SENTENCE_JOINS = ['account.termsBetween'];

  it('all 5 Indian languages have every key, of the same kind, with words in each', () => {
    for (const [langCode, catalog] of [['ta', ta], ['hi', hi], ['te', te], ['bn', bn], ['mr', mr]] as const) {
      for (const [key, value] of english) {
        const own = at(catalog, key);
        expect(typeof own, `${langCode}:${key}`).toBe(typeof value);
        const words = sample(own, argsFor(key, value));
        if (/\p{L}/u.test(sample(value, argsFor(key, value))) && !SENTENCE_JOINS.includes(key)) {
          expect(words.trim(), `${langCode}:${key}`).not.toBe('');
        }
      }
    }
  });

  // Lines that are the same in every language: a code and a number.
  const SAME_EVERYWHERE = ['search.fieldIsbn', 'book.isbn'];
  it('no Indian language line is left in English', () => {
    for (const [langCode, catalog] of [['ta', ta], ['hi', hi], ['te', te], ['bn', bn], ['mr', mr]] as const) {
      const same = english.filter(([key, value]) => {
        const words = sample(value, argsFor(key, value)).trim();
        return /\p{L}/u.test(words) && sample(at(catalog, key), argsFor(key, value)).trim() === words;
      }).map(([key]) => key);
      expect(same, langCode).toEqual(SAME_EVERYWHERE);
    }
  });

  it('the review ledger lists every key once for each language', () => {
    const keys = english.map(([key]) => key).sort();
    for (const lang of ['ta', 'hi', 'te', 'bn', 'mr'] as const) {
      expect(Object.keys(ledger.keys[lang]).sort(), lang).toEqual(keys);
      for (const entry of Object.values(ledger.keys[lang])) expect(['machine-draft', 'reviewed-1', 'reviewed-final']).toContain(entry.status);
    }
  });

  // "Couldn't check" must never read as "not there" in any language.
  it('“couldn’t check” never reads as “not in your library”', () => {
    const couldnt = (m: Messages) => [m.holdings.couldntCheck, m.answer.couldntCheck, m.answer.unsupported, m.answer.unconfirmedDescription, m.answer.notMissing,
      m.answer.reasonTimeout, m.answer.reasonBlocked, m.answer.reasonUnsupported, m.answer.reasonBusy, m.answer.reasonDetails, m.answer.reasonUnavailable, m.answer.reasonOther];
    for (const line of couldnt(ta)) expect(line, line).not.toMatch(/(^|[\s,.])இல்லை/u);
    for (const line of couldnt(hi)) { expect(line, line).not.toContain('नहीं है'); expect(line, line).not.toContain('में नहीं'); }
    for (const line of couldnt(te)) expect(line, line).not.toContain('లైబ్రరీలో లేదు');
    for (const line of couldnt(bn)) expect(line, line).not.toContain('লাইব্রেরিতে নেই');
    for (const line of couldnt(mr)) expect(line, line).not.toContain('ग्रंथालयात नाही');
    for (const catalog of [ta, hi, te, bn, mr]) {
      expect(catalog.holdings.couldntCheck).not.toBe(catalog.holdings.notFound);
    }
  });

  it('the shelf’s answer words follow the language', () => {
    expect(holdingsLabel('unknown', ta)).toBe('சரிபார்க்க முடியவில்லை');
    expect(holdingsLabel('not_found', ta)).toBe('உங்கள் நூலகத்தில் இல்லை');
    expect(holdingsLabel('unconfirmed', hi)).toBe('जाँच नहीं हो सकी');
    expect(holdingsLabel('found', hi)).toBe('आपकी लाइब्रेरी में है');
    expect(holdingsLabel('found')).toBe('In your library');
  });
});
