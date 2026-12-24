import fs from 'node:fs';
import path from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { createMemoryBuckets } from '../requests.js';
import { LOCAL_SAMPLE_REVIEWS } from '../reviewSeeds.js';
import {
  REVIEW_LIMITS,
  ReviewValidationError,
  computeSummaryFromRows,
  createRateGuard,
  formatReviewRow,
  hashEditToken,
  hashVoter,
  isRowAuthorized,
  ownedTokenMap,
  parseArrayColumn,
  safeHashEquals,
  tierStepsRange,
} from './validation.js';

// ---------------------------------------------------------------------------
// SQLite Durable Local / Test Store (Node 22 built-in `node:sqlite`)
// ---------------------------------------------------------------------------

const SQLITE_SCHEMA = `
  CREATE TABLE IF NOT EXISTS book_reviews (
    id TEXT PRIMARY KEY,
    book_key TEXT NOT NULL CHECK (length(book_key) BETWEEN 4 AND 512),
    work_id TEXT NULL,
    edition_isbn13 TEXT NULL,
    book_title TEXT NOT NULL CHECK (length(book_title) BETWEEN 1 AND 300),
    book_authors TEXT NOT NULL DEFAULT '[]',
    book_cover_url TEXT NULL CHECK (book_cover_url IS NULL OR length(book_cover_url) <= 500),
    rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 10),
    reviewer_name TEXT NULL CHECK (reviewer_name IS NULL OR length(reviewer_name) BETWEEN 1 AND 60),
    review_body TEXT NULL CHECK (review_body IS NULL OR length(review_body) BETWEEN 1 AND 2500),
    highlight_quote TEXT NULL CHECK (highlight_quote IS NULL OR length(highlight_quote) BETWEEN 1 AND 280),
    vibe_tags TEXT NOT NULL DEFAULT '[]',
    has_spoilers INTEGER NOT NULL DEFAULT 0,
    borrowed_library_id TEXT NULL,
    borrowed_library_name TEXT NULL,
    helpful_count INTEGER NOT NULL DEFAULT 0 CHECK (helpful_count >= 0),
    edit_token_hash BLOB NOT NULL,
    owner_user_id TEXT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_sqlite_reviews_work ON book_reviews (work_id, helpful_count DESC, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_sqlite_reviews_book ON book_reviews (book_key, helpful_count DESC, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_sqlite_reviews_recent ON book_reviews (created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_sqlite_reviews_reviewer_name
    ON book_reviews (lower(reviewer_name), created_at DESC, id DESC)
    WHERE reviewer_name IS NOT NULL;
  CREATE INDEX IF NOT EXISTS idx_sqlite_reviews_owner ON book_reviews (owner_user_id, updated_at DESC);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_sqlite_owner_work_uniq
    ON book_reviews (owner_user_id, work_id)
    WHERE owner_user_id IS NOT NULL AND work_id IS NOT NULL;
  CREATE UNIQUE INDEX IF NOT EXISTS idx_sqlite_owner_book_nowork_uniq
    ON book_reviews (owner_user_id, book_key)
    WHERE owner_user_id IS NOT NULL AND work_id IS NULL;
  CREATE TABLE IF NOT EXISTS book_review_helpful (
    review_id TEXT NOT NULL REFERENCES book_reviews(id) ON DELETE CASCADE,
    voter_hash BLOB NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (review_id, voter_hash)
  );
`;

export function createSqliteReviewStore({
  filename = ':memory:',
  seedIfEmpty = false,
  buckets = createMemoryBuckets(),
  secret = '',
  now = () => Date.now(),
} = {}) {
  if (filename !== ':memory:') {
    fs.mkdirSync(path.dirname(filename), { recursive: true });
  }
  const sqlite = new DatabaseSync(filename);
  sqlite.exec('PRAGMA foreign_keys = ON;');
  if (filename !== ':memory:') {
    sqlite.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 3000;');
  }
  sqlite.exec(SQLITE_SCHEMA);

  if (seedIfEmpty) {
    const existing = sqlite.prepare('SELECT COUNT(*) AS total FROM book_reviews').get();
    if (Number(existing?.total || 0) === 0) {
      const insertSeed = sqlite.prepare(`
        INSERT INTO book_reviews (
          id, book_key, work_id, edition_isbn13, book_title, book_authors, book_cover_url,
          rating, reviewer_name, review_body, highlight_quote, vibe_tags, has_spoilers,
          borrowed_library_id, borrowed_library_name, helpful_count, edit_token_hash,
          owner_user_id, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)
      `);
      sqlite.exec('BEGIN');
      try {
        for (const seed of LOCAL_SAMPLE_REVIEWS) {
          const seedHash = hashEditToken('seed-unowned:' + seed.id);
          insertSeed.run(
            seed.id,
            seed.bookKey,
            seed.workId || null,
            seed.editionIsbn13 || null,
            seed.bookTitle,
            JSON.stringify(seed.bookAuthors || []),
            seed.bookCoverUrl || null,
            seed.ratingSteps,
            seed.reviewerName || null,
            seed.reviewBody || null,
            seed.highlightQuote || null,
            JSON.stringify(seed.vibeTags || []),
            seed.hasSpoilers ? 1 : 0,
            seed.borrowedLibraryId || null,
            seed.borrowedLibraryName || null,
            seed.helpfulCount || 0,
            seedHash,
            seed.createdAt,
            seed.createdAt,
          );
        }
        sqlite.exec('COMMIT');
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    } else {
      // Repair legacy seeded library IDs in existing local dev SQLite files if present.
      sqlite.prepare("UPDATE book_reviews SET borrowed_library_id = 'egranthalaya:publiclibraries-hkmslib' WHERE borrowed_library_id = 'egranthalaya:harekrushna-mahtab-state-library'").run();
      sqlite.prepare("UPDATE book_reviews SET borrowed_library_id = 'bc:seattle' WHERE borrowed_library_id = 'bibliocommons:seattle'").run();
      sqlite.prepare("UPDATE book_reviews SET reviewer_name = 'Meenakshi R.' WHERE id = '0193e4a0-1012-7000-8000-000000000012' AND reviewer_name = 'Harishankar P.'").run();
    }
  }

  const allow = createRateGuard({ buckets, secret, now });
  const nowIso = () => new Date(now()).toISOString();

  function rowsMatchingTarget(bookKey, workId) {
    if (workId) {
      return sqlite
        .prepare('SELECT * FROM book_reviews WHERE work_id = ? OR book_key = ?')
        .all(workId, bookKey);
    }
    return sqlite.prepare('SELECT * FROM book_reviews WHERE book_key = ?').all(bookKey);
  }

  function helpfulSetFor(reviewIds, voterToken) {
    const matched = new Set();
    if (!voterToken || !reviewIds.length) return matched;
    const stmt = sqlite.prepare('SELECT 1 AS hit FROM book_review_helpful WHERE review_id = ? AND voter_hash = ?');
    for (const id of reviewIds) {
      const hit = stmt.get(id, hashVoter(id, voterToken));
      if (hit) matched.add(id);
    }
    return matched;
  }

  function reviewerCountsFor(rows) {
    const names = [...new Set(rows.map(r => (r.reviewer_name ? String(r.reviewer_name).toLowerCase() : '')).filter(Boolean))];
    const map = new Map();
    if (!names.length) return map;
    const stmt = sqlite.prepare('SELECT COUNT(*) AS total FROM book_reviews WHERE reviewer_name IS NOT NULL AND lower(reviewer_name) = ?');
    for (const lowerName of names) {
      const hit = stmt.get(lowerName);
      map.set(lowerName, Number(hit?.total || 0));
    }
    return map;
  }

  function findOwnerConflict(ownerUserId, workId, bookKey, excludeId = null) {
    if (!ownerUserId) return null;
    if (workId) {
      return sqlite
        .prepare('SELECT * FROM book_reviews WHERE owner_user_id = ? AND (work_id = ? OR book_key = ?) AND (? IS NULL OR id != ?) LIMIT 1')
        .get(String(ownerUserId), workId, bookKey, excludeId, excludeId);
    }
    return sqlite
      .prepare('SELECT * FROM book_reviews WHERE owner_user_id = ? AND book_key = ? AND (? IS NULL OR id != ?) LIMIT 1')
      .get(String(ownerUserId), bookKey, excludeId, excludeId);
  }

  return Object.freeze({
    kind: 'sqlite',
    async summarize(items) {
      const summaries = {};
      for (const item of items) {
        const rows = rowsMatchingTarget(item.bookKey, item.workId);
        summaries[item.bookKey] = computeSummaryFromRows(rows);
      }
      return summaries;
    },

    async listForBook({ bookKey, workId, sort = 'helpful', ratingTier = null, tag = null, offset = 0, limit = 15, voterToken = null, ownedTokens = [], ownerUserId = null }) {
      const allRows = rowsMatchingTarget(bookKey, workId);
      const summary = computeSummaryFromRows(allRows);

      let filtered = allRows;
      if (ratingTier !== null) {
        const [minStep, maxStep] = tierStepsRange(ratingTier);
        filtered = filtered.filter(row => Number(row.rating) >= minStep && Number(row.rating) <= maxStep);
      }
      if (tag !== null) {
        filtered = filtered.filter(row => parseArrayColumn(row.vibe_tags).includes(tag));
      }

      const sorted = [...filtered].sort((a, b) => {
        if (sort === 'recent') return String(b.created_at).localeCompare(String(a.created_at)) || String(b.id).localeCompare(String(a.id));
        if (sort === 'highest') return Number(b.rating) - Number(a.rating) || Number(b.helpful_count) - Number(a.helpful_count) || String(b.created_at).localeCompare(String(a.created_at)) || String(b.id).localeCompare(String(a.id));
        if (sort === 'lowest') return Number(a.rating) - Number(b.rating) || Number(b.helpful_count) - Number(a.helpful_count) || String(b.created_at).localeCompare(String(a.created_at)) || String(b.id).localeCompare(String(a.id));
        const aHasText = a.review_body || a.highlight_quote ? 1 : 0;
        const bHasText = b.review_body || b.highlight_quote ? 1 : 0;
        return bHasText - aHasText || Number(b.helpful_count) - Number(a.helpful_count) || String(b.created_at).localeCompare(String(a.created_at)) || String(b.id).localeCompare(String(a.id));
      });

      const slice = sorted.slice(offset, offset + limit);
      const helpful = helpfulSetFor(slice.map(r => String(r.id)), voterToken);
      const nameCounts = reviewerCountsFor(slice);
      const tokenHashes = ownedTokenMap(ownedTokens);
      const reviews = slice.map(row => formatReviewRow(row, {
        helpfulByMe: helpful.has(String(row.id)),
        ownedByMe: isRowAuthorized(row, { tokenHashes, ownerUserId }),
        reviewerReviewCount: row.reviewer_name ? (nameCounts.get(String(row.reviewer_name).toLowerCase()) || 1) : null,
      }));

      return { summary, total: filtered.length, reviews, hasMore: offset + slice.length < filtered.length };
    },

    async listRecent({ offset = 0, limit = 20, reviewerName = null, voterToken = null, ownedTokens = [], ownerUserId = null } = {}) {
      const hasNameFilter = Boolean(reviewerName);
      const lowerFilter = hasNameFilter ? reviewerName.toLowerCase() : null;
      const totalRow = hasNameFilter
        ? sqlite.prepare('SELECT COUNT(*) AS total FROM book_reviews WHERE reviewer_name IS NOT NULL AND lower(reviewer_name) = ?').get(lowerFilter)
        : sqlite.prepare('SELECT COUNT(*) AS total FROM book_reviews').get();
      const total = Number(totalRow?.total || 0);
      const rows = hasNameFilter
        ? sqlite
          .prepare('SELECT * FROM book_reviews WHERE reviewer_name IS NOT NULL AND lower(reviewer_name) = ? ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?')
          .all(lowerFilter, limit, offset)
        : sqlite
          .prepare('SELECT * FROM book_reviews ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?')
          .all(limit, offset);
      const helpful = helpfulSetFor(rows.map(r => String(r.id)), voterToken);
      const nameCounts = reviewerCountsFor(rows);
      const tokenHashes = ownedTokenMap(ownedTokens);
      return {
        total,
        hasMore: offset + rows.length < total,
        reviews: rows.map(row => formatReviewRow(row, {
          helpfulByMe: helpful.has(String(row.id)),
          ownedByMe: isRowAuthorized(row, { tokenHashes, ownerUserId }),
          reviewerReviewCount: row.reviewer_name ? (nameCounts.get(String(row.reviewer_name).toLowerCase()) || 1) : null,
        })),
      };
    },

    async listByTokens(tokens, { voterToken = null } = {}) {
      if (!tokens.length) return [];
      const stmt = sqlite.prepare('SELECT * FROM book_reviews WHERE id = ?');
      const matched = [];
      for (const pair of tokens) {
        const row = stmt.get(pair.reviewId);
        // Pure anonymous token lookup never returns account-owned reviews.
        if (row && !row.owner_user_id && safeHashEquals(hashEditToken(pair.editToken), row.edit_token_hash)) {
          matched.push(row);
        }
      }
      matched.sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)) || String(b.id).localeCompare(String(a.id)));
      const helpful = helpfulSetFor(matched.map(r => String(r.id)), voterToken);
      const nameCounts = reviewerCountsFor(matched);
      return matched.map(row => formatReviewRow(row, {
        helpfulByMe: helpful.has(String(row.id)),
        ownedByMe: true,
        reviewerReviewCount: row.reviewer_name ? (nameCounts.get(String(row.reviewer_name).toLowerCase()) || 1) : null,
      }));
    },

    async listByOwner(ownerUserId, { voterToken = null } = {}) {
      if (!ownerUserId) return [];
      const rows = sqlite
        .prepare('SELECT * FROM book_reviews WHERE owner_user_id = ? ORDER BY updated_at DESC, id DESC LIMIT 200')
        .all(String(ownerUserId));
      const helpful = helpfulSetFor(rows.map(r => String(r.id)), voterToken);
      const nameCounts = reviewerCountsFor(rows);
      return rows.map(row => formatReviewRow(row, {
        helpfulByMe: helpful.has(String(row.id)),
        ownedByMe: true,
        reviewerReviewCount: row.reviewer_name ? (nameCounts.get(String(row.reviewer_name).toLowerCase()) || 1) : null,
      }));
    },

    async save(input, { address = 'unknown', ownerUserId = null, borrowedLibrary = null } = {}) {
      if (!(await allow('write', address, REVIEW_LIMITS.writesPerHour))) return { status: 'limited' };
      const timestamp = nowIso();
      const libraryId = borrowedLibrary?.id || null;
      const libraryName = borrowedLibrary?.name || null;

      if (input.reviewId) {
        const existing = sqlite.prepare('SELECT * FROM book_reviews WHERE id = ?').get(input.reviewId);
        if (!existing) return { status: 'not_found' };
        if (existing.book_key !== input.bookKey) throw new ReviewValidationError();
        if (!isRowAuthorized(existing, { editToken: input.editToken, ownerUserId })) {
          return { status: 'forbidden' };
        }

        const candidateWorkId = existing.work_id || input.workId || null;
        const nextIsbn13 = existing.edition_isbn13 || input.editionIsbn13 || null;
        let nextOwner = existing.owner_user_id || null;
        if (!nextOwner && ownerUserId && !findOwnerConflict(ownerUserId, candidateWorkId, existing.book_key, existing.id)) {
          nextOwner = String(ownerUserId);
        }
        const nextWorkId = nextOwner && candidateWorkId !== existing.work_id && findOwnerConflict(nextOwner, candidateWorkId, existing.book_key, existing.id)
          ? existing.work_id
          : candidateWorkId;

        sqlite.prepare(`
          UPDATE book_reviews SET
            work_id = ?, edition_isbn13 = ?, book_title = ?, book_authors = ?, book_cover_url = ?,
            rating = ?, reviewer_name = ?, review_body = ?, highlight_quote = ?, vibe_tags = ?,
            has_spoilers = ?, borrowed_library_id = ?, borrowed_library_name = ?,
            owner_user_id = ?, updated_at = ?
          WHERE id = ?
        `).run(
          nextWorkId,
          nextIsbn13,
          input.bookTitle,
          JSON.stringify(input.bookAuthors),
          input.bookCoverUrl,
          input.ratingSteps,
          input.reviewerName,
          input.reviewBody,
          input.highlightQuote,
          JSON.stringify(input.vibeTags),
          input.hasSpoilers ? 1 : 0,
          libraryId,
          libraryName,
          nextOwner,
          timestamp,
          existing.id,
        );
        const updated = sqlite.prepare('SELECT * FROM book_reviews WHERE id = ?').get(existing.id);
        const nameCounts = reviewerCountsFor([updated]);
        return {
          status: 'updated',
          review: formatReviewRow(updated, {
            ownedByMe: true,
            reviewerReviewCount: updated.reviewer_name ? (nameCounts.get(String(updated.reviewer_name).toLowerCase()) || 1) : null,
          }),
        };
      }

      const existingOwned = ownerUserId ? findOwnerConflict(String(ownerUserId), input.workId, input.bookKey) : null;
      if (existingOwned) {
        sqlite.prepare(`
          UPDATE book_reviews SET
            work_id = COALESCE(work_id, ?), edition_isbn13 = COALESCE(edition_isbn13, ?),
            book_title = ?, book_authors = ?, book_cover_url = ?,
            rating = ?, reviewer_name = ?, review_body = ?, highlight_quote = ?, vibe_tags = ?,
            has_spoilers = ?, borrowed_library_id = ?, borrowed_library_name = ?,
            updated_at = ?
          WHERE id = ?
        `).run(
          input.workId,
          input.editionIsbn13,
          input.bookTitle,
          JSON.stringify(input.bookAuthors),
          input.bookCoverUrl,
          input.ratingSteps,
          input.reviewerName,
          input.reviewBody,
          input.highlightQuote,
          JSON.stringify(input.vibeTags),
          input.hasSpoilers ? 1 : 0,
          libraryId,
          libraryName,
          timestamp,
          existingOwned.id,
        );
        const updated = sqlite.prepare('SELECT * FROM book_reviews WHERE id = ?').get(existingOwned.id);
        const nameCounts = reviewerCountsFor([updated]);
        return {
          status: 'updated',
          review: formatReviewRow(updated, {
            ownedByMe: true,
            reviewerReviewCount: updated.reviewer_name ? (nameCounts.get(String(updated.reviewer_name).toLowerCase()) || 1) : null,
          }),
        };
      }

      const id = randomUUID();
      const editToken = randomBytes(32).toString('base64url');
      const tokenHash = hashEditToken(editToken);
      sqlite.prepare(`
        INSERT INTO book_reviews (
          id, book_key, work_id, edition_isbn13, book_title, book_authors, book_cover_url,
          rating, reviewer_name, review_body, highlight_quote, vibe_tags, has_spoilers,
          borrowed_library_id, borrowed_library_name, helpful_count, edit_token_hash,
          owner_user_id, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)
      `).run(
        id,
        input.bookKey,
        input.workId,
        input.editionIsbn13,
        input.bookTitle,
        JSON.stringify(input.bookAuthors),
        input.bookCoverUrl,
        input.ratingSteps,
        input.reviewerName,
        input.reviewBody,
        input.highlightQuote,
        JSON.stringify(input.vibeTags),
        input.hasSpoilers ? 1 : 0,
        libraryId,
        libraryName,
        tokenHash,
        ownerUserId ? String(ownerUserId) : null,
        timestamp,
        timestamp,
      );
      const created = sqlite.prepare('SELECT * FROM book_reviews WHERE id = ?').get(id);
      const nameCounts = reviewerCountsFor([created]);
      return {
        status: 'created',
        review: formatReviewRow(created, {
          ownedByMe: true,
          reviewerReviewCount: created.reviewer_name ? (nameCounts.get(String(created.reviewer_name).toLowerCase()) || 1) : null,
        }),
        ...(ownerUserId ? {} : { editToken }),
      };
    },

    async remove({ reviewId, editToken = null }, { address = 'unknown', ownerUserId = null } = {}) {
      if (!(await allow('write', address, REVIEW_LIMITS.writesPerHour))) return { status: 'limited' };
      const existing = sqlite.prepare('SELECT * FROM book_reviews WHERE id = ?').get(reviewId);
      if (!existing) return { status: 'not_found' };
      if (!isRowAuthorized(existing, { editToken, ownerUserId })) return { status: 'forbidden' };
      sqlite.prepare('DELETE FROM book_reviews WHERE id = ?').run(reviewId);
      return { status: 'deleted', reviewId };
    },

    async removeAllForOwner(ownerUserId) {
      if (!ownerUserId) return 0;
      const info = sqlite.prepare('DELETE FROM book_reviews WHERE owner_user_id = ?').run(String(ownerUserId));
      return Number(info?.changes || 0);
    },

    async claim(tokens, { ownerUserId, voterToken = null, address = 'unknown' }) {
      if (!(await allow('claim', address, REVIEW_LIMITS.claimsPerHour))) return { status: 'limited' };
      if (!ownerUserId || !tokens.length) {
        return { status: 'ok', claimedCount: 0, reviews: await this.listByOwner(ownerUserId, { voterToken }) };
      }
      let claimedCount = 0;
      const selectStmt = sqlite.prepare('SELECT * FROM book_reviews WHERE id = ?');
      const updateStmt = sqlite.prepare('UPDATE book_reviews SET owner_user_id = ? WHERE id = ? AND owner_user_id IS NULL');
      for (const pair of tokens) {
        const row = selectStmt.get(pair.reviewId);
        if (!row || row.owner_user_id !== null) continue;
        if (!safeHashEquals(hashEditToken(pair.editToken), row.edit_token_hash)) continue;
        if (findOwnerConflict(String(ownerUserId), row.work_id, row.book_key, row.id)) continue;
        try {
          const info = updateStmt.run(String(ownerUserId), row.id);
          if (info.changes > 0) claimedCount += 1;
        } catch { /* skip concurrent conflict */ }
      }
      return { status: 'ok', claimedCount, reviews: await this.listByOwner(ownerUserId, { voterToken }) };
    },

    async toggleHelpful({ reviewId, voterToken }, { address = 'unknown' } = {}) {
      if (!(await allow('helpful', address, REVIEW_LIMITS.helpfulPerHour))) return { status: 'limited' };
      if (!(await allow(`helpful-item:${reviewId}`, address, REVIEW_LIMITS.helpfulPerItemPerHour))) return { status: 'limited' };
      const existing = sqlite.prepare('SELECT id, helpful_count FROM book_reviews WHERE id = ?').get(reviewId);
      if (!existing) return { status: 'not_found' };
      const voterHash = hashVoter(reviewId, voterToken);
      const timestamp = nowIso();
      sqlite.exec('BEGIN');
      try {
        const vote = sqlite
          .prepare('SELECT 1 AS hit FROM book_review_helpful WHERE review_id = ? AND voter_hash = ?')
          .get(reviewId, voterHash);
        let helpfulByMe;
        if (vote) {
          sqlite.prepare('DELETE FROM book_review_helpful WHERE review_id = ? AND voter_hash = ?').run(reviewId, voterHash);
          sqlite.prepare('UPDATE book_reviews SET helpful_count = MAX(0, helpful_count - 1) WHERE id = ?').run(reviewId);
          helpfulByMe = false;
        } else {
          sqlite.prepare('INSERT INTO book_review_helpful (review_id, voter_hash, created_at) VALUES (?, ?, ?)').run(reviewId, voterHash, timestamp);
          sqlite.prepare('UPDATE book_reviews SET helpful_count = helpful_count + 1 WHERE id = ?').run(reviewId);
          helpfulByMe = true;
        }
        const updated = sqlite.prepare('SELECT helpful_count FROM book_reviews WHERE id = ?').get(reviewId);
        sqlite.exec('COMMIT');
        return {
          status: 'ok',
          reviewId,
          helpfulCount: Math.max(0, Number(updated?.helpful_count) || 0),
          helpfulByMe,
        };
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    },

    close() {
      try { sqlite.close(); } catch { /* ignore */ }
    },
  });
}

