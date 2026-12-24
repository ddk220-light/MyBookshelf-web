-- Phase 3 bulk-harvest promotion extension for popular_books.
-- Allows auto-promoting distinct books held by >= 4 libraries from harvested
-- catalogs (including Indian regional-language & college works not yet in Open
-- Library) while remaining 100% backwards-compatible with popularHoldings.js.

ALTER TABLE popular_books
  ALTER COLUMN ol_work_id DROP NOT NULL;

ALTER TABLE popular_books
  DROP CONSTRAINT IF EXISTS popular_books_book_id_check;

ALTER TABLE popular_books
  ADD CONSTRAINT popular_books_book_id_check CHECK (book_id >= 0);

ALTER TABLE popular_books
  ADD COLUMN IF NOT EXISTS canonical_key text,
  ADD COLUMN IF NOT EXISTS title_key text,
  ADD COLUMN IF NOT EXISTS author_key text,
  ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'ol_corpus',
  ADD COLUMN IF NOT EXISTS found_library_count integer NOT NULL DEFAULT 0;

CREATE UNIQUE INDEX IF NOT EXISTS popular_books_canonical_key_uidx
  ON popular_books (canonical_key) WHERE canonical_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS popular_books_title_author_idx
  ON popular_books (title_key, author_key) WHERE title_key IS NOT NULL;
