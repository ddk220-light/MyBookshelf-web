import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { webLink } from '../../api';
import { isbnSource, useLibrary } from '../../context';
import { libraryParams, trackBookSearch, trackEvent } from '../../googleTag';
import { useHoldingsStore } from '../../holdings';
import { useMessages } from '../../i18n';
import { readReaderPreferences, writeReaderPreferences } from '../../readerState';
import { candidatesFor, closestOnlyFor, filtersForCandidates, nextOffsetFor, queryForCandidates, shelfMatchesFor } from '../../searchMemory';
import { clearLegacyText, peekLegacyText } from '../../legacyHandoff';
import type { LegacyArrival } from '../legacyRedirects';
import type { BookSearchFilters, RecentBook } from '../../types';
import { SidePanel } from '../panel/SidePanel';
import { ResultsShelf } from '../search/ResultsShelf';
import { RESULT_LIMIT, resultEntries, type ResultEntry } from '../search/searchResults';
import { effectiveSearchText, loadMoreBookSearch, runBookSearch, useBookSearch } from '../search/useBookSearch';
import { resultAnswer, useLibraryMarks } from '../search/useLibraryMarks';
import { ScanDialog, type ScanAnswer, type ScanSource } from '../scan/ScanDialog';
import { LibraryPickerDialog } from '../library/LibraryPickerDialog';
import { libraryLinkMessage, type LibraryLinkNotice, type PageSearchArrival } from '../library/SelectLibraryLink';
import { SUGGESTION_COUNT } from '../../suggestions/pickSuggestions';
import { useColdOpenCountry } from '../../suggestions/coldCountry';
import { noteSuggestionInteraction, SUGGESTION_SOURCES, useShelfSuggestions } from '../../suggestions/useShelfSuggestions';
import { AccountInvite, type InviteAsk } from '../shelf/AccountInvite';
import { Bookcase } from '../shelf/Bookcase';
import { EmptyShelf } from '../shelf/EmptyShelf';
import { ShelfList } from '../shelf/ShelfList';
import { SpineRow } from '../shelf/SpineRow';
import { useShelfFocusKeeper } from '../shelf/useShelfFocusKeeper';
import { useSuggestionMotion } from '../shelf/useSuggestionMotion';
import { ViewSwitch, type ShelfView } from '../shelf/ViewSwitch';
import type { LayoutMode } from '../desk/layoutMode';
import { useBayColumns } from '../desk/useBayColumns';
import { AdvancedSearchPanel, cleanBookFilters, countActiveFilters } from './AdvancedSearchPanel';
import { BackGlyph, LibraryGlyph } from './homeIcons';
import { SHELF_SEARCH_ID } from './SearchBar';
import { ShelfStage } from './ShelfStage';
import { HomeScreenNudge } from './HomeScreenNudge';
import { heldSuggestionSlots, shelfEntries, suggestionEntry } from './shelfItems';
import { TopBar } from './TopBar';
import { useShelfHoldings } from './useShelfHoldings';
import './home.css';

/**
 * History state on the shelf (/). Overlays and the search each add an entry so
 * Back closes them. `search.candidateId` is the opaque key of results held in
 * same-tab memory (searchMemory); the search text itself is never here.
 */
type HomeState = LegacyArrival & Pick<PageSearchArrival, 'pageSearch'> & { overlay?: 'panel' | 'scan' | 'library'; panelPushed?: boolean; scanPushed?: boolean; libraryPushed?: boolean;
  search?: { candidateId?: string; pushed?: boolean }; libraryLink?: LibraryLinkNotice };

/**
 * The one-shelf home: top bar with the search bar, then the
 * reader's shelf (or the empty state), one ask (the account invite, or else the
 * home-screen nudge) and "Viewed before".
 * A search shows its results in place of the shelf. The side panel and the
 * scan pop-up are overlays with their own history entry, so Back closes them.
 *
 * Five suggested books (docs/plans/2026-11-14-desktop-and-shelf-suggestions.md,
 * Part 2) stand faded after the saved books; on the cold open they are the
 * whole shelf, under "Ready to search" and a larger search bar. Counts and
 * the view switch count saved items only. While results are shown there are
 * no suggestions.
 *
 * At rail and wide widths the desk layout (ui/desk) draws this beside its
 * rail or left column, and owns the library picker; there is no side panel,
 * and at wide widths no scan button and no account invite (the left column
 * has Create account). While a book or side page is open in the middle slot
 * the shelf is drawn `behind` it: inert, its history entry is the page's, so
 * it opens no overlay and changes no history; `behind.candidateId` keeps
 * the results the page was opened from, and `openKey`'s cover is outlined.
 */
export function HomeScreen({ layout = 'phone', behind = null, openKey = null, onOpenLibrary }: {
  layout?: LayoutMode; behind?: { candidateId?: string } | null; openKey?: string | null; onOpenLibrary?: () => void;
} = {}) {
  const desk = layout !== 'phone';
  const wide = layout === 'wide';
  const m = useMessages();
  const { state, library, loadingLibrary, clearRecentBooks, restoreRecentBooks, recoveryMode, reportStorageFailure, removedBook, dismissRemoval } = useLibrary();
  const navigate = useNavigate();
  const location = useLocation();
  const personButton = useRef<HTMLButtonElement>(null);
  const resultsHeading = useRef<HTMLHeadingElement>(null);
  const [view, setView] = useState<ShelfView>(() => readReaderPreferences().shelfView);
  const [cleared, setCleared] = useState<RecentBook[] | null>(null);
  const { ref: home, perBay } = useBayColumns(layout);

  const entries = useMemo(() => shelfEntries(state.savedBooks, state.savedContent), [state.savedBooks, state.savedContent]);
  // Library answers are asked for saved books here: a suggestion's badge
  // comes from an answer already held (the holdings store, or the stored
  // "found" the suggestion source read once for its candidates), never from a
  // new check.
  useShelfHoldings(state.selectedLibraryId, state.savedBooks, Boolean(behind));
  // While the first suggestions of a visit are on their way their slots stay
  // empty (`held`), so the books never change under a tap. The seed list
  // follows the chosen library's country, not known while it loads.
  const libraryShown = Boolean(state.selectedLibraryId) && library?.id === state.selectedLibraryId;
  const coldCountry = useColdOpenCountry(!state.selectedLibraryId && !behind);
  const seedCountry = libraryShown ? library!.country ?? null : (!state.selectedLibraryId ? coldCountry : null);
  const suggestions = useShelfSuggestions(state.savedBooks, state.selectedLibraryId, SUGGESTION_SOURCES, state.recentBooks,
    seedCountry, Boolean(state.selectedLibraryId) && !libraryShown && loadingLibrary);
  const suggested = useMemo(() => (suggestions.held ? heldSuggestionSlots(SUGGESTION_COUNT) : suggestions.books.map(suggestionEntry)), [suggestions.held, suggestions.books]);
  const withSuggestions = useMemo(() => [...entries, ...suggested], [entries, suggested]);
  const motion = useSuggestionMotion(suggestions.held ? null : suggested.map(entry => entry.key), state.savedBooks.map(book => book.bookKey),
    { result: suggestions.result, quiet: suggestions.quiet });
  // Focusing or pressing a suggestion means the reader is choosing from it.
  const noteInteraction = (event: { target: EventTarget }) => { if (event.target instanceof Element && event.target.closest('[data-suggested]')) noteSuggestionInteraction(); };
  const cachedLibrary = readReaderPreferences().selectedLibrary;
  const libraryName = library?.name || (loadingLibrary && cachedLibrary?.id === state.selectedLibraryId ? cachedLibrary.name : null);
  const badgeLibrary = library?.id === state.selectedLibraryId ? library.name : null;

  const behindState = useMemo<HomeState | null>(() => behind?.candidateId ? { search: { candidateId: behind.candidateId } } : null, [behind?.candidateId]);
  const routeState = behind ? behindState : location.state as HomeState | null;
  const latestState = useRef(routeState);
  latestState.current = routeState;
  const panelOpen = !desk && routeState?.overlay === 'panel';
  const openPanel = () => navigate(location.pathname, { state: { ...(routeState || {}), overlay: 'panel', panelPushed: true } });
  // The entry pushed by openPanel is left with Back. One that arrived another way (/app/settings) is replaced.
  const closePanel = useCallback(() => {
    const { overlay: _overlay, panelPushed, ...rest } = routeState || {};
    if (panelPushed) navigate(-1);
    else navigate(location.pathname, { replace: true, state: Object.keys(rest).length ? rest : null });
  }, [navigate, location.pathname, routeState]);
  const returnFocus = useCallback(() => personButton.current, []);

  // Library pop-up (plan Phase 7). "Change" in the side panel swaps the
  // panel's history entry for the pop-up's, so closing it returns to what
  // was under the panel, with focus on the person icon.
  const libraryOpen = !desk && routeState?.overlay === 'library';
  const libraryOpener = useRef<HTMLElement | null>(null);
  const returnFromLibrary = useCallback(() => libraryOpener.current?.isConnected ? libraryOpener.current : returnFocus(), [returnFocus]);
  const openLibrary = (control: HTMLElement) => {
    if (desk) { onOpenLibrary?.(); return; }
    libraryOpener.current = control;
    navigate(location.pathname, { state: { ...(latestState.current || {}), overlay: 'library', libraryPushed: true } });
  };
  const changeLibrary = () => {
    libraryOpener.current = personButton.current;
    const { overlay: _overlay, panelPushed, ...rest } = latestState.current || {};
    navigate(location.pathname, { replace: true, state: { ...rest, overlay: 'library', libraryPushed: Boolean(panelPushed) } });
  };
  // An old /app/libraries?q= address: its text goes into the pop-up's field
  // (handed over in same-tab memory, legacyHandoff.ts), for this opening only.
  const [libraryQuery, setLibraryQuery] = useState(() => routeState?.legacy === 'library' ? peekLegacyText('library') : undefined);
  useEffect(() => { if (!libraryOpen) setLibraryQuery(undefined); }, [libraryOpen]);
  const closeLibrary = useCallback(() => {
    const { overlay: _overlay, libraryPushed, ...rest } = latestState.current || {};
    if (libraryPushed) navigate(-1);
    else navigate(location.pathname, { replace: true, state: Object.keys(rest).length ? rest : null });
  }, [navigate, location.pathname]);

  // A shared library link that did not resolve lands here with a notice. It
  // is shown for this visit only, so it is taken out of the history entry.
  // After a search typed on a library page the notice says the search still
  // ran, and the arrival below takes the notice out with its own marker (one
  // navigation, so neither writes the other back).
  const [linkNotice] = useState(() => routeState?.libraryLink || null);
  const [noticeSearched] = useState(() => Boolean(routeState?.libraryLink && routeState.pageSearch && routeState.legacy === 'search' && peekLegacyText('search')));
  useEffect(() => {
    if (behind || !latestState.current?.libraryLink || latestState.current.legacy) return;
    const { libraryLink: _notice, ...rest } = latestState.current;
    navigate(location.pathname, { replace: true, state: Object.keys(rest).length ? rest : null });
  }, [navigate, location.pathname]);

  // Search on the shelf (plan Phase 5) with incremental "Show more" pagination.
  const search = useBookSearch();
  const searchEntry = routeState?.search;
  const candidateId = search.id ?? searchEntry?.candidateId ?? null;
  const [pageTick, setPageTick] = useState(0);
  const [visibleLimit, setVisibleLimit] = useState(RESULT_LIMIT);
  const [loadingMore, setLoadingMore] = useState(false);
  const moreRequest = useRef<AbortController | null>(null);
  useEffect(() => {
    moreRequest.current?.abort();
    moreRequest.current = null;
    setLoadingMore(false);
    setVisibleLimit(RESULT_LIMIT);
  }, [candidateId]);
  useEffect(() => () => moreRequest.current?.abort(), []);
  const remembered = candidatesFor(candidateId);
  const [query, setQuery] = useState(() => queryForCandidates(searchEntry?.candidateId));
  const [filters, setFilters] = useState<BookSearchFilters>(() => filtersForCandidates(searchEntry?.candidateId));
  const [filtersOpen, setFiltersOpen] = useState(false);
  const searching = search.status === 'searching' || search.status === 'failed';
  const showResults = Boolean(searchEntry) && (searching || Boolean(remembered));
  const activeFilters = useMemo(() => (candidateId ? filtersForCandidates(candidateId) : cleanBookFilters(filters)), [candidateId, filters]);
  const closestOnly = Boolean(candidateId && closestOnlyFor(candidateId));
  const allResults = useMemo(() => candidateId && remembered
    ? resultEntries({ savedBooks: state.savedBooks, ownKeys: shelfMatchesFor(candidateId), publicBooks: remembered, candidateId, limit: Number.MAX_SAFE_INTEGER })
    : [],
    [candidateId, remembered, state.savedBooks, pageTick]);
  const results = useMemo(() => allResults.slice(0, visibleLimit), [allResults, visibleLimit]);
  const serverNextOffset = candidateId ? nextOffsetFor(candidateId) : null;
  const hasMoreResults = allResults.length > visibleLimit || serverNextOffset != null;
  const showMoreResults = useCallback(async () => {
    if (!candidateId || loadingMore) return;
    if (allResults.length > visibleLimit) {
      setVisibleLimit(limit => limit + RESULT_LIMIT);
      return;
    }
    if (serverNextOffset == null) return;
    const text = queryForCandidates(candidateId) || search.query || query;
    const currentFilters = filtersForCandidates(candidateId);
    if (!text && !countActiveFilters(currentFilters)) return;
    moreRequest.current?.abort();
    const controller = new AbortController();
    moreRequest.current = controller;
    setLoadingMore(true);
    try {
      const ok = await loadMoreBookSearch(candidateId, text, serverNextOffset, controller.signal, undefined, {
        filters: currentFilters,
        preferredLibraryId: state.selectedLibraryId,
      });
      if (moreRequest.current !== controller) return;
      if (ok) {
        setVisibleLimit(limit => limit + RESULT_LIMIT);
        setPageTick(n => n + 1);
      }
    } finally {
      if (moreRequest.current === controller) {
        moreRequest.current = null;
        setLoadingMore(false);
      }
    }
  }, [candidateId, loadingMore, allResults.length, visibleLimit, serverNextOffset, search.query, query, state.selectedLibraryId]);

  const withoutSearch = (value: HomeState | null) => {
    const { search: _search, ...rest } = value || {};
    return Object.keys(rest).length ? rest : null;
  };
  const searchClosedByControl = useRef(false);
  const closeSearch = useCallback((focus: 'input' | 'shelf' | 'none') => {
    search.cancel();
    setQuery('');
    setFilters({});
    setFiltersOpen(false);
    const current = latestState.current;
    searchClosedByControl.current = Boolean(current?.search);
    if (current?.search?.pushed) navigate(-1);
    else if (current?.search) navigate(location.pathname, { replace: true, state: withoutSearch(current) });
    if (focus === 'none') return;
    requestAnimationFrame(() => {
      const target = focus === 'shelf' ? document.getElementById('my-shelf-heading') || document.getElementById(SHELF_SEARCH_ID) : document.getElementById(SHELF_SEARCH_ID);
      target?.focus({ preventScroll: true });
    });
  }, [search.cancel, navigate, location.pathname]);

  // Back (or any other way the search entry goes) returns to the shelf: stop
  // the search and empty the bar.
  const searchWasOpen = useRef(Boolean(searchEntry));
  useEffect(() => {
    const open = Boolean(searchEntry);
    if (searchWasOpen.current && !open) {
      // The button clears the search before navigating back. Do not clear
      // again when that navigation arrives, as the reader may be typing.
      if (!searchClosedByControl.current) { search.cancel(); setQuery(''); setFilters({}); setFiltersOpen(false); }
      searchClosedByControl.current = false;
    }
    searchWasOpen.current = open;
  }, [searchEntry, search.cancel]);
  // A search entry whose results are gone (the page was reloaded) is dropped.
  useEffect(() => {
    if (!behind && searchEntry && search.status === 'idle' && !remembered) navigate(location.pathname, { replace: true, state: withoutSearch(routeState) });
  }, [behind, searchEntry, search.status, remembered, navigate, location.pathname, routeState]);
  // Back from a book page restores the text and filters that found these results.
  useEffect(() => {
    if (!searchClosedByControl.current && searchEntry?.candidateId && candidatesFor(searchEntry.candidateId) && search.status === 'idle') {
      setQuery(queryForCandidates(searchEntry.candidateId));
      setFilters(filtersForCandidates(searchEntry.candidateId));
    }
  }, [searchEntry?.candidateId, search.status]);

  // The text typed on a library page while its search is the one showing
  // (the wait then names it): this visit only, never stored.
  const [pageSearch, setPageSearch] = useState<string | null>(null);
  const fromPage = useRef(false);
  const submit = async (
    text: string,
    retry = false,
    method: 'typed' | 'library_page' = fromPage.current && retry ? 'library_page' : 'typed',
    overrideFilters?: BookSearchFilters,
  ) => {
    const trimmed = text.trim();
    const usedFilters = cleanBookFilters(overrideFilters ?? filters);
    const hasFilter = countActiveFilters(usedFilters) > 0;
    if (!trimmed && !hasFilter) return;
    if (method === 'typed') { fromPage.current = false; setPageSearch(null); }
    const pushed = !latestState.current?.search;
    if (pushed) navigate(location.pathname, { state: { ...(latestState.current || {}), search: { pushed: true } } });
    (home.current?.closest('.desk-shelf') || document.getElementById('main-content'))?.scrollTo?.(0, 0);
    // Leave the field (this closes the phone keyboard) for the results heading.
    requestAnimationFrame(() => resultsHeading.current?.focus({ preventScroll: true }));
    const options = hasFilter || state.selectedLibraryId
      ? { filters: hasFilter ? usedFilters : undefined, preferredLibraryId: state.selectedLibraryId || undefined }
      : undefined;
    const answer = await search.run(trimmed, state.savedBooks, options);
    if (!answer) return;
    if (!retry) trackBookSearch(answer, method);
    if (answer.kind === 'exact') {
      // From a library page the book takes the shelf entry's place, as it does for a search that added its own entry.
      navigate('/app/books/' + encodeURIComponent(answer.book.bookKey), { replace: pushed || method === 'library_page', state: { from: 'shelf', source: isbnSource(trimmed || usedFilters.isbn || ''), book: answer.book } });
      return;
    }
    const current = latestState.current;
    if (answer.kind === 'results' && current?.search) navigate(location.pathname, { replace: true, state: { ...current, search: { ...current.search, candidateId: answer.id } } });
  };
  const changeQuery = (value: string) => {
    setQuery(value);
    if (!value && !countActiveFilters(filters) && searchEntry) closeSearch('none');
  };
  const clearQuery = () => {
    if (searchEntry) closeSearch('input');
    else { setQuery(''); setFilters({}); document.getElementById(SHELF_SEARCH_ID)?.focus(); }
  };
  const removeFilter = (key: keyof BookSearchFilters) => {
    const next = { ...filters };
    delete next[key];
    setFilters(next);
    if (query.trim() || countActiveFilters(next) > 0) void submit(query, false, 'typed', next);
    else if (searchEntry) closeSearch('input');
  };

  const changeView = (next: ShelfView) => {
    setView(next);
    if (!writeReaderPreferences({ shelfView: next })) reportStorageFailure();
  };
  // Scan pop-up (plan Phase 6). It opens over whatever is showing (shelf or
  // results) as its own history entry. Focus goes back to the button that
  // opened it, or to the search bar after "Search by title".
  const scanOpen = !wide && routeState?.overlay === 'scan';
  const scanOpener = useRef<HTMLElement | null>(null);
  const focusAfterScan = useRef<'opener' | 'search'>('opener');
  const scanLookup = useRef<AbortController | null>(null);
  // The last ISBN counted as a search: a retry of it (the barcode still held up) is the same search.
  const countedIsbn = useRef<string | null>(null);
  const goScan = (opener: HTMLElement) => {
    scanOpener.current = opener;
    focusAfterScan.current = 'opener';
    trackEvent('barcode_scan', { step: 'opened' });
    navigate(location.pathname, { state: { ...(latestState.current || {}), overlay: 'scan', scanPushed: true } });
  };
  const closeScan = useCallback(() => {
    scanLookup.current?.abort();
    const { overlay: _overlay, scanPushed, ...rest } = latestState.current || {};
    if (scanPushed) navigate(-1);
    else navigate(location.pathname, { replace: true, state: Object.keys(rest).length ? rest : null });
  }, [navigate, location.pathname]);
  const scanReturnFocus = useCallback(() => {
    if (focusAfterScan.current === 'search') return document.getElementById(SHELF_SEARCH_ID);
    const opener = scanOpener.current;
    return opener?.isConnected ? opener : document.querySelector<HTMLElement>('.search-bar-scan');
  }, []);
  const searchByTitle = () => { focusAfterScan.current = 'search'; closeScan(); };
  useEffect(() => { if (!scanOpen) { scanLookup.current?.abort(); countedIsbn.current = null; } }, [scanOpen]);
  useEffect(() => () => scanLookup.current?.abort(), []);
  // A scanned or typed ISBN goes through the same public search as the bar.
  // One book: open it in place of the pop-up's entry, so Back from the book
  // returns to what was under the pop-up. A placeholder record (no public
  // book data for this ISBN) is "no known book"; a failed lookup is not.
  const lookUpIsbn = async (isbn: string, source: ScanSource): Promise<ScanAnswer> => {
    scanLookup.current?.abort();
    const controller = new AbortController();
    scanLookup.current = controller;
    let answer;
    try { answer = await runBookSearch(isbn, state.savedBooks, controller.signal); }
    catch { return 'failed'; }
    if (controller.signal.aborted || latestState.current?.overlay !== 'scan') return 'failed';
    if (countedIsbn.current !== isbn) trackBookSearch(answer, source === 'camera' ? 'scan' : 'typed');
    countedIsbn.current = isbn;
    const replace = Boolean(latestState.current?.scanPushed);
    if (answer.kind === 'exact') {
      if (answer.book.metadataStatus === 'missing') return 'unknown';
      navigate('/app/books/' + encodeURIComponent(answer.book.bookKey), { replace, state: { from: 'shelf', source, book: answer.book } });
      return 'opened';
    }
    if (answer.kind === 'results') {
      if (!candidatesFor(answer.id)?.length && !shelfMatchesFor(answer.id).length) return 'unknown';
      // Several books for one ISBN (rare): show them as search results.
      const { overlay: _overlay, scanPushed: _pushed, ...rest } = latestState.current || {};
      search.cancel();
      setQuery(isbn);
      navigate(location.pathname, { replace, state: { ...rest, search: { pushed: true, candidateId: answer.id } } });
      return 'opened';
    }
    return 'failed';
  };

  // Arrival from an old address (plan Phase 12, legacyRedirects.tsx):
  // /app/search focuses the search bar; /app/search?q= runs that search once.
  // The marker leaves the history entry and the text leaves memory. The work
  // waits for a timer so React's development double effects run it once.
  // A search typed on a library page (ui/library/SelectLibraryLink.tsx,
  // `pageSearch`) arrives the same way; its results take this entry's place
  // instead of adding one, so one Back returns to the library page, and a
  // "link not found" notice that came with it leaves the entry here too.
  const arrival = behind ? undefined : routeState?.legacy;
  useEffect(() => {
    if (!arrival) return;
    const timer = setTimeout(() => {
      const { legacy: _legacy, pageSearch: page, libraryLink: _notice, ...rest } = latestState.current || {};
      const text = arrival === 'search' ? peekLegacyText('search') : undefined;
      const typedOnPage = Boolean(page && text);
      const next: HomeState = typedOnPage ? { ...rest, search: { pushed: false } } : rest;
      const base = Object.keys(next).length ? next : null;
      clearLegacyText('search');
      clearLegacyText('library');
      latestState.current = base;
      navigate(location.pathname, { replace: true, state: base });
      if (text && typedOnPage) { setQuery(text); fromPage.current = true; setPageSearch(text); void submit(text, false, 'library_page'); }
      else if (text) { setQuery(text); void submit(text); }
      else if (arrival === 'focus-search') requestAnimationFrame(() => document.getElementById(SHELF_SEARCH_ID)?.focus());
    });
    return () => clearTimeout(timer);
  }, [arrival]);

  const clearViewed = async () => {
    const books = state.recentBooks;
    // One undo notice at a time: the newest replaces "Removed … · Undo".
    if (await clearRecentBooks()) { dismissRemoval?.(); setCleared(books); }
  };
  useEffect(() => { if (removedBook) setCleared(null); }, [removedBook]);
  useEffect(() => {
    if (!cleared) return;
    const timer = setTimeout(() => setCleared(null), 10_000);
    return () => clearTimeout(timer);
  }, [cleared]);

  const empty = entries.length === 0;
  const count = entries.length;
  // One ask per screen: the account invite wins the slot (shown, or still finding out, as it is until it reports); the home-screen nudge waits.
  const [inviteAsk, setInviteAsk] = useState<InviteAsk>('pending');
  useShelfFocusKeeper(home, [showResults, view, perBay, ...withSuggestions.map(entry => entry.key)].join('\n'));
  const resultsStatus = search.status === 'searching' ? 'searching' : search.status === 'failed' ? 'failed' : 'results';
  // The chosen library's background check for these results (plan Phase 8).
  // Only for a library whose catalog the app can read; none chosen, nothing.
  const checkable = Boolean(badgeLibrary && library?.capabilities.publicAvailability);
  const marksText = effectiveSearchText(queryForCandidates(candidateId), activeFilters);
  const marks = useLibraryMarks({ active: showResults && resultsStatus === 'results' && results.length > 0 && checkable,
    libraryId: state.selectedLibraryId, candidateId, entries: results, query: marksText });
  const markedCount = useMarkedCount(badgeLibrary ? results : []);
  const [promptDismissed, setPromptDismissed] = useState(() => Boolean(readReaderPreferences().libraryPromptDismissed));
  const dismissLibraryPrompt = useCallback(() => {
    writeReaderPreferences({ libraryPromptDismissed: true });
    setPromptDismissed(true);
  }, []);
  useEffect(() => {
    if (!behind && library && !promptDismissed) dismissLibraryPrompt();
  }, [behind, library, promptDismissed, dismissLibraryPrompt]);
  const catalog = library?.capabilities.catalogLink ? webLink(library.catalogUrl) : undefined;
  // "My library" over the name (Main board). After the prompt is dismissed or a
  // library is removed on phone/rail, keep a compact "Choose a library" control
  // visible so picking a library never becomes a dead end.
  const libraryRow = wide ? null : libraryName ? <div className="home-library-row">
    <span className="home-library-tile"><LibraryGlyph size={20} /></span>
    <span className="home-library-text">
      <span className="home-library-caption">{m.home.myLibrary}</span>
      {catalog ? <a className="home-library" href={catalog} target="_blank" rel="noreferrer" aria-label={m.common.namedNewTab(libraryName)}
        onClick={() => trackEvent('catalog_open', { ...libraryParams(library!), event_source: 'shelf' })}>{libraryName}</a>
        : <span className="home-library">{libraryName}</span>}
    </span>
    <button type="button" className="home-text-button" aria-label={m.home.changeLibrary} aria-haspopup="dialog"
      onClick={event => openLibrary(event.currentTarget)}>{m.common.change}</button>
  </div> : !state.selectedLibraryId && promptDismissed && !recoveryMode ? <button type="button" className="home-text-button home-choose-library" aria-haspopup="dialog"
    onClick={event => openLibrary(event.currentTarget)}><LibraryGlyph size={18} />{m.panel.chooseLibrary}</button> : null;
  // The library's verdict is read out when it is not a find (a find already is).
  const verdict = marks.checking ? null : marks.verdict;
  const announcement = !showResults ? '' : resultsStatus === 'searching' ? m.results.searching : resultsStatus === 'failed' ? m.results.couldntSearch
    : !results.length ? m.results.noBooks
      : badgeLibrary && verdict && verdict.kind !== 'found' ? m.home.books(results.length) + '. ' + (verdict.kind === 'none' ? m.results.verdictNotFound(badgeLibrary) : m.results.verdictCouldntCheck(badgeLibrary))
        : m.home.resultsAnnouncement(results.length, badgeLibrary, marks.checking, markedCount);
  const scan = wide ? undefined : goScan;
  const backToShelf = <button type="button" className="home-text-button results-back" onClick={() => closeSearch('shelf')}><BackGlyph />{m.home.backToShelf}</button>;
  const shelf = <>
    {empty ? <div className="cold-open-suggestions">
      {/* "Ready to search" and the search bar are in the top bar (intro). */}
      <Bookcase entries={suggested} libraryName={badgeLibrary} perBay={perBay} openKey={openKey} motion={motion} />
    </div> : <section className="my-shelf" aria-labelledby="my-shelf-heading">
      <div className="my-shelf-heading">
        <h1 id="my-shelf-heading" tabIndex={-1}>{m.home.myReadingShelf}</h1>
        <span>{m.home.books(count)}</span>
      </div>
      {view === 'list' && count > 1 ? <ShelfList entries={withSuggestions} libraryName={badgeLibrary} motion={motion} />
        : <Bookcase entries={withSuggestions} libraryName={badgeLibrary} perBay={perBay} openKey={openKey} motion={motion} />}
    </section>}
    {!empty && !wide && <AccountInvite savedCount={state.savedBooks.length + state.savedContent.length} onAsk={setInviteAsk} />}
    {!wide && !behind && <HomeScreenNudge libraryChosen={Boolean(state.selectedLibraryId)} libraryName={badgeLibrary || libraryName}
      otherAsk={!empty && inviteAsk !== 'none'} />}
    <SpineRow books={state.recentBooks} onClear={() => { void clearViewed(); }} disabled={recoveryMode} />
  </>;
  const resultsPane = <ResultsShelf ref={resultsHeading} status={resultsStatus} entries={results} view={view}
    onRetry={() => { void submit(search.query || query, true); }} onScan={scan} libraryName={badgeLibrary} checking={marks.checking} reserveLine={checkable}
    back={wide ? backToShelf : undefined} perBay={perBay} openKey={openKey} verdict={verdict} onRetryCheck={marks.retry} catalogHref={catalog}
    waitingFor={pageSearch && checkable ? pageSearch : null}
    activeFilters={showResults ? activeFilters : undefined}
    onRemoveFilter={removeFilter}
    closestOnly={closestOnly}
    onChooseLibrary={openLibrary}
    hasMore={hasMoreResults} loadingMore={loadingMore} onShowMore={() => { void showMoreResults(); }} />;

  const filterCount = countActiveFilters(filters);
  const closeFilters = () => {
    setFiltersOpen(false);
    requestAnimationFrame(() => document.querySelector<HTMLElement>('.search-bar-filters')?.focus({ preventScroll: true }));
  };

  return <div ref={home} className={'home' + (desk ? ' home-desk home-' + layout : '')} style={desk ? { '--bay-cols': perBay } as CSSProperties : undefined}
    onPointerDownCapture={noteInteraction} onFocusCapture={noteInteraction}>
    {linkNotice && <p className="home-notice" role="status">{libraryLinkMessage(linkNotice, m, noticeSearched)}</p>}
    <TopBar ref={personButton} layout={layout} panelOpen={panelOpen} onOpenPanel={openPanel} intro={empty && !showResults ? <EmptyShelf /> : undefined}
      search={{
        value: query,
        onChange: changeQuery,
        onSubmit: text => { if (layout === 'phone') setFiltersOpen(false); void submit(text); },
        onClear: clearQuery,
        onScan: scan,
        active: showResults,
        filtersOpen,
        activeFilterCount: filterCount,
        onToggleFilters: () => setFiltersOpen(open => !open),
      }}
      belowSearch={<AdvancedSearchPanel
        open={filtersOpen}
        filters={filters}
        onChange={setFilters}
        onSubmit={() => { if (layout === 'phone') setFiltersOpen(false); void submit(query); }}
        onClear={() => setFilters({})}
        onClose={closeFilters}
      />}
      leading={showResults && !wide ? backToShelf : libraryRow}
      trailing={showResults ? results.length > 0 && resultsStatus === 'results' ? <ViewSwitch view={view} onChange={changeView} /> : undefined
        : count > 1 ? <ViewSwitch view={view} onChange={changeView} /> : undefined} />
    {!wide && !showResults && !behind && !libraryName && !state.selectedLibraryId && !promptDismissed && !recoveryMode && <section className="home-library-prompt" aria-labelledby="library-prompt-title">
      <h2 id="library-prompt-title"><LibraryGlyph size={20} />{m.home.choosePromptTitle}</h2>
      <p>{m.home.choosePromptLine}</p>
      <button type="button" className="home-button" aria-haspopup="dialog" onClick={event => openLibrary(event.currentTarget)}>{m.home.findMyLibrary}</button>
      {/* The prompt goes: focus moves on to the search bar, not the top of the page. */}
      <button type="button" className="home-text-button" onClick={() => { dismissLibraryPrompt(); document.getElementById(SHELF_SEARCH_ID)?.focus({ preventScroll: true }); }}>{m.common.notNow}</button>
    </section>}
    <ShelfStage showResults={showResults} shelf={shelf} results={resultsPane} />
    <p className="visually-hidden" role="status" aria-live="polite">{announcement}</p>
    {cleared && <div className="undo-notice home-undo" role="status"><span>{m.home.viewedBeforeCleared}</span>
      {restoreRecentBooks && <button type="button" onClick={async () => { if (await restoreRecentBooks(cleared)) setCleared(null); }}>{m.common.undo}</button>}</div>}
    {!desk && <SidePanel open={panelOpen} onClose={closePanel} returnFocus={returnFocus} onChangeLibrary={changeLibrary} />}
    {!desk && <LibraryPickerDialog open={libraryOpen} onClose={closeLibrary} returnFocus={returnFromLibrary} initialQuery={libraryQuery} />}
    {!wide && <ScanDialog open={scanOpen} onClose={closeScan} onIsbn={lookUpIsbn} onSearchByTitle={searchByTitle} returnFocus={scanReturnFocus} />}
  </div>;
}


/** How many of these result cards the chosen library has marked. */
function useMarkedCount(entries: readonly ResultEntry[]): number {
  const holdings = useHoldingsStore();
  useSyncExternalStore(holdings.subscribe, holdings.version, holdings.version);
  return entries.filter(entry => resultAnswer(holdings, entry) === 'found').length;
}
