// @vitest-environment-options {"url":"https://mybookshelf.cloud/"}
import { StrictMode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import { AnonymousWebApp } from '../../App';
import { clearLegacyText, peekLegacyText } from '../../legacyHandoff';
import { ANONYMOUS_WEB_STORAGE_KEY } from '../../localState';
import { PageSearchAddress, forgetPageSearch } from '../../pageSearch';
import { clearSearchMemory } from '../../searchMemory';
import { forgetLibraryMarks } from '../search/useLibraryMarks';
import { selectionTarget } from './SelectLibraryLink';

const ANNA = { id: 'koha:anna-centenary-library', name: 'Anna Centenary Library', city: 'Chennai', region: 'Tamil Nadu', country: 'IN', health: 'operational', selectionPath: '/select/anna-centenary-library',
  capabilities: { catalogLookup: true, publicAvailability: true, copyCounts: false, locationAvailability: false, callNumber: false, catalogLink: true } };
const OLD = { ...ANNA, id: 'koha:previous', name: 'Previously chosen library', selectionPath: undefined };
const BOOK = { bookKey: 'v1:isbn:9788173711466', isbn13: '9788173711466', title: 'Wings of Fire', authors: ['A. P. J. Abdul Kalam'] };
const SAVED = { ...BOOK, source: 'direct', viewedAt: '2026-01-01T00:00:00.000Z' };
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });

const RESULTS = [{ bookKey: 'v1:openlibrary:OL1W', title: 'Wings of Fire', authors: ['A. P. J. Abdul Kalam'] }, { bookKey: 'v1:openlibrary:OL11W', title: 'Wings of Fire', authors: ['Dale Brown'] }];
const ndjson = (lines: unknown[]) => new Response(lines.map(line => JSON.stringify(line) + '\n').join(''), { status: 200, headers: { 'Content-Type': 'application/x-ndjson; charset=utf-8' } });
type Stub = { link?: 'ok' | 'missing' | 'down' | 'held'; exact?: boolean; marks?: 'found' | 'none' | 'held' };
function stubApi({ link = 'ok', exact = false, marks = 'found' }: Stub = {}) {
  const searches: Array<{ query: string }> = [], marking: Array<{ libraryId: string; query: string }> = [];
  let release: (() => void) | null = null, releaseLink: (() => void) | null = null;
  const fetch = vi.fn((path: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    if (path.endsWith('/books/search')) { searches.push(body); return Promise.resolve(json(exact ? { kind: 'exact', book: BOOK } : { kind: 'candidates', candidates: RESULTS })); }
    if (path.endsWith('/holdings/search')) {
      marking.push(body);
      const reply = () => ndjson(marks === 'none' ? [{ type: 'done', unchecked: [RESULTS[1].bookKey], notFound: [RESULTS[0].bookKey], couldntCheck: [] }]
        : [{ type: 'mark', bookKey: RESULTS[0].bookKey, answer: 'found' }, { type: 'done', unchecked: [RESULTS[1].bookKey], notFound: [], couldntCheck: [] }]);
      return marks === 'held' ? new Promise<Response>(resolve => { release = () => resolve(reply()); }) : Promise.resolve(reply());
    }
    if (path.endsWith('/capabilities')) return Promise.resolve(json({ email: true, google: false, apple: false, canonicalOrigin: window.location.origin }));
    if (path.endsWith('/session')) return Promise.resolve(json({ status: 'guest' }));
    if (path.endsWith('/libraries/resolve-link')) {
      if (link === 'held') return new Promise<Response>(resolve => { releaseLink = () => resolve(json({ library: ANNA })); });
      if (link === 'down') return Promise.resolve(json({ error: { code: 'UNAVAILABLE' } }, 503));
      return Promise.resolve(link === 'ok' && body.slug === 'anna-centenary-library' ? json({ library: ANNA }) : json({ error: { code: 'LIBRARY_NOT_FOUND' } }, 404));
    }
    if (path.endsWith('/libraries/resolve')) return Promise.resolve(json({ library: [ANNA, OLD].find(item => item.id === body.libraryId) }));
    if (path.endsWith('/books/resolve')) return Promise.resolve(json({ book: BOOK }));
    if (path.endsWith('/holdings/check')) return Promise.resolve(json({ answer: 'found' }));
    if (path.endsWith('/holdings/lookup')) return Promise.resolve(json({ answers: {} }));
    return Promise.resolve(json({ error: { code: 'NOT_FOUND' } }, 404));
  });
  vi.stubGlobal('fetch', fetch);
  return { searches, marking, fetch, release: () => release?.(), releaseLink: () => releaseLink?.() };
}
// The whole address (path, query and fragment) and, apart, the history entry's state.
let goBack: () => void = () => {};
function Location() {
  const location = useLocation(), navigate = useNavigate();
  goBack = () => navigate(-1);
  return <><output data-testid="location">{location.pathname + location.search + location.hash}</output><output data-testid="state">{JSON.stringify(location.state)}</output></>;
}
// The library page the reader came from stands in as the entry before the link.
const PAGE = '/libraries/anna-centenary-library';
function open(path: string, { strict = false } = {}) {
  localStorage.setItem(ANONYMOUS_WEB_STORAGE_KEY, JSON.stringify({ version: 1, selectedLibraryId: OLD.id, recentBooks: [SAVED], savedBooks: [SAVED] }));
  // As in main.tsx: the address is cleaned at the root, before the account check.
  const tree = <MemoryRouter useTransitions={false} initialEntries={[PAGE, path]} initialIndex={1}><PageSearchAddress /><AnonymousWebApp /><Location /></MemoryRouter>;
  return render(strict ? <StrictMode>{tree}</StrictMode> : tree);
}
const stored = () => JSON.parse(localStorage.getItem(ANONYMOUS_WEB_STORAGE_KEY)!);
const bar = () => screen.findByRole('searchbox', { name: 'Search for a book' });
/** Everything the browser keeps: both stores, the address and the history entry's state. */
function kept(): string {
  const stores = [localStorage, sessionStorage].flatMap(store => Array.from({ length: store.length }, (_, index) => store.key(index)! + '=' + store.getItem(store.key(index)!)));
  return [...stores, screen.getByTestId('location').textContent, screen.getByTestId('state').textContent, window.location.href, JSON.stringify(window.history.state)].join('\n');
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); localStorage.clear(); sessionStorage.clear(); forgetPageSearch(); clearLegacyText('search'); forgetLibraryMarks(); clearSearchMemory(); delete window.gtag; });

describe('library links in the one-shelf app', () => {
  it('a guide page’s link chooses the library without asking and opens the shelf; the shelf stays', async () => {
    stubApi();
    open('/select/anna-centenary-library?next=/app/search');
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent(/^\/$/));
    expect(await screen.findByText(ANNA.name, { selector: '.home-library' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(stored().selectedLibraryId).toBe(ANNA.id);
    expect(stored().savedBooks.map((item: { bookKey: string }) => item.bookKey)).toEqual([BOOK.bookKey]);
  });

  it('a shared book link opens the book with that library’s answer', async () => {
    stubApi();
    open('/select/anna-centenary-library?book=' + encodeURIComponent(BOOK.bookKey));
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/app/books/' + encodeURIComponent(BOOK.bookKey)));
    expect(await screen.findByRole('group', { name: 'In your library' })).toBeInTheDocument();
  });

  it('a shared link opens the same book at that library and keeps only its campaign values', async () => {
    stubApi();
    const campaign = 'utm_source=share_sheet&utm_medium=share&utm_campaign=answer_share&utm_content=found';
    open('/select/anna-centenary-library?book=' + encodeURIComponent(BOOK.bookKey) + '&' + campaign + '&fbclid=abc');
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/app/books/' + encodeURIComponent(BOOK.bookKey) + '?' + campaign));
    expect(await screen.findByRole('group', { name: 'In your library' })).toBeInTheDocument();
    expect(stored().selectedLibraryId).toBe(ANNA.id);
  });

  for (const [link, message] of [['missing', 'This library link isn’t available.'], ['down', 'We couldn’t open this library link just now.']] as const)
    it(`a link that cannot be opened (${link}) lands on the shelf with the notice and keeps the library`, async () => {
      stubApi({ link });
      open('/select/no-such-library');
      expect(await screen.findByText(new RegExp(message))).toBeInTheDocument();
      expect(screen.getByTestId('location')).toHaveTextContent(/^\/$/);
      expect(stored().selectedLibraryId).toBe(OLD.id);
    });

  it('an old ?q= on a library link still runs no search: `q` is never read', async () => {
    const { searches } = stubApi();
    open('/select/anna-centenary-library?next=/app/search&q=wings');
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent(/^\/$/));
    expect(await screen.findByText(ANNA.name, { selector: '.home-library' })).toBeInTheDocument();
    expect(await bar()).toHaveValue('');
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(searches).toEqual([]);
    expect(kept()).not.toContain('wings');
  });

  it('targets: a book, an allowed next, else the shelf; search text is never carried on', () => {
    expect(selectionTarget('?find=wings', null)).toBe('/');
    expect(selectionTarget('?book=' + encodeURIComponent(BOOK.bookKey) + '&find=wings', null)).toBe('/app/books/' + encodeURIComponent(BOOK.bookKey));
    expect(selectionTarget('?book=' + encodeURIComponent(BOOK.bookKey), null)).toBe('/app/books/' + encodeURIComponent(BOOK.bookKey));
    expect(selectionTarget('?next=/app/search&q=wings', null)).toBe('/');
    expect(selectionTarget('?next=' + encodeURIComponent('/app/books/' + encodeURIComponent(BOOK.bookKey)), null)).toBe('/app/books/' + encodeURIComponent(BOOK.bookKey));
    expect(selectionTarget('?next=https://evil.example', null)).toBe('/');
    expect(selectionTarget('', null)).toBe('/');
  });
});

// The search box on a public library page (tools/seo/shelf-pages.mjs searchBox):
// /select/<slug>#find=<text> with scripts, ?find=<text> without.
describe('a search typed on a library page', () => {
  const WAIT = 'Looking for “wings of fire” at Anna Centenary Library… this can take up to 30 seconds';
  for (const [how, address] of [['#find= (scripts on)', '/select/anna-centenary-library#find=wings%20of%20fire'], ['?find= (a plain form)', '/select/anna-centenary-library?find=wings+of+fire']] as const)
    it(`${how}: the library is chosen, the search runs once, the wait names the book and the library, and the verdict follows`, async () => {
      const { searches, marking, release } = stubApi({ marks: 'held' });
      open(address);
      await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent(/^\/$/));
      // The chosen library and search text both survive the session check.
      await waitFor(() => expect(screen.getByRole('searchbox', { name: 'Search for a book' })).toHaveValue('wings of fire'));
      expect(stored().selectedLibraryId).toBe(ANNA.id);
      await waitFor(() => expect(marking).toHaveLength(1));
      expect(searches).toMatchObject([{ query: 'wings of fire' }]);
      expect(marking[0]).toMatchObject({ libraryId: ANNA.id, query: 'wings of fire' });
      await waitFor(() => expect(document.querySelector('.results-waiting')).toHaveTextContent(WAIT));
      act(() => release());
      await waitFor(() => expect(document.querySelector('.results-verdict')).toHaveTextContent('Anna Centenary Library has 1 of these books.'));
      expect(document.body.textContent).not.toContain('Looking for');
      // The text is in the search bar and nowhere the browser keeps.
      expect(kept()).not.toContain('wings');
      expect(peekLegacyText('search')).toBeUndefined();
      await new Promise(resolve => setTimeout(resolve, 30));
      expect(searches).toHaveLength(1);
      expect(marking).toHaveLength(1);
    });

  it('while the library link is still opening, the wait names the book and the address no longer holds the text', async () => {
    const { searches, releaseLink } = stubApi({ link: 'held' });
    open('/select/anna-centenary-library#find=wings%20of%20fire');
    expect(await screen.findByText('Looking for “wings of fire”… this can take up to 30 seconds')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent(/^\/select\/anna-centenary-library$/));
    expect(kept()).not.toContain('wings');
    expect(searches).toEqual([]);
    act(() => releaseLink());
    await waitFor(() => expect(searches).toMatchObject([{ query: 'wings of fire' }]));
  });

  it('Back takes one press', async () => {
    stubApi();
    open('/select/anna-centenary-library#find=wings%20of%20fire');
    await waitFor(() => expect(document.querySelector('.results-verdict')).not.toBeNull());
    expect(screen.getByTestId('location')).toHaveTextContent(/^\/$/);
    act(() => goBack());
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent(PAGE));
  });

  it('“not found” is said for this search only, with no Try again', async () => {
    stubApi({ marks: 'none' });
    open('/select/anna-centenary-library#find=wings%20of%20fire');
    await waitFor(() => expect(document.querySelector('.results-verdict')).toHaveTextContent('Not found in Anna Centenary Library’s catalog for this search. Open a book to check it by itself.'));
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it('runs once under React’s development double effects (a remount keeps the text)', async () => {
    const events: unknown[][] = [];
    window.gtag = ((...args: unknown[]) => { events.push(args); }) as typeof window.gtag;
    const { searches, marking } = stubApi();
    open('/select/anna-centenary-library#find=wings%20of%20fire', { strict: true });
    await waitFor(() => expect(document.querySelector('.results-verdict')).not.toBeNull());
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(searches).toMatchObject([{ query: 'wings of fire' }]);
    expect(marking).toHaveLength(1);
    expect(events.filter(event => event[1] === 'page_search')).toHaveLength(1);
    expect(screen.getByTestId('location')).toHaveTextContent(/^\/$/);
  });

  it('text that looks like markup is only ever text, and long text is cut to 100 characters', async () => {
    const { searches } = stubApi();
    const typed = '<img src=x onerror=alert(1)> ' + 'x'.repeat(200);
    open('/select/anna-centenary-library#find=' + encodeURIComponent(typed));
    await waitFor(() => expect(searches).toHaveLength(1));
    expect(Array.from(searches[0].query)).toHaveLength(100);
    expect(searches[0].query.startsWith('<img src=x onerror=alert(1)> xxx')).toBe(true);
    expect(await bar()).toHaveValue(searches[0].query);
    expect(document.querySelector('img[src="x"]')).toBeNull();
  });

  it('an ISBN that is one book opens the book in this entry’s place: Back is the library page', async () => {
    const { searches } = stubApi({ exact: true });
    open('/select/anna-centenary-library#find=978-81-7371-146-6');
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent('/app/books/' + encodeURIComponent(BOOK.bookKey)));
    expect(searches).toMatchObject([{ query: '978-81-7371-146-6' }]);
    expect(await screen.findByRole('group', { name: 'In your library' })).toBeInTheDocument();
    act(() => goBack());
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent(PAGE));
  });

  it('an empty box opens the library with the search bar focused and runs nothing', async () => {
    for (const address of ['/select/anna-centenary-library#find=%20%20', '/select/anna-centenary-library?find=']) {
      const { searches } = stubApi();
      open(address);
      await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent(/^\/$/));
      const input = await bar();
      await waitFor(() => expect(input).toHaveFocus());
      expect(input).toHaveValue('');
      expect(stored().selectedLibraryId).toBe(ANNA.id);
      expect(searches).toEqual([]);
      await waitFor(() => expect(screen.getByTestId('state')).toHaveTextContent('null'));
      cleanup(); localStorage.clear();
    }
  });

  it('a shared book link wins: the book opens, no search runs and the text is dropped', async () => {
    const { searches } = stubApi();
    open('/select/anna-centenary-library?book=' + encodeURIComponent(BOOK.bookKey) + '&find=wings');
    await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent(new RegExp('^/app/books/' + encodeURIComponent(BOOK.bookKey) + '$')));
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(searches).toEqual([]);
    expect(kept()).not.toContain('wings');
  });

  for (const [link, message] of [['missing', 'We couldn’t find that library. Your book search still ran: choose a library to check it.'],
    ['down', 'We couldn’t open that library just now. Your book search still ran: try the library again in a minute.']] as const)
    it(`a link that cannot be opened (${link}): the typing is not lost, the notice says so and leaves the history entry`, async () => {
      const { searches, marking } = stubApi({ link });
      open('/select/no-such-library#find=wings%20of%20fire');
      expect(await screen.findByText(message)).toBeInTheDocument();
      expect(screen.getByTestId('location')).toHaveTextContent(/^\/$/);
      expect(await bar()).toHaveValue('wings of fire');
      await waitFor(() => expect(searches).toMatchObject([{ query: 'wings of fire' }]));
      await screen.findByRole('region', { name: 'Search results' });
      // The reader's own library is kept, and its catalog is the one asked.
      expect(stored().selectedLibraryId).toBe(OLD.id);
      await waitFor(() => expect(marking).toHaveLength(1));
      expect(marking[0].libraryId).toBe(OLD.id);
      // Neither the notice nor the arrival marker stays in the entry (a reload or Back shows no notice again), and no text.
      await waitFor(() => expect(screen.getByTestId('state').textContent).toMatch(/^\{"search":\{"pushed":false[^}]*\}\}$/));
      await new Promise(resolve => setTimeout(resolve, 30));
      expect(screen.getByTestId('state').textContent).not.toMatch(/libraryLink|legacy|pageSearch/);
      expect(kept()).not.toContain('wings');
      expect(searches).toHaveLength(1);
      act(() => goBack());
      await waitFor(() => expect(screen.getByTestId('location')).toHaveTextContent(PAGE));
    });
});
