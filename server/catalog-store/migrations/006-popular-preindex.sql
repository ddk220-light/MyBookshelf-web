-- Phase 3 popular books corpus & sparse pre-indexed holdings store.
-- Keeps Neon Free-tier footprint compact (< 300 MB across all 3 waves):
--   1. popular_books: 15,000 curated global + India works (book_id 0..14999).
--   2. preindex_libraries: 4,177 storable linked libraries with a DB-level
--      guardrail (store_allowed = true) and a 1,875-byte checked_bitset where
--      bit book_id = 1 means that book was cleanly checked (found or not_found);
--      failed/timed-out checks never set the bit.
--   3. popular_holdings: ONLY verified `found` rows (~80-110 bytes/row).
--
-- Bit numbering matches PostgreSQL get_bit(bytea, book_id):
--   byte index = book_id / 8, bit mask = 1 << (book_id % 8) (LSB-first).

CREATE TABLE IF NOT EXISTS popular_books (
  book_id             integer PRIMARY KEY CHECK (book_id >= 0 AND book_id < 100000),
  ol_work_id          text UNIQUE NOT NULL CHECK (ol_work_id ~ '^OL[0-9]+W$'),
  primary_isbn13      char(13) CHECK (primary_isbn13 ~ '^97[89][0-9]{10}$'),
  isbn13s             text[] NOT NULL DEFAULT '{}',
  title               text NOT NULL CHECK (length(title) BETWEEN 1 AND 500),
  search_term         text NOT NULL CHECK (length(search_term) BETWEEN 1 AND 300),
  author              text CHECK (length(author) <= 300),
  lang                text NOT NULL DEFAULT 'en' CHECK (length(lang) BETWEEN 2 AND 16),
  book_tier           smallint NOT NULL CHECK (book_tier IN (1, 2, 3)),
  corpus_bucket       text NOT NULL CHECK (length(corpus_bucket) BETWEEN 1 AND 40),
  popularity_rank     integer NOT NULL CHECK (popularity_rank >= 1),
  ol_readinglog_count integer NOT NULL DEFAULT 0 CHECK (ol_readinglog_count >= 0),
  cover_id            integer
);
CREATE INDEX IF NOT EXISTS popular_books_primary_isbn13_idx ON popular_books (primary_isbn13) WHERE primary_isbn13 IS NOT NULL;
CREATE INDEX IF NOT EXISTS popular_books_isbn13s_gin ON popular_books USING GIN (isbn13s);
CREATE INDEX IF NOT EXISTS popular_books_tier_idx ON popular_books (book_tier, popularity_rank);

CREATE TABLE IF NOT EXISTS preindex_libraries (
  lib_pk            smallint PRIMARY KEY CHECK (lib_pk >= 1),
  library_id        text UNIQUE NOT NULL CHECK (length(library_id) BETWEEN 1 AND 200),
  library_tier      smallint NOT NULL CHECK (library_tier IN (1, 2, 3)),
  platform          text NOT NULL CHECK (length(platform) BETWEEN 1 AND 40),
  host              text NOT NULL CHECK (length(host) BETWEEN 1 AND 253),
  cluster           text CHECK (length(cluster) <= 100),
  -- Hard DB guardrail: impossible to insert a live-only (storeAnswers: false) library.
  store_allowed     boolean NOT NULL CHECK (store_allowed = true),
  checked_bitset    bytea NOT NULL DEFAULT '\x',
  checked_count     integer NOT NULL DEFAULT 0 CHECK (checked_count >= 0),
  found_count       integer NOT NULL DEFAULT 0 CHECK (found_count >= 0),
  tier1_found_count integer NOT NULL DEFAULT 0 CHECK (tier1_found_count >= 0),
  last_checked_at   timestamptz,
  next_refresh_at   timestamptz,
  status            text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'in_progress', 'complete', 'paused_host_block', 'degraded'))
);
CREATE INDEX IF NOT EXISTS preindex_libraries_tier_idx ON preindex_libraries (library_tier, status);

CREATE TABLE IF NOT EXISTS popular_holdings (
  lib_pk            smallint NOT NULL REFERENCES preindex_libraries (lib_pk) ON DELETE CASCADE,
  book_id           integer NOT NULL REFERENCES popular_books (book_id) ON DELETE CASCADE,
  matched_isbn13    char(13) CHECK (matched_isbn13 ~ '^97[89][0-9]{10}$'),
  catalog_url       text CHECK (length(catalog_url) <= 2000),
  -- 0 = catalog, 1 = search, 2 = record
  catalog_link_kind smallint NOT NULL DEFAULT 0 CHECK (catalog_link_kind IN (0, 1, 2)),
  checked_at        timestamptz NOT NULL DEFAULT now(),
  expires_at        timestamptz NOT NULL,
  PRIMARY KEY (lib_pk, book_id)
);
CREATE INDEX IF NOT EXISTS popular_holdings_book_idx ON popular_holdings (book_id, lib_pk);
CREATE INDEX IF NOT EXISTS popular_holdings_expires_idx ON popular_holdings (expires_at);
