import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { publicApi } from '../../api';
import { useHoldingsStore, type HoldingsAnswer, type HoldingsStore } from '../../holdings';
import { workIdOf } from '../../searchGroups';
import type { ResultEntry } from './searchResults';

/** The server sends at most 12 books per background check (plan 3.5). */
export const MARK_BOOK_LIMIT = 12;
/** The server ends the stream by 25 s; the client gives up a little later. */
export const MARKS_TIMEOUT_MS = 30_000;
const MAX_QUERY_LENGTH = 160;

type MarksApi = Pick<typeof publicApi, 'holdingsSearch'>;

/**
 * The records whose "found" marks a result card: its own record, and other
 * records in its display group only when they carry the same Open Library
 * work ID. A card that groups different works never takes their marks.
 */
export function entryMarkKeys(entry: Pick<ResultEntry, 'key' | 'kind' | 'state' | 'alternatives'>): string[] {
  if (entry.kind !== 'book') return [];
  const book = (entry.state as { book?: { bookKey: string; workId?: string } } | undefined)?.book;
  const work = book ? workIdOf(book) : null;
  const same = work ? (entry.alternatives || []).filter(version => version.bookKey !== entry.key && workIdOf(version) === work).map(version => version.bookKey) : [];
  return [entry.key, ...same];
}

/** True when the chosen library has marked the card (any record of its work). */
export function resultAnswer(store: Pick<HoldingsStore, 'get'>, entry: Pick<ResultEntry, 'key' | 'kind' | 'state' | 'alternatives'>): HoldingsAnswer | undefined {
  return entryMarkKeys(entry).some(key => store.get(key) === 'found') ? 'found' : entry.kind === 'book' ? store.get(entry.key) : undefined;
}

/**
 * The book keys sent with one background check: every card's own record
 * first (in the order shown), then other records of the same work, twelve
 * at most.
 */
export function markBookKeys(entries: readonly ResultEntry[], limit = MARK_BOOK_LIMIT): string[] {
  const keys = new Set<string>();
  for (const entry of entries) if (entry.kind === 'book' && keys.size < limit) keys.add(entry.key);
  for (const entry of entries) for (const key of entryMarkKeys(entry).slice(1)) if (keys.size < limit) keys.add(key);
  return [...keys];
}

// Which results have had their check started, by the search's opaque ID and
// the library it was started for. Same-tab memory only, never search text.
// Coming back to the same results (Back from a book) does not start a
// finished check again; the marks already received are in the holdings store.
// A check cut short (a book opened before it ended) is started once more on
// return, for the books still without an answer, and never a third time.
// `outcome` is how the last run ended: `done` (the library's catalog was
// searched), `partial` (searched, but some book could not be checked),
// `failed` (no answer, or out of time) or `skipped` (the server ran no check
// for this library). It is what the verdict line is read from, so
// the line is still right after Back from a book.
type Started = { libraryId: string; phase: 'running' | 'done' | 'interrupted' | 'retried'; outcome?: 'done' | 'partial' | 'failed' | 'skipped' };
const started = new Map<string, Started>();
const MAX_STARTED = 40;
export function forgetLibraryMarks() { started.clear(); }

type Run = { candidateId: string; libraryId: string; status: 'checking' | 'done' | 'failed' };

/**
 * What the chosen library's check of these results came to, shown above the
 * books once the check has ended (owner decision, 4 December 2026):
 *   found     at least one card is marked (`count` of them);
 *   none      the catalog was searched and nothing here matched: "not found
 *             for this search", never "the library does not have it";
 *   couldnt   the check failed, ran out of time or was over budget for any
 *             book and nothing was found: "couldn't check", with Try again.
 * Null while it runs, when it never ran, or when the server skipped it.
 */
export type MarksVerdict = { kind: 'found'; count: number } | { kind: 'none' } | { kind: 'couldnt' } | null;

/**
 * The background check for search results (plan 5.7, POST /holdings/search):
 * once per set of results and chosen library, while `active`. Marks go into
 * the in-memory holdings store as they arrive, so the cards, the saved shelf
 * and the book page agree. The request is aborted when the results stop being
 * active (a new search, clear, a book opened, the screen left) or the library
 * changes; a changed library checks the open results again. Any failure only
 * ends the check: marks already shown stay, and nothing reads as "not found".
 * The typed text is sent with the request and kept nowhere else.
 */
export function useLibraryMarks({ active, libraryId, candidateId, entries, query, api = publicApi }: {
  active: boolean; libraryId: string | null; candidateId: string | null; entries: readonly ResultEntry[]; query: string; api?: MarksApi;
}): { checking: boolean; verdict: MarksVerdict; retry: () => void } {
  const store = useHoldingsStore();
  useSyncExternalStore(store.subscribe, store.version, store.version);
  const [run, setRun] = useState<Run | null>(null);
  // Try again: counts up so the effect below asks once more.
  const [attempt, setAttempt] = useState(0);
  const keys = markBookKeys(entries);
  const wanted = keys.join('\n');
  const text = query.trim().replace(/\s+/g, ' ').slice(0, MAX_QUERY_LENGTH).trim();

  useEffect(() => {
    if (!active || !libraryId || !candidateId || !keys.length || !text) return;
    const previous = started.get(candidateId);
    const again = previous?.libraryId === libraryId;
    if (again && previous.phase !== 'interrupted') return;
    // A second run asks only about books still without an answer.
    const asked = again ? keys.filter(key => { const answer = store.get(key); return answer === undefined || answer === 'checking'; }) : keys;
    if (!asked.length) {
      if (again) previous.phase = 'retried';
      return;
    }
    const controller = new AbortController();
    let deadline: ReturnType<typeof setTimeout> | undefined;
    let record: Started | null = null;
    // The reader left these results (a book opened, a new search): not a failure of the library's.
    let left = false;
    // Started on the next task, so a mount that is undone at once (React's
    // development double effects) sends nothing.
    const begin = setTimeout(() => {
      record = { libraryId, phase: again ? 'retried' : 'running' };
      started.delete(candidateId);
      started.set(candidateId, record);
      while (started.size > MAX_STARTED) started.delete(started.keys().next().value as string);
      setRun({ candidateId, libraryId, status: 'checking' });
      // A book that could not be checked last time is asked about afresh.
      store.forgetUnknown(libraryId, asked);
      deadline = setTimeout(() => controller.abort(), MARKS_TIMEOUT_MS);
      const finish = (status: Run['status'], outcome: Started['outcome'] = status === 'failed' ? 'failed' : 'done') => {
        clearTimeout(deadline);
        if (record) record.outcome = outcome;
        if (record && record.phase === 'running') record.phase = 'done';
        setRun(current => current?.candidateId === candidateId && current.libraryId === libraryId ? { ...current, status } : current);
      };
      api.holdingsSearch(libraryId, text, asked, (bookKey, catalogUrl, matches) => {
        if (!controller.signal.aborted) store.set(libraryId, { [bookKey]: 'found' }, catalogUrl ? { [bookKey]: catalogUrl } : undefined, matches && { [bookKey]: matches });
      }, controller.signal).then(({ notFound, couldntCheck, skipped }) => {
        if (controller.signal.aborted) return;
        const answers: Record<string, HoldingsAnswer> = Object.fromEntries([
          ...notFound.map(key => [key, 'not_found'] as const),
          ...couldntCheck.map(key => [key, 'unknown'] as const),
        ]);
        store.set(libraryId, answers);
        finish('done', skipped ? 'skipped' : couldntCheck.length ? 'partial' : 'done');
      }, () => { if (record?.phase !== 'interrupted' && !left) finish('failed'); });
    }, 0);
    return () => {
      clearTimeout(begin); clearTimeout(deadline);
      // Cut short by leaving the results (not by its own time limit).
      if (record?.phase === 'running' && !controller.signal.aborted) record.phase = 'interrupted';
      if (!controller.signal.aborted) left = true;
      controller.abort();
    };
    // `wanted` stands for `keys`.
  }, [active, libraryId, candidateId, wanted, text, store, api, attempt]);

  const checking = Boolean(active && run && run.status === 'checking' && run.candidateId === candidateId && run.libraryId === libraryId);
  const record = candidateId ? started.get(candidateId) : undefined;
  let verdict: MarksVerdict = null;
  if (active && libraryId && !checking && record?.libraryId === libraryId && record.outcome && record.outcome !== 'skipped' && record.phase !== 'interrupted') {
    const count = entries.filter(entry => resultAnswer(store, entry) === 'found').length;
    if (count) verdict = { kind: 'found', count };
    // From how this run ended, not from the store: a later check on a book's own page is not this search's answer.
    else verdict = record.outcome === 'done' ? { kind: 'none' } : { kind: 'couldnt' };
  }
  // The reader's own Try again: the same results are asked about once more
  // (every book; a find already shown is never taken away).
  const retry = useCallback(() => {
    if (candidateId) started.delete(candidateId);
    setAttempt(count => count + 1);
  }, [candidateId]);
  return { checking, verdict, retry };
}
