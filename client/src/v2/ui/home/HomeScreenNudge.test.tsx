// @vitest-environment-options {"url":"https://mybookshelf.cloud/"}
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { AnonymousWebApp } from '../../App';
import { resetInstallPromptForTests, startInstallPrompt, type InstallPromptEvent } from '../../installPrompt';
import { ANONYMOUS_WEB_STORAGE_KEY } from '../../localState';
import { ONE_SHELF_STORAGE_KEY, localDay } from '../../oneShelfState';
import { forgetSuggestionVisit } from '../../suggestions/useShelfSuggestions';
import { forgetInviteCount } from '../shelf/AccountInvite';
import { forgetAccountCapabilities } from '../shelf/capabilitiesMemo';
import { forgetSuggestionMotion } from '../shelf/useSuggestionMotion';
import { forgetNudgeCount, homeScreenWay, shouldNudge } from './HomeScreenNudge';

// Phone browsers by their user agents (shortened to what the rules read).
const IPHONE_SAFARI = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1';
const IPHONE_CHROME = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/140.0.0.0 Mobile/15E148 Safari/604.1';
const IPHONE_INSTAGRAM = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 400.0.0.0';
const IPHONE_FACEBOOK = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 [FBAN/FBIOS;FBAV/500.0.0]';
const IPAD = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Safari/605.1.15';
const ANDROID_CHROME = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36';
const ANDROID_WEBVIEW = 'Mozilla/5.0 (Linux; Android 10; K; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/140.0.0.0 Mobile Safari/537.36';
const DESKTOP_CHROME = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36';

const LIBRARY = { id: 'koha:anna', name: 'Anna Centenary Library', city: 'Chennai', region: null, country: 'IN', health: 'operational',
  capabilities: { catalogLookup: true, publicAvailability: true, copyCounts: true, locationAvailability: true, callNumber: true, catalogLink: true } };
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
const book = (index: number) => ({ bookKey: 'v1:openlibrary:OL' + index + 'W', title: 'Book ' + index, authors: ['Author ' + index], source: 'direct', viewedAt: new Date(Date.UTC(2026, 0, 1 + index)).toISOString() });
// No request ever reaches a library: answers are stubbed, and the shelf asks for none here.
function stubApi({ email = true } = {}) {
  vi.stubGlobal('fetch', vi.fn((path: string) => {
    if (path.endsWith('/capabilities')) return Promise.resolve(json({ email, google: false, apple: false, canonicalOrigin: window.location.origin }));
    if (path.endsWith('/session')) return Promise.resolve(json({ status: 'guest' }));
    if (path.endsWith('/libraries/resolve')) return Promise.resolve(json({ library: LIBRARY }));
    if (path.endsWith('/holdings/lookup')) return Promise.resolve(json({ answers: {} }));
    return Promise.resolve(json({ error: { code: 'NOT_FOUND', message: 'Not found.' } }, 404));
  }));
}
function seed({ saved = [] as unknown[], libraryId = 'koha:anna' as string | null, answersSeen = 2, firstVisitDay = localDay(), nudge = undefined as string | undefined } = {}) {
  localStorage.setItem(ANONYMOUS_WEB_STORAGE_KEY, JSON.stringify({ version: 2, selectedLibraryId: libraryId, recentBooks: [], savedBooks: saved, savedContent: [] }));
  localStorage.setItem(ONE_SHELF_STORAGE_KEY, JSON.stringify({ version: 1, migratedAt: '2026-11-12T10:00:00.000Z', ...(answersSeen ? { answersSeen } : {}), firstVisitDay,
    ...(nudge ? { homeScreenNudge: nudge } : {}) }));
}
const stored = () => JSON.parse(localStorage.getItem(ONE_SHELF_STORAGE_KEY)!);
const renderHome = () => render(<MemoryRouter initialEntries={['/']}><AnonymousWebApp /></MemoryRouter>);
const TITLE = 'Keep your library one tap away';
const settle = () => act(() => new Promise(resolve => setTimeout(resolve, 30)));

let sent: unknown[][] = [];
const nudgeEvents = () => sent.filter(item => item[1] === 'home_screen_nudge').map(item => (item[2] as { step: string }).step);
function phone(userAgent: string) { vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(userAgent); }
/** A stand-in for Chrome's beforeinstallprompt, answering with `outcome`. */
function installPrompt(outcome: 'accepted' | 'dismissed') {
  const event = new Event('beforeinstallprompt', { cancelable: true }) as InstallPromptEvent;
  const prompt = vi.fn(async () => undefined);
  Object.assign(event, { prompt, userChoice: Promise.resolve({ outcome }) });
  act(() => { window.dispatchEvent(event); });
  return { event, prompt };
}

beforeEach(() => {
  sent = [];
  window.gtag = (...command) => { sent.push(command); };
  forgetNudgeCount(); forgetInviteCount(); resetInstallPromptForTests();
  startInstallPrompt(window);
});
afterEach(() => {
  cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); localStorage.clear(); sessionStorage.clear();
  forgetSuggestionVisit(); forgetSuggestionMotion(); delete window.gtag;
});

describe('who can be asked', () => {
  it('iPhone Safari gets the steps; Android only once the browser offers its prompt; nobody else', () => {
    const way = (userAgent: string, promptReady = false, standalone = false) => homeScreenWay({ userAgent, promptReady, standalone });
    expect(way(IPHONE_SAFARI)).toBe('ios_steps');
    expect(way(ANDROID_CHROME, true)).toBe('prompt');
    expect(way(ANDROID_CHROME, false)).toBeNull();
    // Already opened from the home screen.
    expect(way(IPHONE_SAFARI, false, true)).toBeNull();
    expect(way(ANDROID_CHROME, true, true)).toBeNull();
    // In-app browsers cannot install; other iPhone browsers are not Safari; desktop and iPad are not phones.
    for (const userAgent of [IPHONE_INSTAGRAM, IPHONE_FACEBOOK, IPHONE_CHROME, ANDROID_WEBVIEW, DESKTOP_CHROME, IPAD]) expect(way(userAgent, true), userAgent).toBeNull();
  });

  it('a chosen library and a second answer or a later day; never ended, never beside another ask', () => {
    const base = { way: 'ios_steps' as const, libraryChosen: true, answersSeen: 2, laterDay: false, ended: false, otherAsk: false };
    expect(shouldNudge(base)).toBe(true);
    expect(shouldNudge({ ...base, answersSeen: 0, laterDay: true })).toBe(true);
    expect(shouldNudge({ ...base, answersSeen: 1 })).toBe(false);
    expect(shouldNudge({ ...base, answersSeen: 0 })).toBe(false);
    expect(shouldNudge({ ...base, libraryChosen: false })).toBe(false);
    expect(shouldNudge({ ...base, way: null })).toBe(false);
    expect(shouldNudge({ ...base, ended: true })).toBe(false);
    expect(shouldNudge({ ...base, otherAsk: true })).toBe(false);
  });
});

describe('the nudge on the shelf', () => {
  it('iPhone: Show me how opens three steps; Done ends the nudge for good', async () => {
    phone(IPHONE_SAFARI);
    stubApi();
    seed();
    const view = renderHome();
    const region = await screen.findByRole('region', { name: TITLE });
    expect(await within(region).findByText(/check Anna Centenary Library in seconds/)).toBeInTheDocument();
    expect(within(region).getByText('Add MyBookshelf to your home screen. Next time you want a book, check Anna Centenary Library in seconds. No download, no sign-up.')).toBeInTheDocument();
    expect(nudgeEvents()).toEqual(['shown']);
    fireEvent.click(within(region).getByRole('button', { name: 'Show me how' }));
    const sheet = screen.getByRole('dialog', { name: 'Add MyBookshelf to your home screen' });
    expect([...sheet.querySelectorAll('li strong')].map(step => step.textContent)).toEqual(['Tap Share.', 'Tap Add to Home Screen.', 'Tap Add.']);
    expect(within(sheet).getByText('Leave Open as Web App switched on.')).toBeInTheDocument();
    expect(nudgeEvents()).toEqual(['shown', 'how_to']);
    fireEvent.click(within(sheet).getByRole('button', { name: 'Done' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByRole('region', { name: TITLE })).not.toBeInTheDocument();
    expect(stored().homeScreenNudge).toBe('added');
    view.unmount();
    forgetNudgeCount();
    renderHome();
    await settle();
    expect(screen.queryByRole('region', { name: TITLE })).not.toBeInTheDocument();
    expect(nudgeEvents()).toEqual(['shown', 'how_to']);
  });

  it('Android: the button opens the browser’s own prompt; added is remembered', async () => {
    phone(ANDROID_CHROME);
    stubApi();
    seed();
    const { event, prompt } = installPrompt('accepted');
    // The browser's own mini-infobar is held back: the shelf asks in its own words.
    expect(event.defaultPrevented).toBe(true);
    renderHome();
    const region = await screen.findByRole('region', { name: TITLE });
    fireEvent.click(within(region).getByRole('button', { name: 'Add to home screen' }));
    await waitFor(() => expect(nudgeEvents()).toEqual(['shown', 'accepted']));
    expect(prompt).toHaveBeenCalledTimes(1);
    expect(stored().homeScreenNudge).toBe('added');
    expect(screen.queryByRole('region', { name: TITLE })).not.toBeInTheDocument();
  });

  it('Android: declining the browser’s prompt counts as Not now', async () => {
    phone(ANDROID_CHROME);
    stubApi();
    seed();
    installPrompt('dismissed');
    renderHome();
    fireEvent.click(within(await screen.findByRole('region', { name: TITLE })).getByRole('button', { name: 'Add to home screen' }));
    await waitFor(() => expect(nudgeEvents()).toEqual(['shown', 'dismissed']));
    expect(stored().homeScreenNudge).toBe('dismissed');
  });

  it('Android without the browser’s prompt: nothing to offer', async () => {
    phone(ANDROID_CHROME);
    stubApi();
    seed();
    renderHome();
    await screen.findByRole('heading', { name: 'Ready to search' });
    await settle();
    expect(screen.queryByRole('region', { name: TITLE })).not.toBeInTheDocument();
  });

  it('Not now hides it for good', async () => {
    phone(IPHONE_SAFARI);
    stubApi();
    seed();
    const view = renderHome();
    fireEvent.click(within(await screen.findByRole('region', { name: TITLE })).getByRole('button', { name: 'Not now' }));
    expect(screen.queryByRole('region', { name: TITLE })).not.toBeInTheDocument();
    expect(stored().homeScreenNudge).toBe('dismissed');
    expect(nudgeEvents()).toEqual(['shown', 'dismissed']);
    view.unmount();
    renderHome();
    await settle();
    expect(screen.queryByRole('region', { name: TITLE })).not.toBeInTheDocument();
  });

  it('back on a later day it shows even before a second answer', async () => {
    phone(IPHONE_SAFARI);
    stubApi();
    seed({ answersSeen: 0, firstVisitDay: '2026-01-01' });
    renderHome();
    expect(await screen.findByRole('region', { name: TITLE })).toBeInTheDocument();
  });

  it('never: on the first answer the same day, with no library, once added, from the home screen, on desktop', async () => {
    const cases: Array<[string, () => void]> = [
      ['first answer, same day', () => { phone(IPHONE_SAFARI); seed({ answersSeen: 1 }); }],
      ['first visit today, no answer', () => { phone(IPHONE_SAFARI); localStorage.clear(); seed({ answersSeen: 0 }); }],
      ['no library', () => { phone(IPHONE_SAFARI); seed({ libraryId: null }); }],
      ['already added', () => { phone(IPHONE_SAFARI); seed({ nudge: 'added' }); }],
      ['opened from the home screen', () => {
        phone(IPHONE_SAFARI); seed();
        vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(display-mode: standalone)', media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
      }],
      ['in Instagram', () => { phone(IPHONE_INSTAGRAM); seed(); }],
      ['desktop', () => { phone(DESKTOP_CHROME); seed(); }],
    ];
    for (const [name, arrange] of cases) {
      stubApi();
      arrange();
      const view = renderHome();
      await screen.findByRole('searchbox', { name: 'Search for a book' });
      await settle();
      expect(screen.queryByRole('region', { name: TITLE }), name).not.toBeInTheDocument();
      view.unmount();
      vi.unstubAllGlobals(); vi.restoreAllMocks(); localStorage.clear();
    }
    expect(nudgeEvents()).toEqual([]);
  });

  it('one ask per screen: the account invite wins the slot; with no invite the nudge takes it', async () => {
    phone(IPHONE_SAFARI);
    stubApi();
    seed({ saved: [book(1)] });
    const view = renderHome();
    expect(await screen.findByRole('heading', { name: 'Take your reading shelf with you' })).toBeInTheDocument();
    await settle();
    expect(screen.queryByRole('region', { name: TITLE })).not.toBeInTheDocument();
    expect(nudgeEvents()).toEqual([]);
    view.unmount();
    vi.unstubAllGlobals();
    forgetAccountCapabilities();
    // No email accounts: no invite, so the nudge is the one ask.
    stubApi({ email: false });
    renderHome();
    expect(await screen.findByRole('region', { name: TITLE })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Take your reading shelf with you' })).not.toBeInTheDocument();
  });
});
