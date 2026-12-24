import { useEffect, useSyncExternalStore } from 'react';
import { PublicApiError, post } from '../api';
import { DEFAULT_ACCOUNT_TIMEOUT_MS, composeSignal, isAbortError, readJson } from '../http';
import { browserStorage } from '../browserStorage';
import { accountCode } from '../storage/guestMerge';
import {
  extractWorkId,
  type BookReview,
  type BookReviewSummary,
  type ReviewSaveInput,
  type ReviewSort,
  type ReviewVibeTag,
} from './reviewTypes';
import {
  findLocalOwnedReviewForBook,
  forgetOwnedReview,
  getEditTokenForReview,
  getOrCreateVoterToken,
  markReviewsClaimed,
  readOwnedTokenPairs,
  readUnclaimedTokenPairs,
  rememberOwnedReview,
  rememberPreferredReviewerName,
} from './reviewStorage';

export type ReviewAccountContext = {
  authenticated: boolean;
  userId?: string | null;
  csrfToken?: string | null;
};

function activeClaimCode(account?: ReviewAccountContext | null): string | null {
  return account?.authenticated && account.userId ? accountCode(account.userId) : null;
}

async function accountReviewFetch<T>(
  pathname: string,
  options: { method?: 'GET' | 'POST'; body?: Record<string, unknown>; account: ReviewAccountContext; signal?: AbortSignal },
): Promise<T> {
  const headers: Record<string, string> = {};
  if (options.body) headers['Content-Type'] = 'application/json';
  if (options.account.csrfToken) headers['X-Account-CSRF'] = options.account.csrfToken;
  if (options.account.userId) headers['X-Account-Identity'] = options.account.userId;

  let response: Response;
  try {
    response = await fetch(`/api/account-reviews${pathname}`, {
      method: options.method || 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      headers,
      ...(options.body ? { body: JSON.stringify(options.body) } : {}),
      signal: composeSignal(options.signal, DEFAULT_ACCOUNT_TIMEOUT_MS),
    });
  } catch (error) {
    if (isAbortError(error)) throw error;
    throw new PublicApiError({ code: 'NETWORK_ERROR', message: 'Unable to reach the reviews service.' });
  }
  const data = await readJson<{ error?: { code?: string; message?: string } } & T>(response, {} as { error?: { code?: string; message?: string } } & T);
  if (!response.ok) {
    throw new PublicApiError({
      code: data.error?.code || 'REQUEST_FAILED',
      message: data.error?.message || 'Unable to save review right now.',
      status: response.status,
    });
  }
  return data;
}

// ---------------------------------------------------------------------------
// Per-Session Account Reviews Cache (for cross-device `myReview` detection)
// ---------------------------------------------------------------------------

let accountReviewsCache: { userId: string; reviews: BookReview[]; fetchedAt: number } | null = null;
let accountReviewsInflight: { userId: string; promise: Promise<BookReview[]> } | null = null;

function invalidateAccountReviewsCache() {
  accountReviewsCache = null;
  accountReviewsInflight = null;
}

async function getAccountOwnedReviews(account: ReviewAccountContext, signal?: AbortSignal): Promise<BookReview[]> {
  if (!account.authenticated || !account.userId) return [];
  const userId = account.userId;
  if (accountReviewsCache && accountReviewsCache.userId === userId && Date.now() - accountReviewsCache.fetchedAt < 30_000) {
    return accountReviewsCache.reviews;
  }
  if (accountReviewsInflight && accountReviewsInflight.userId === userId) {
    return accountReviewsInflight.promise;
  }
  const voterToken = getOrCreateVoterToken();
  const promise = accountReviewFetch<{ status: string; reviews: BookReview[] }>('/mine', {
    method: 'POST',
    body: { voterToken },
    account,
    signal,
  })
    .then(res => {
      const list = res.status === 'authenticated' && Array.isArray(res.reviews)
        ? res.reviews.map(r => ({ ...r, ownedByMe: true }))
        : [];
      accountReviewsCache = { userId, reviews: list, fetchedAt: Date.now() };
      return list;
    })
    .finally(() => {
      if (accountReviewsInflight?.userId === userId) accountReviewsInflight = null;
    });
  accountReviewsInflight = { userId, promise };
  return promise;
}

// ---------------------------------------------------------------------------
// Shared Summary Cache (for ShelfList & Search Results List View)
// ---------------------------------------------------------------------------

const summaryCache = new Map<string, BookReviewSummary>();
const summaryFetchedWithWork = new Set<string>();
const summaryWorkAliases = new Map<string, Set<string>>();
const inflightEpochs = new Map<string, number>();
const keyEpochs = new Map<string, number>();
let summaryVersion = 0;
const summaryListeners = new Set<() => void>();
let batchTimer: ReturnType<typeof setTimeout> | null = null;
const pendingBatch = new Map<string, { bookKey: string; workId?: string }>();

function bumpSummaryVersion() {
  summaryVersion += 1;
  for (const listener of summaryListeners) listener();
}

function nextEpoch(bookKey: string): number {
  const next = (keyEpochs.get(bookKey) || 0) + 1;
  keyEpochs.set(bookKey, next);
  return next;
}

export function subscribeReviewSummaries(listener: () => void): () => void {
  summaryListeners.add(listener);
  return () => { summaryListeners.delete(listener); };
}

export function getReviewSummariesVersion(): number {
  return summaryVersion;
}

export function getCachedReviewSummary(bookKey: string, workId?: string | null): BookReviewSummary | undefined {
  const direct = summaryCache.get(bookKey);
  if (direct) return direct;
  const resolvedWork = extractWorkId(bookKey, workId);
  if (resolvedWork) {
    const aliases = summaryWorkAliases.get(resolvedWork);
    if (aliases) {
      for (const key of aliases) {
        const hit = summaryCache.get(key);
        if (hit) return hit;
      }
    }
  }
  return undefined;
}

export function setCachedReviewSummary(bookKey: string, summary: BookReviewSummary, workId?: string | null): void {
  summaryCache.set(bookKey, summary);
  const resolvedWork = extractWorkId(bookKey, workId);
  if (resolvedWork) {
    summaryFetchedWithWork.add(bookKey);
    let aliases = summaryWorkAliases.get(resolvedWork);
    if (!aliases) {
      aliases = new Set();
      summaryWorkAliases.set(resolvedWork, aliases);
    }
    aliases.add(bookKey);
    aliases.add(`v1:openlibrary:${resolvedWork}`);
    for (const key of aliases) {
      summaryCache.set(key, summary);
      summaryFetchedWithWork.add(key);
    }
  }
  bumpSummaryVersion();
}

export function invalidateBookReviewSummary(bookKey: string, workId?: string | null): void {
  const keysToClear = new Set<string>([bookKey]);
  const resolvedWork = extractWorkId(bookKey, workId);
  if (resolvedWork) {
    keysToClear.add(`v1:openlibrary:${resolvedWork}`);
    const aliases = summaryWorkAliases.get(resolvedWork);
    if (aliases) {
      for (const key of aliases) keysToClear.add(key);
    }
  }
  for (const key of keysToClear) {
    summaryCache.delete(key);
    summaryFetchedWithWork.delete(key);
    inflightEpochs.delete(key);
    nextEpoch(key);
  }
  bumpSummaryVersion();
  if (bookKey.startsWith('v1:') && bookKey.length <= 512) {
    queueSummaryFetch([{ bookKey, ...(resolvedWork ? { workId: resolvedWork } : {}) }]);
  }
}

function flushSummaryBatch() {
  batchTimer = null;
  if (!pendingBatch.size) return;
  const all = [...pendingBatch.values()];
  pendingBatch.clear();

  for (let i = 0; i < all.length; i += 40) {
    const chunk = all.slice(i, i + 40);
    const snapshotEpochs = new Map<string, number>();
    for (const item of chunk) {
      const ep = keyEpochs.get(item.bookKey) || 0;
      snapshotEpochs.set(item.bookKey, ep);
      inflightEpochs.set(item.bookKey, ep);
    }
    void post<{ summaries?: Record<string, BookReviewSummary> }>('/reviews/summary', { items: chunk })
      .then(res => {
        const map = res?.summaries || {};
        for (const item of chunk) {
          const currentEp = keyEpochs.get(item.bookKey) || 0;
          const startedEp = snapshotEpochs.get(item.bookKey) || 0;
          if (inflightEpochs.get(item.bookKey) === startedEp) {
            inflightEpochs.delete(item.bookKey);
          }
          // Discard pre-mutation stale responses!
          if (currentEp !== startedEp) continue;
          const summary = map[item.bookKey];
          if (summary) setCachedReviewSummary(item.bookKey, summary, item.workId);
        }
      })
      .catch(() => {
        for (const item of chunk) {
          if (inflightEpochs.get(item.bookKey) === snapshotEpochs.get(item.bookKey)) {
            inflightEpochs.delete(item.bookKey);
          }
        }
      });
  }
}

export function queueSummaryFetch(items: Array<{ bookKey: string; workId?: string | null }>): void {
  let added = false;
  for (const item of items) {
    if (!item.bookKey || !item.bookKey.startsWith('v1:') || item.bookKey.length > 512) continue;
    const workId = extractWorkId(item.bookKey, item.workId);
    const upgradedWithWork = Boolean(workId && summaryCache.has(item.bookKey) && !summaryFetchedWithWork.has(item.bookKey));
    if (!upgradedWithWork && (summaryCache.has(item.bookKey) || inflightEpochs.has(item.bookKey))) continue;
    const existingPending = pendingBatch.get(item.bookKey);
    if (existingPending && (existingPending.workId || !workId)) continue;
    pendingBatch.set(item.bookKey, { bookKey: item.bookKey, ...(workId ? { workId } : {}) });
    added = true;
  }
  if (added && !batchTimer) {
    batchTimer = setTimeout(flushSummaryBatch, 30);
  }
}

export function useReviewSummariesForBooks(items: ReadonlyArray<{ bookKey: string; workId?: string | null }>): void {
  useSyncExternalStore(subscribeReviewSummaries, getReviewSummariesVersion, getReviewSummariesVersion);
  const signature = items.map(i => `${i.bookKey}\t${extractWorkId(i.bookKey, i.workId) || ''}`).join('\n');
  useEffect(() => {
    if (items.length > 0) queueSummaryFetch([...items]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [signature]);
}

// ---------------------------------------------------------------------------
// API Operations
// ---------------------------------------------------------------------------

export const reviewsApi = Object.freeze({
  async listForBook(
    params: {
      bookKey: string;
      workId?: string | null;
      sort?: ReviewSort;
      ratingTier?: number | null;
      tag?: ReviewVibeTag | null;
      offset?: number;
      limit?: number;
      account?: ReviewAccountContext;
    },
    signal?: AbortSignal,
  ): Promise<{ summary: BookReviewSummary; total: number; reviews: BookReview[]; hasMore: boolean }> {
    const workId = extractWorkId(params.bookKey, params.workId);
    const claimCode = activeClaimCode(params.account);
    const storage = browserStorage();
    const bookOwned = findLocalOwnedReviewForBook(params.bookKey, workId, storage, claimCode);
    const allTokens = readOwnedTokenPairs(storage, claimCode);
    const prioritizedTokens = bookOwned
      ? [{ reviewId: bookOwned.reviewId, editToken: bookOwned.editToken }, ...allTokens.filter(t => t.reviewId !== bookOwned.reviewId)].slice(0, 20)
      : allTokens.slice(0, 20);
    const voterToken = getOrCreateVoterToken(storage);

    const res = await post<{ summary: BookReviewSummary; total: number; reviews: BookReview[]; hasMore: boolean }>(
      '/reviews/list',
      {
        bookKey: params.bookKey,
        ...(workId ? { workId } : {}),
        sort: params.sort || 'helpful',
        ...(params.ratingTier != null ? { ratingTier: params.ratingTier } : {}),
        ...(params.tag ? { tag: params.tag } : {}),
        offset: params.offset ?? 0,
        limit: params.limit ?? 15,
        voterToken,
        ...(prioritizedTokens.length ? { ownedTokens: prioritizedTokens } : {}),
      },
      signal,
    );
    if (res.summary) setCachedReviewSummary(params.bookKey, res.summary, workId);
    return res;
  },

  /**
   * Reliably resolves the reader's own review for a book even if the book has
   * >10 reviews, active star/tag filters hide it, or the reader is signed in on
   * a second device without a local `editToken`. Cleans up stale 404 local tokens.
   */
  async resolveMyReviewForBook(
    target: { bookKey: string; workId?: string | null },
    account: ReviewAccountContext,
    loadedReviews: readonly BookReview[],
    signal?: AbortSignal,
  ): Promise<BookReview | null> {
    const direct = loadedReviews.find(r => r.ownedByMe);
    if (direct) return direct;

    const workId = extractWorkId(target.bookKey, target.workId);
    const claimCode = activeClaimCode(account);
    const storage = browserStorage();

    if (account.authenticated && account.userId) {
      try {
        const accountOwned = await getAccountOwnedReviews(account, signal);
        const match = accountOwned.find(r => r.bookKey === target.bookKey || (workId && r.workId === workId));
        if (match) return match;
      } catch (err) {
        if (signal?.aborted) throw err;
      }
    }

    const local = findLocalOwnedReviewForBook(target.bookKey, workId, storage, claimCode);
    if (local && !local.claimedBy) {
      const voterToken = getOrCreateVoterToken(storage);
      const res = await post<{ reviews: BookReview[] }>(
        '/reviews/mine',
        { tokens: [{ reviewId: local.reviewId, editToken: local.editToken }], voterToken },
        signal,
      );
      if (res.reviews?.length) return { ...res.reviews[0], ownedByMe: true };
      forgetOwnedReview(local.reviewId, storage);
    }

    return null;
  },

  async listRecent(
    params: { offset?: number; limit?: number; reviewerName?: string | null; account?: ReviewAccountContext } = {},
    signal?: AbortSignal,
  ): Promise<{ total: number; reviews: BookReview[]; hasMore: boolean }> {
    const storage = browserStorage();
    const voterToken = getOrCreateVoterToken(storage);
    const ownedTokens = readOwnedTokenPairs(storage, activeClaimCode(params.account)).slice(0, 100);
    return post(
      '/reviews/recent',
      {
        offset: params.offset ?? 0,
        limit: params.limit ?? 20,
        ...(params.reviewerName ? { reviewerName: params.reviewerName } : {}),
        voterToken,
        ...(ownedTokens.length ? { ownedTokens } : {}),
      },
      signal,
    );
  },

  async listMine(
    account: ReviewAccountContext,
    signal?: AbortSignal,
  ): Promise<{ reviews: BookReview[]; syncedToAccount: boolean }> {
    const storage = browserStorage();
    const voterToken = getOrCreateVoterToken(storage);
    const unclaimedTokens = readUnclaimedTokenPairs(storage);
    const byId = new Map<string, BookReview>();
    let syncedToAccount = false;

    if (account.authenticated && account.userId) {
      const claimCode = accountCode(account.userId);
      try {
        if (unclaimedTokens.length > 0 && account.csrfToken) {
          const claimed = await accountReviewFetch<{ status: string; reviews: BookReview[] }>('/claim', {
            method: 'POST',
            body: { tokens: unclaimedTokens, voterToken },
            account,
            signal,
          });
          syncedToAccount = true;
          const ownedList = (claimed.reviews || []).map(r => ({ ...r, ownedByMe: true }));
          accountReviewsCache = { userId: account.userId, reviews: ownedList, fetchedAt: Date.now() };
          markReviewsClaimed(
            unclaimedTokens.map(t => t.reviewId),
            claimCode,
            storage,
          );
          for (const review of ownedList) byId.set(review.id, review);
        } else {
          const authedList = await getAccountOwnedReviews(account, signal);
          syncedToAccount = true;
          for (const review of authedList) byId.set(review.id, review);
        }
      } catch (err) {
        if (signal?.aborted) throw err;
      }
    }

    const remainingAnonymous = readUnclaimedTokenPairs(storage).filter(t => !byId.has(t.reviewId));
    if (remainingAnonymous.length > 0) {
      const localRes = await post<{ reviews: BookReview[] }>(
        '/reviews/mine',
        { tokens: remainingAnonymous, voterToken },
        signal,
      );
      for (const review of localRes.reviews || []) {
        if (!byId.has(review.id)) byId.set(review.id, { ...review, ownedByMe: true });
      }
    }

    const reviews = [...byId.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return { reviews, syncedToAccount };
  },

  async save(
    input: ReviewSaveInput,
    account: ReviewAccountContext,
  ): Promise<{ status: 'created' | 'updated'; review: BookReview; editToken?: string }> {
    const storage = browserStorage();
    const claimCode = activeClaimCode(account);
    const workId = extractWorkId(input.bookKey, input.workId);
    const localToken = input.editToken || (input.reviewId ? getEditTokenForReview(input.reviewId, storage, claimCode) : null);
    const payload: Record<string, unknown> = {
      ...(input.reviewId ? { reviewId: input.reviewId } : {}),
      ...(localToken ? { editToken: localToken } : {}),
      bookKey: input.bookKey,
      ...(workId ? { workId } : {}),
      ...(input.editionIsbn13 ? { editionIsbn13: input.editionIsbn13 } : {}),
      bookTitle: input.bookTitle,
      bookAuthors: input.bookAuthors.filter(Boolean).slice(0, 8),
      ...(input.bookCoverUrl ? { bookCoverUrl: input.bookCoverUrl } : {}),
      rating: input.rating,
      ...(input.reviewerName !== undefined ? { reviewerName: input.reviewerName || '' } : {}),
      ...(input.reviewBody !== undefined ? { reviewBody: input.reviewBody || '' } : {}),
      ...(input.highlightQuote !== undefined ? { highlightQuote: input.highlightQuote || '' } : {}),
      ...(input.vibeTags?.length ? { vibeTags: input.vibeTags } : { vibeTags: [] }),
      hasSpoilers: Boolean(input.hasSpoilers),
      ...(input.borrowedLibraryId ? { borrowedLibraryId: input.borrowedLibraryId } : {}),
    };

    let res: { status: 'created' | 'updated'; review: BookReview; editToken?: string };
    try {
      if (account.authenticated && account.csrfToken && account.userId) {
        res = await accountReviewFetch('/save', { method: 'POST', body: payload, account });
      } else {
        res = await post('/reviews/save', payload);
      }
    } catch (err) {
      if (err instanceof PublicApiError && err.status === 404 && input.reviewId) {
        forgetOwnedReview(input.reviewId, storage);
        invalidateAccountReviewsCache();
      }
      throw err;
    }

    invalidateAccountReviewsCache();
    if (!account.authenticated) {
      rememberOwnedReview(res.review, res.editToken || localToken, storage, null);
    } else if (res.editToken || localToken) {
      rememberOwnedReview(res.review, res.editToken || localToken, storage, claimCode);
    }
    if (input.reviewerName !== undefined) rememberPreferredReviewerName(input.reviewerName, storage);
    invalidateBookReviewSummary(input.bookKey, workId || res.review.workId);
    if (res.review.bookKey !== input.bookKey) {
      invalidateBookReviewSummary(res.review.bookKey, res.review.workId);
    }
    return res;
  },

  async remove(
    reviewId: string,
    bookTarget: { bookKey: string; workId?: string | null },
    account: ReviewAccountContext,
  ): Promise<void> {
    const storage = browserStorage();
    const claimCode = activeClaimCode(account);
    const localToken = getEditTokenForReview(reviewId, storage, claimCode);
    const payload: Record<string, unknown> = {
      reviewId,
      ...(localToken ? { editToken: localToken } : {}),
    };
    try {
      if (account.authenticated && account.csrfToken && account.userId) {
        await accountReviewFetch('/delete', { method: 'POST', body: payload, account });
      } else {
        await post('/reviews/delete', payload);
      }
    } catch (err) {
      if (!(err instanceof PublicApiError && err.status === 404)) {
        throw err;
      }
    }
    invalidateAccountReviewsCache();
    forgetOwnedReview(reviewId, storage);
    invalidateBookReviewSummary(bookTarget.bookKey, bookTarget.workId);
  },

  async toggleHelpful(reviewId: string): Promise<{ reviewId: string; helpfulCount: number; helpfulByMe: boolean }> {
    const voterToken = getOrCreateVoterToken();
    return post('/reviews/helpful', { reviewId, voterToken });
  },
});
