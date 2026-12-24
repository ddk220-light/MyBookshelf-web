import { forwardRef, useMemo, useSyncExternalStore, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { holdingsLabel, useHoldingsStore } from '../../holdings';
import { useMessages } from '../../i18n';
import { getCachedReviewSummary, useReviewSummariesForBooks } from '../../reviews/reviewApi';
import type { BookSearchFilters } from '../../types';
import { cleanBookFilters, languageLabelFor } from '../home/AdvancedSearchPanel';
import { BarcodeGlyph, CloseGlyph, LibraryGlyph } from '../home/homeIcons';
import { Bay } from '../shelf/Bookcase';
import { BookCover3D } from '../shelf/BookCover3D';
import { ShelfList } from '../shelf/ShelfList';
import { BOOKS_PER_BAY, bayRows } from '../shelf/shelfLayout';
import type { ShelfView } from '../shelf/ViewSwitch';
import type { ResultEntry } from './searchResults';
import { resultAnswer, type MarksVerdict } from './useLibraryMarks';
import './search.css';

export const RESULTS_HEADING_ID = 'search-results-heading';
export type ResultsStatus = 'searching' | 'failed' | 'results';

/**
 * Search results in place of the saved shelf (Results and SearchStates
 * boards): ghost books while searching, up to twelve covers on bays (or the
 * list), "No books found" with the scan button, or "Couldn't search" with
 * Try again.
 */
export const ResultsShelf = forwardRef<HTMLHeadingElement, {
  status: ResultsStatus;
  entries: ResultEntry[];
  view: ShelfView;
  onRetry: () => void;
  onScan?: (opener: HTMLElement) => void;
  libraryName?: string | null;
  checking?: boolean;
  /** Keep the line's place while results are shown (a check can run). */
  reserveLine?: boolean;
  /** "Back to my reading shelf", drawn beside the library line (wide widths). */
  back?: ReactNode;
  perBay?: number;
  /** The book open in the desktop middle slot: its cover is outlined. */
  openKey?: string | null;
  /** What the library's check of these results came to, once it has ended. */
  verdict?: MarksVerdict;
  /** Try again for a check that couldn't answer. */
  onRetryCheck?: () => void;
  /** The library's own catalog, offered when the check couldn't answer. */
  catalogHref?: string;
  /** The text typed on a library page: the wait names it and the library. */
  waitingFor?: string | null;
  /** Active Advanced Search filters displayed as removable chips. */
  activeFilters?: BookSearchFilters;
  onRemoveFilter?: (key: keyof BookSearchFilters) => void;
  /** True when results are closest-match backfill because no direct match existed. */
  closestOnly?: boolean;
  /** Opens library picker when public results are empty and no library is chosen. */
  onChooseLibrary?: (opener: HTMLElement) => void;
  /** Whether more search results can be revealed or fetched. */
  hasMore?: boolean;
  loadingMore?: boolean;
  onShowMore?: () => void;
}>(function ResultsShelf({ status, entries, view, onRetry, onScan, libraryName = null, checking = false, reserveLine = false, back, perBay = BOOKS_PER_BAY, openKey = null,
  verdict = null, onRetryCheck, catalogHref, waitingFor = null, activeFilters, onRemoveFilter, closestOnly = false, onChooseLibrary, hasMore = false, loadingMore = false, onShowMore }, heading) {
  const holdings = useHoldingsStore();
  const m = useMessages();
  useSyncExternalStore(holdings.subscribe, holdings.version, holdings.version);
  const answerFor = (entry: ResultEntry) => libraryName ? resultAnswer(holdings, entry) : undefined;
  const shown = status === 'results' && entries.length > 0;
  const reviewTargets = useMemo(
    () => (shown && view !== 'list' ? entries.map(e => ({ bookKey: e.key, workId: e.book?.workId })) : []),
    [shown, view, entries],
  );
  useReviewSummariesForBooks(reviewTargets);
  const title = status === 'searching' ? m.results.searching : status === 'failed' ? m.results.couldntSearch : entries.length ? m.results.heading : m.results.noBooks;
  const message = status === 'failed' || (status === 'results' && !entries.length);
  const looking = waitingFor ? m.results.lookingFor(waitingFor, libraryName) : m.results.lookingIn(libraryName);
  const settled = shown && libraryName && verdict && !checking ? verdict : null;
  const cleanedFilters = activeFilters ? cleanBookFilters(activeFilters) : {};
  const filterChips: Array<{ key: keyof BookSearchFilters; label: string }> = [
    ...(cleanedFilters.title ? [{ key: 'title' as const, label: `${m.search.fieldTitle}: ${cleanedFilters.title}` }] : []),
    ...(cleanedFilters.author ? [{ key: 'author' as const, label: `${m.search.fieldAuthor}: ${cleanedFilters.author}` }] : []),
    ...(cleanedFilters.isbn ? [{ key: 'isbn' as const, label: `${m.search.fieldIsbn}: ${cleanedFilters.isbn}` }] : []),
    ...(cleanedFilters.subject ? [{ key: 'subject' as const, label: `${m.search.fieldSubject}: ${cleanedFilters.subject}` }] : []),
    ...(cleanedFilters.language ? [{ key: 'language' as const, label: `${m.search.fieldLanguage}: ${languageLabelFor(cleanedFilters.language)}` }] : []),
  ];
  // Read out by the status line below the shelf; the buttons are reachable here.
  const line = settled ? <div className={'results-verdict results-verdict-' + settled.kind}>
    <p aria-hidden="true">{settled.kind === 'found' ? m.results.verdictFound(settled.count, libraryName!) : settled.kind === 'none' ? m.results.verdictNotFound(libraryName!) : m.results.verdictCouldntCheck(libraryName!)}</p>
    {settled.kind === 'couldnt' && (onRetryCheck || catalogHref) && <span className="results-verdict-actions">
      {onRetryCheck && <button type="button" className="home-text-button" onClick={onRetryCheck}>{m.common.tryAgain}</button>}
      {catalogHref && <a className="home-text-button" href={catalogHref} target="_blank" rel="noreferrer">{m.results.searchCatalogYourself}</a>}
    </span>}
  </div> : <p className={'results-library' + (waitingFor && checking ? ' results-waiting' : '')} aria-hidden="true">
    {checking && <span className="results-library-looking">{looking}</span>}
  </p>;
  return <section className="search-results" aria-labelledby={RESULTS_HEADING_ID} aria-busy={status === 'searching' || undefined}>
    {back && <div className="results-head">{back}{shown && libraryName && line}</div>}
    {filterChips.length > 0 && <div className="results-filter-chips" role="list" aria-label={m.search.advancedHeading}>
      {filterChips.map(chip => <span key={chip.key} role="listitem">
        {onRemoveFilter ? <button type="button" className="filter-chip" aria-label={m.search.removeFilter(chip.label)} onClick={() => onRemoveFilter(chip.key)}>
          <span>{chip.label}</span><CloseGlyph size={13} />
        </button> : <span className="filter-chip">{chip.label}</span>}
      </span>)}
    </div>}
    <h2 id={RESULTS_HEADING_ID} ref={heading} tabIndex={-1} className={message ? 'search-message' : 'visually-hidden'}>{title}</h2>
    {status === 'searching' && waitingFor && <p className="results-library results-waiting" aria-hidden="true"><span className="results-library-looking">{looking}</span></p>}
    {status === 'searching' && <GhostBays perBay={perBay} />}
    {status === 'failed' && <button type="button" className="home-button search-message-action" onClick={onRetry}>{m.common.tryAgain}</button>}
    {status === 'results' && !entries.length && <div className="search-no-results">
      {!libraryName && onChooseLibrary && <button type="button" className="home-button search-message-action" onClick={event => onChooseLibrary(event.currentTarget)}>
        <LibraryGlyph size={18} />{m.results.searchLibraryPrompt}
      </button>}
      <h3>{m.results.thingsToTry}</h3>
      <ul>
        <li>{m.results.tipSpelling}</li>
        <li>{m.results.tipAuthor}</li>
        <li>{m.results.tipIsbn}</li>
      </ul>
      {onScan && <button type="button" className="home-button home-button-outline search-message-action" onClick={event => onScan(event.currentTarget)}><BarcodeGlyph size={22} />{m.results.scanBarcode}</button>}
      <Link className="home-text-button" to="/app/report" state={{ reportScreen: 'search' }}>{m.results.tellUs}</Link>
    </div>}
    {shown && closestOnly && <p className="results-closest-note">{m.results.closestMatches}</p>}
    {!back && shown && libraryName && (reserveLine || checking) && line}
    {shown && (view === 'list'
      ? <ShelfList entries={entries} libraryName={libraryName} mine={entry => (entry as ResultEntry).mine} answerFor={entry => answerFor(entry as ResultEntry)} pop />
      : <div className="home-bookcase results-bookcase">
        {bayRows(entries, perBay).map((row, index) => <Bay key={index}>
          <ul className="bay-books result-captions">{row.map(entry => {
            const answer = answerFor(entry);
            const label = holdingsLabel(answer, m);
            const summary = getCachedReviewSummary(entry.key, entry.book?.workId);
            const byline = [...entry.authors.filter(Boolean), entry.year].filter(Boolean).join(' · ');
            return <li key={entry.key}>
              <BookCover3D entry={entry} mine={entry.mine} open={entry.key === openKey} libraryName={answer === 'found' ? libraryName : null} status={label} pop
                ratingAvg={summary?.ratingAvg} ratingCount={summary?.count} />
              <span className="result-caption" aria-hidden="true">
                <strong>{entry.title}</strong>
                {byline && <span>{byline}</span>}
                {label && <span className="cover-answer">{label}</span>}
              </span>
            </li>;
          })}</ul>
        </Bay>)}
      </div>)}
    {shown && hasMore && onShowMore && <div className="results-more">
      <button type="button" className="home-button home-button-outline results-more-button" disabled={loadingMore} aria-busy={loadingMore || undefined} onClick={onShowMore}>
        {loadingMore ? m.common.loading : m.results.showMore}
      </button>
    </div>}
  </section>;
});

/** Bays of plain book shapes while the search runs (12 slots total). */
function GhostBays({ perBay }: { perBay: number }) {
  const total = 12;
  const count = Math.max(1, Math.ceil(total / Math.max(1, perBay)));
  return <div className="home-bookcase results-bookcase ghost-bookcase" aria-hidden="true">
    {Array.from({ length: count }, (_, row) => <Bay key={row}>
      <div className="bay-books">{Array.from({ length: row === count - 1 ? total - perBay * row : perBay }, (_, slot) => <span key={slot} className="ghost-book" />)}</div>
    </Bay>)}
  </div>;
}
