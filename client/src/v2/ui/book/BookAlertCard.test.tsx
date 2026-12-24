// @vitest-environment-options {"url":"https://mybookshelf.cloud/"}
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { AnonymousWebApp } from '../../App';
import { ANONYMOUS_WEB_STORAGE_KEY } from '../../localState';
import { ONE_SHELF_STORAGE_KEY } from '../../oneShelfState';
import { alertRequestedForTests } from './BookAlertCard';
import { bookAlertTokenForTests } from '../panel/BookAlertPages';

// The book-alert card under a "not found" answer, and the confirm and stop
// pages. The API is stubbed: nothing reaches a library or a mail provider.

const LIBRARY = { id: 'koha:anna', name: 'Anna Centenary Library', city: 'Chennai', region: 'Tamil Nadu', country: 'IN', health: 'operational', catalogUrl: 'https://catalog.example.test/',
  capabilities: { catalogLookup: true, publicAvailability: true, copyCounts: true, locationAvailability: true, callNumber: true, catalogLink: true } };
const BOOK = { bookKey: 'v1:isbn:9788173711466', isbn13: '9788173711466', workId: 'OL1037811W', title: 'Wings of Fire', authors: ['A. P. J. Abdul Kalam'], publishedDate: '1999' };
const ADDRESS = 'reader@example.test';
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });

type Reply = () => Promise<Response>;
function stubApi({ check = { answer: 'not_found', alert: true } as Record<string, unknown>, alert = (() => Promise.resolve(json({}, 202))) as Reply,
  preview = (() => Promise.resolve(json({ status: 'pending', title: 'Wings of Fire', library: 'Anna Centenary Library' }))) as Reply,
  confirm = (() => Promise.resolve(json({ status: 'confirmed', title: 'Wings of Fire', library: 'Anna Centenary Library' }))) as Reply,
  stop = (() => Promise.resolve(json({ status: 'stopped', scope: 'one' }))) as Reply } = {}) {
  const calls: Array<{ path: string; body: Record<string, unknown> }> = [];
  vi.stubGlobal('fetch', vi.fn((path: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    calls.push({ path, body });
    if (path.endsWith('/capabilities')) return Promise.resolve(json({ email: true, google: false, apple: false, canonicalOrigin: window.location.origin }));
    if (path.endsWith('/session')) return Promise.resolve(json({ status: 'guest' }));
    if (path.endsWith('/libraries/resolve')) return Promise.resolve(json({ library: LIBRARY }));
    if (path.endsWith('/books/resolve')) return Promise.resolve(json({ book: BOOK }));
    if (path.endsWith('/holdings/check')) return Promise.resolve(json(check));
    if (path.endsWith('/holdings/lookup')) return Promise.resolve(json({ answers: {} }));
    if (path.endsWith('/api/v2/alerts')) return alert();
    if (path.endsWith('/alerts/preview')) return preview();
    if (path.endsWith('/alerts/confirm')) return confirm();
    if (path.endsWith('/alerts/stop')) return stop();
    return Promise.resolve(json({ error: { code: 'NOT_FOUND', message: 'Not found.' } }, 404));
  }));
  return calls;
}
function seed() {
  localStorage.setItem(ANONYMOUS_WEB_STORAGE_KEY, JSON.stringify({ version: 2, selectedLibraryId: LIBRARY.id, recentBooks: [], savedBooks: [], savedContent: [] }));
}
function Where() { const location = useLocation(); return <output data-testid="where">{location.pathname + location.search + location.hash}</output>; }
const open = (entry: string) => render(<MemoryRouter initialEntries={[entry]}><AnonymousWebApp /><Where /></MemoryRouter>);
const openBook = () => open('/app/books/' + encodeURIComponent(BOOK.bookKey));
let events: unknown[][] = [];
const named = (name: string) => events.filter(event => event[1] === name).map(event => event[2] as Record<string, unknown>);
/** Everything the browser keeps for the site, and every event sent: never the address. */
const kept = () => JSON.stringify([{ ...localStorage }, { ...sessionStorage }, events, document.cookie]);

beforeEach(() => { events = []; window.gtag = (...command: unknown[]) => { events.push(command); }; });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); localStorage.clear(); sessionStorage.clear(); delete window.gtag; alertRequestedForTests.clear(); bookAlertTokenForTests.clear(); });

describe('the book-alert card', () => {
  it('takes the account invite’s place under “not found”, sends the address once and keeps it nowhere', async () => {
    const calls = stubApi();
    seed();
    openBook();
    const card = (await screen.findByRole('heading', { name: 'Want to know when it arrives?' })).closest('section')!;
    expect(within(card).getByText(/look for this book at Anna Centenary Library every week for 6 months/)).toBeInTheDocument();
    expect(within(card).getByText(/We use your email only for this alert\. No newsletters\./)).toBeInTheDocument();
    expect(within(card).getByRole('link', { name: 'Privacy' })).toHaveAttribute('href', '/app/privacy');
    // One ask per screen: no account invite.
    expect(screen.queryByRole('heading', { name: 'Still want to read it?' })).not.toBeInTheDocument();
    expect(named('book_alert_offer')).toEqual([expect.objectContaining({ step: 'shown', library_id: LIBRARY.id, library_country: 'IN', event_source: 'book_page' })]);

    const field = within(card).getByLabelText('Your email');
    fireEvent.change(field, { target: { value: 'not an address' } });
    fireEvent.click(within(card).getByRole('button', { name: 'Tell me when it’s there' }));
    expect(await within(card).findByRole('alert')).toHaveTextContent('Enter one email address, like name@example.com.');
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(calls.some(call => call.path.endsWith('/api/v2/alerts'))).toBe(false);

    fireEvent.change(field, { target: { value: ' ' + ADDRESS + ' ' } });
    fireEvent.click(within(card).getByRole('button', { name: 'Tell me when it’s there' }));
    expect(await screen.findByRole('heading', { name: 'Check your inbox.' })).toHaveFocus();
    expect(screen.getByText('Tap the link in our email to switch your alert on. The link works for 24 hours.')).toBeInTheDocument();
    const sent = calls.filter(call => call.path.endsWith('/api/v2/alerts'));
    expect(sent).toEqual([{ path: '/api/v2/alerts', body: { email: ADDRESS, libraryId: LIBRARY.id, bookKey: BOOK.bookKey } }]);
    expect(named('book_alert_submit').map(params => params.outcome)).toEqual(['fix_email', 'sent']);
    expect(named('book_alert_submit')[1]).toMatchObject({ library_country: 'IN' });
    expect(kept()).not.toContain('reader@');
    expect(screen.getByTestId('where').textContent).not.toContain('reader');
  });

  it('says so when the server is busy or the request fails, and lets the reader try again', async () => {
    let reply: Reply = () => Promise.resolve(json({ error: { code: 'RATE_LIMITED', message: 'Wait.' } }, 429));
    stubApi({ alert: () => reply() });
    seed();
    openBook();
    const field = await screen.findByLabelText('Your email');
    fireEvent.change(field, { target: { value: ADDRESS } });
    fireEvent.click(screen.getByRole('button', { name: 'Tell me when it’s there' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('That’s a lot of alerts at once. Please try again in an hour.');
    reply = () => Promise.resolve(json({ error: { code: 'CATALOG_UNAVAILABLE', message: 'Down.' } }, 503));
    fireEvent.click(screen.getByRole('button', { name: 'Tell me when it’s there' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('We couldn’t send that just now. Please try again.'));
    reply = () => Promise.resolve(json({ error: { code: 'INVALID_EMAIL', message: 'One.' } }, 400));
    fireEvent.click(screen.getByRole('button', { name: 'Tell me when it’s there' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Enter one email address'));
    expect(named('book_alert_submit').map(params => params.outcome)).toEqual(['limit', 'error', 'fix_email']);
    expect(kept()).not.toContain('reader@');
  });

  it('is never shown without the server’s offer, under “found”, or after two Not now', async () => {
    // "not found" with no offer: the account invite as before.
    stubApi({ check: { answer: 'not_found' } });
    seed();
    openBook();
    expect(await screen.findByRole('heading', { name: 'Still want to read it?' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Want to know when it arrives?' })).not.toBeInTheDocument();
    cleanup();
    // An offer on a found answer is ignored.
    stubApi({ check: { answer: 'found', alert: true } });
    openBook();
    expect(await screen.findByRole('group', { name: 'In your library' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Want to know when it arrives?' })).not.toBeInTheDocument();
    cleanup();

    stubApi();
    for (const round of [1, 2]) {
      openBook();
      fireEvent.click(await screen.findByRole('button', { name: 'Not now' }));
      expect(screen.queryByRole('heading', { name: 'Want to know when it arrives?' })).not.toBeInTheDocument();
      expect(JSON.parse(localStorage.getItem(ONE_SHELF_STORAGE_KEY)!).alertNotNow).toBe(round);
      cleanup();
    }
    openBook();
    // Turned down twice: the account invite comes back in its place.
    expect(await screen.findByRole('heading', { name: 'Still want to read it?' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Want to know when it arrives?' })).not.toBeInTheDocument();
    // (Shown is counted once per history entry for the page load; these test renders share one.)
    expect(named('book_alert_offer').filter(params => params.step === 'dismissed')).toHaveLength(2);
  });

  it('is not offered again for a book already asked for in this page load', async () => {
    stubApi();
    seed();
    openBook();
    fireEvent.change(await screen.findByLabelText('Your email'), { target: { value: ADDRESS } });
    fireEvent.click(screen.getByRole('button', { name: 'Tell me when it’s there' }));
    await screen.findByRole('heading', { name: 'Check your inbox.' });
    cleanup();
    openBook();
    await screen.findByRole('group', { name: 'Not in your library' });
    expect(screen.queryByRole('heading', { name: 'Want to know when it arrives?' })).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Your email')).not.toBeInTheDocument();
  });
});

describe('the confirm and stop pages', () => {
  it('confirm: opening the link only shows the book and library; the press switches the alert on', async () => {
    const calls = stubApi();
    const token = 'c'.repeat(43);
    open('/app/alerts/confirm#token=' + token);
    expect(await screen.findByRole('heading', { level: 1, name: 'Switch on this book alert?' })).toBeInTheDocument();
    expect(screen.getByText(/We’ll look for Wings of Fire at Anna Centenary Library every week for 6 months/)).toBeInTheDocument();
    // The token is out of the address, and opening the page confirmed nothing.
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent(/^\/app\/alerts\/confirm$/));
    expect(calls.filter(call => call.path.includes('/alerts/'))).toEqual([{ path: '/api/v2/alerts/preview', body: { token } }]);
    expect(named('book_alert_confirm')).toEqual([]);
    fireEvent.click(screen.getByRole('button', { name: 'Yes, send me this alert' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Your alert is on.' })).toHaveFocus();
    expect(screen.getByText('We’ll email you once, the day Wings of Fire shows up at Anna Centenary Library. Until then you won’t hear from us.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Yes, send me this alert' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to my shelf' })).toHaveAttribute('href', '/');
    expect(calls.filter(call => call.path.endsWith('/alerts/confirm'))).toEqual([{ path: '/api/v2/alerts/confirm', body: { token } }]);
    expect(named('book_alert_confirm')).toEqual([expect.objectContaining({ outcome: 'confirmed' })]);
    expect(kept()).not.toContain(token);
  });

  it('confirm: a link already used says the alert is on, without asking again', async () => {
    const calls = stubApi({ preview: () => Promise.resolve(json({ status: 'confirmed', title: 'Wings of Fire', library: 'Anna Centenary Library' })) });
    open('/app/alerts/confirm#token=used');
    expect(await screen.findByRole('heading', { level: 1, name: 'Your alert is on.' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Yes, send me this alert' })).not.toBeInTheDocument();
    expect(calls.filter(call => call.path.endsWith('/alerts/confirm'))).toEqual([]);
    expect(named('book_alert_confirm')).toEqual([]);
  });

  it('confirm: an old link says it has expired, before or after the press; a failed press can be tried again', async () => {
    stubApi({ preview: () => Promise.resolve(json({ status: 'expired' })) });
    open('/app/alerts/confirm#token=old');
    expect(await screen.findByRole('heading', { level: 1, name: 'This link has expired.' })).toBeInTheDocument();
    expect(screen.getByText(/Open the book again and ask for a new alert\./)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Yes, send me this alert' })).not.toBeInTheDocument();
    cleanup(); bookAlertTokenForTests.clear();
    let reply = () => Promise.resolve(json({ error: { code: 'INTERNAL_ERROR', message: 'Busy.' } }, 503));
    stubApi({ confirm: () => reply() });
    open('/app/alerts/confirm#token=late');
    fireEvent.click(await screen.findByRole('button', { name: 'Yes, send me this alert' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Something went wrong. Please try again.');
    reply = () => Promise.resolve(json({ status: 'expired' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, send me this alert' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'This link has expired.' })).toBeInTheDocument();
    expect(named('book_alert_confirm')).toEqual([expect.objectContaining({ outcome: 'expired' })]);
  });

  it('confirm: with no token the page says the link has expired and asks nothing', async () => {
    const calls = stubApi();
    open('/app/alerts/confirm');
    expect(await screen.findByRole('heading', { level: 1, name: 'This link has expired.' })).toBeInTheDocument();
    expect(calls.filter(call => call.path.includes('/alerts/'))).toEqual([]);
  });

  it('stop: one alert or all, at once and without asking why; a broken link says so', async () => {
    let scope = 'one';
    const calls = stubApi({ stop: () => Promise.resolve(json({ status: 'stopped', scope })) });
    open('/app/alerts/stop#token=o.signed');
    expect(await screen.findByRole('heading', { level: 1, name: 'Your alert is off.' })).toBeInTheDocument();
    expect(screen.getByText('We deleted it. You won’t get any more email about this book.')).toBeInTheDocument();
    expect(calls.filter(call => call.path.endsWith('/alerts/stop'))).toEqual([{ path: '/api/v2/alerts/stop', body: { token: 'o.signed' } }]);
    expect(named('book_alert_stop')).toEqual([expect.objectContaining({ method: 'link' })]);
    cleanup(); bookAlertTokenForTests.clear();
    scope = 'all';
    open('/app/alerts/stop#token=a.signed');
    expect(await screen.findByRole('heading', { level: 1, name: 'All your alerts are off.' })).toBeInTheDocument();
    cleanup(); bookAlertTokenForTests.clear();
    stubApi({ stop: () => Promise.resolve(json({ error: { code: 'INVALID_REQUEST', message: 'Bad.' } }, 400)) });
    open('/app/alerts/stop#token=forged');
    expect(await screen.findByRole('alert')).toHaveTextContent('This link doesn’t work.');
    cleanup(); bookAlertTokenForTests.clear();
    open('/app/alerts/stop');
    expect(await screen.findByRole('alert')).toHaveTextContent('This link doesn’t work.');
  });
});
