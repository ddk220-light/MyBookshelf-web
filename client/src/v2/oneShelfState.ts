// Browser state for the one-shelf redesign (plan section 3.4).
//
// The existing record `mybookshelf.anonymous-web.v1` is NOT changed: its
// version stays 2 and its shape stays byte-compatible, so an older bundle (a
// rollback or a stale tab) keeps reading it without opening recovery mode.
// savedBooks is the shelf, recentBooks is "Viewed before", selectedLibraryId is
// the chosen library and savedContent stays on the shelf. Settings that only
// the new screens use live under their own key, below.
//
// Search text is never stored here or anywhere else in the browser.
import { browserStorage, type StorageLike } from './browserStorage';
import { DOG_ANIMATION_STORAGE_KEY, dedupeSavedBooks, readAnonymousWebStateWithStatus, writeAnonymousWebState } from './localState';
import { removeRetiredReaderCaches } from './readerState';
import { withGuestStorageLock } from './storage/guestLock';
import type { RecentBook } from './types';

export const ONE_SHELF_STORAGE_KEY = 'mybookshelf.one-shelf.v1';
const MAX_RECORD_LENGTH = 4_000;

export type OneShelfState = {
  version: 1;
  /** "Not now" on the account invite hides it for good. */
  accountInviteDismissed?: true;
  /** How many times "Not now" was pressed on the book-alert card (hidden after two). Never the address. */
  alertNotNow?: number;
  /** When the one-time browser migration finished (ISO time). */
  migratedAt?: string;
  /** The home-screen nudge is over for good: "Not now" (or the browser's prompt declined), or added / shown how. */
  homeScreenNudge?: HomeScreenNudgeEnd;
  /** How many library answers this browser has shown (book pages), counted up to MAX_ANSWERS_COUNTED. */
  answersSeen?: number;
  /** The first day (local date, YYYY-MM-DD) the shelf was opened since the nudge existed: "back on a later day". */
  firstVisitDay?: string;
};
export type HomeScreenNudgeEnd = 'dismissed' | 'added';
/** Counting stops here: the nudge only needs to know "2 or more". */
export const MAX_ANSWERS_COUNTED = 99;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const validAnswers = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= MAX_ANSWERS_COUNTED;

type StoredRecord = { known: OneShelfState; unknown: Record<string, unknown> };

function readRecord(storage: StorageLike | null): StoredRecord {
  const empty: StoredRecord = { known: { version: 1 }, unknown: {} };
  if (!storage) return empty;
  try {
    const raw = storage.getItem(ONE_SHELF_STORAGE_KEY);
    if (!raw || raw.length > MAX_RECORD_LENGTH) return empty;
    const parsed = JSON.parse(raw) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || parsed.version !== 1) return empty;
    const { version: _version, accountInviteDismissed, alertNotNow, migratedAt, homeScreenNudge, answersSeen, firstVisitDay, ...unknown } = parsed;
    return {
      known: {
        version: 1,
        ...(accountInviteDismissed === true ? { accountInviteDismissed: true as const } : {}),
        ...(typeof alertNotNow === 'number' && Number.isInteger(alertNotNow) && alertNotNow > 0 ? { alertNotNow: Math.min(alertNotNow, ALERT_NOT_NOW_LIMIT) } : {}),
        ...(typeof migratedAt === 'string' && Number.isFinite(Date.parse(migratedAt)) ? { migratedAt } : {}),
        ...(homeScreenNudge === 'dismissed' || homeScreenNudge === 'added' ? { homeScreenNudge } : {}),
        ...(validAnswers(answersSeen) ? { answersSeen } : {}),
        ...(typeof firstVisitDay === 'string' && DAY.test(firstVisitDay) ? { firstVisitDay } : {}),
      },
      unknown,
    };
  } catch {
    return empty;
  }
}

/** Reads the one-shelf settings. Unknown fields are ignored; a damaged record reads as defaults. */
export function readOneShelfState(storage: StorageLike | null = browserStorage()): OneShelfState {
  return readRecord(storage).known;
}

/**
 * Merges known fields into the record. Fields this bundle does not know are
 * kept, so a newer bundle's settings survive a rollback.
 */
export function writeOneShelfState(patch: Partial<Omit<OneShelfState, 'version'>>, storage: StorageLike | null = browserStorage()): boolean {
  if (!storage) return false;
  const current = readRecord(storage);
  const next = { ...current.unknown, ...current.known, ...patch, version: 1 };
  if (next.accountInviteDismissed !== true) delete next.accountInviteDismissed;
  if (!(typeof next.alertNotNow === 'number' && next.alertNotNow > 0)) delete next.alertNotNow;
  if (next.homeScreenNudge !== 'dismissed' && next.homeScreenNudge !== 'added') delete next.homeScreenNudge;
  if (!validAnswers(next.answersSeen)) delete next.answersSeen;
  if (typeof next.firstVisitDay !== 'string' || !DAY.test(next.firstVisitDay)) delete next.firstVisitDay;
  try {
    storage.setItem(ONE_SHELF_STORAGE_KEY, JSON.stringify(next));
    return true;
  } catch {
    return false;
  }
}

export function dismissAccountInvite(storage: StorageLike | null = browserStorage()): boolean {
  return writeOneShelfState({ accountInviteDismissed: true }, storage);
}

/** After two "Not now" presses the book-alert card is not offered again (remember-us plan, pick 1). */
export const ALERT_NOT_NOW_LIMIT = 2;

/** Counts one "Not now" on the book-alert card. */
export function dismissBookAlert(storage: StorageLike | null = browserStorage()): boolean {
  const count = readOneShelfState(storage).alertNotNow || 0;
  return writeOneShelfState({ alertNotNow: Math.min(count + 1, ALERT_NOT_NOW_LIMIT) }, storage);
}

/** Whether the book-alert card may still be offered in this browser. */
export function bookAlertDismissed(storage: StorageLike | null = browserStorage()): boolean {
  return (readOneShelfState(storage).alertNotNow || 0) >= ALERT_NOT_NOW_LIMIT;
}

/** Ends the home-screen nudge for good. */
export function endHomeScreenNudge(how: HomeScreenNudgeEnd, storage: StorageLike | null = browserStorage()): boolean {
  return writeOneShelfState({ homeScreenNudge: how }, storage);
}

/** One more library answer shown (a book page's found, not found or couldn't check). */
export function noteAnswerSeen(storage: StorageLike | null = browserStorage()): boolean {
  const seen = readOneShelfState(storage).answersSeen || 0;
  return seen >= MAX_ANSWERS_COUNTED || writeOneShelfState({ answersSeen: seen + 1 }, storage);
}

/** This device's local date as YYYY-MM-DD. */
export function localDay(now = new Date()): string {
  return [now.getFullYear(), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')].join('-');
}

/** Remembers the first day the shelf was opened; true when today is a later day. */
export function noteVisitDay(today = localDay(), storage: StorageLike | null = browserStorage()): boolean {
  const first = readOneShelfState(storage).firstVisitDay;
  if (!first) { writeOneShelfState({ firstVisitDay: today }, storage); return false; }
  return today > first;
}

export type OneShelfMigrationResult = 'migrated' | 'already-migrated' | 'unavailable';

/**
 * One-time, best-effort browser migration for the one-shelf screens:
 * - collapses duplicate saved books in the existing record (same version and shape);
 * - removes the availability summaries and per-book edition settings;
 * - removes the retired companion setting.
 * Reading light, reader preferences, the shelf, Viewed before, saved free items
 * and the chosen library are kept. A damaged record is left untouched for the
 * existing recovery screen. Runs under the guest write lock so another tab's
 * save is never lost.
 */
export async function runOneShelfMigration({
  storage = browserStorage(),
  now = () => new Date().toISOString(),
  removeReaderCaches = removeRetiredReaderCaches,
}: { storage?: StorageLike | null; now?: () => string; removeReaderCaches?: () => void } = {}): Promise<OneShelfMigrationResult> {
  if (!storage) return 'unavailable';
  if (readOneShelfState(storage).migratedAt) return 'already-migrated';
  try {
    return await withGuestStorageLock(() => {
      if (readOneShelfState(storage).migratedAt) return 'already-migrated' as const;
      const shelf = readAnonymousWebStateWithStatus(storage);
      if (shelf.status === 'unavailable') return 'unavailable' as const;
      if (shelf.status === 'ok') {
        const deduped = dedupeSavedBooks(shelf.state);
        if (deduped !== shelf.state && !writeAnonymousWebState(deduped, storage)) return 'unavailable' as const;
      }
      removeReaderCaches();
      try { storage.removeItem(DOG_ANIMATION_STORAGE_KEY); } catch { /* best effort */ }
      return writeOneShelfState({ migratedAt: now() }, storage) ? 'migrated' as const : 'unavailable' as const;
    });
  } catch {
    return 'unavailable';
  }
}

// Saved-book identity (plan 3.3): a book is on the shelf when a saved item has
// the same bookKey or the same ISBN-13. Titles and authors are never compared.
export type BookIdentity = { bookKey: string; isbn13?: string | null; workId?: string | null };

function isbn13Of(value: string | null | undefined): string | null {
  const digits = typeof value === 'string' ? value.replace(/[\s-]/g, '') : '';
  return /^97[89]\d{10}$/.test(digits) ? digits : null;
}

/** The Open Library work a record names: its `workId`, or a work key (`v1:openlibrary:OL…W`). */
export function openLibraryWorkOf(book: BookIdentity): string | null {
  if (typeof book.workId === 'string' && /^OL\d+W$/.test(book.workId)) return book.workId;
  return /^v1:openlibrary:(OL\d+W)$/.exec(book.bookKey)?.[1] || null;
}

/**
 * `sameWork` also counts a saved record of the same Open Library work as a
 * match. Shelf suggestions use it to leave out other editions of a saved book;
 * it is for display only, never for identity, saving or library answers.
 */
export function findSavedBook<T extends BookIdentity = RecentBook>(savedBooks: readonly T[], book: BookIdentity, { sameWork = false }: { sameWork?: boolean } = {}): T | undefined {
  const byKey = savedBooks.find((saved) => saved.bookKey === book.bookKey);
  if (byKey) return byKey;
  const isbn = isbn13Of(book.isbn13);
  const byIsbn = isbn ? savedBooks.find((saved) => isbn13Of(saved.isbn13) === isbn) : undefined;
  if (byIsbn || !sameWork) return byIsbn;
  const work = openLibraryWorkOf(book);
  return work ? savedBooks.find((saved) => openLibraryWorkOf(saved) === work) : undefined;
}

export function isOnShelf(savedBooks: readonly RecentBook[], book: BookIdentity): boolean {
  return Boolean(findSavedBook(savedBooks, book));
}
