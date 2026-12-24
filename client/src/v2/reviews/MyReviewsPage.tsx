import { useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useAccountSession } from '../auth/AccountSessionProvider';
import { useMessages } from '../i18n';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { PanelPage } from '../ui/panel/PanelPage';
import { reviewsApi } from './reviewApi';
import { readPreferredReviewerName, useReviewStorageVersion } from './reviewStorage';
import type { BookReview } from './reviewTypes';
import { ReviewCard } from './ReviewCard';
import { ReviewComposerSheet } from './ReviewComposerSheet';
import './reviews.css';

type ReviewsTab = 'mine' | 'community';
type ReviewsLocationState = { reviewerFilter?: string } | null;

export function MyReviewsPage() {
  const m = useMessages();
  const location = useLocation();
  const incomingReviewer = (location.state as ReviewsLocationState)?.reviewerFilter?.trim() || null;

  const mineTabId = useId();
  const communityTabId = useId();
  const minePanelId = useId();
  const communityPanelId = useId();
  const mineTabRef = useRef<HTMLButtonElement>(null);
  const communityTabRef = useRef<HTMLButtonElement>(null);

  const { session } = useAccountSession();
  const authenticated = session.status === 'authenticated' && Boolean(session.user);
  const storageTick = useReviewStorageVersion();
  const mineController = useRef<AbortController | null>(null);
  const communityController = useRef<AbortController | null>(null);

  const account = useMemo(
    () => ({
      authenticated,
      userId: authenticated ? session.user?.id : null,
      csrfToken: authenticated ? session.csrfToken : null,
    }),
    [authenticated, session.user?.id, session.csrfToken],
  );

  const [tab, setTab] = useState<ReviewsTab>(() => (incomingReviewer ? 'community' : 'mine'));
  const [reviewerFilter, setReviewerFilter] = useState<string | null>(incomingReviewer);

  const [myReviews, setMyReviews] = useState<BookReview[]>([]);
  const [loadingMine, setLoadingMine] = useState(true);

  const [communityReviews, setCommunityReviews] = useState<BookReview[]>([]);
  const [communityTotal, setCommunityTotal] = useState(0);
  const [communityHasMore, setCommunityHasMore] = useState(false);
  const [loadingCommunity, setLoadingCommunity] = useState(true);
  const [loadingMoreCommunity, setLoadingMoreCommunity] = useState(false);

  const [composerOpen, setComposerOpen] = useState(false);
  const [editingReview, setEditingReview] = useState<BookReview | null>(null);
  const [deletingReview, setDeletingReview] = useState<BookReview | null>(null);
  const [announcement, setAnnouncement] = useState('');

  useEffect(() => {
    if (incomingReviewer) {
      setReviewerFilter(incomingReviewer);
      setTab('community');
    }
  }, [incomingReviewer]);

  const loadMine = useCallback(() => {
    mineController.current?.abort();
    const controller = new AbortController();
    mineController.current = controller;
    const { signal } = controller;

    setLoadingMine(true);
    const savedName = readPreferredReviewerName().trim();

    Promise.all([
      reviewsApi.listMine(account, signal),
      savedName ? reviewsApi.listRecent({ limit: 40, reviewerName: savedName, account }, signal) : Promise.resolve(null),
    ])
      .then(([mineRes, namedRes]) => {
        if (signal.aborted) return;
        const merged = new Map<string, BookReview>();
        for (const r of mineRes.reviews) merged.set(r.id, r);
        if (namedRes?.reviews) {
          for (const r of namedRes.reviews) {
            if (!merged.has(r.id)) merged.set(r.id, r);
          }
        }
        const sorted = [...merged.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
        setMyReviews(sorted);
      })
      .catch(() => { /* ignore */ })
      .finally(() => {
        if (!signal.aborted) setLoadingMine(false);
      });
  }, [account]);

  const loadCommunity = useCallback(
    (offset = 0, append = false, filterName: string | null = reviewerFilter) => {
      communityController.current?.abort();
      const controller = new AbortController();
      communityController.current = controller;
      const { signal } = controller;

      if (append) setLoadingMoreCommunity(true);
      else setLoadingCommunity(true);

      reviewsApi
        .listRecent({ offset, limit: 15, reviewerName: filterName, account }, signal)
        .then(res => {
          if (signal.aborted) return;
          setCommunityTotal(res.total);
          setCommunityHasMore(res.hasMore);
          setCommunityReviews(prev => (append ? [...prev, ...res.reviews] : res.reviews));
        })
        .catch(() => { /* ignore */ })
        .finally(() => {
          if (!signal.aborted) {
            setLoadingCommunity(false);
            setLoadingMoreCommunity(false);
          }
        });
    },
    [account, reviewerFilter],
  );

  useEffect(() => {
    loadMine();
    loadCommunity(0, false, reviewerFilter);
    return () => {
      mineController.current?.abort();
      communityController.current?.abort();
    };
  }, [loadMine, loadCommunity, reviewerFilter, storageTick]);

  const switchTab = (next: ReviewsTab, focusTab = false) => {
    setTab(next);
    if (focusTab) {
      requestAnimationFrame(() => {
        (next === 'mine' ? mineTabRef.current : communityTabRef.current)?.focus();
      });
    }
  };

  const selectReviewer = (name: string) => {
    setReviewerFilter(name);
    setTab('community');
  };

  const onTabKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      event.preventDefault();
      switchTab(tab === 'mine' ? 'community' : 'mine', true);
    } else if (event.key === 'Home') {
      event.preventDefault();
      switchTab('mine', true);
    } else if (event.key === 'End') {
      event.preventDefault();
      switchTab('community', true);
    }
  };

  const handleHelpful = async (reviewId: string) => {
    try {
      const res = await reviewsApi.toggleHelpful(reviewId);
      const patch = (list: BookReview[]) =>
        list.map(r => (r.id === reviewId ? { ...r, helpfulCount: res.helpfulCount, helpfulByMe: res.helpfulByMe } : r));
      setMyReviews(patch);
      setCommunityReviews(patch);
    } catch { /* ignore */ }
  };

  const handleDeleteConfirm = async () => {
    if (!deletingReview) return;
    await reviewsApi.remove(
      deletingReview.id,
      { bookKey: deletingReview.bookKey, workId: deletingReview.workId },
      account,
    );
    setDeletingReview(null);
    setAnnouncement(m.reviews.deletedToast);
  };

  const composerBook = editingReview
    ? {
        bookKey: editingReview.bookKey,
        title: editingReview.bookTitle,
        authors: editingReview.bookAuthors,
        coverUrl: editingReview.bookCoverUrl || undefined,
        workId: editingReview.workId || undefined,
        isbn13: editingReview.editionIsbn13 || undefined,
      }
    : { bookKey: 'v1:openlibrary:OL1W', title: '', authors: [] };

  return (
    <PanelPage title={m.reviews.myReviewsHeading} documentTitle={m.reviews.myReviewsHeading} className="my-reviews-page">
      <div
        className="reviews-tabs"
        role="tablist"
        aria-label={m.reviews.myReviewsHeading}
        onKeyDown={onTabKeyDown}
      >
        <button
          ref={mineTabRef}
          id={mineTabId}
          type="button"
          role="tab"
          className="reviews-tab"
          aria-selected={tab === 'mine'}
          aria-controls={minePanelId}
          tabIndex={tab === 'mine' ? 0 : -1}
          onClick={() => switchTab('mine')}
        >
          {m.reviews.tabMine}{myReviews.length > 0 ? ` (${myReviews.length})` : ''}
        </button>
        <button
          ref={communityTabRef}
          id={communityTabId}
          type="button"
          role="tab"
          className="reviews-tab"
          aria-selected={tab === 'community'}
          aria-controls={communityPanelId}
          tabIndex={tab === 'community' ? 0 : -1}
          onClick={() => switchTab('community')}
        >
          {m.reviews.tabCommunity}
        </button>
      </div>

      {tab === 'mine' ? (
        <div
          id={minePanelId}
          role="tabpanel"
          aria-labelledby={mineTabId}
          style={{ display: 'flex', flexDirection: 'column', gap: 14, marginTop: 14 }}
        >
          {myReviews.length > 0 ? (
            <ul className="review-list">
              {myReviews.map(review => (
                <li key={review.id}>
                  <ReviewCard
                    review={review}
                    showBookHeader
                    onSelectReviewer={selectReviewer}
                    onHelpful={id => { void handleHelpful(id); }}
                    onEdit={target => { setEditingReview(target); setComposerOpen(true); }}
                    onDelete={target => setDeletingReview(target)}
                  />
                </li>
              ))}
            </ul>
          ) : !loadingMine ? (
            <div className="reviews-empty-state">
              <h2>{m.reviews.emptyMineTitle}</h2>
              <p>{m.reviews.emptyMineBody}</p>
              <Link className="review-cta-btn" to="/">{m.reviews.browseShelfCta}</Link>
            </div>
          ) : null}
        </div>
      ) : (
        <div
          id={communityPanelId}
          role="tabpanel"
          aria-labelledby={communityTabId}
          style={{ display: 'flex', flexDirection: 'column', gap: 14, marginTop: 14 }}
        >
          {reviewerFilter && (
            <div className="review-reader-filter-bar">
              <span>{m.reviews.filteredByReader(reviewerFilter)} ({communityTotal})</span>
              <button
                type="button"
                className="home-text-button"
                onClick={() => setReviewerFilter(null)}
              >
                {m.reviews.showAllCommunity}
              </button>
            </div>
          )}

          {communityReviews.length > 0 ? (
            <>
              <ul className="review-list">
                {communityReviews.map(review => (
                  <li key={review.id}>
                    <ReviewCard
                      review={review}
                      showBookHeader
                      activeReviewerFilter={reviewerFilter}
                      onSelectReviewer={selectReviewer}
                      onHelpful={id => { void handleHelpful(id); }}
                      onEdit={target => { setEditingReview(target); setComposerOpen(true); }}
                      onDelete={target => setDeletingReview(target)}
                    />
                  </li>
                ))}
              </ul>
              {communityHasMore && (
                <button
                  type="button"
                  className="button-quiet"
                  disabled={loadingMoreCommunity}
                  onClick={() => loadCommunity(communityReviews.length, true, reviewerFilter)}
                >
                  {loadingMoreCommunity ? m.common.loading : m.reviews.loadMore}
                </button>
              )}
            </>
          ) : !loadingCommunity ? (
            <div className="reviews-empty-state">
              <h2>{m.reviews.beFirstTitle}</h2>
              <p>{m.reviews.beFirstBody}</p>
              {reviewerFilter && (
                <button type="button" className="button-quiet" onClick={() => setReviewerFilter(null)}>
                  {m.reviews.showAllCommunity}
                </button>
              )}
            </div>
          ) : null}
        </div>
      )}

      <p className="visually-hidden" role="status">{announcement}</p>

      <ReviewComposerSheet
        open={composerOpen && Boolean(editingReview)}
        book={composerBook}
        existingReview={editingReview}
        onClose={() => setComposerOpen(false)}
        onSaved={() => {
          setComposerOpen(false);
          setAnnouncement(m.reviews.savedToast);
          loadMine();
          loadCommunity(0, false, reviewerFilter);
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
    </PanelPage>
  );
}
