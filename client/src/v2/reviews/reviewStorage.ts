import { useSyncExternalStore } from 'react';
import { browserStorage, type StorageLike } from '../browserStorage';
import { extractWorkId, type BookReview, type OwnedReviewRecord } from './reviewTypes';

export const REVIEWS_STORAGE_KEY = 'mybookshelf.reviews.v1';
const STORAGE_VERSION = 1;
const MAX_OWNED_RECORDS = 100;
const TOKEN_RE = /^[A-Za-z0-9_-]{24,64}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CLAIM_CODE_RE = /^[a-z0-9]{1,20}\.[a-z0-9]{1,20}$/;

type StoredReviewState = {
  version: typeof STORAGE_VERSION;
  voterToken: string;
  preferredName: string;
  owned: Record<string, OwnedReviewRecord>;
};

let storageRevision = 0;
const listeners = new Set<() => void>();
let fallbackVoterToken: string | null = null;
// In-memory session fallback when localStorage is blocked or full (private browsing / QuotaExceededError).
let memoryState: StoredReviewState | null = null;

function notifyListeners() {
  storageRevision += 1;
  for (const listener of listeners) listener();
}

export function subscribeReviewStorage(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function getReviewStorageVersion(): number {
  return storageRevision;
}

export function useReviewStorageVersion(): number {
  return useSyncExternalStore(subscribeReviewStorage, getReviewStorageVersion, getReviewStorageVersion);
}

function generateClientToken(): string {
  const bytes = new Uint8Array(24);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function emptyStoredState(): StoredReviewState {
  if (memoryState) return memoryState;
  if (!fallbackVoterToken) fallbackVoterToken = generateClientToken();
  return {
    version: STORAGE_VERSION,
    voterToken: fallbackVoterToken,
    preferredName: '',
    owned: {},
  };
}

function readStoredState(storage: StorageLike | null = browserStorage()): StoredReviewState {
  if (!storage) return emptyStoredState();
  try {
    const raw = storage.getItem(REVIEWS_STORAGE_KEY);
    if (!raw) return emptyStoredState();
    const parsed = JSON.parse(raw) as Partial<StoredReviewState>;
    if (!parsed || typeof parsed !== 'object') return emptyStoredState();

    const voterToken = typeof parsed.voterToken === 'string' && TOKEN_RE.test(parsed.voterToken)
      ? parsed.voterToken
      : (fallbackVoterToken ||= generateClientToken());
    const preferredName = typeof parsed.preferredName === 'string' && parsed.preferredName.length <= 60
      ? parsed.preferredName.trim()
      : '';
    const owned: Record<string, OwnedReviewRecord> = {};
    if (parsed.owned && typeof parsed.owned === 'object' && !Array.isArray(parsed.owned)) {
      for (const [id, item] of Object.entries(parsed.owned)) {
        if (!UUID_RE.test(id) || !item || typeof item !== 'object') continue;
        const rec = item as Partial<OwnedReviewRecord>;
        if (typeof rec.editToken !== 'string' || !TOKEN_RE.test(rec.editToken)) continue;
        if (typeof rec.bookKey !== 'string' || !rec.bookKey || rec.bookKey.length > 512) continue;
        const rating = typeof rec.rating === 'number' && rec.rating >= 0.5 && rec.rating <= 5 ? rec.rating : 5;
        const workId = extractWorkId(rec.bookKey, rec.workId);
        const claimedBy = typeof rec.claimedBy === 'string' && CLAIM_CODE_RE.test(rec.claimedBy) ? rec.claimedBy : undefined;
        owned[id.toLowerCase()] = {
          reviewId: id.toLowerCase(),
          editToken: rec.editToken,
          bookKey: rec.bookKey,
          ...(workId ? { workId } : {}),
          rating,
          updatedAt: typeof rec.updatedAt === 'string' ? rec.updatedAt : new Date().toISOString(),
          ...(claimedBy ? { claimedBy } : {}),
        };
      }
    }
    return { version: STORAGE_VERSION, voterToken, preferredName, owned };
  } catch {
    return emptyStoredState();
  }
}

function writeStoredState(next: StoredReviewState, storage: StorageLike | null = browserStorage()): boolean {
  const entries = Object.values(next.owned)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, MAX_OWNED_RECORDS);
  const trimmedOwned: Record<string, OwnedReviewRecord> = {};
  for (const entry of entries) trimmedOwned[entry.reviewId] = entry;

  const normalized: StoredReviewState = {
    version: STORAGE_VERSION,
    voterToken: next.voterToken,
    preferredName: next.preferredName.slice(0, 60),
    owned: trimmedOwned,
  };
  if (storage === browserStorage()) {
    memoryState = normalized;
  }

  if (!storage) {
    notifyListeners();
    return false;
  }
  try {
    storage.setItem(REVIEWS_STORAGE_KEY, JSON.stringify(normalized));
    notifyListeners();
    return true;
  } catch {
    notifyListeners();
    return false;
  }
}

function visibleToViewer(record: OwnedReviewRecord, activeAccountCode?: string | null): boolean {
  if (!record.claimedBy) return true;
  return Boolean(activeAccountCode && record.claimedBy === activeAccountCode);
}

/** Returns (and persists when possible) this browser's anonymous helpful-vote token. */
export function getOrCreateVoterToken(storage: StorageLike | null = browserStorage()): string {
  const state = readStoredState(storage);
  if (storage) {
    try {
      const existing = storage.getItem(REVIEWS_STORAGE_KEY);
      if (!existing) writeStoredState(state, storage);
    } catch { /* ignore */ }
  }
  return state.voterToken;
}

export function readPreferredReviewerName(storage: StorageLike | null = browserStorage()): string {
  return readStoredState(storage).preferredName;
}

export function rememberPreferredReviewerName(name: string | null | undefined, storage: StorageLike | null = browserStorage()): void {
  const state = readStoredState(storage);
  const cleaned = (name || '').trim().slice(0, 60);
  if (cleaned === state.preferredName) return;
  writeStoredState({ ...state, preferredName: cleaned }, storage);
}

export function readOwnedReviewRecords(
  storage: StorageLike | null = browserStorage(),
  activeAccountCode?: string | null,
): OwnedReviewRecord[] {
  const state = readStoredState(storage);
  return Object.values(state.owned)
    .filter(rec => visibleToViewer(rec, activeAccountCode))
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function readUnclaimedTokenPairs(
  storage: StorageLike | null = browserStorage(),
): Array<{ reviewId: string; editToken: string }> {
  const state = readStoredState(storage);
  return Object.values(state.owned)
    .filter(rec => !rec.claimedBy)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    .map(({ reviewId, editToken }) => ({ reviewId, editToken }));
}

export function readOwnedTokenPairs(
  storage: StorageLike | null = browserStorage(),
  activeAccountCode?: string | null,
): Array<{ reviewId: string; editToken: string }> {
  return readOwnedReviewRecords(storage, activeAccountCode).map(({ reviewId, editToken }) => ({ reviewId, editToken }));
}

export function getEditTokenForReview(
  reviewId: string,
  storage: StorageLike | null = browserStorage(),
  activeAccountCode?: string | null,
): string | null {
  const state = readStoredState(storage);
  const rec = state.owned[reviewId.toLowerCase()];
  if (!rec || !visibleToViewer(rec, activeAccountCode)) return null;
  return rec.editToken;
}

export function findLocalOwnedReviewForBook(
  bookKey: string,
  workId?: string | null,
  storage: StorageLike | null = browserStorage(),
  activeAccountCode?: string | null,
): OwnedReviewRecord | null {
  const resolvedWork = extractWorkId(bookKey, workId);
  const records = readOwnedReviewRecords(storage, activeAccountCode);
  return records.find(rec => rec.bookKey === bookKey || (resolvedWork && rec.workId === resolvedWork)) || null;
}

export function rememberOwnedReview(
  review: Pick<BookReview, 'id' | 'bookKey' | 'workId' | 'rating' | 'updatedAt'>,
  editToken?: string | null,
  storage: StorageLike | null = browserStorage(),
  claimedBy?: string | null,
): void {
  const state = readStoredState(storage);
  const id = review.id.toLowerCase();
  const existing = state.owned[id];
  const token = editToken || existing?.editToken;
  if (!token || !TOKEN_RE.test(token)) return;
  const workId = extractWorkId(review.bookKey, review.workId);
  const nextClaimed = claimedBy || existing?.claimedBy;
  const nextOwned = {
    ...state.owned,
    [id]: {
      reviewId: id,
      editToken: token,
      bookKey: review.bookKey,
      ...(workId ? { workId } : {}),
      rating: review.rating,
      updatedAt: review.updatedAt || new Date().toISOString(),
      ...(nextClaimed ? { claimedBy: nextClaimed } : {}),
    },
  };
  writeStoredState({ ...state, owned: nextOwned }, storage);
}

export function markReviewsClaimed(
  reviewIds: readonly string[],
  claimedByCode: string,
  storage: StorageLike | null = browserStorage(),
): void {
  if (!reviewIds.length || !CLAIM_CODE_RE.test(claimedByCode)) return;
  const state = readStoredState(storage);
  let changed = false;
  const nextOwned = { ...state.owned };
  for (const rawId of reviewIds) {
    const id = rawId.toLowerCase();
    const rec = nextOwned[id];
    if (rec && rec.claimedBy !== claimedByCode) {
      nextOwned[id] = { ...rec, claimedBy: claimedByCode };
      changed = true;
    }
  }
  if (changed) writeStoredState({ ...state, owned: nextOwned }, storage);
}

export function forgetOwnedReview(reviewId: string, storage: StorageLike | null = browserStorage()): void {
  const state = readStoredState(storage);
  const id = reviewId.toLowerCase();
  if (!state.owned[id]) return;
  const nextOwned = { ...state.owned };
  delete nextOwned[id];
  writeStoredState({ ...state, owned: nextOwned }, storage);
}

export function clearReviewStorage(storage: StorageLike | null = browserStorage()): void {
  fallbackVoterToken = null;
  if (storage === browserStorage() || !storage) {
    memoryState = null;
  }
  if (!storage) {
    notifyListeners();
    return;
  }
  try {
    storage.removeItem(REVIEWS_STORAGE_KEY);
  } catch { /* ignore */ }
  notifyListeners();
}
