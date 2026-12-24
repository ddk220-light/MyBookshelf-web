import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useAccountSession } from '../auth/AccountSessionProvider';
import type { BookNavigation } from '../bookNavigation';
import { useMessages } from '../i18n';
import type { PublicBook } from '../types';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { ChevronGlyph } from '../ui/home/homeIcons';
import { getCachedReviewSummary, reviewsApi, useReviewSummariesForBooks } from './reviewApi';
import { useReviewStorageVersion } from './reviewStorage';
import { formatRatingNumber, type BookReview, type BookReviewSummary } from './reviewTypes';
import { RatingHistogram } from './RatingHistogram';
import { ReviewCard } from './ReviewCard';
import { ReviewComposerSheet } from './ReviewComposerSheet';
import { StarDisplay, StarRatingInput } from './StarRating';
import './reviews.css';

const EMPTY_SUMMARY: BookReviewSummary = {
  count: 0,
  writtenCount: 0,
  ratingAvg: null,
  histogram: { 5: 0, 4: 0, 3: 0, 2: 0, 1: 0 },
  topTags: [],
};

/**
 * Compact header badge shown right under ISBN on ShelfBookPage when ratings exist.
 * Scrolls `#reader-reviews` into view via JS without pushing a bare `#hash`
 * entry that would wipe React Router's `location.state` or `window.history.state.idx`.
 */
export function BookHeaderRatingBadge({ book }: { book: Pick<PublicBook, 'bookKey' | 'workId'> }) {
  const m = useMessages();
  useReviewSummariesForBooks([{ bookKey: book.bookKey, workId: book.workId }]);
  const summary = getCachedReviewSummary(book.bookKey, book.workId);
  if (!summary || summary.count === 0 || summary.ratingAvg == null) return null;
  const avgText = formatRatingNumber(summary.ratingAvg);

  const jumpToReviews = (event: MouseEvent<HTMLAnchorElement>) => {
    event.preventDefault();
    const reduced = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    document.getElementById('reader-reviews')?.scrollIntoView({
      behavior: reduced ? 'auto' : 'smooth',
      block: 'start',
    });
    document.getElementById('reader-reviews-heading')?.focus({ preventScroll: true });
  };

  return (
    <a className="book-rating-jump" href="#reader-reviews" onClick={jumpToReviews}>
      <StarDisplay rating={summary.ratingAvg} size={14} label={m.reviews.outOfFive(avgText)} />
      <span className="book-rating-jump-score" aria-hidden="true">{avgText}</span>
      <span className="book-rating-jump-count">· {m.reviews.ratingsCount(summary.count)}</span>
    </a>
  );
}

export function BookReviewsSection({
  book,
  onAnnounce,
}: {
  book: PublicBook;
  onAnnounce?: (text: string) => void;
}) {
  const m = useMessages();
  const location = useLocation();
  const navState = location.state as BookNavigation | null;
  const { session } = useAccountSession();
  const authenticated = session.status === 'authenticated' && Boolean(session.user);
  const storageTick = useReviewStorageVersion();
  const promptRef = useRef<HTMLDivElement>(null);
  const loadController = useRef<AbortController | null>(null);

  const account = useMemo(
    () => ({
      authenticated,
      userId: authenticated ? session.user?.id : null,
      csrfToken: authenticated ? session.csrfToken : null,
    }),
    [authenticated, session.user?.id, session.csrfToken],
  );

  const [summary, setSummary] = useState<BookReviewSummary>(() => getCachedReviewSummary(book.bookKey, book.workId) || EMPTY_SUMMARY);
  const [reviews, setReviews] = useState<BookReview[]>([]);
  const [myReview, setMyReview] = useState<BookReview | null>(null);

  const [composerOpen, setComposerOpen] = useState(false);
  const [composerSeedRating, setComposerSeedRating] = useState<number | null>(null);
  const [editingReview, setEditingReview] = useState<BookReview | null>(null);
  const [deletingReview, setDeletingReview] = useState<BookReview | null>(null);

  const reload = useCallback(() => {
    loadController.current?.abort();
    const controller = new AbortController();
    loadController.current = controller;
    const { signal } = controller;

    Promise.all([
      reviewsApi.listForBook({ bookKey: book.bookKey, workId: book.workId, sort: 'helpful', limit: 10, account }, signal),
    ])
      .then(async ([res]) => {
        if (signal.aborted) return;
        const resolvedMine = await reviewsApi.resolveMyReviewForBook(
          { bookKey: book.bookKey, workId: book.workId },
          account,
          res.reviews,
          signal,
        );
        if (signal.aborted) return;
        const decorated = res.reviews.slice(0, 3).map(r =>
          resolvedMine && r.id === resolvedMine.id ? { ...r, ownedByMe: true } : r,
        );
        setSummary(res.summary);
        setReviews(decorated);
        setMyReview(resolvedMine);
      })
      .catch(() => {
        /* fail quietly */
      });
  }, [book.bookKey, book.workId, account]);

  useEffect(() => {
    reload();
    return () => { loadController.current?.abort(); };
  }, [reload, storageTick]);

  const returnComposerFocus = useCallback(
    () => promptRef.current?.querySelector<HTMLElement>('.review-cta-btn, .star-slider') || null,
    [],
  );

  const handleHelpful = async (reviewId: string) => {
    try {
      const res = await reviewsApi.toggleHelpful(reviewId);
      setReviews(prev =>
        prev.map(r => (r.id === reviewId ? { ...r, helpfulCount: res.helpfulCount, helpfulByMe: res.helpfulByMe } : r)),
      );
    } catch { /* ignore transient vote error */ }
  };

  const handleDeleteConfirm = async () => {
    if (!deletingReview) return;
    await reviewsApi.remove(
      deletingReview.id,
      { bookKey: book.bookKey, workId: book.workId },
      account,
    );
    setDeletingReview(null);
    setMyReview(null);
    onAnnounce?.(m.reviews.deletedToast);
  };

  const openNewComposer = (seedRating: number | null = null) => {
    setEditingReview(myReview);
    setComposerSeedRating(seedRating);
    setComposerOpen(true);
  };

  const myRatingText = myReview ? formatRatingNumber(myReview.rating) : '';

  return (
    <section id="reader-reviews" className="book-reviews-section" aria-labelledby="reader-reviews-heading">
      <div className="book-reviews-header">
        <h2 id="reader-reviews-heading" tabIndex={-1}>{m.reviews.heading}</h2>
      </div>

      {summary.count > 0 && <RatingHistogram summary={summary} />}

      <div ref={promptRef} className="review-prompt-box">
        {myReview ? (
          <div className="review-prompt-top">
            <div>
              <p className="review-prompt-label">{m.reviews.yourRating}</p>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 4 }}>
                <StarDisplay rating={myReview.rating} size={18} label={m.reviews.starsLabel(myRatingText)} />
                <strong aria-hidden="true">{myRatingText}</strong>
              </div>
            </div>
            <div className="review-prompt-actions">
              <button
                type="button"
                className="review-cta-btn is-secondary"
                onClick={() => { setEditingReview(myReview); setComposerOpen(true); }}
              >
                {m.reviews.editYourReview}
              </button>
            </div>
          </div>
        ) : (
          <>
            <div className="review-prompt-top">
              <StarRatingInput
                value={null}
                ariaLabel={m.reviews.tapToRate}
                onChange={picked => openNewComposer(picked)}
                size={26}
              />
              <button
                type="button"
                className="review-cta-btn"
                onClick={() => openNewComposer(null)}
              >
                {m.reviews.writeReview}
              </button>
            </div>
            <p className="review-prompt-hint">{m.reviews.anonymousHint}</p>
          </>
        )}
      </div>

      {summary.count > 0 && (
        <>
          {reviews.length > 0 && (
            <ul className="review-list">
              {reviews.map(review => (
                <li key={review.id}>
                  <ReviewCard
                    review={review}
                    currentBookIsbn13={book.isbn13}
                    onHelpful={id => { void handleHelpful(id); }}
                    onEdit={target => { setEditingReview(target); setComposerOpen(true); }}
                    onDelete={target => setDeletingReview(target)}
                  />
                </li>
              ))}
            </ul>
          )}

          <Link
            className="review-see-all-link"
            to={`/app/books/${encodeURIComponent(book.bookKey)}/reviews`}
            state={{ ...(navState || {}), book, fromBook: true }}
          >
            <span>{m.reviews.seeAll(summary.count)}</span>
            <ChevronGlyph />
          </Link>
        </>
      )}

      <ReviewComposerSheet
        open={composerOpen}
        book={book}
        existingReview={editingReview}
        initialRating={composerSeedRating}
        returnFocus={returnComposerFocus}
        onClose={() => { setComposerOpen(false); setComposerSeedRating(null); }}
        onSaved={savedReview => {
          setMyReview(savedReview);
          onAnnounce?.(m.reviews.savedToast);
          reload();
        }}
      />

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
