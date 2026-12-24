export const REVIEW_VIBE_TAGS = [
  'worth_the_trip',
  'page_turner',
  'stayed_with_me',
  'great_for_study',
  'comfort_read',
  'slow_burn',
  'dense_rewarding',
  'read_in_one_sitting',
] as const;

export type ReviewVibeTag = typeof REVIEW_VIBE_TAGS[number];

export type ReviewSort = 'helpful' | 'recent' | 'highest' | 'lowest';

export type ReviewHistogram = {
  5: number;
  4: number;
  3: number;
  2: number;
  1: number;
};

export type BookReviewSummary = {
  count: number;
  writtenCount: number;
  ratingAvg: number | null;
  histogram: ReviewHistogram;
  topTags: Array<{ tag: ReviewVibeTag; count: number }>;
};

export type BookReview = {
  id: string;
  bookKey: string;
  workId: string | null;
  editionIsbn13: string | null;
  bookTitle: string;
  bookAuthors: string[];
  bookCoverUrl: string | null;
  rating: number;
  ratingSteps: number;
  reviewerName: string | null;
  reviewerReviewCount?: number;
  reviewBody: string | null;
  highlightQuote: string | null;
  vibeTags: ReviewVibeTag[];
  hasSpoilers: boolean;
  borrowedLibraryId: string | null;
  borrowedLibraryName: string | null;
  helpfulCount: number;
  helpfulByMe: boolean;
  ownedByMe: boolean;
  createdAt: string;
  updatedAt: string;
};

export type ReviewSaveInput = {
  reviewId?: string | null;
  editToken?: string | null;
  bookKey: string;
  workId?: string | null;
  editionIsbn13?: string | null;
  bookTitle: string;
  bookAuthors: string[];
  bookCoverUrl?: string | null;
  rating: number;
  reviewerName?: string | null;
  reviewBody?: string | null;
  highlightQuote?: string | null;
  vibeTags?: ReviewVibeTag[];
  hasSpoilers?: boolean;
  borrowedLibraryId?: string | null;
};

export type OwnedReviewRecord = {
  reviewId: string;
  editToken: string;
  bookKey: string;
  workId?: string;
  rating: number;
  updatedAt: string;
  /** Opaque non-reversible accountCode(userId) once claimed or created while signed in. */
  claimedBy?: string;
};

export function extractWorkId(bookKey: string, explicitWorkId?: string | null): string | undefined {
  if (explicitWorkId && /^OL\d{1,12}W$/.test(explicitWorkId)) return explicitWorkId;
  const match = /^v1:openlibrary:(OL\d{1,12}W)$/.exec(bookKey);
  return match ? match[1] : undefined;
}

export function formatRatingNumber(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return '—';
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? `${rounded}.0` : rounded.toFixed(1);
}
