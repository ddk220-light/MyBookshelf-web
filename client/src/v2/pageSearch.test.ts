import { afterEach, describe, expect, it } from 'vitest';
import { PAGE_SEARCH_MAX, addressWithoutPageSearch, capturePageSearch, cleanPageSearchText, forgetPageSearch, pageSearchKind, peekPageSearch, readPageSearch, takePageSearch } from './pageSearch';

afterEach(() => forgetPageSearch());
const at = (path: string) => { const url = new URL(path, 'https://example.test'); return { pathname: url.pathname, search: url.search, hash: url.hash }; };

describe('a search typed on a library page', () => {
  it('is cleaned to one plain line: trimmed, spaces collapsed, controls and bidi marks gone, at most 100 characters', () => {
    expect(cleanPageSearchText('  wings \t of\n fire  ')).toBe('wings of fire');
    expect(cleanPageSearchText('a\u0000b\u0007c\u001b')).toBe('abc');
    // Bidirectional controls are dropped (they can reorder what is shown).
    expect(cleanPageSearchText('‮evil‬ ⁦x⁩ ‏y؜')).toBe('evil x y');
    expect(cleanPageSearchText('')).toBe('');
    expect(cleanPageSearchText('   \t ')).toBe('');
    expect(cleanPageSearchText(null)).toBe('');
    // Markup is only ever text.
    expect(cleanPageSearchText('<script>alert(1)</script>')).toBe('<script>alert(1)</script>');
    expect(cleanPageSearchText('x'.repeat(250))).toHaveLength(PAGE_SEARCH_MAX);
  });

  it('keeps Indian-language spellings: the zero-width joiner and non-joiner stay, and the cut never splits a character', () => {
    const hindi = 'क्‍ष और श्‌री';
    expect(cleanPageSearchText(hindi)).toBe(hindi);
    const malayalam = 'അവന്‍';
    expect(cleanPageSearchText(malayalam)).toBe(malayalam);
    expect(cleanPageSearchText('பொன்னியின் செல்வன்')).toBe('பொன்னியின் செல்வன்');
    // Composed form (NFC), so the same title typed two ways is one search.
    expect(cleanPageSearchText('Café')).toBe('Café');
    // 100 by code point: a pair outside the basic plane is one character.
    const long = '📚'.repeat(150);
    expect(Array.from(cleanPageSearchText(long))).toHaveLength(PAGE_SEARCH_MAX);
    expect(cleanPageSearchText(long)).toBe('📚'.repeat(PAGE_SEARCH_MAX));
  });

  it('is read from #find= (scripts on) or ?find= (a plain form); never from q', () => {
    expect(readPageSearch('', '#find=wings%20of%20fire')).toEqual({ present: true, text: 'wings of fire', book: false });
    // A plain form sends spaces as "+", and a typed "+" as %2B.
    expect(readPageSearch('?find=wings+of+fire', '').text).toBe('wings of fire');
    expect(readPageSearch('?find=c%2B%2B', '').text).toBe('c++');
    expect(readPageSearch('', '#find=' + encodeURIComponent('c++ & a/b?')).text).toBe('c++ & a/b?');
    expect(readPageSearch('?find=a%26b', '').text).toBe('a&b');
    expect(readPageSearch('', '#find=' + encodeURIComponent('पुस्तक')).text).toBe('पुस्तक');
    // A lone "%" is just a character.
    expect(readPageSearch('?find=100%', '').text).toBe('100%');
    // The first value counts; the fragment wins over the query.
    expect(readPageSearch('?find=one&find=two', '').text).toBe('one');
    expect(readPageSearch('?find=query', '#find=fragment').text).toBe('fragment');
    // An empty box is present, with no text.
    expect(readPageSearch('?find=++', '')).toEqual({ present: true, text: null, book: false });
    expect(readPageSearch('', '#find=')).toEqual({ present: true, text: null, book: false });
    // `q` (Google Analytics' site-search name) is never read.
    expect(readPageSearch('?q=wings&next=/app/search', '#q=wings')).toEqual({ present: false, text: null, book: false });
    expect(readPageSearch('?lang=ta', '')).toEqual({ present: false, text: null, book: false });
    // A shared book link is never a search.
    expect(readPageSearch('?book=v1%3Aisbn%3A9788173711466&find=wings', '')).toEqual({ present: true, text: null, book: true });
  });

  it('leaves the address without it and keeps everything else', () => {
    expect(addressWithoutPageSearch(at('/select/anna-centenary-library#find=wings%20of%20fire'))).toBe('/select/anna-centenary-library');
    expect(addressWithoutPageSearch(at('/select/anna-centenary-library?find=wings+of+fire'))).toBe('/select/anna-centenary-library');
    expect(addressWithoutPageSearch(at('/select/anna-centenary-library?lang=ta&find=x&utm_source=share_sheet#find=y'))).toBe('/select/anna-centenary-library?lang=ta&utm_source=share_sheet');
    expect(addressWithoutPageSearch(at('/select/anna-centenary-library?lang=ta#top'))).toBe('/select/anna-centenary-library?lang=ta#top');
  });

  it('waits in same-tab memory for its own /select link only, and is taken once', () => {
    expect(capturePageSearch(at('/select/anna-centenary-library#find=wings'))).toBe(true);
    expect(peekPageSearch('/select/anna-centenary-library')).toEqual({ text: 'wings' });
    expect(peekPageSearch('/select/anna-centenary-library/')).toEqual({ text: 'wings' });
    expect(peekPageSearch('/select/another-library')).toBeUndefined();
    expect(takePageSearch('/select/anna-centenary-library')).toEqual({ text: 'wings' });
    expect(takePageSearch('/select/anna-centenary-library')).toBeUndefined();
    // An empty box waits too (it opens the library with the search bar focused).
    expect(capturePageSearch(at('/select/anna-centenary-library?find='))).toBe(true);
    expect(takePageSearch('/select/anna-centenary-library')).toEqual({ text: null });
    // Nothing to read: nothing waits. Other pages are never read.
    expect(capturePageSearch(at('/select/anna-centenary-library'))).toBe(false);
    expect(capturePageSearch(at('/select/anna-centenary-library?q=wings'))).toBe(false);
    expect(capturePageSearch(at('/app/books/x#find=wings'))).toBe(false);
    expect(capturePageSearch(at('/#find=wings'))).toBe(false);
    // A shared book link: `find` is taken out of the address and not kept.
    expect(capturePageSearch(at('/select/anna-centenary-library?book=v1%3Aisbn%3A9788173711466&find=wings'))).toBe(true);
    expect(peekPageSearch('/select/anna-centenary-library')).toBeUndefined();
  });

  it('is counted only as an ISBN or as text', () => {
    for (const isbn of ['9788173711466', '978-81-7371-146-6', '817371146X', '8 1 7 3 7 1 1 4 6 x']) expect(pageSearchKind(isbn)).toBe('isbn');
    for (const text of ['wings of fire', '12345', '97881737114661', 'isbn 9788173711466']) expect(pageSearchKind(text)).toBe('text');
  });
});
