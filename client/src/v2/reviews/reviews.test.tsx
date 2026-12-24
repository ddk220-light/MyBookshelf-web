import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

afterEach(cleanup);
import { isSlotPath } from '../ui/desk/layoutMode';
import { scrubAnalyticsUrl } from '../../../../shared/analytics.mjs';
import {
  REVIEWS_STORAGE_KEY,
  clearReviewStorage,
  findLocalOwnedReviewForBook,
  forgetOwnedReview,
  getEditTokenForReview,
  getOrCreateVoterToken,
  markReviewsClaimed,
  rememberOwnedReview,
  rememberPreferredReviewerName,
  readPreferredReviewerName,
} from './reviewStorage';
import { accountCode } from '../storage/guestMerge';
import { StarRatingInput } from './StarRating';
import { RatingHistogram } from './RatingHistogram';
import { ReviewCard } from './ReviewCard';
import { BookCover3D } from '../ui/shelf/BookCover3D';
import type { ShelfEntry } from '../ui/home/shelfItems';
import type { BookReview, BookReviewSummary } from './reviewTypes';

class MemoryStorage {
  values = new Map<string, string>();
  getItem(key: string) { return this.values.get(key) ?? null; }
  setItem(key: string, value: string) { this.values.set(key, value); }
  removeItem(key: string) { this.values.delete(key); }
}

describe('reviewStorage', () => {
  it('persists per-review editTokens, matches by bookKey or workId, and clears cleanly', () => {
    const storage = new MemoryStorage();
    const voter = getOrCreateVoterToken(storage);
    expect(voter.length).toBeGreaterThanOrEqual(24);
    expect(getOrCreateVoterToken(storage)).toBe(voter);

    rememberPreferredReviewerName('  Aarav  ', storage);
    expect(readPreferredReviewerName(storage)).toBe('Aarav');

    const reviewId = '0193e4a0-2001-7000-8000-000000000001';
    const token = 'test_edit_token_123456789012345678901234';
    rememberOwnedReview(
      {
        id: reviewId,
        bookKey: 'v1:isbn:9788173711466',
        workId: 'OL1037811W',
        rating: 4.5,
        updatedAt: '2026-12-21T10:00:00.000Z',
      },
      token,
      storage,
    );

    expect(getEditTokenForReview(reviewId, storage)).toBe(token);
    expect(findLocalOwnedReviewForBook('v1:isbn:9788173711466', null, storage)?.reviewId).toBe(reviewId);
    expect(findLocalOwnedReviewForBook('v1:openlibrary:OL1037811W', 'OL1037811W', storage)?.reviewId).toBe(reviewId);
    expect(findLocalOwnedReviewForBook('v1:openlibrary:OL999999W', null, storage)).toBeNull();

    // Claimed review tokens are isolated to the claiming accountCode (hidden from guests & other accounts)
    const userACode = accountCode('user-a');
    const userBCode = accountCode('user-b');
    markReviewsClaimed([reviewId], userACode, storage);
    expect(getEditTokenForReview(reviewId, storage, null)).toBeNull();
    expect(getEditTokenForReview(reviewId, storage, userBCode)).toBeNull();
    expect(getEditTokenForReview(reviewId, storage, userACode)).toBe(token);

    forgetOwnedReview(reviewId, storage);
    expect(getEditTokenForReview(reviewId, storage, userACode)).toBeNull();

    clearReviewStorage(storage);
    expect(storage.getItem(REVIEWS_STORAGE_KEY)).toBeNull();
  });
});

describe('StarRatingInput accessibility', () => {
  it('supports keyboard 0.5-step navigation, Home/End, and direct number keys', () => {
    const onChange = vi.fn();
    const { rerender } = render(<StarRatingInput value={3.5} onChange={onChange} ariaLabel="Your rating" />);
    const slider = screen.getByRole('slider', { name: 'Your rating' });
    expect(slider.getAttribute('aria-valuenow')).toBe('3.5');

    fireEvent.keyDown(slider, { key: 'ArrowRight' });
    expect(onChange).toHaveBeenLastCalledWith(4);

    rerender(<StarRatingInput value={4} onChange={onChange} ariaLabel="Your rating" />);
    fireEvent.keyDown(slider, { key: 'ArrowLeft' });
    expect(onChange).toHaveBeenLastCalledWith(3.5);

    fireEvent.keyDown(slider, { key: 'Home' });
    expect(onChange).toHaveBeenLastCalledWith(0.5);

    fireEvent.keyDown(slider, { key: 'End' });
    expect(onChange).toHaveBeenLastCalledWith(5);

    fireEvent.keyDown(slider, { key: '4' });
    expect(onChange).toHaveBeenLastCalledWith(4);
  });
});

describe('ReviewCard & RatingHistogram UX', () => {
  const sampleReview: BookReview = {
    id: '0193e4a0-3001-7000-8000-000000000001',
    bookKey: 'v1:openlibrary:OL21745884W',
    workId: 'OL21745884W',
    editionIsbn13: '9780593135204',
    bookTitle: 'Project Hail Mary',
    bookAuthors: ['Andy Weir'],
    bookCoverUrl: null,
    rating: 4.5,
    ratingSteps: 9,
    reviewerName: null,
    reviewBody: 'Secret plot twist revealed in chapter twenty!',
    highlightQuote: 'Fist my bump!',
    vibeTags: ['page_turner'],
    hasSpoilers: true,
    borrowedLibraryId: 'koha:anna-centenary-library',
    borrowedLibraryName: 'Anna Centenary Library',
    helpfulCount: 3,
    helpfulByMe: false,
    ownedByMe: true,
    createdAt: '2026-12-20T12:00:00.000Z',
    updatedAt: '2026-12-20T12:00:00.000Z',
  };

  it('veils spoiler content until clicked and localizes blank reviewer names', () => {
    render(
      <MemoryRouter>
        <ReviewCard review={sampleReview} showBookHeader />
      </MemoryRouter>,
    );

    expect(screen.getByText('A library reader')).toBeTruthy();
    expect(screen.getByText('Your review')).toBeTruthy();
    expect(screen.getByText(/Borrowed via Anna Centenary Library/)).toBeTruthy();
    expect(screen.queryByText(/Secret plot twist/)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Show review' }));
    expect(screen.getByText(/Secret plot twist/)).toBeTruthy();
    expect(screen.getByText(/Fist my bump!/)).toBeTruthy();
  });

  it('triggers tier and tag filter callbacks on interactive RatingHistogram', () => {
    const summary: BookReviewSummary = {
      count: 5,
      writtenCount: 4,
      ratingAvg: 4.6,
      histogram: { 5: 3, 4: 2, 3: 0, 2: 0, 1: 0 },
      topTags: [{ tag: 'worth_the_trip', count: 3 }],
    };
    const onSelectTier = vi.fn();
    const onSelectTag = vi.fn();

    render(
      <RatingHistogram
        summary={summary}
        onSelectTier={onSelectTier}
        onSelectTag={onSelectTag}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /4 star/i }));
    expect(onSelectTier).toHaveBeenCalledWith(4);

    fireEvent.click(screen.getByRole('button', { name: /Must-read/i }));
    expect(onSelectTag).toHaveBeenCalledWith('worth_the_trip');
  });

  it('shows a non-profile reader reviews count pill for named reviewers across books', () => {
    const onSelectReviewer = vi.fn();
    render(
      <MemoryRouter>
        <ReviewCard
          review={{
            ...sampleReview,
            reviewerName: 'Meenakshi R.',
            reviewerReviewCount: 2,
            hasSpoilers: false,
          }}
          onSelectReviewer={onSelectReviewer}
        />
      </MemoryRouter>,
    );

    // Reviewer name itself is plain text, never a user profile link
    const authorEl = screen.getByText('Meenakshi R.');
    expect(authorEl.tagName).toBe('SPAN');
    expect(authorEl.closest('a')).toBeNull();

    // Clicking the count pill triggers the cross-book reader filter without opening a profile URL
    const pill = screen.getByRole('button', { name: /See all 2 reviews by Meenakshi R\./i });
    expect(pill.textContent).toContain('2 reviews');
    fireEvent.click(pill);
    expect(onSelectReviewer).toHaveBeenCalledWith('Meenakshi R.');
  });
});

describe('Desktop slot routes & analytics URL scrubbing', () => {
  it('opens /app/reviews and /app/books/:bookKey/reviews in the desktop slot and scrubs book keys', () => {
    expect(isSlotPath('/app/reviews')).toBe(true);
    expect(isSlotPath('/app/books/v1%3Aopenlibrary%3AOL17075811W/reviews')).toBe(true);

    expect(scrubAnalyticsUrl('https://mybookshelf.cloud/app/reviews?tab=mine')).toBe('https://mybookshelf.cloud/app/reviews');
    expect(scrubAnalyticsUrl('https://mybookshelf.cloud/app/books/v1%3Aopenlibrary%3AOL17075811W/reviews')).toBe('https://mybookshelf.cloud/app/books/[book]');
  });
});

describe('Cover rating overlay & BookReviewsSection ordering', () => {
  const entry: ShelfEntry = {
    kind: 'book',
    key: 'v1:openlibrary:OL1037811W',
    title: 'Wings of Fire',
    authors: ['A. P. J. Abdul Kalam'],
    year: '1999',
    addedAt: 0,
    href: '/app/books/v1%3Aopenlibrary%3AOL1037811W',
    state: { from: 'shelf', source: 'direct' },
  };

  it('renders .cover-rating-overlay only when a book has ratings', () => {
    const { container, rerender } = render(
      <MemoryRouter>
        <BookCover3D entry={entry} ratingAvg={null} ratingCount={0} />
      </MemoryRouter>,
    );
    expect(container.querySelector('.cover-rating-overlay')).toBeNull();

    rerender(
      <MemoryRouter>
        <BookCover3D entry={entry} ratingAvg={4.6} ratingCount={12} />
      </MemoryRouter>,
    );
    const overlay = container.querySelector('.cover-rating-overlay');
    expect(overlay).not.toBeNull();
    expect(overlay?.textContent).toBe('4.6');
    expect(container.querySelector('a')?.getAttribute('aria-label')).toContain('4.6 out of 5');
  });
});
