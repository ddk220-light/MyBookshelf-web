-- Migration 009: Fast ISBN-13 holdings lookup & library-backed popular suggestions indexes.

-- Instant ISBN-13 lookup inside a library even when popular_books.primary_isbn13 is null or differs.
CREATE INDEX IF NOT EXISTS popular_holdings_lib_isbn_idx
  ON popular_holdings (lib_pk, matched_isbn13)
  WHERE matched_isbn13 IS NOT NULL;

-- Partial ranking index (~2-3 MB) for < 5 ms library-backed popular suggestions
-- (avoids scanning 192K+ holdings rows for large libraries like Surat).
CREATE INDEX IF NOT EXISTS popular_books_suggest_rank_idx
  ON popular_books (
    (ln(1 + ol_readinglog_count::double precision) * 2.0 + ln(1 + found_library_count::double precision)) DESC,
    book_id
  )
  WHERE cover_id IS NOT NULL AND ol_work_id IS NOT NULL AND ol_readinglog_count >= 25;
