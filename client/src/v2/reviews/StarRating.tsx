import { useId, useState, type KeyboardEvent } from 'react';
import { useMessages } from '../i18n';
import { formatRatingNumber } from './reviewTypes';

const STAR_PATH = 'M12 2.25l2.92 5.91 6.53.95-4.72 4.6 1.11 6.5L12 17.14l-5.84 3.07 1.11-6.5-4.72-4.6 6.53-.95L12 2.25z';

function SingleStarSvg({
  fillFraction,
  size,
  idPrefix,
  hovered = false,
}: {
  fillFraction: number;
  size: number;
  idPrefix: string;
  hovered?: boolean;
}) {
  const clamped = Math.max(0, Math.min(1, fillFraction));
  const clipId = `${idPrefix}-clip`;
  const activeColor = hovered ? 'var(--review-star-hover)' : 'var(--review-star)';
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      {clamped > 0 && clamped < 1 && (
        <defs>
          <clipPath id={clipId}>
            <rect x="0" y="0" width={24 * clamped} height="24" />
          </clipPath>
        </defs>
      )}
      <path
        d={STAR_PATH}
        fill="var(--review-star-empty)"
        stroke="var(--review-star-outline)"
        strokeWidth="1.35"
        strokeLinejoin="round"
      />
      {clamped > 0 && (
        <path
          d={STAR_PATH}
          fill={activeColor}
          stroke={activeColor}
          strokeWidth="1.1"
          strokeLinejoin="round"
          clipPath={clamped < 1 ? `url(#${clipId})` : undefined}
        />
      )}
    </svg>
  );
}

/** Read-only 5-star display supporting exact half-stars and fractional averages. */
export function StarDisplay({
  rating,
  size = 16,
  label,
}: {
  rating: number;
  size?: number;
  label?: string;
}) {
  const baseId = useId();
  return (
    <span
      className="star-display"
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      {[1, 2, 3, 4, 5].map(starIndex => {
        const fraction = Math.max(0, Math.min(1, rating - (starIndex - 1)));
        return (
          <SingleStarSvg
            key={starIndex}
            fillFraction={fraction}
            size={size}
            idPrefix={`${baseId}-${starIndex}`}
          />
        );
      })}
    </span>
  );
}

/** Compact single-star icon for tight list rows. */
export function MiniStarGlyph({ size = 13 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d={STAR_PATH} fill="var(--review-star)" />
    </svg>
  );
}

/**
 * Accessible half-star (`0.5` to `5.0`) picker:
 * - Single keyboard tab stop (`role="slider"`) supporting Left/Right/Up/Down (`0.5` step),
 *   Home (`0.5`), End (`5.0`), and number keys `1`..`5`.
 * - Mouse/touch left-half (`.5`) & right-half (`.0`) targets on each 36x44px star with hover preview.
 */
export function StarRatingInput({
  value,
  onChange,
  size = 28,
  labelledBy,
  ariaLabel,
  showHint = false,
}: {
  value: number | null;
  onChange: (rating: number) => void;
  size?: number;
  labelledBy?: string;
  ariaLabel?: string;
  showHint?: boolean;
}) {
  const m = useMessages();
  const baseId = useId();
  const hintId = useId();
  const [hoverValue, setHoverValue] = useState<number | null>(null);
  const displayed = hoverValue ?? value ?? 0;
  const isHovered = hoverValue !== null;

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const current = value ?? 0;
    if (event.key === 'ArrowRight' || event.key === 'ArrowUp') {
      event.preventDefault();
      onChange(Math.min(5, Math.max(0.5, Math.round((current + 0.5) * 2) / 2)));
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') {
      event.preventDefault();
      onChange(Math.max(0.5, Math.round(((current || 1) - 0.5) * 2) / 2));
    } else if (event.key === 'Home') {
      event.preventDefault();
      onChange(0.5);
    } else if (event.key === 'End') {
      event.preventDefault();
      onChange(5);
    } else if (/^[1-5]$/.test(event.key)) {
      event.preventDefault();
      onChange(Number(event.key));
    }
  };

  const valueText = value ? m.reviews.starsLabel(formatRatingNumber(value)) : m.reviews.tapToRate;

  return (
    <div className="star-input-wrap">
      <div className="star-input-row">
        <div
          className="star-slider"
          role="slider"
          tabIndex={0}
          aria-labelledby={labelledBy}
          aria-label={labelledBy ? undefined : (ariaLabel || m.reviews.ratingField)}
          aria-describedby={showHint ? hintId : undefined}
          aria-valuemin={0}
          aria-valuemax={5}
          aria-valuenow={value ?? 0}
          aria-valuetext={valueText}
          onKeyDown={onKeyDown}
          onMouseLeave={() => setHoverValue(null)}
        >
          {[1, 2, 3, 4, 5].map(starIndex => {
            const leftVal = starIndex - 0.5;
            const rightVal = starIndex;
            const fraction = Math.max(0, Math.min(1, displayed - (starIndex - 1)));
            return (
              <span key={starIndex} className="star-slider-item">
                <SingleStarSvg
                  fillFraction={fraction}
                  size={size}
                  idPrefix={`${baseId}-in-${starIndex}`}
                  hovered={isHovered}
                />
                <span
                  className="star-slider-half is-left"
                  onMouseEnter={() => setHoverValue(leftVal)}
                  onClick={() => onChange(leftVal)}
                />
                <span
                  className="star-slider-half is-right"
                  onMouseEnter={() => setHoverValue(rightVal)}
                  onClick={() => onChange(rightVal)}
                />
              </span>
            );
          })}
        </div>
        <span className={'star-input-readout' + (displayed ? '' : ' is-placeholder')} aria-hidden="true">
          {displayed ? `${formatRatingNumber(displayed)} / 5` : m.reviews.tapToRate}
        </span>
      </div>
      {showHint && <p id={hintId} className="review-field-hint">{m.reviews.halfStarHint}</p>}
    </div>
  );
}
