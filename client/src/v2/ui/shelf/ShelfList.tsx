import { useMemo, useRef, useSyncExternalStore, type CSSProperties } from 'react';
import { Link } from 'react-router-dom';
import { holdingsLabel, useHoldingsStore, type HoldingsAnswer } from '../../holdings';
import { useMessages } from '../../i18n';
import { getCachedReviewSummary, useReviewSummariesForBooks } from '../../reviews/reviewApi';
import { formatRatingNumber } from '../../reviews/reviewTypes';
import { MiniStarGlyph } from '../../reviews/StarRating';
import '../../reviews/reviews.css';
import { useCoverImage } from '../BookCard';
import { BookmarkGlyph, LibraryGlyph } from '../home/homeIcons';
import { entryLabel, shelfBadge, type ShelfEntry } from '../home/shelfItems';
import { spinePalette, suggestionPalette } from './spineColors';
import type { SuggestionMotion } from './useSuggestionMotion';

/**
 * The shelf as a plain list: small cover, title and author. Search results
 * pass `mine` for books already on the reader's shelf and show the year,
 * `inLibrary` to decide which rows the library has (a card can stand for
 * several records of one work) and `pop` for badges that pop in on arrival.
 * Shelf suggestions come last, their covers faded (badge excepted) and
 * "Suggested" where a year would be; a held slot (`entry.held`) is an empty
 * row.
 */
export function ShelfList({ entries, libraryName, mine, answerFor, pop = false, motion }: { entries: ShelfEntry[]; libraryName: string | null; mine?: (entry: ShelfEntry) => boolean;
  answerFor?: (entry: ShelfEntry) => HoldingsAnswer | undefined; pop?: boolean; motion?: ReadonlyMap<string, SuggestionMotion> }) {
  const holdings = useHoldingsStore();
  const m = useMessages();
  useSyncExternalStore(holdings.subscribe, holdings.version, holdings.version);
  const reviewTargets = useMemo(
    () => entries.filter(e => !e.held && e.kind === 'book').map(e => ({ bookKey: e.key, workId: e.book?.workId })),
    [entries],
  );
  useReviewSummariesForBooks(reviewTargets);
  return <ul className="shelf-list">
    {entries.map(entry => {
      if (entry.held) return <li key={entry.key} className="shelf-list-held" aria-hidden="true" />;
      const answer = libraryName && entry.kind === 'book'
        ? (answerFor ? answerFor(entry) : shelfBadge(entry, holdings) ? 'found' : holdings.get(entry.key)) : undefined;
      return <li key={entry.key}>
        <ShelfListItem entry={entry} mine={mine?.(entry) || false} pop={pop} motion={motion?.get(entry.key)}
          libraryName={answer === 'found' ? libraryName : null} status={holdingsLabel(answer, m)} />
      </li>;
    })}
  </ul>;
}

function ShelfListItem({ entry, libraryName, mine, pop, motion, status }: { entry: ShelfEntry; libraryName: string | null; mine: boolean; pop: boolean; motion?: SuggestionMotion; status?: string }) {
  const m = useMessages();
  const badgeAtStart = useRef(Boolean(libraryName));
  const { url, ready, fail, onLoad } = useCoverImage(entry.kind === 'book' ? entry : {}, entry.alternatives);
  const author = [entry.authors.filter(Boolean).join(', '), entry.suggested ? m.shelf.suggested : entry.year].filter(Boolean).join(' · ');
  const reviewSummary = entry.kind === 'book' ? getCachedReviewSummary(entry.key, entry.book?.workId) : undefined;
  const showRating = Boolean(reviewSummary && reviewSummary.count > 0 && reviewSummary.ratingAvg != null);
  const baseLabel = entryLabel(entry, libraryName, mine, status, m);
  const fullLabel = showRating && reviewSummary
    ? `${baseLabel}, ${m.reviews.outOfFive(formatRatingNumber(reviewSummary.ratingAvg))}, ${m.reviews.ratingsCount(reviewSummary.count)}`
    : baseLabel;
  const cover = 'shelf-list-cover' + (entry.suggested ? ' is-suggested' : '')
    + (motion === 'arriving' && entry.suggested ? ' is-arriving' : motion === 'solid' && !entry.suggested ? ' is-turning-solid' : '');
  return <Link className="shelf-list-item" to={entry.href} state={entry.state} aria-label={fullLabel} aria-description={entry.year}
    data-shelf-key={entry.key} data-suggested={entry.suggested ? '' : undefined}>
    <span className={cover} aria-hidden="true" style={{ '--cover-bg': (entry.suggested ? suggestionPalette : spinePalette)(entry.key).top } as CSSProperties}>
      {url && <img src={url} alt="" width={36} height={54} loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={fail} onLoad={onLoad} data-ready={ready || undefined} />}
      {mine && <span className="cover-badge cover-badge-mine cover-badge-small"><BookmarkGlyph size={11} /></span>}
      {libraryName && <span className={'cover-badge cover-badge-library cover-badge-small' + (pop && !badgeAtStart.current ? ' cover-badge-pop' : '')}><LibraryGlyph size={11} /></span>}
    </span>
    <span className="shelf-list-text" aria-hidden="true">
      <span className="shelf-list-title">{entry.title}</span>
      {author && <span className="shelf-list-author">{author}</span>}
      {showRating && reviewSummary && (
        <span className="shelf-list-rating">
          <span className="shelf-list-rating-star"><MiniStarGlyph size={12} /></span>
          <span>{m.reviews.listSummary(formatRatingNumber(reviewSummary.ratingAvg), reviewSummary.count)}</span>
        </span>
      )}
      {status && <span className="shelf-list-author">{status}</span>}
    </span>
  </Link>;
}
