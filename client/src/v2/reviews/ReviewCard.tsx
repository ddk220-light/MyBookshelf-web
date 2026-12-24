import { useState } from 'react';
import { Link } from 'react-router-dom';
import { LANGUAGE_LOCALES, currentLanguage, useMessages } from '../i18n';
import { LibraryGlyph } from '../ui/home/homeIcons';
import { formatRatingNumber, type BookReview } from './reviewTypes';
import { vibeTagLabel } from './RatingHistogram';
import { StarDisplay } from './StarRating';

function formatReviewDate(iso: string): string {
  const parsed = Date.parse(iso);
  if (!Number.isFinite(parsed)) return '';
  const lang = currentLanguage();
  const locale = lang === 'en' ? 'en-US' : LANGUAGE_LOCALES[lang] || 'en-US';
  try {
    return new Intl.DateTimeFormat(locale, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      numberingSystem: 'latn',
    }).format(new Date(parsed));
  } catch {
    return new Date(parsed).toISOString().slice(0, 10);
  }
}

export function ReviewCard({
  review,
  showBookHeader = false,
  currentBookIsbn13,
  activeReviewerFilter = null,
  onSelectReviewer,
  onHelpful,
  onEdit,
  onDelete,
}: {
  review: BookReview;
  showBookHeader?: boolean;
  currentBookIsbn13?: string | null;
  activeReviewerFilter?: string | null;
  onSelectReviewer?: (reviewerName: string) => void;
  onHelpful?: (reviewId: string) => void;
  onEdit?: (review: BookReview) => void;
  onDelete?: (review: BookReview) => void;
}) {
  const m = useMessages();
  const [spoilerOpen, setSpoilerOpen] = useState(false);
  const [coverBroken, setCoverBroken] = useState(false);

  const hasWrittenContent = Boolean(review.reviewBody || review.highlightQuote);
  const concealed = review.hasSpoilers && hasWrittenContent && !spoilerOpen;
  const showEdition = Boolean(
    review.editionIsbn13 && (!currentBookIsbn13 || review.editionIsbn13 !== currentBookIsbn13),
  );
  const ratingText = formatRatingNumber(review.rating);
  const dateText = formatReviewDate(review.createdAt);

  return (
    <article className="review-card">
      {showBookHeader && (
        <Link
          className="review-card-book"
          to={`/app/books/${encodeURIComponent(review.bookKey)}`}
          state={{
            from: 'shelf',
            source: 'direct',
            book: {
              bookKey: review.bookKey,
              title: review.bookTitle,
              authors: review.bookAuthors,
              ...(review.bookCoverUrl ? { coverUrl: review.bookCoverUrl } : {}),
              ...(review.workId ? { workId: review.workId } : {}),
              ...(review.editionIsbn13 ? { isbn13: review.editionIsbn13 } : {}),
            },
          }}
        >
          <span className="review-card-cover" aria-hidden="true">
            {review.bookCoverUrl && !coverBroken ? (
              <img
                src={review.bookCoverUrl}
                alt=""
                width={38}
                height={56}
                loading="lazy"
                decoding="async"
                referrerPolicy="no-referrer"
                onError={() => setCoverBroken(true)}
              />
            ) : (
              <span>{review.bookTitle.slice(0, 18)}</span>
            )}
          </span>
          <span className="review-card-book-meta">
            <span className="review-card-book-title">{review.bookTitle}</span>
            {review.bookAuthors.length > 0 && (
              <span className="review-card-book-author">{review.bookAuthors.join(', ')}</span>
            )}
          </span>
        </Link>
      )}

      <div className="review-card-top">
        <div className="review-card-byline">
          <span className={'review-card-author' + (review.reviewerName ? '' : ' is-anon')}>
            {review.reviewerName || m.reviews.anonymousReader}
          </span>
          {review.ownedByMe && <span className="review-mine-badge">{m.reviews.yourReviewBadge}</span>}
          {review.reviewerName &&
            (!activeReviewerFilter || activeReviewerFilter.toLowerCase() !== review.reviewerName.toLowerCase()) &&
            (onSelectReviewer ? (
              <button
                type="button"
                className="review-reader-pill"
                aria-label={m.reviews.seeReaderReviews(review.reviewerName, review.reviewerReviewCount || 1)}
                onClick={() => onSelectReviewer(review.reviewerName!)}
              >
                {m.reviews.readerReviewsCount(review.reviewerReviewCount || 1)} ›
              </button>
            ) : (
              <Link
                className="review-reader-pill"
                to="/app/reviews"
                state={{ reviewerFilter: review.reviewerName }}
                aria-label={m.reviews.seeReaderReviews(review.reviewerName, review.reviewerReviewCount || 1)}
              >
                {m.reviews.readerReviewsCount(review.reviewerReviewCount || 1)} ›
              </Link>
            ))}
          {dateText && <span className="review-card-date">{dateText}</span>}
        </div>
        <span className="review-card-rating">
          <StarDisplay rating={review.rating} size={14} label={m.reviews.starsLabel(ratingText)} />
          <span aria-hidden="true">{ratingText}</span>
        </span>
      </div>

      {(review.borrowedLibraryName || showEdition) && (
        <div className="review-card-stamps">
          {review.borrowedLibraryName && (
            <span className="review-library-stamp">
              <LibraryGlyph size={14} />
              <span>{m.reviews.borrowedVia(review.borrowedLibraryName)}</span>
            </span>
          )}
          {showEdition && review.editionIsbn13 && (
            <span>{m.reviews.editionIsbn(review.editionIsbn13)}</span>
          )}
        </div>
      )}

      {review.vibeTags.length > 0 && (
        <div className="review-tag-row">
          {review.vibeTags.map(tag => (
            <span key={tag} className="review-tag-chip">{vibeTagLabel(tag, m)}</span>
          ))}
        </div>
      )}

      {concealed ? (
        <div className="review-spoiler-veil">
          <span className="review-spoiler-label">{m.reviews.spoilerWarning}</span>
          <button type="button" className="home-text-button" onClick={() => setSpoilerOpen(true)}>
            {m.reviews.revealSpoiler}
          </button>
        </div>
      ) : (
        <>
          {review.highlightQuote && (
            <blockquote className="review-quote">“{review.highlightQuote}”</blockquote>
          )}
          {review.reviewBody && <p className="review-body">{review.reviewBody}</p>}
          {!hasWrittenContent && review.vibeTags.length === 0 && (
            <p className="review-rated-only">{m.reviews.ratedOnly}</p>
          )}
          {review.hasSpoilers && hasWrittenContent && (
            <div>
              <button type="button" className="home-text-button" onClick={() => setSpoilerOpen(false)}>
                {m.reviews.hideSpoiler}
              </button>
            </div>
          )}
        </>
      )}

      <div className="review-card-actions">
        <div>
          {onHelpful && (
            <button
              type="button"
              className={'review-action-btn' + (review.helpfulByMe ? ' is-active' : '')}
              aria-pressed={review.helpfulByMe}
              onClick={() => onHelpful(review.id)}
            >
              <span aria-hidden="true">♥</span>
              <span>{review.helpfulCount > 0 ? m.reviews.helpfulCount(review.helpfulCount) : m.reviews.helpful}</span>
            </button>
          )}
        </div>

        {review.ownedByMe && (onEdit || onDelete) && (
          <div className="review-card-own-actions">
            {onEdit && (
              <button type="button" className="review-action-btn" onClick={() => onEdit(review)}>
                {m.reviews.editAction}
              </button>
            )}
            {onDelete && (
              <button type="button" className="review-action-btn is-danger" onClick={() => onDelete(review)}>
                {m.reviews.deleteAction}
              </button>
            )}
          </div>
        )}
      </div>
    </article>
  );
}
