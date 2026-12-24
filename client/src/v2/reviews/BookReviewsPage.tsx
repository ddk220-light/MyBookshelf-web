import { useCallback, useEffect, useId, useMemo, useRef, useState, type MouseEvent } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { publicApi } from '../api';
import { useAccountSession } from '../auth/AccountSessionProvider';
import type { BookNavigation } from '../bookNavigation';
import { useLibrary } from '../context';
import { currentMessages, useMessages } from '../i18n';
import type { PublicBook } from '../types';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { useDeskSlot } from '../ui/desk/layoutMode';
import { BackGlyph } from '../ui/home/homeIcons';
import { SlotClose, canGoBack } from '../ui/panel/PanelPage';
import { getCachedReviewSummary, reviewsApi } from './reviewApi';
import { useReviewStorageVersion } from './reviewStorage';
import { type BookReview, type BookReviewSummary, type ReviewSort, type ReviewVibeTag } from './reviewTypes';
import { RatingHistogram, vibeTagLabel } from './RatingHistogram';
import { ReviewCard } from './ReviewCard';
import { ReviewComposerSheet } from './ReviewComposerSheet';
import './reviews.css';

const PAGE_SIZE = 15;

const EMPTY_SUMMARY: BookReviewSummary = {
  count: 0,
  writtenCount: 0,
  ratingAvg: null,
  histogram: { 5: 0, 4: 0, 3: 0, 2: 0, 1: 0 },
  topTags: [],
};

type ReviewsNavState = BookNavigation & { fromBook?: boolean };

export function BookReviewsPage() {
  const m = useMessages();
  const slot = useDeskSlot();
  const sortId = useId();
  const { bookKey } = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const { state: libraryState } = useLibrary();
  const { session } = useAccountSession();
  const authenticated = session.status === 'authenticated' && Boolean(session.user);
  const storageTick = useReviewStorageVersion();
  const writeBtnRef = useRef<HTMLButtonElement>(null);
  const requestController = useRef<AbortController | null>(null);

  const account = useMemo(
    () => ({
      authenticated,
      userId: authenticated ? session.user?.id : null,
      csrfToken: authenticated ? session.csrfToken : null,
    }),
    [authenticated, session.user?.id, session.csrfToken],
  );

  const navState = location.state as ReviewsNavState | null;
  const navBook = navState?.book;
  const supplied = navBook && navBook.bookKey === bookKey ? navBook : null;

  const [book, setBook] = useState<PublicBook | null>(supplied);
  const [bookError, setBookError] = useState<string | null>(null);
  const [coverBroken, setCoverBroken] = useState(false);

  const [sort, setSort] = useState<ReviewSort>('helpful');
  const [ratingTier, setRatingTier] = useState<number | null>(null);
  const [tag, setTag] = useState<ReviewVibeTag | null>(null);

  const [summary, setSummary] = useState<BookReviewSummary>(() =>
    (bookKey && getCachedReviewSummary(bookKey, supplied?.workId)) || EMPTY_SUMMARY,
  );
  const [reviews, setReviews] = useState<BookReview[]>([]);
  const [myReview, setMyReview] = useState<BookReview | null>(null);
  const [totalFiltered, setTotalFiltered] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);

  const [composerOpen, setComposerOpen] = useState(false);
  const [editingReview, setEditingReview] = useState<BookReview | null>(null);
  const [deletingReview, setDeletingReview] = useState<BookReview | null>(null);
  const [announcement, setAnnouncement] = useState('');

  useEffect(() => {
    const title = (book?.title ? `${book.title} — ${m.reviews.pageHeading}` : m.reviews.pageHeading) + ' | MyBookshelf';
    document.title = title;
  }, [book?.title, m.reviews.pageHeading]);

  useEffect(() => {
    let active = true;
    setCoverBroken(false);
    setBookError(null);
    setBook(supplied);
    setSort('helpful');
    setRatingTier(null);
    setTag(null);
    setReviews([]);
    setMyReview(null);
    setSummary((bookKey && getCachedReviewSummary(bookKey, supplied?.workId)) || EMPTY_SUMMARY);
    if (!bookKey) {
      setBookError(currentMessages().book.couldNotLoad);
      return;
    }
    publicApi
      .resolveBook(bookKey, libraryState.selectedLibraryId)
      .then(resolved => {
        if (!active) return;
        setBook(prev => (prev && prev.bookKey === resolved.bookKey ? { ...prev, ...resolved, coverUrl: resolved.coverUrl ?? prev.coverUrl } : resolved));
      })
      .catch(() => {
        if (active && !supplied) setBookError(currentMessages().book.couldNotLoad);
      });
    return () => { active = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bookKey]);

  const fetchReviews = useCallback(
    (offset = 0, append = false) => {
      if (!bookKey) return;
      requestController.current?.abort();
      const controller = new AbortController();
      requestController.current = controller;
      const { signal } = controller;

      if (append) setLoadingMore(true);
      else setLoading(true);

      reviewsApi
        .listForBook(
          {
            bookKey,
            workId: book?.workId,
            sort,
            ratingTier,
            tag,
            offset,
            limit: PAGE_SIZE,
            account,
          },
          signal,
        )
        .then(async res => {
          if (signal.aborted) return;
          const resolvedMine = await reviewsApi.resolveMyReviewForBook(
            { bookKey, workId: book?.workId },
            account,
            res.reviews,
            signal,
          );
          if (signal.aborted) return;
          const decorated = res.reviews.map(r =>
            resolvedMine && r.id === resolvedMine.id ? { ...r, ownedByMe: true } : r,
          );
          setSummary(res.summary);
          setTotalFiltered(res.total);
          setHasMore(res.hasMore);
          setMyReview(resolvedMine);
          setReviews(prev => (append ? [...prev, ...decorated] : decorated));
        })
        .catch(() => { /* fail quietly */ })
        .finally(() => {
          if (!signal.aborted) {
            setLoading(false);
            setLoadingMore(false);
          }
        });
    },
    [bookKey, book?.workId, sort, ratingTier, tag, account],
  );

  useEffect(() => {
    fetchReviews(0, false);
    return () => { requestController.current?.abort(); };
  }, [fetchReviews, storageTick]);

  const handleOpenWriteOrEdit = () => {
    setEditingReview(myReview);
    setComposerOpen(true);
  };

  const handleHelpful = async (reviewId: string) => {
    try {
      const res = await reviewsApi.toggleHelpful(reviewId);
      setReviews(prev =>
        prev.map(r => (r.id === reviewId ? { ...r, helpfulCount: res.helpfulCount, helpfulByMe: res.helpfulByMe } : r)),
      );
    } catch { /* ignore */ }
  };

  const handleDeleteConfirm = async () => {
    if (!deletingReview || !bookKey) return;
    await reviewsApi.remove(
      deletingReview.id,
      { bookKey, workId: book?.workId },
      account,
    );
    setDeletingReview(null);
    setMyReview(null);
    setAnnouncement(m.reviews.deletedToast);
  };

  const bookHref = bookKey ? `/app/books/${encodeURIComponent(bookKey)}` : '/';
  const fallbackBookState = useMemo(() => {
    const { fromBook: _fromBook, ...rest } = navState || {};
    if (book) return { ...rest, book };
    return Object.keys(rest).length ? rest : undefined;
  }, [navState, book]);

  const onBackToBook = (event: MouseEvent<HTMLAnchorElement>) => {
    if (
      navState?.fromBook &&
      canGoBack() &&
      event.button === 0 &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.shiftKey &&
      !event.altKey
    ) {
      event.preventDefault();
      navigate(-1);
    }
  };

  const backLink = (
    <Link
      className="back-link shelf-book-back"
      to={bookHref}
      replace={!navState?.fromBook}
      state={fallbackBookState}
      onClick={onBackToBook}
    >
      <BackGlyph size={20} />
      {m.reviews.backToBook}
    </Link>
  );

  if (bookError && !book) {
    return (
      <section className="reviews-screen">
        {slot && <SlotClose label={m.common.close} onClose={slot.close} />}
        {backLink}
        <h1>{m.book.unavailable}</h1>
        <p>{bookError}</p>
      </section>
    );
  }

  const hasActiveFilter = ratingTier !== null || tag !== null;
  const returnComposerFocus = () => writeBtnRef.current;

  return (
    <section className="reviews-screen">
      {slot && <SlotClose label={m.common.close} onClose={slot.close} />}
      {backLink}

      <div className="reviews-screen-book-bar">
        {book && (
          <span className="review-card-cover" style={{ width: 48, height: 72 }} aria-hidden="true">
            {book.coverUrl && !coverBroken ? (
              <img
                src={book.coverUrl}
                alt=""
                width={48}
                height={72}
                decoding="async"
                referrerPolicy="no-referrer"
                onError={() => setCoverBroken(true)}
              />
            ) : (
              <span>{book.title.slice(0, 20)}</span>
            )}
          </span>
        )}
        <div className="reviews-screen-book-text">
          <p className="reviews-screen-eyebrow">{m.reviews.pageHeading}</p>
          <h1>{book ? book.title : m.reviews.pageHeading}</h1>
          {book && book.authors.length > 0 && (
            <p className="reviews-screen-book-sub">{book.authors.filter(Boolean).join(', ')}</p>
          )}
        </div>
        {book && (
          <button
            ref={writeBtnRef}
            type="button"
            className="review-cta-btn"
            onClick={handleOpenWriteOrEdit}
          >
            {myReview ? m.reviews.editYourReview : m.reviews.writeReview}
          </button>
        )}
      </div>

      {summary.count > 0 && (
        <RatingHistogram
          summary={summary}
          activeTier={ratingTier}
          onSelectTier={nextTier => setRatingTier(nextTier)}
          activeTag={tag}
          onSelectTag={nextTag => setTag(nextTag)}
        />
      )}

      {summary.count > 0 && (
        <div className="reviews-toolbar">
          <div className="reviews-sort-control">
            <label htmlFor={sortId}>{m.reviews.sortLabel}</label>
            <select
              id={sortId}
              value={sort}
              onChange={e => setSort(e.target.value as ReviewSort)}
            >
              <option value="helpful">{m.reviews.sortHelpful}</option>
              <option value="recent">{m.reviews.sortRecent}</option>
              <option value="highest">{m.reviews.sortHighest}</option>
              <option value="lowest">{m.reviews.sortLowest}</option>
            </select>
          </div>

          {hasActiveFilter && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              {ratingTier !== null && (
                <span className="review-tag-chip">{m.reviews.filterStarTier(ratingTier)} ({totalFiltered})</span>
              )}
              {tag !== null && (
                <span className="review-tag-chip">{vibeTagLabel(tag, m)}</span>
              )}
              <button
                type="button"
                className="home-text-button"
                onClick={() => { setRatingTier(null); setTag(null); }}
              >
                {m.reviews.clearFilters}
              </button>
            </div>
          )}
        </div>
      )}

      {reviews.length > 0 ? (
        <>
          <ul className="review-list">
            {reviews.map(review => (
              <li key={review.id}>
                <ReviewCard
                  review={review}
                  currentBookIsbn13={book?.isbn13}
                  onHelpful={id => { void handleHelpful(id); }}
                  onEdit={target => { setEditingReview(target); setComposerOpen(true); }}
                  onDelete={target => setDeletingReview(target)}
                />
              </li>
            ))}
          </ul>

          {hasMore && (
            <button
              type="button"
              className="button-quiet"
              disabled={loadingMore}
              onClick={() => fetchReviews(reviews.length, true)}
            >
              {loadingMore ? m.common.loading : m.reviews.loadMore}
            </button>
          )}
        </>
      ) : !loading ? (
        <div className="reviews-empty-state">
          <h2>{hasActiveFilter ? m.reviews.noMatchingFilter : m.reviews.beFirstTitle}</h2>
          {!hasActiveFilter && <p>{m.reviews.beFirstBody}</p>}
          {hasActiveFilter ? (
            <button
              type="button"
              className="button-quiet"
              onClick={() => { setRatingTier(null); setTag(null); }}
            >
              {m.reviews.clearFilters}
            </button>
          ) : book ? (
            <button
              type="button"
              className="review-cta-btn"
              onClick={handleOpenWriteOrEdit}
            >
              {m.reviews.writeReview}
            </button>
          ) : null}
        </div>
      ) : null}

      <p className="visually-hidden" role="status">{announcement}</p>

      {book && (
        <ReviewComposerSheet
          open={composerOpen}
          book={book}
          existingReview={editingReview}
          returnFocus={returnComposerFocus}
          onClose={() => setComposerOpen(false)}
          onSaved={savedReview => {
            setMyReview(savedReview);
            setAnnouncement(m.reviews.savedToast);
            fetchReviews(0, false);
          }}
        />
      )}

      <ConfirmDialog
        open={Boolean(deletingReview)}
        title={m.reviews.deleteConfirmTitle}
        body={<p>{m.reviews.deleteConfirmBody}</p>}
        confirmLabel={m.reviews.deleteConfirmButton}
        cancelLabel={m.reviews.keepReviewButton}
        onConfirm={handleDeleteConfirm}
        onCancel={() => setDeletingReview(null)}
      />
    </section>
  );
}
