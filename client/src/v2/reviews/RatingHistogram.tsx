import { useMessages, type Messages } from '../i18n';
import { formatRatingNumber, type BookReviewSummary, type ReviewVibeTag } from './reviewTypes';
import { StarDisplay } from './StarRating';

export function vibeTagLabel(tag: ReviewVibeTag, m: Messages): string {
  switch (tag) {
    case 'worth_the_trip': return m.reviews.tag_worth_the_trip;
    case 'page_turner': return m.reviews.tag_page_turner;
    case 'stayed_with_me': return m.reviews.tag_stayed_with_me;
    case 'great_for_study': return m.reviews.tag_great_for_study;
    case 'comfort_read': return m.reviews.tag_comfort_read;
    case 'slow_burn': return m.reviews.tag_slow_burn;
    case 'dense_rewarding': return m.reviews.tag_dense_rewarding;
    case 'read_in_one_sitting': return m.reviews.tag_read_in_one_sitting;
  }
}

const TIERS = [5, 4, 3, 2, 1] as const;

export function RatingHistogram({
  summary,
  activeTier = null,
  onSelectTier,
  activeTag = null,
  onSelectTag,
}: {
  summary: BookReviewSummary;
  activeTier?: number | null;
  onSelectTier?: (tier: number | null) => void;
  activeTag?: ReviewVibeTag | null;
  onSelectTag?: (tag: ReviewVibeTag | null) => void;
}) {
  const m = useMessages();
  if (summary.count === 0) return null;

  const avgText = formatRatingNumber(summary.ratingAvg);

  return (
    <div className="review-histogram-wrap">
      <div className="review-summary-grid">
        <div className="review-score-column">
          <span className="review-score-big" aria-hidden="true">{avgText}</span>
          <StarDisplay rating={summary.ratingAvg || 0} size={16} label={m.reviews.outOfFive(avgText)} />
          <span className="review-score-count">{m.reviews.ratingsCount(summary.count)}</span>
        </div>

        <div className="review-bars">
          {TIERS.map(tier => {
            const tierCount = summary.histogram[tier] || 0;
            const pct = summary.count > 0 ? Math.round((tierCount / summary.count) * 100) : 0;
            const isActive = activeTier === tier;
            const content = (
              <>
                <span className="review-bar-label" aria-hidden="true">{tier} ★</span>
                <span className="review-bar-track" aria-hidden="true">
                  <span className="review-bar-fill" style={{ width: `${pct}%` }} />
                </span>
                <span className="review-bar-num" aria-hidden="true">{m.count(tierCount)}</span>
              </>
            );

            if (onSelectTier) {
              return (
                <button
                  key={tier}
                  type="button"
                  className={'review-bar-row' + (isActive ? ' is-active' : '')}
                  aria-pressed={isActive}
                  aria-label={`${m.reviews.filterStarTier(tier)} (${tierCount})`}
                  onClick={() => onSelectTier(isActive ? null : tier)}
                >
                  {content}
                </button>
              );
            }
            return (
              <div key={tier} className="review-bar-row" aria-label={`${m.reviews.filterStarTier(tier)}: ${tierCount}`}>
                {content}
              </div>
            );
          })}
        </div>
      </div>

      {summary.topTags.length > 0 && (
        <div className="review-tag-row" style={{ marginTop: 12 }}>
          {summary.topTags.map(({ tag, count }) => {
            const isActive = activeTag === tag;
            const label = vibeTagLabel(tag, m);
            if (onSelectTag) {
              return (
                <button
                  key={tag}
                  type="button"
                  className={'review-tag-chip' + (isActive ? ' is-active' : '')}
                  aria-pressed={isActive}
                  onClick={() => onSelectTag(isActive ? null : tag)}
                >
                  <span>{label}</span>
                  <span className="review-tag-count">{m.count(count)}</span>
                </button>
              );
            }
            return (
              <span key={tag} className="review-tag-chip">
                <span>{label}</span>
                <span className="review-tag-count">{m.count(count)}</span>
              </span>
            );
          })}
        </div>
      )}
    </div>
  );
}
