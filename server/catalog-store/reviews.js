import { DEFAULT_LOCAL_REVIEWS_SQLITE } from './reviews/validation.js';
import { createSqliteReviewStore } from './reviews/sqliteStore.js';
import { createPgReviewStore } from './reviews/pgStore.js';

export * from './reviews/validation.js';
export { createSqliteReviewStore } from './reviews/sqliteStore.js';
export { createPgReviewStore } from './reviews/pgStore.js';

export function createReviewStore({ db = null, env = process.env, secret = '', sqlitePath = undefined, seedLocal = undefined } = {}) {
  if (db) return createPgReviewStore(db, { secret });
  const isTest = env?.NODE_ENV === 'test' || Boolean(process.env.NODE_TEST_CONTEXT);
  const resolvedPath = sqlitePath !== undefined
    ? sqlitePath
    : env?.LOCAL_REVIEWS_SQLITE
      ? env.LOCAL_REVIEWS_SQLITE
      : isTest || env?.VERCEL
        ? ':memory:'
        : DEFAULT_LOCAL_REVIEWS_SQLITE;
  const shouldSeed = seedLocal !== undefined
    ? Boolean(seedLocal)
    : resolvedPath !== ':memory:' && !isTest && env?.SEED_LOCAL_REVIEWS !== 'off';
  return createSqliteReviewStore({ filename: resolvedPath, seedIfEmpty: shouldSeed, secret });
}
