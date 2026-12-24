import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { publicApi } from '../../api';
import { useAccountSession } from '../../auth/AccountSessionProvider';
import type { BookNavigation } from '../../bookNavigation';
import { useCatalogMetadata } from '../../catalogMetadata';
import { goodreadsUrl, messageFor, sourceFromLocation, useLibrary } from '../../context';
import { openedFrom, outcomeOf, trackEvent } from '../../googleTag';
import { currentMessages, useMessages, type Messages } from '../../i18n';
import { SAVED_BOOKS_CAP } from '../../localState';
import { bookAlertDismissed, findSavedBook, noteAnswerSeen } from '../../oneShelfState';
import { reportSuggestion } from '../../suggestions/serverSource';
import type { PublicBook } from '../../types';
import { useCoverImage } from '../BookCard';
import { useDeskSlot } from '../desk/layoutMode';
import { BackGlyph, ExternalGlyph } from '../home/homeIcons';
import { SlotClose } from '../panel/PanelPage';
import { useHistoryOverlay } from '../home/useHistoryOverlay';
import { LibraryPickerDialog } from '../library/LibraryPickerDialog';
import { spinePalette } from '../shelf/spineColors';
import { answerLabel, LibraryAnswerCard } from './LibraryAnswerCard';
import { LibraryAttribution } from '../LibraryAttribution';
import { SaveButton } from './SaveButton';
import { AnswerAccountPrompt } from './AnswerAccountPrompt';
import { BookAlertCard } from './BookAlertCard';
import type { ShareTarget } from './AnswerShareRow';
import { useLibraryAnswer } from './useLibraryAnswer';
import { BookHeaderRatingBadge, BookReviewsSection } from '../../reviews/BookReviewsSection';
import { getCachedReviewSummary, useReviewSummariesForBooks } from '../../reviews/reviewApi';
import { formatRatingNumber } from '../../reviews/reviewTypes';
import { MiniStarGlyph } from '../../reviews/StarRating';
import '../home/home.css';
import './book.css';

const SHORT_ABOUT = 450;

/** The year from the public record's date ("1999", "1999-05-01", "May 1999"). */
export function firstPublishedYear(value?: string): string | null {
  return /\b(\d{4})\b/.exec(value || '')?.[1] || null;
}

/**
 * "First published 1999" only for an Open Library work, whose date is the
 * work's first publication. Any other record (an ISBN, a catalog record) is
 * one edition, and its date is that edition's: "Published 2002".
 */
export function publishedLine(book: Pick<PublicBook, 'bookKey' | 'publishedDate'>, m: Messages = currentMessages()): string | null {
  const year = firstPublishedYear(book.publishedDate);
  if (!year) return null;
  return /^v1:openlibrary:OL\d+W$/.test(book.bookKey) ? m.book.firstPublished(year) : m.book.published(year);
}

/** Open Library: the work page when the work is known, else the ISBN page, else nothing. */
export function openLibraryUrl(book: Pick<PublicBook, 'bookKey' | 'workId' | 'isbn13'>): string | null {
  const work = book.workId || /^v1:openlibrary:(OL\d+W)$/.exec(book.bookKey)?.[1];
  if (work && /^OL\d+W$/.test(work)) return 'https://openlibrary.org/works/' + work;
  return book.isbn13 ? 'https://openlibrary.org/isbn/' + book.isbn13 : null;
}

// The history entries whose open was counted, for this page load
// only (memory, never browser storage).
const countedOpens = new Set<string>();
function firstOpen(entry: string): boolean {
  if (countedOpens.has(entry)) return false;
  countedOpens.add(entry);
  if (countedOpens.size > 500) countedOpens.delete(countedOpens.values().next().value as string);
  return true;
}

/**
 * The one-shelf book page (Book, BookChecked and BookStates boards): the
 * cover standing up, title, author, first published and ISBN; one button to
 * add the book to the shelf or take it off; the chosen library's answer (or
 * "Find my library"); About this book when there is a description; and
 * Goodreads and Open Library. A placeholder record (no public data for an
 * ISBN) shows only what is known. Choosing a library here opens the library
 * pop-up over the page and checks this book without leaving it.
 *
 * In the desktop middle slot (DeskBook board) the page has a close button (×)
 * instead of Back, the library picker is the layout's (the left column at
 * wide widths), and no "Added to your reading shelf" notice is needed at wide widths:
 * the shelf beside the book shows it.
 */
export function ShelfBookPage() {
  const slot = useDeskSlot();
  const m = useMessages();
  const { bookKey } = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const navigation = location.state as BookNavigation | null;
  const libraryState = useLibrary();
  const { state, rememberBook, saveBook, unsaveBook } = libraryState;
  const { session } = useAccountSession();
  const supplied = navigation?.book && navigation.book.bookKey === bookKey ? navigation.book : null;
  const [resolved, setResolved] = useState<PublicBook | null>(supplied);
  const [error, setError] = useState<string | null>(null);
  const enriched = useCatalogMetadata(resolved);
  const book = enriched?.bookKey === bookKey ? enriched : null;
  const title = book?.title || (error ? m.book.unavailable : m.book.details);
  useEffect(() => {
    const previous = document.title;
    const next = title + ' | MyBookshelf';
    document.title = next;
    return () => { if (document.title === next) document.title = previous; };
  }, [title]);

  useEffect(() => {
    let active = true;
    setResolved(supplied); setError(null);
    if (!bookKey) { setError(currentMessages().book.couldNotLoad); return; }
    publicApi.resolveBook(bookKey, state.selectedLibraryId).then(result => {
      if (!active) return;
      if (!supplied) { setResolved(result); return; }
      if (result.bookKey !== supplied.bookKey) return;
      setResolved({
        ...supplied,
        description: result.description ?? supplied.description,
        publishedDate: result.publishedDate ?? supplied.publishedDate,
        isbn13: supplied.isbn13 ?? result.isbn13,
        metadataStatus: result.metadataStatus,
      });
    }).catch(failure => { if (active && !supplied) setError(messageFor(failure, currentMessages().book.couldNotLoad)); });
    return () => { active = false; };
    // Navigation state does not change which book this is.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookKey]);

  // Opening a book records it in Viewed before (the browser's, or the account's when signed in), once per visible open.
  const opened = useRef<string | null>(null);
  useEffect(() => {
    if (!book?.bookKey || libraryState.loadingAccount) return;
    const key = book.bookKey;
    const record = () => { if (document.visibilityState === 'visible' && opened.current !== key) { opened.current = key; void rememberBook(book, sourceFromLocation(navigation)); } };
    record();
    document.addEventListener('visibilitychange', record);
    return () => document.removeEventListener('visibilitychange', record);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book?.bookKey, rememberBook, libraryState.loadingAccount]);
  // Opened from a shelf suggestion (router state only): counted in the
  // anonymous log, with the book key and nothing else, once per history entry
  // (the page drawn again, or Back and Forward to it, is the same open).
  const fromSuggestion = Boolean(navigation?.suggested && navigation.book?.bookKey === bookKey);
  useEffect(() => {
    if (!fromSuggestion || !bookKey || !firstOpen(location.key)) return;
    reportSuggestion('opened', bookKey);
  }, [fromSuggestion, bookKey, location.key]);
  // Google Analytics (googleTag.ts): how the page was opened, never which book; once per history entry, as above.
  const openSource = openedFrom(navigation);
  const bookShown = Boolean(book);
  useEffect(() => {
    if (bookShown && firstOpen('page ' + location.key + ' ' + bookKey)) trackEvent('book_open', { event_source: openSource });
    // An overlay over the page has its own history entry and is not another open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookShown, bookKey]);
  useEffect(() => {
    if (book && opened.current === book.bookKey && libraryState.updateRecentDisplay) void libraryState.updateRecentDisplay(book);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [book?.bookKey, book?.title, book?.authors.join('\u0000'), book?.coverUrl, book?.isbn13, libraryState.updateRecentDisplay]);

  // Back: to the same results (no new search) or the shelf.
  const from = navigation?.from || (navigation?.source === 'search' || navigation?.searchState ? 'search' : 'shelf');
  const backState = from === 'search' && navigation?.searchState?.shelf && navigation.searchState.candidateId ? { search: { candidateId: navigation.searchState.candidateId } } : null;
  const goBack = (event: MouseEvent<HTMLAnchorElement>) => {
    // Opened from inside the app: the previous entry is that screen, as it was.
    if (navigation?.from && location.key !== 'default' && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      navigate(-1);
    }
  };
  const back = slot ? <SlotClose label={m.book.closeBook} onClose={slot.close} />
    : <Link className="back-link shelf-book-back" to="/" state={backState} onClick={goBack}><BackGlyph size={20} />{m.common.back}</Link>;

  // Library pop-up over the book (its own history entry).
  const picker = useHistoryOverlay('library');
  const card = useLibraryAnswer(bookKey, Boolean(book));
  // Google Analytics: an answer that is shown, and the way to the catalog, with
  // the library and never the book. Checking again shows a new answer.
  const shownAnswer = book && card.kind === 'library' && card.answer !== 'checking' && card.answer !== 'unsupported' ? card.answer : null;
  // The book-alert card (remember-us plan, pick 1) takes the account invite's
  // place under a "not found" the server offered an alert for, unless "Not
  // now" was pressed twice before this book was opened.
  const alertTurnedDown = useMemo(() => bookAlertDismissed(), [bookKey]);
  const alertOffer = Boolean(book && state.selectedLibraryId && card.kind === 'library' && card.answer === 'not_found' && card.alert && !alertTurnedDown);
  const answered = { outcome: shownAnswer && outcomeOf(shownAnswer), library_id: state.selectedLibraryId, library_country: libraryState.library?.country, event_source: 'book_page' };
  const shownFor = shownAnswer ? [state.selectedLibraryId, bookKey, shownAnswer].join(' ') : '';
  const countedAnswer = useRef('');
  useEffect(() => {
    if (shownFor && countedAnswer.current !== shownFor) {
      trackEvent('library_check', { ...answered, reason: card.kind === 'library' ? card.reason : undefined });
      // The home-screen nudge waits for a second answer (oneShelfState: a count only, nothing about the book).
      noteAnswerSeen();
    }
    countedAnswer.current = shownFor;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shownFor]);
  // A found or not-found answer can be shared (share sheet, WhatsApp or a
  // copied link): the message names the book and the library. A found answer
  // needs the library's own link, which opens the same book there; a
  // not-found one links the book alone. Counted with the method, the answer
  // and the library's country only, never the book, the library or a search.
  const chosen = libraryState.library;
  const share: ShareTarget | undefined = book && book.metadataStatus !== 'missing' && chosen && chosen.id === state.selectedLibraryId
    && (shownAnswer === 'not_found' || chosen.selectionPath) ? {
      title: book.title, bookKey: book.bookKey, libraryName: chosen.name, country: chosen.country, selectionPath: chosen.selectionPath,
      onShared: (method, outcome) => trackEvent('share', { method, outcome, event_source: 'book_page', library_country: chosen.country }),
    } : undefined;
  const cardRef = useRef<HTMLDivElement>(null);
  // Focus goes back to the library card. When a library was just chosen, the
  // "Find my library" button it returns to is replaced by the card a moment
  // later; focus then moves to the card instead of falling to the page.
  const cardFocusUntil = useRef(0);
  const pickerReturn = useCallback(() => {
    if (cardRef.current) return cardRef.current;
    cardFocusUntil.current = Date.now() + 3000;
    return document.querySelector<HTMLElement>('.library-ask-button');
  }, []);
  useEffect(() => {
    if (card.kind !== 'library' || Date.now() > cardFocusUntil.current) return;
    cardFocusUntil.current = 0;
    const active = document.activeElement;
    if (cardRef.current && (!active || active === document.body || !active.isConnected)) cardRef.current.focus();
  }, [card.kind]);

  // Add and remove.
  const savedItem = book ? findSavedBook(state.savedBooks, book) : undefined;
  const saved = Boolean(savedItem);
  const [busy, setBusy] = useState(false);
  const [popTick, setPopTick] = useState(false);
  const [added, setAdded] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const full = session.status === 'guest' && state.savedBooks.length + state.savedContent.length >= SAVED_BOOKS_CAP;
  useEffect(() => { setPopTick(false); setAdded(false); setSaveError(null); }, [bookKey]);
  useEffect(() => {
    if (!added) return;
    const timer = setTimeout(() => setAdded(false), 8000);
    return () => clearTimeout(timer);
  }, [added]);
  const toggle = async () => {
    if (!book || busy) return;
    setBusy(true); setSaveError(null);
    try {
      if (savedItem) {
        setAdded(false); setPopTick(false);
        if (await unsaveBook(savedItem.bookKey)) { setAnnouncement(m.book.removed); trackEvent('book_remove', { event_source: openSource }); }
        else { setSaveError(m.book.couldntRemove); setAnnouncement(m.book.couldntRemove); }
        return;
      }
      const result = await saveBook(book);
      if (result === 'saved' && fromSuggestion) reportSuggestion('saved', book.bookKey);
      if (result === 'saved') trackEvent('book_save', { event_source: openSource });
      if (result === 'saved' || result === 'already-saved') { setPopTick(true); setAdded(true); setAnnouncement(m.book.added); return; }
      const message = result === 'full' ? m.book.full : result === 'recovery' ? m.book.recovery : m.book.couldntSave;
      setSaveError(message); setAnnouncement(message);
    } finally { setBusy(false); }
  };

  // The library answer is announced once it settles.
  const settled = card.kind === 'library' && card.answer !== 'checking' ? answerLabel(card.answer, m) : '';
  useEffect(() => { if (settled) setAnnouncement(settled); }, [settled]);

  const [fullAbout, setFullAbout] = useState(false);
  if (error) return <section className="shelf-book">{back}<h1 className="shelf-book-title">{m.book.unavailable}</h1><p className="shelf-book-line">{error}</p></section>;
  if (!book) return <section className="shelf-book" aria-busy="true">{back}<p className="visually-hidden" role="status">{m.book.loading}</p>
    <div className="shelf-book-head"><span className="book-stand book-stand-ghost" aria-hidden="true" /><span className="shelf-book-ghost-lines" aria-hidden="true"><span /><span /></span></div></section>;

  const placeholder = book.metadataStatus === 'missing';
  const authors = book.authors.filter(Boolean).join(', ');
  const published = publishedLine(book, m);
  const description = placeholder ? '' : book.description?.trim() || '';
  const shortAbout = description.length > SHORT_ABOUT ? description.slice(0, SHORT_ABOUT).replace(/\s+\S*$/, '') + '…' : description;
  const olUrl = openLibraryUrl(book);
  const showIsbn = book.isbn13 && !book.title.includes(book.isbn13);

  return <section className="shelf-book">
    {back}
    <div className="shelf-book-head">
      <StandingCover book={book} />
      <div className="shelf-book-heading">
        <h1 className="shelf-book-title">{book.title}</h1>
        {authors && <p className="shelf-book-author">{authors}</p>}
        {published && <p className="shelf-book-meta">{published}</p>}
        {showIsbn && <p className="shelf-book-meta">{m.book.isbn(book.isbn13!)}</p>}
        {!placeholder && <BookHeaderRatingBadge book={book} />}
      </div>
    </div>

    <SaveButton saved={saved} busy={busy} full={full} popTick={popTick} onToggle={() => { void toggle(); }} />
    {saveError && <p className="shelf-book-line shelf-book-error">{saveError}</p>}

    <LibraryAnswerCard ref={cardRef} model={card} onFindLibrary={picker.show} onCatalog={() => trackEvent('catalog_open', answered)} share={share} bookAuthors={book.authors} />
    {card.kind === 'library' && <LibraryAttribution attribution={libraryState.library?.attribution} />}
    {alertOffer && book && state.selectedLibraryId
      ? <BookAlertCard key={state.selectedLibraryId + ' ' + book.bookKey} libraryId={state.selectedLibraryId} libraryName={card.kind === 'library' ? card.name : ''}
        libraryCountry={libraryState.library?.country || undefined} bookKey={book.bookKey} onDismiss={() => cardRef.current?.focus()} />
      : slot?.mode !== 'wide' ? <AnswerAccountPrompt answer={shownAnswer || null} saved={saved} onSave={toggle} focusAfterDismiss={() => cardRef.current?.focus()} /> : null}

    {!placeholder && <BookReviewsSection key={book.bookKey} book={book} onAnnounce={setAnnouncement} />}

    {description && <section className="shelf-book-section" aria-labelledby="about-heading">
      <h2 id="about-heading">{m.book.about}</h2>
      <p className="shelf-book-about">{fullAbout ? description : shortAbout}</p>
      {shortAbout !== description && <button type="button" className="home-text-button shelf-book-more" aria-expanded={fullAbout} onClick={() => setFullAbout(value => !value)}>{fullAbout ? m.book.less : m.book.more}</button>}
    </section>}

    <section className="shelf-book-section shelf-book-elsewhere" aria-labelledby="elsewhere-heading">
      <h2 id="elsewhere-heading">{m.book.elsewhere}</h2>
      <a href={goodreadsUrl(book)} target="_blank" rel="noopener noreferrer">{m.book.goodreads}<ExternalGlyph /><span className="visually-hidden">{m.common.opensNewTab}</span></a>
      {olUrl && <a href={olUrl} target="_blank" rel="noopener noreferrer">{m.book.openLibrary}<ExternalGlyph /><span className="visually-hidden">{m.common.opensNewTab}</span></a>}
    </section>

    <p className="visually-hidden" role="status">{announcement}</p>
    {added && saved && slot?.mode !== 'wide' && <div className="undo-notice shelf-book-toast"><span>{m.book.added}</span>
      {slot ? <button type="button" onClick={slot.close}>{m.book.seeShelf}</button> : <Link to="/">{m.book.seeShelf}</Link>}</div>}
    {!slot && <LibraryPickerDialog open={picker.open} onClose={picker.close} returnFocus={pickerReturn} />}
  </section>;
}

/** The book standing up (108 × 162): the real cover when one loads, else a typeset cover; page edges on top and right. */
function StandingCover({ book }: { book: PublicBook }) {
  const { url, ready, fail, onLoad } = useCoverImage(book);
  const reviewItems = useMemo(
    () => (book.metadataStatus === 'missing' ? [] : [{ bookKey: book.bookKey, workId: book.workId }]),
    [book.metadataStatus, book.bookKey, book.workId],
  );
  useReviewSummariesForBooks(reviewItems);
  const reviewSummary = book.metadataStatus === 'missing' ? undefined : getCachedReviewSummary(book.bookKey, book.workId);
  const showRating = Boolean(reviewSummary && reviewSummary.count > 0 && reviewSummary.ratingAvg != null);
  const palette = spinePalette(book.bookKey);
  const author = book.authors.filter(Boolean).join(', ');
  const longest = (text: string) => Math.max(0, ...text.split(/\s+/).map(word => word.length));
  const fit = (longest(book.title) >= 12 ? ' title-xs' : longest(book.title) >= 10 ? ' title-sm' : '') + (longest(author) >= 11 ? ' author-sm' : '');
  return <span className="cover3d book-stand" aria-hidden="true" style={{ '--cover-bg': palette.top, '--cover-ink': palette.ink } as CSSProperties}>
    <span className="cover3d-top" />
    <span className="cover3d-side" />
    <span className="cover3d-face" data-cover={ready ? 'ready' : url ? 'loading' : 'missing'}>
      {!ready && <span className={'cover3d-type' + fit}><span className="cover3d-title">{book.title}</span>{author && <><span className="cover3d-rule" /><span className="cover3d-author">{author}</span></>}</span>}
      {url && <img className="cover3d-image" src={url} alt="" width={108} height={162} decoding="async" referrerPolicy="no-referrer" onError={fail} onLoad={onLoad} />}
    </span>
    {showRating && reviewSummary && reviewSummary.ratingAvg != null && <span className="cover-rating-overlay cover-rating-overlay-lg"><MiniStarGlyph size={12} /><span>{formatRatingNumber(reviewSummary.ratingAvg)}</span></span>}
  </span>;
}
