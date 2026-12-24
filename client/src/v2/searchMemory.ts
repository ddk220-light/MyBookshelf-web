import type { BookSearchFilters, PublicBook } from './types';

// Same-tab memory for shelf search (plan Phase 5): the results of a search
// under an opaque ID, the text and optional filters that produced them, and
// the reader's saved books (by bookKey) that matched, listed first with the
// bookmark badge.
const candidates = new Map<string, PublicBook[]>();
const queries = new Map<string, string>();
const filterSets = new Map<string, BookSearchFilters>();
const closestFlags = new Map<string, boolean>();
const shelfMatches = new Map<string, string[]>();
const nextOffsets = new Map<string, number | null>();
const MAX_CANDIDATE_SETS = 20;
export function clearSearchMemory(): void {
  candidates.clear();
  queries.clear();
  filterSets.clear();
  closestFlags.clear();
  shelfMatches.clear();
  nextOffsets.clear();
}

function opaqueId(): string {
  const values = new Uint32Array(2);
  crypto.getRandomValues(values);
  return `c${values[0].toString(36)}${values[1].toString(36)}`;
}

export function rememberCandidates(
  items: PublicBook[],
  query?: string,
  nextOffset: number | null = null,
  filters?: BookSearchFilters,
  closestOnly = false,
): string {
  const id = opaqueId();
  candidates.set(id, items);
  nextOffsets.set(id, nextOffset);
  if (query) queries.set(id, query);
  if (filters && Object.keys(filters).length) filterSets.set(id, { ...filters });
  if (closestOnly) closestFlags.set(id, true);
  while (candidates.size > MAX_CANDIDATE_SETS) {
    const first = candidates.keys().next().value as string | undefined;
    if (!first) break;
    candidates.delete(first);
    queries.delete(first);
    filterSets.delete(first);
    closestFlags.delete(first);
    shelfMatches.delete(first);
    nextOffsets.delete(first);
  }
  return id;
}

export function filtersForCandidates(id: unknown): BookSearchFilters {
  return typeof id === 'string' ? { ...(filterSets.get(id) || {}) } : {};
}

export function closestOnlyFor(id: unknown): boolean {
  return typeof id === 'string' ? Boolean(closestFlags.get(id)) : false;
}

export function appendCandidates(id: string, more: PublicBook[], nextOffset: number | null): PublicBook[] | null {
  const existing = candidates.get(id);
  if (!existing) return null;
  const seen = new Set(existing.map(book => book.bookKey));
  const merged = [...existing, ...more.filter(book => !seen.has(book.bookKey))];
  candidates.set(id, merged);
  nextOffsets.set(id, nextOffset);
  return merged;
}

export function nextOffsetFor(id: unknown): number | null {
  return typeof id === 'string' ? nextOffsets.get(id) ?? null : null;
}

export function rememberShelfMatches(id: string, bookKeys: string[]) {
  if (candidates.has(id)) shelfMatches.set(id, [...bookKeys]);
}
export function shelfMatchesFor(id: unknown): string[] {
  return typeof id === 'string' ? shelfMatches.get(id) || [] : [];
}

export function candidatesFor(id: unknown): PublicBook[] | null {
  return typeof id === 'string' ? candidates.get(id) || null : null;
}

// Search text stays in this bounded, same-tab memory; never in URLs, browser
// history state or local storage. It is lost when the page is reloaded.
// History entries carry only the opaque candidate ID. The server keeps an
// anonymous operational log (usageLog.js; plan 4.6.2).
export function queryForCandidates(id: unknown): string {
  return typeof id === 'string' ? queries.get(id) || '' : '';
}
