import { randomBytes, randomUUID } from 'node:crypto';
import { createMemoryBuckets, createPgBuckets } from '../requests.js';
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
  safeHashEquals,
  tierStepsRange,
} from './validation.js';

// ---------------------------------------------------------------------------
// PostgreSQL Production Store (`007-book-reviews.sql`)
// ---------------------------------------------------------------------------

const PG_PUBLIC_COLS = `
  id, book_key, work_id, edition_isbn13, book_title, book_authors, book_cover_url,
  rating, reviewer_name, review_body, highlight_quote, vibe_tags, has_spoilers,
  borrowed_library_id, borrowed_library_name, helpful_count, edit_token_hash,
  owner_user_id, created_at, updated_at
`;

export function createPgReviewStore(
  db,
  { buckets = undefined, secret = '', now = () => Date.now() } = {},
) {
  const memoryFallback = createMemoryBuckets({ now });
  const activeBuckets = buckets || (secret ? createPgBuckets(db) : memoryFallback);
  const allow = createRateGuard({ buckets: activeBuckets, fallbackBuckets: memoryFallback, secret, now });

  async function helpfulSetFor(reviewIds, voterToken) {
    const matched = new Set();
    if (!voterToken || !reviewIds.length) return matched;
    const hashes = reviewIds.map(id => hashVoter(id, voterToken));
    const { rows } = await db.query(
      `SELECT review_id FROM book_review_helpful
       WHERE (review_id, voter_hash) IN (
         SELECT u.id::uuid, u.vh FROM unnest($1::text[], $2::bytea[]) AS u(id, vh)
       )`,
      [reviewIds, hashes],
    );
    for (const row of rows) matched.add(String(row.review_id));
    return matched;
  }

  async function reviewerCountsFor(rows) {
    const names = [...new Set(rows.map(r => (r.reviewer_name ? String(r.reviewer_name).toLowerCase() : '')).filter(Boolean))];
    const map = new Map();
    if (!names.length) return map;
    const { rows: countRows } = await db.query(
      `SELECT lower(reviewer_name) AS lname, COUNT(*)::int AS total
       FROM book_reviews
       WHERE reviewer_name IS NOT NULL AND lower(reviewer_name) = ANY($1::text[])
       GROUP BY lower(reviewer_name)`,
      [names],
    );
    for (const r of countRows) map.set(String(r.lname), Number(r.total || 0));
    return map;
  }

  async function findOwnerConflict(ownerUserId, workId, bookKey, excludeId = null) {
    if (!ownerUserId) return null;
    if (workId) {
      const { rows } = await db.query(
        `SELECT ${PG_PUBLIC_COLS} FROM book_reviews
         WHERE owner_user_id = $1 AND (work_id = $2 OR book_key = $3) AND ($4::uuid IS NULL OR id != $4::uuid)
         LIMIT 1`,
        [String(ownerUserId), workId, bookKey, excludeId],
      );
      return rows[0] || null;
    }
    const { rows } = await db.query(
      `SELECT ${PG_PUBLIC_COLS} FROM book_reviews
       WHERE owner_user_id = $1 AND book_key = $2 AND ($3::uuid IS NULL OR id != $3::uuid)
       LIMIT 1`,
      [String(ownerUserId), bookKey, excludeId],
    );
    return rows[0] || null;
  }

  return Object.freeze({
    kind: 'postgres',
    async summarize(items) {
      const bookKeys = [...new Set(items.map(i => i.bookKey))];
      const workIds = [...new Set(items.map(i => i.workId).filter(Boolean))];
      const { rows } = await db.query(
        `SELECT book_key, work_id, rating,
                (review_body IS NOT NULL OR highlight_quote IS NOT NULL) AS has_text,
                vibe_tags
         FROM book_reviews
         WHERE book_key = ANY($1::text[])
            OR ($2::text[] != '{}'::text[] AND work_id = ANY($2::text[]))`,
        [bookKeys, workIds],
      );
      const summaries = {};
      for (const item of items) {
        const matching = rows.filter(row => row.book_key === item.bookKey || (item.workId && row.work_id === item.workId));
        summaries[item.bookKey] = computeSummaryFromRows(matching);
      }
      return summaries;
    },

    async listForBook({ bookKey, workId, sort = 'helpful', ratingTier = null, tag = null, offset = 0, limit = 15, voterToken = null, ownedTokens = [], ownerUserId = null }) {
      const summaryRes = await db.query(
        `SELECT rating, (review_body IS NOT NULL OR highlight_quote IS NOT NULL) AS has_text, vibe_tags
         FROM book_reviews
         WHERE book_key = $1 OR ($2::text IS NOT NULL AND work_id = $2)`,
        [bookKey, workId || null],
      );
      const summary = computeSummaryFromRows(summaryRes.rows);

      const params = [bookKey, workId || null];
      const clauses = ['(book_key = $1 OR ($2::text IS NOT NULL AND work_id = $2))'];
      if (ratingTier !== null) {
        const [minStep, maxStep] = tierStepsRange(ratingTier);
        params.push(minStep, maxStep);
        clauses.push(`rating BETWEEN $${params.length - 1} AND $${params.length}`);
      }
      if (tag !== null) {
        params.push(tag);
        clauses.push(`$${params.length}::text = ANY(vibe_tags)`);
      }
      const whereSql = clauses.join(' AND ');

      const countRes = await db.query(`SELECT COUNT(*)::int AS total FROM book_reviews WHERE ${whereSql}`, params);
      const total = Number(countRes.rows[0]?.total || 0);

      const orderSql = sort === 'recent'
        ? 'created_at DESC, id DESC'
        : sort === 'highest'
          ? 'rating DESC, helpful_count DESC, created_at DESC, id DESC'
          : sort === 'lowest'
            ? 'rating ASC, helpful_count DESC, created_at DESC, id DESC'
            : '(CASE WHEN review_body IS NOT NULL OR highlight_quote IS NOT NULL THEN 1 ELSE 0 END) DESC, helpful_count DESC, created_at DESC, id DESC';

      const listParams = [...params, limit, offset];
      const { rows: slice } = await db.query(
        `SELECT ${PG_PUBLIC_COLS} FROM book_reviews
         WHERE ${whereSql}
         ORDER BY ${orderSql}
         LIMIT $${listParams.length - 1} OFFSET $${listParams.length}`,
        listParams,
      );

      const helpful = await helpfulSetFor(slice.map(r => String(r.id)), voterToken);
      const nameCounts = await reviewerCountsFor(slice);
      const tokenHashes = ownedTokenMap(ownedTokens);
      const reviews = slice.map(row => formatReviewRow(row, {
        helpfulByMe: helpful.has(String(row.id)),
        ownedByMe: isRowAuthorized(row, { tokenHashes, ownerUserId }),
        reviewerReviewCount: row.reviewer_name ? (nameCounts.get(String(row.reviewer_name).toLowerCase()) || 1) : null,
      }));

      return { summary, total, reviews, hasMore: offset + slice.length < total };
    },

    async listRecent({ offset = 0, limit = 20, reviewerName = null, voterToken = null, ownedTokens = [], ownerUserId = null } = {}) {
      const hasNameFilter = Boolean(reviewerName);
      const lowerFilter = hasNameFilter ? reviewerName.toLowerCase() : null;
      const countRes = hasNameFilter
        ? await db.query('SELECT COUNT(*)::int AS total FROM book_reviews WHERE reviewer_name IS NOT NULL AND lower(reviewer_name) = $1', [lowerFilter])
        : await db.query('SELECT COUNT(*)::int AS total FROM book_reviews');
      const total = Number(countRes.rows[0]?.total || 0);
      const { rows } = hasNameFilter
        ? await db.query(
          `SELECT ${PG_PUBLIC_COLS} FROM book_reviews
           WHERE reviewer_name IS NOT NULL AND lower(reviewer_name) = $1
           ORDER BY created_at DESC, id DESC
           LIMIT $2 OFFSET $3`,
          [lowerFilter, limit, offset],
        )
        : await db.query(
          `SELECT ${PG_PUBLIC_COLS} FROM book_reviews
           ORDER BY created_at DESC, id DESC
           LIMIT $1 OFFSET $2`,
          [limit, offset],
        );
      const helpful = await helpfulSetFor(rows.map(r => String(r.id)), voterToken);
      const nameCounts = await reviewerCountsFor(rows);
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
      const ids = tokens.map(t => t.reviewId);
      const { rows } = await db.query(
        `SELECT ${PG_PUBLIC_COLS} FROM book_reviews WHERE id = ANY($1::uuid[]) AND owner_user_id IS NULL`,
        [ids],
      );
      const tokenHashes = ownedTokenMap(tokens);
      const matched = rows
        .filter(row => {
          const expected = tokenHashes.get(String(row.id).toLowerCase());
          return expected && safeHashEquals(expected, row.edit_token_hash);
        })
        .sort((a, b) => new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime() || String(b.id).localeCompare(String(a.id)));
      const helpful = await helpfulSetFor(matched.map(r => String(r.id)), voterToken);
      const nameCounts = await reviewerCountsFor(matched);
      return matched.map(row => formatReviewRow(row, {
        helpfulByMe: helpful.has(String(row.id)),
        ownedByMe: true,
        reviewerReviewCount: row.reviewer_name ? (nameCounts.get(String(row.reviewer_name).toLowerCase()) || 1) : null,
      }));
    },

    async listByOwner(ownerUserId, { voterToken = null } = {}) {
      if (!ownerUserId) return [];
      const { rows } = await db.query(
        `SELECT ${PG_PUBLIC_COLS} FROM book_reviews WHERE owner_user_id = $1 ORDER BY updated_at DESC, id DESC LIMIT 200`,
        [String(ownerUserId)],
      );
      const helpful = await helpfulSetFor(rows.map(r => String(r.id)), voterToken);
      const nameCounts = await reviewerCountsFor(rows);
      return rows.map(row => formatReviewRow(row, {
        helpfulByMe: helpful.has(String(row.id)),
        ownedByMe: true,
        reviewerReviewCount: row.reviewer_name ? (nameCounts.get(String(row.reviewer_name).toLowerCase()) || 1) : null,
      }));
    },

    async save(input, { address = 'unknown', ownerUserId = null, borrowedLibrary = null } = {}) {
      if (!(await allow('write', address, REVIEW_LIMITS.writesPerHour))) return { status: 'limited' };
      const libraryId = borrowedLibrary?.id || null;
      const libraryName = borrowedLibrary?.name || null;

      if (input.reviewId) {
        const { rows } = await db.query(`SELECT ${PG_PUBLIC_COLS} FROM book_reviews WHERE id = $1::uuid`, [input.reviewId]);
        const existing = rows[0];
        if (!existing) return { status: 'not_found' };
        if (existing.book_key !== input.bookKey) throw new ReviewValidationError();
        if (!isRowAuthorized(existing, { editToken: input.editToken, ownerUserId })) {
          return { status: 'forbidden' };
        }

        const candidateWorkId = existing.work_id || input.workId || null;
        const nextIsbn13 = existing.edition_isbn13 || input.editionIsbn13 || null;
        let nextOwner = existing.owner_user_id || null;
        if (!nextOwner && ownerUserId && !(await findOwnerConflict(ownerUserId, candidateWorkId, existing.book_key, existing.id))) {
          nextOwner = String(ownerUserId);
        }
        const nextWorkId = nextOwner && candidateWorkId !== existing.work_id && (await findOwnerConflict(nextOwner, candidateWorkId, existing.book_key, existing.id))
          ? existing.work_id
          : candidateWorkId;

        const updatedRes = await db.query(
          `UPDATE book_reviews SET
             work_id = $1, edition_isbn13 = $2, book_title = $3, book_authors = $4::text[], book_cover_url = $5,
             rating = $6, reviewer_name = $7, review_body = $8, highlight_quote = $9, vibe_tags = $10::text[],
             has_spoilers = $11, borrowed_library_id = $12, borrowed_library_name = $13,
             owner_user_id = $14, updated_at = now()
           WHERE id = $15::uuid
           RETURNING ${PG_PUBLIC_COLS}`,
          [
            nextWorkId, nextIsbn13, input.bookTitle, input.bookAuthors, input.bookCoverUrl,
            input.ratingSteps, input.reviewerName, input.reviewBody, input.highlightQuote, input.vibeTags,
            input.hasSpoilers, libraryId, libraryName, nextOwner, existing.id,
          ],
        );
        const saved = updatedRes.rows[0];
        const nameCounts = await reviewerCountsFor([saved]);
        return {
          status: 'updated',
          review: formatReviewRow(saved, {
            ownedByMe: true,
            reviewerReviewCount: saved.reviewer_name ? (nameCounts.get(String(saved.reviewer_name).toLowerCase()) || 1) : null,
          }),
        };
      }

      const upsertOwned = async existingRow => {
        const updatedRes = await db.query(
          `UPDATE book_reviews SET
             work_id = COALESCE(work_id, $1), edition_isbn13 = COALESCE(edition_isbn13, $2),
             book_title = $3, book_authors = $4::text[], book_cover_url = $5,
             rating = $6, reviewer_name = $7, review_body = $8, highlight_quote = $9, vibe_tags = $10::text[],
             has_spoilers = $11, borrowed_library_id = $12, borrowed_library_name = $13,
             updated_at = now()
           WHERE id = $14::uuid
           RETURNING ${PG_PUBLIC_COLS}`,
          [
            input.workId, input.editionIsbn13, input.bookTitle, input.bookAuthors, input.bookCoverUrl,
            input.ratingSteps, input.reviewerName, input.reviewBody, input.highlightQuote, input.vibeTags,
            input.hasSpoilers, libraryId, libraryName, existingRow.id,
          ],
        );
        const saved = updatedRes.rows[0];
        const nameCounts = await reviewerCountsFor([saved]);
        return {
          status: 'updated',
          review: formatReviewRow(saved, {
            ownedByMe: true,
            reviewerReviewCount: saved.reviewer_name ? (nameCounts.get(String(saved.reviewer_name).toLowerCase()) || 1) : null,
          }),
        };
      };

      const existingOwned = ownerUserId ? await findOwnerConflict(String(ownerUserId), input.workId, input.bookKey) : null;
      if (existingOwned) return upsertOwned(existingOwned);

      const id = randomUUID();
      const editToken = randomBytes(32).toString('base64url');
      const tokenHash = hashEditToken(editToken);
      try {
        const inserted = await db.query(
          `INSERT INTO book_reviews (
             id, book_key, work_id, edition_isbn13, book_title, book_authors, book_cover_url,
             rating, reviewer_name, review_body, highlight_quote, vibe_tags, has_spoilers,
             borrowed_library_id, borrowed_library_name, helpful_count, edit_token_hash, owner_user_id
           ) VALUES (
             $1::uuid, $2, $3, $4, $5, $6::text[], $7,
             $8, $9, $10, $11, $12::text[], $13,
             $14, $15, 0, $16, $17
           ) RETURNING ${PG_PUBLIC_COLS}`,
          [
            id, input.bookKey, input.workId, input.editionIsbn13, input.bookTitle, input.bookAuthors, input.bookCoverUrl,
            input.ratingSteps, input.reviewerName, input.reviewBody, input.highlightQuote, input.vibeTags, input.hasSpoilers,
            libraryId, libraryName, tokenHash, ownerUserId ? String(ownerUserId) : null,
          ],
        );
        const saved = inserted.rows[0];
        const nameCounts = await reviewerCountsFor([saved]);
        return {
          status: 'created',
          review: formatReviewRow(saved, {
            ownedByMe: true,
            reviewerReviewCount: saved.reviewer_name ? (nameCounts.get(String(saved.reviewer_name).toLowerCase()) || 1) : null,
          }),
          ...(ownerUserId ? {} : { editToken }),
        };
      } catch (error) {
        if (error?.code === '23505' && ownerUserId) {
          const raced = await findOwnerConflict(String(ownerUserId), input.workId, input.bookKey);
          if (raced) return upsertOwned(raced);
        }
        throw error;
      }
    },

    async remove({ reviewId, editToken = null }, { address = 'unknown', ownerUserId = null } = {}) {
      if (!(await allow('write', address, REVIEW_LIMITS.writesPerHour))) return { status: 'limited' };
      const { rows } = await db.query(`SELECT id, edit_token_hash, owner_user_id FROM book_reviews WHERE id = $1::uuid`, [reviewId]);
      const existing = rows[0];
      if (!existing) return { status: 'not_found' };
      if (!isRowAuthorized(existing, { editToken, ownerUserId })) return { status: 'forbidden' };
      await db.query('DELETE FROM book_reviews WHERE id = $1::uuid', [reviewId]);
      return { status: 'deleted', reviewId };
    },

    async removeAllForOwner(ownerUserId) {
      if (!ownerUserId) return 0;
      const res = await db.query('DELETE FROM book_reviews WHERE owner_user_id = $1', [String(ownerUserId)]);
      return Number(res.rowCount || 0);
    },

    async claim(tokens, { ownerUserId, voterToken = null, address = 'unknown' }) {
      if (!(await allow('claim', address, REVIEW_LIMITS.claimsPerHour))) return { status: 'limited' };
      if (!ownerUserId || !tokens.length) {
        return { status: 'ok', claimedCount: 0, reviews: await this.listByOwner(ownerUserId, { voterToken }) };
      }
      let claimedCount = 0;
      const ids = tokens.map(t => t.reviewId);
      const { rows } = await db.query(`SELECT ${PG_PUBLIC_COLS} FROM book_reviews WHERE id = ANY($1::uuid[]) AND owner_user_id IS NULL`, [ids]);
      const tokenHashes = ownedTokenMap(tokens);
      for (const row of rows) {
        const expected = tokenHashes.get(String(row.id).toLowerCase());
        if (!expected || !safeHashEquals(expected, row.edit_token_hash)) continue;
        if (await findOwnerConflict(String(ownerUserId), row.work_id, row.book_key, row.id)) continue;
        try {
          const res = await db.query(
            'UPDATE book_reviews SET owner_user_id = $1 WHERE id = $2::uuid AND owner_user_id IS NULL',
            [String(ownerUserId), row.id],
          );
          if (res.rowCount > 0) claimedCount += 1;
        } catch (error) {
          if (error?.code === '23505') continue;
          throw error;
        }
      }
      return { status: 'ok', claimedCount, reviews: await this.listByOwner(ownerUserId, { voterToken }) };
    },

    async toggleHelpful({ reviewId, voterToken }, { address = 'unknown' } = {}) {
      if (!(await allow('helpful', address, REVIEW_LIMITS.helpfulPerHour))) return { status: 'limited' };
      if (!(await allow(`helpful-item:${reviewId}`, address, REVIEW_LIMITS.helpfulPerItemPerHour))) return { status: 'limited' };
      const voterHash = hashVoter(reviewId, voterToken);

      const runTx = typeof db.transaction === 'function'
        ? fn => db.transaction(fn)
        : fn => fn(db);

      return runTx(async client => {
        const locked = await client.query('SELECT id FROM book_reviews WHERE id = $1::uuid FOR UPDATE', [reviewId]);
        if (!locked.rows[0]) return { status: 'not_found' };

        const deleted = await client.query(
          'DELETE FROM book_review_helpful WHERE review_id = $1::uuid AND voter_hash = $2 RETURNING review_id',
          [reviewId, voterHash],
        );
        if (deleted.rowCount > 0) {
          const updated = await client.query(
            'UPDATE book_reviews SET helpful_count = GREATEST(0, helpful_count - 1) WHERE id = $1::uuid RETURNING helpful_count',
            [reviewId],
          );
          return { status: 'ok', reviewId, helpfulCount: Number(updated.rows[0]?.helpful_count || 0), helpfulByMe: false };
        }

        await client.query(
          'INSERT INTO book_review_helpful (review_id, voter_hash) VALUES ($1::uuid, $2) ON CONFLICT DO NOTHING',
          [reviewId, voterHash],
        );
        const updated = await client.query(
          'UPDATE book_reviews SET helpful_count = helpful_count + 1 WHERE id = $1::uuid RETURNING helpful_count',
          [reviewId],
        );
        return { status: 'ok', reviewId, helpfulCount: Number(updated.rows[0]?.helpful_count || 0), helpfulByMe: true };
      });
    },

    close() {},
  });
}

