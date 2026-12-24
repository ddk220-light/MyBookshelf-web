-- Book alerts by email ("Tell me when it's there"; remember-us plan, pick 1).
-- A reader who got "not found" may leave one email address to hear, once,
-- when the book shows up at that library. No account, no password, never
-- linked to an account, IP address, device or any log.
--
--   pending  the confirm email is out; nothing is checked until the link is
--            followed. The confirm link works for 24 hours; the row is
--            deleted by the daily maintenance once expires_at (48 hours) passes.
--   active   confirmed: checked about once a week (next_check_at) until
--            expires_at, six months after confirming. A find sends one email
--            and deletes the row. At expiry the row is deleted, silently.
--
-- email_digest is a keyed digest of the address (catalog-store/alerts.js), so
-- the limits per address and "Stop all my alerts" work without comparing raw
-- addresses. Stop links are signed with the same key and need no column.
-- The runtime role never reads the email column (runtime-grants.sql).

CREATE TABLE IF NOT EXISTS book_alerts (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email          text NOT NULL CHECK (length(email) BETWEEN 3 AND 254),
  email_digest   text NOT NULL CHECK (email_digest ~ '^[A-Za-z0-9_-]{43}$'),
  library_id     text NOT NULL CHECK (length(library_id) BETWEEN 3 AND 160),
  library_name   text NOT NULL CHECK (length(library_name) BETWEEN 1 AND 300),
  book_key       text NOT NULL CHECK (length(book_key) BETWEEN 4 AND 512),
  book_title     text NOT NULL CHECK (length(book_title) BETWEEN 1 AND 300),
  status         text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active')),
  confirm_digest text UNIQUE CHECK (confirm_digest ~ '^[a-f0-9]{64}$'),
  created_at     timestamptz NOT NULL DEFAULT now(),
  confirmed_at   timestamptz,
  next_check_at  timestamptz,
  expires_at     timestamptz NOT NULL,
  CHECK (status = 'pending' OR (confirmed_at IS NOT NULL AND next_check_at IS NOT NULL))
);
-- One alert per address, library and book.
CREATE UNIQUE INDEX IF NOT EXISTS book_alerts_one_per_book ON book_alerts (email_digest, library_id, book_key);
CREATE INDEX IF NOT EXISTS book_alerts_due ON book_alerts (next_check_at) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS book_alerts_expiry ON book_alerts (expires_at);
