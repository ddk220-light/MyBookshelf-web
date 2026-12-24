import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent, type MouseEvent } from 'react';
import { PublicApiError } from '../api';
import { useAccountSession } from '../auth/AccountSessionProvider';
import { useLibrary } from '../context';
import { useMessages } from '../i18n';
import type { PublicBook } from '../types';
import { trapTab } from '../ui/home/dialogFocus';
import { CloseGlyph } from '../ui/home/homeIcons';
import { reviewsApi } from './reviewApi';
import { readPreferredReviewerName } from './reviewStorage';
import { REVIEW_VIBE_TAGS, type BookReview, type ReviewVibeTag } from './reviewTypes';
import { vibeTagLabel } from './RatingHistogram';
import { StarRatingInput } from './StarRating';

export function ReviewComposerSheet({
  open,
  book,
  existingReview = null,
  initialRating = null,
  returnFocus,
  onClose,
  onSaved,
}: {
  open: boolean;
  book: Pick<PublicBook, 'bookKey' | 'title' | 'authors' | 'coverUrl' | 'workId' | 'isbn13'>;
  existingReview?: BookReview | null;
  initialRating?: number | null;
  returnFocus?: () => HTMLElement | null;
  onClose: () => void;
  onSaved: (review: BookReview) => void;
}) {
  const m = useMessages();
  const titleId = useId();
  const nameId = useId();
  const vibesLabelId = useId();
  const quoteId = useId();
  const bodyId = useId();
  const ratingLabelId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const openerRef = useRef<HTMLElement | null>(null);

  const { session } = useAccountSession();
  const { library, state } = useLibrary();
  const authenticated = session.status === 'authenticated' && Boolean(session.user);

  // Preserve an existing review's borrowed library stamp even if the reader later changed active libraries.
  const activeLibrary = existingReview?.borrowedLibraryId && existingReview?.borrowedLibraryName
    ? { id: existingReview.borrowedLibraryId, name: existingReview.borrowedLibraryName }
    : library && library.id === state.selectedLibraryId
      ? { id: library.id, name: library.name }
      : null;

  const [rating, setRating] = useState<number | null>(existingReview?.rating ?? initialRating ?? null);
  const [reviewerName, setReviewerName] = useState<string>(() => existingReview?.reviewerName ?? readPreferredReviewerName());
  const [vibeTags, setVibeTags] = useState<ReviewVibeTag[]>(() => existingReview?.vibeTags ?? []);
  const [highlightQuote, setHighlightQuote] = useState<string>(() => existingReview?.highlightQuote ?? '');
  const [reviewBody, setReviewBody] = useState<string>(() => existingReview?.reviewBody ?? '');
  const [hasSpoilers, setHasSpoilers] = useState<boolean>(() => Boolean(existingReview?.hasSpoilers));
  const [shareBorrowedLibrary, setShareBorrowedLibrary] = useState<boolean>(() => Boolean(existingReview?.borrowedLibraryId));
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setRating(existingReview?.rating ?? initialRating ?? null);
    setReviewerName(existingReview ? (existingReview.reviewerName ?? '') : readPreferredReviewerName());
    setVibeTags(existingReview?.vibeTags ?? []);
    setHighlightQuote(existingReview?.highlightQuote ?? '');
    setReviewBody(existingReview?.reviewBody ?? '');
    setHasSpoilers(Boolean(existingReview?.hasSpoilers));
    setShareBorrowedLibrary(Boolean(existingReview?.borrowedLibraryId));
    setError(null);
    setSubmitting(false);
  }, [open, existingReview, initialRating]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      dialog.showModal();
      requestAnimationFrame(() => {
        dialog.querySelector<HTMLElement>('.star-slider')?.focus();
      });
    } else if (!open && dialog.open) {
      dialog.close();
      const previous = openerRef.current;
      openerRef.current = null;
      requestAnimationFrame(() => {
        const target = previous?.isConnected && !previous.closest('[inert]')
          ? previous
          : returnFocus?.();
        target?.focus({ preventScroll: true });
      });
    }
  }, [open, returnFocus]);

  const toggleTag = (tag: ReviewVibeTag) => {
    setVibeTags(current => {
      if (current.includes(tag)) return current.filter(item => item !== tag);
      if (current.length >= 3) return [...current.slice(1), tag];
      return [...current, tag];
    });
  };

  const onBackdropClick = (event: MouseEvent<HTMLDialogElement>) => {
    if (submitting || event.target !== dialogRef.current) return;
    const rect = dialogRef.current.getBoundingClientRect();
    if (
      event.clientX < rect.left ||
      event.clientX > rect.right ||
      event.clientY < rect.top ||
      event.clientY > rect.bottom
    ) {
      onClose();
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDialogElement>) => {
    if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
      event.preventDefault();
      event.stopPropagation();
      if (!submitting) onClose();
      return;
    }
    trapTab(event, dialogRef.current);
  };

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (submitting) return;
    if (!rating || rating < 0.5 || rating > 5) {
      setError(m.reviews.ratingRequired);
      return;
    }

    setSubmitting(true);
    setError(null);
    try {
      const res = await reviewsApi.save(
        {
          reviewId: existingReview?.id ?? null,
          bookKey: book.bookKey,
          workId: book.workId ?? null,
          editionIsbn13: book.isbn13 ?? null,
          bookTitle: book.title,
          bookAuthors: book.authors,
          bookCoverUrl: book.coverUrl ?? null,
          rating,
          reviewerName: reviewerName.trim() || null,
          reviewBody: reviewBody.trim() || null,
          highlightQuote: highlightQuote.trim() || null,
          vibeTags,
          hasSpoilers,
          borrowedLibraryId: shareBorrowedLibrary && activeLibrary ? activeLibrary.id : null,
        },
        {
          authenticated,
          userId: authenticated ? session.user?.id : null,
          csrfToken: authenticated ? session.csrfToken : null,
        },
      );
      onSaved(res.review);
      onClose();
    } catch (err) {
      if (err instanceof PublicApiError && err.code === 'RATE_LIMITED') {
        setError(m.reviews.rateLimited);
      } else {
        setError(m.reviews.saveFailed);
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="reader-sheet review-composer"
      aria-labelledby={titleId}
      aria-busy={submitting}
      onKeyDown={onKeyDown}
      onClick={onBackdropClick}
      onCancel={event => {
        event.preventDefault();
        if (!submitting) onClose();
      }}
      onClose={() => {
        if (open) onClose();
      }}
    >
      <div className="review-composer-header">
        <div className="review-composer-heading">
          <h2 id={titleId}>{existingReview ? m.reviews.composerEditTitle : m.reviews.composerNewTitle}</h2>
          <p className="review-composer-book">{book.title}</p>
        </div>
        <button
          type="button"
          className="icon-button"
          aria-label={m.common.close}
          disabled={submitting}
          onClick={onClose}
        >
          <CloseGlyph />
        </button>
      </div>

      <form className="review-composer-form" onSubmit={event => { void onSubmit(event); }}>
        <div className="review-field">
          <span id={ratingLabelId} className="review-field-label">{m.reviews.ratingField}</span>
          <StarRatingInput
            value={rating}
            onChange={next => { setRating(next); setError(null); }}
            size={30}
            labelledBy={ratingLabelId}
          />
        </div>

        <div className="review-field">
          <label htmlFor={nameId} className="review-field-label">{m.reviews.nameField}</label>
          <input
            id={nameId}
            type="text"
            maxLength={60}
            value={reviewerName}
            placeholder={m.reviews.namePlaceholder}
            onChange={e => setReviewerName(e.target.value)}
            disabled={submitting}
          />
        </div>

        <div className="review-field">
          <span id={vibesLabelId} className="review-field-label">{m.reviews.vibesField}</span>
          <div className="review-note-grid" role="group" aria-labelledby={vibesLabelId}>
            {REVIEW_VIBE_TAGS.map(tag => {
              const active = vibeTags.includes(tag);
              return (
                <button
                  key={tag}
                  type="button"
                  className={'review-note-box' + (active ? ' is-active' : '')}
                  aria-pressed={active}
                  disabled={submitting}
                  onClick={() => toggleTag(tag)}
                >
                  <span className="review-note-check" aria-hidden="true">{active ? '✓' : ''}</span>
                  <span>{vibeTagLabel(tag, m)}</span>
                </button>
              );
            })}
          </div>
        </div>

        <div className="review-field">
          <label htmlFor={quoteId} className="review-field-label">
            <span>{m.reviews.quoteField}</span>
            {highlightQuote.length > 0 && <span className="review-field-hint">{highlightQuote.length}/280</span>}
          </label>
          <input
            id={quoteId}
            type="text"
            maxLength={280}
            value={highlightQuote}
            placeholder={m.reviews.quotePlaceholder}
            onChange={e => setHighlightQuote(e.target.value)}
            disabled={submitting}
          />
        </div>

        <div className="review-field">
          <label htmlFor={bodyId} className="review-field-label">
            <span>{m.reviews.bodyField}</span>
            {reviewBody.length > 0 && <span className="review-field-hint">{reviewBody.length}/2500</span>}
          </label>
          <textarea
            id={bodyId}
            maxLength={2500}
            value={reviewBody}
            placeholder={m.reviews.bodyPlaceholder}
            onChange={e => setReviewBody(e.target.value)}
            disabled={submitting}
          />
        </div>

        <div className="review-composer-checks">
          <label className="review-checkbox-row">
            <input
              type="checkbox"
              checked={hasSpoilers}
              disabled={submitting}
              onChange={e => setHasSpoilers(e.target.checked)}
            />
            <span>{m.reviews.spoilersLabel}</span>
          </label>

          {activeLibrary && (
            <label className="review-checkbox-row">
              <input
                type="checkbox"
                checked={shareBorrowedLibrary}
                disabled={submitting}
                onChange={e => setShareBorrowedLibrary(e.target.checked)}
              />
              <span>{m.reviews.borrowedLabel(activeLibrary.name)}</span>
            </label>
          )}
        </div>

        {error && (
          <p role="alert" className="review-composer-error">{error}</p>
        )}

        <div className="review-composer-actions">
          <button
            type="button"
            className="button-quiet"
            disabled={submitting}
            onClick={onClose}
          >
            {m.common.cancel}
          </button>
          <button
            type="submit"
            disabled={submitting}
          >
            {submitting
              ? m.reviews.savingButton
              : existingReview
                ? m.reviews.saveChangesButton
                : m.reviews.publishButton}
          </button>
        </div>
      </form>
    </dialog>
  );
}
