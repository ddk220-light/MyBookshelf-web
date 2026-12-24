-- Migration 008: Community book ratings and reviews (catalog store).
--
-- Stored in the catalog store so `/api/v2/reviews/*` stays cookie-free and
-- isolated from the account database. Ratings use half-star integer steps
-- (1..10 => 0.5..5.0 stars). Anonymous creators receive a random 32-byte
-- editToken once; only its SHA-256 digest (`edit_token_hash`) is stored here.
-- When a signed-in reader creates or claims a review via `/api/account-reviews/*`,
-- `owner_user_id` stores their opaque account UUID (never an email address).

CREATE TABLE IF NOT EXISTS book_reviews (
  id UUID PRIMARY KEY,
  book_key TEXT NOT NULL CHECK (char_length(book_key) BETWEEN 4 AND 512),
  work_id TEXT NULL CHECK (work_id IS NULL OR work_id ~ '^OL[0-9]{1,12}W$'),
  edition_isbn13 TEXT NULL CHECK (edition_isbn13 IS NULL OR edition_isbn13 ~ '^[0-9]{13}$'),
  book_title TEXT NOT NULL CHECK (char_length(book_title) BETWEEN 1 AND 300),
  book_authors TEXT[] NOT NULL DEFAULT '{}' CHECK (coalesce(array_length(book_authors, 1), 0) <= 8),
  book_cover_url TEXT NULL CHECK (book_cover_url IS NULL OR char_length(book_cover_url) <= 500),
  rating SMALLINT NOT NULL CHECK (rating BETWEEN 1 AND 10),
  reviewer_name TEXT NULL CHECK (reviewer_name IS NULL OR char_length(reviewer_name) BETWEEN 1 AND 60),
  review_body TEXT NULL CHECK (review_body IS NULL OR char_length(review_body) BETWEEN 1 AND 2500),
  highlight_quote TEXT NULL CHECK (highlight_quote IS NULL OR char_length(highlight_quote) BETWEEN 1 AND 280),
  vibe_tags TEXT[] NOT NULL DEFAULT '{}' CHECK (coalesce(array_length(vibe_tags, 1), 0) <= 3),
  has_spoilers BOOLEAN NOT NULL DEFAULT FALSE,
  borrowed_library_id TEXT NULL CHECK (borrowed_library_id IS NULL OR char_length(borrowed_library_id) BETWEEN 3 AND 160),
  borrowed_library_name TEXT NULL CHECK (borrowed_library_name IS NULL OR char_length(borrowed_library_name) BETWEEN 1 AND 200),
  helpful_count INTEGER NOT NULL DEFAULT 0 CHECK (helpful_count >= 0),
  edit_token_hash BYTEA NOT NULL CHECK (octet_length(edit_token_hash) = 32),
  owner_user_id TEXT NULL CHECK (owner_user_id IS NULL OR char_length(owner_user_id) BETWEEN 1 AND 128),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS book_reviews_work_id_idx
  ON book_reviews (work_id, helpful_count DESC, created_at DESC)
  WHERE work_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS book_reviews_book_key_idx
  ON book_reviews (book_key, helpful_count DESC, created_at DESC);

CREATE INDEX IF NOT EXISTS book_reviews_recent_idx
  ON book_reviews (created_at DESC);

CREATE INDEX IF NOT EXISTS book_reviews_reviewer_name_idx
  ON book_reviews (LOWER(reviewer_name), created_at DESC, id DESC)
  WHERE reviewer_name IS NOT NULL;

CREATE INDEX IF NOT EXISTS book_reviews_owner_user_idx
  ON book_reviews (owner_user_id, updated_at DESC)
  WHERE owner_user_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS book_reviews_owner_work_uniq
  ON book_reviews (owner_user_id, work_id)
  WHERE owner_user_id IS NOT NULL AND work_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS book_reviews_owner_book_nowork_uniq
  ON book_reviews (owner_user_id, book_key)
  WHERE owner_user_id IS NOT NULL AND work_id IS NULL;

CREATE TABLE IF NOT EXISTS book_review_helpful (
  review_id UUID NOT NULL REFERENCES book_reviews(id) ON DELETE CASCADE,
  voter_hash BYTEA NOT NULL CHECK (octet_length(voter_hash) = 32),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (review_id, voter_hash)
);
