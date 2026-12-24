import express from 'express';
import {
  AccountRequestError,
  requireIdentityView,
  requireMutation,
  requestIP,
} from './security.js';
import { hasSessionCookie } from '../auth/cookies.js';
import {
  ReviewValidationError,
  parseReviewDeleteRequest,
  parseReviewMineRequest,
  parseReviewSave,
  verifyReviewBookInput,
} from '../catalog-store/reviews.js';
import { createPublicDirectoryService } from '../public-v2/directory.js';
import { createListedLibraryResolver } from '../public-v2/reviews.js';

export const ACCOUNT_REVIEWS_PATH = /^\/api\/account-reviews(?:\/|$)/;

/**
 * Optional authenticated bridge for linking book reviews to a reader's account
 * (`owner_user_id` = opaque account UUID, never an email address).
 *
 * Also observes `POST /api/account/deletion`: when an authenticated account
 * deletion succeeds (`202`), removes that user's `owner_user_id` reviews from
 * the catalog store so no account identifier remains orphaned.
 */
export function createAccountReviewsMiddleware({
  env = process.env,
  identify = null,
  reviewsStore = null,
  books = null,
  directory = createPublicDirectoryService(),
} = {}) {
  const parser = express.json({ limit: '32kb', strict: true });
  const resolveBorrowedLibrary = createListedLibraryResolver(directory);

  function setPrivateHeaders(res) {
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Robots-Tag', 'noindex');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Vary', 'Cookie');
  }

  async function readSession(req, res) {
    if (typeof identify !== 'function' || !hasSessionCookie(req.headers.cookie)) {
      return { status: 'guest', identity: { status: 'guest' }, config: null };
    }
    try {
      const result = await identify(req, res);
      if (!result || result.status === 'disabled') {
        return { status: 'guest', identity: { status: 'guest' }, config: null };
      }
      return result;
    } catch {
      return { status: 'unavailable', identity: { status: 'guest' }, config: null };
    }
  }

  return function accountReviewsMiddleware(req, res, next) {
    const store = typeof reviewsStore === 'function' ? reviewsStore() : reviewsStore;

    // Account deletion cleanup hook (leaves R02 /api/account/* contracts untouched).
    if (req.method === 'POST' && req.path === '/api/account/deletion' && store && hasSessionCookie(req.headers.cookie)) {
      const noopCookieCollector = { append: () => {} };
      readSession(req, noopCookieCollector)
        .then(session => {
          const userId = session.status === 'authenticated' ? session.identity?.user?.id : null;
          if (userId) {
            res.once('finish', () => {
              if (res.statusCode === 202) {
                void Promise.resolve(store.removeAllForOwner?.(userId)).catch(() => {});
              }
            });
          }
          next();
        })
        .catch(() => next());
      return;
    }

    if (!ACCOUNT_REVIEWS_PATH.test(req.path)) return next();
    if (!store) {
      setPrivateHeaders(res);
      return res.status(503).json({ error: { code: 'REVIEWS_UNAVAILABLE', message: 'Reviews are temporarily unavailable.' } });
    }

    parser(req, res, async parseErr => {
      setPrivateHeaders(res);
      if (parseErr) {
        return res.status(400).json({ error: { code: 'INVALID_REQUEST', message: 'The request is invalid.' } });
      }

      try {
        if ((req.method === 'GET' || req.method === 'POST') && req.path === '/api/account-reviews/mine') {
          const session = await readSession(req, res);
          if (session.status !== 'authenticated' || session.identity?.status !== 'authenticated') {
            return res.json({ status: 'guest', reviews: [] });
          }
          const origin = req.get('Origin');
          if (origin && session.config?.baseURL && origin !== session.config.baseURL) {
            throw new AccountRequestError(403, 'ORIGIN_REJECTED', 'The request origin is not allowed.');
          }
          requireIdentityView(req, session.identity);
          const rawVoter = req.method === 'POST' ? req.body?.voterToken : undefined;
          const voterToken = typeof rawVoter === 'string' && /^[A-Za-z0-9_-]{24,64}$/.test(rawVoter) ? rawVoter : null;
          const reviews = await store.listByOwner(session.identity.user.id, { voterToken });
          return res.json({ status: 'authenticated', reviews });
        }

        if (req.method === 'POST' && req.path === '/api/account-reviews/claim') {
          const session = await readSession(req, res);
          if (!session.config || session.status !== 'authenticated') {
            throw new AccountRequestError(401, 'SIGN_IN_REQUIRED', 'Sign in to link reviews to your account.');
          }
          requireMutation(req, session.identity, session.config);
          requireIdentityView(req, session.identity);
          const { tokens, voterToken } = parseReviewMineRequest(req.body);
          const claimed = await store.claim(tokens, {
            ownerUserId: session.identity.user.id,
            voterToken,
            address: requestIP(req, env),
          });
          if (claimed.status === 'limited') {
            return res.status(429).json({ error: { code: 'RATE_LIMITED', message: 'Please wait before trying again.' } });
          }
          return res.json({ status: 'authenticated', claimedCount: claimed.claimedCount, reviews: claimed.reviews });
        }

        if (req.method === 'POST' && req.path === '/api/account-reviews/save') {
          const session = await readSession(req, res);
          if (!session.config || session.status !== 'authenticated') {
            throw new AccountRequestError(401, 'SIGN_IN_REQUIRED', 'Sign in to save to your account.');
          }
          requireMutation(req, session.identity, session.config);
          requireIdentityView(req, session.identity);
          const parsed = parseReviewSave(req.body);
          const bookSvc = typeof books === 'function' ? books() : books;
          const verified = await verifyReviewBookInput(parsed, bookSvc);
          const result = await store.save(verified, {
            address: requestIP(req, env),
            ownerUserId: session.identity.user.id,
            borrowedLibrary: resolveBorrowedLibrary(verified.borrowedLibraryId),
          });
          if (result.status === 'limited') {
            return res.status(429).json({ error: { code: 'RATE_LIMITED', message: 'Please wait before saving another review.' } });
          }
          if (result.status === 'not_found') {
            return res.status(404).json({ error: { code: 'REVIEW_NOT_FOUND', message: 'This review could not be found.' } });
          }
          if (result.status === 'forbidden') {
            return res.status(403).json({ error: { code: 'REVIEW_FORBIDDEN', message: 'This review belongs to another reader.' } });
          }
          return res.status(result.status === 'created' ? 201 : 200).json({
            status: result.status,
            review: result.review,
            ...(result.editToken ? { editToken: result.editToken } : {}),
          });
        }

        if (req.method === 'POST' && req.path === '/api/account-reviews/delete') {
          const session = await readSession(req, res);
          if (!session.config || session.status !== 'authenticated') {
            throw new AccountRequestError(401, 'SIGN_IN_REQUIRED', 'Sign in to continue.');
          }
          requireMutation(req, session.identity, session.config);
          requireIdentityView(req, session.identity);
          const parsed = parseReviewDeleteRequest(req.body);
          const result = await store.remove(parsed, {
            address: requestIP(req, env),
            ownerUserId: session.identity.user.id,
          });
          if (result.status === 'limited') {
            return res.status(429).json({ error: { code: 'RATE_LIMITED', message: 'Please wait before trying again.' } });
          }
          if (result.status === 'not_found') {
            return res.status(404).json({ error: { code: 'REVIEW_NOT_FOUND', message: 'This review could not be found.' } });
          }
          if (result.status === 'forbidden') {
            return res.status(403).json({ error: { code: 'REVIEW_FORBIDDEN', message: 'This review belongs to another reader.' } });
          }
          return res.json({ status: 'deleted', reviewId: result.reviewId });
        }

        return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'This account review endpoint does not exist.' } });
      } catch (error) {
        if (error instanceof AccountRequestError) {
          return res.status(error.status).json({ error: { code: error.code, message: error.message } });
        }
        if (error instanceof ReviewValidationError) {
          return res.status(400).json({ error: { code: 'INVALID_REQUEST', message: 'The request is invalid.' } });
        }
        return res.status(503).json({ error: { code: 'REVIEWS_UNAVAILABLE', message: 'Reviews are temporarily unavailable.' } });
      }
    });
  };
}
