import { publicError } from './contracts.js';
import { getListedLibraries } from '../services/directory.js';
import {
  parseReviewDeleteRequest,
  parseReviewHelpfulRequest,
  parseReviewListRequest,
  parseReviewMineRequest,
  parseReviewRecentRequest,
  parseReviewSave,
  parseReviewSummaryRequest,
  verifyReviewBookInput,
} from '../catalog-store/reviews.js';

export function createListedLibraryResolver(directory) {
  let listedIds = null;
  return function resolveListedLibrary(libraryId) {
    if (!libraryId) return null;
    if (!listedIds) {
      listedIds = new Set(getListedLibraries().map(entry => entry.id));
    }
    const entry = directory?.resolve?.(libraryId);
    if (!entry || !listedIds.has(entry.id)) return null;
    return { id: entry.id, name: entry.name };
  };
}

export function createReviewRoutes({ directory, books, store }) {
  const reviewsStore = store.reviews;
  const resolveBorrowedLibrary = createListedLibraryResolver(directory);

  return Object.freeze({
    async summary(req, res) {
      const items = parseReviewSummaryRequest(req.body);
      const summaries = await reviewsStore.summarize(items);
      return res.json({ summaries });
    },

    async list(req, res) {
      const parsed = parseReviewListRequest(req.body);
      const result = await reviewsStore.listForBook(parsed);
      return res.json(result);
    },

    async recent(req, res) {
      const parsed = parseReviewRecentRequest(req.body);
      const result = await reviewsStore.listRecent(parsed);
      return res.json(result);
    },

    async mine(req, res) {
      const { tokens, voterToken } = parseReviewMineRequest(req.body);
      const reviews = await reviewsStore.listByTokens(tokens, { voterToken });
      return res.json({ reviews });
    },

    async save(req, res) {
      const parsed = parseReviewSave(req.body);
      const verified = await verifyReviewBookInput(parsed, books);
      const borrowedLibrary = resolveBorrowedLibrary(verified.borrowedLibraryId);
      const result = await reviewsStore.save(verified, {
        address: req.ip,
        borrowedLibrary,
      });
      if (result.status === 'limited') {
        return res.status(429).json(publicError('RATE_LIMITED', 'Please wait before saving another review.'));
      }
      if (result.status === 'not_found') {
        return res.status(404).json(publicError('REVIEW_NOT_FOUND', 'This review could not be found.'));
      }
      if (result.status === 'forbidden') {
        return res.status(403).json(publicError('REVIEW_FORBIDDEN', 'This review can only be edited from the browser or account that wrote it.'));
      }
      return res.status(result.status === 'created' ? 201 : 200).json({
        status: result.status,
        review: result.review,
        ...(result.editToken ? { editToken: result.editToken } : {}),
      });
    },

    async remove(req, res) {
      const parsed = parseReviewDeleteRequest(req.body);
      const result = await reviewsStore.remove(parsed, { address: req.ip });
      if (result.status === 'limited') {
        return res.status(429).json(publicError('RATE_LIMITED', 'Please wait before trying again.'));
      }
      if (result.status === 'not_found') {
        return res.status(404).json(publicError('REVIEW_NOT_FOUND', 'This review could not be found.'));
      }
      if (result.status === 'forbidden') {
        return res.status(403).json(publicError('REVIEW_FORBIDDEN', 'This review can only be deleted from the browser or account that wrote it.'));
      }
      return res.json({ status: 'deleted', reviewId: result.reviewId });
    },

    async helpful(req, res) {
      const parsed = parseReviewHelpfulRequest(req.body);
      const result = await reviewsStore.toggleHelpful(parsed, { address: req.ip });
      if (result.status === 'limited') {
        return res.status(429).json(publicError('RATE_LIMITED', 'Please wait before trying again.'));
      }
      if (result.status === 'not_found') {
        return res.status(404).json(publicError('REVIEW_NOT_FOUND', 'This review could not be found.'));
      }
      return res.json({
        reviewId: result.reviewId,
        helpfulCount: result.helpfulCount,
        helpfulByMe: result.helpfulByMe,
      });
    },
  });
}
