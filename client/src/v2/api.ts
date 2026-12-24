import type { PublicBook, PublicLibrary, PublicLibraryPage, LibraryAreas, LibraryDiscovery } from './types';
import type { ContentSourceStatus } from './contentTypes';

type ApiErrorBody = { error?: { code?: string; message?: string } };

export class PublicApiError extends Error {
  readonly code: string;
  readonly status: number;
  readonly sources?: ContentSourceStatus[];

  constructor({ code = 'REQUEST_FAILED', message = 'Something went wrong. Please try again.', status = 0, sources }: {
    code?: string;
    message?: string;
    status?: number;
    sources?: ContentSourceStatus[];
  } = {}) {
    super(message);
    this.name = 'PublicApiError';
    this.code = code;
    this.status = status;
    if (sources) this.sources = sources;
  }
}

const NDJSON = 'application/x-ndjson';
const MAX_STREAM_BYTES = 4 * 1024 * 1024;
const isAbortError = (error: unknown) => error instanceof DOMException && error.name === 'AbortError';
const apiCredentials = (): RequestCredentials => (import.meta.env.VITE_DEPLOYMENT_ENV === 'preview' ? 'same-origin' : 'omit');

async function send(path: string, body: Record<string, unknown>, signal?: AbortSignal, stream = false): Promise<Response> {
  try {
    return await fetch(`/api/v2${path}`, {
      method: 'POST',
      credentials: apiCredentials(),
      headers: { 'Content-Type': 'application/json', ...stream ? { Accept: NDJSON } : {} },
      body: JSON.stringify(body),
      signal,
    });
  } catch (error) {
    if (isAbortError(error)) throw error;
    throw new PublicApiError({ code: 'NETWORK_ERROR', message: 'Unable to reach the catalog service.' });
  }
}

export async function get<T>(path: string, signal?: AbortSignal): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api/v2${path}`, {
      method: 'GET',
      credentials: apiCredentials(),
      signal,
    });
  } catch (error) {
    if (isAbortError(error)) throw error;
    throw new PublicApiError({ code: 'NETWORK_ERROR', message: 'Unable to reach the catalog service.' });
  }
  if (!response.ok) throw await failure(response);
  return await response.json().catch(() => ({})) as T;
}

async function failure(response: Response): Promise<PublicApiError> {
  const data = await response.json().catch(() => ({})) as ApiErrorBody & { sources?: ContentSourceStatus[] };
  return new PublicApiError({ code: data.error?.code, message: data.error?.message, status: response.status, sources: data.sources });
}

/**
 * Reads an NDJSON body line by line, handing each parsed line to `onLine`.
 * Throws a SyntaxError for an unreadable line or a last line cut off without
 * its newline, and a PublicApiError for a missing body or one over 4 MB;
 * `onLine` may throw to stop reading. The reader is always released.
 */
export async function readNdjson(response: Response, onLine: (line: unknown) => void): Promise<void> {
  const reader = response.body?.getReader();
  if (!reader) throw new PublicApiError();
  const decoder = new TextDecoder();
  let pending = '', bytes = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (value) {
        bytes += value.byteLength;
        if (bytes > MAX_STREAM_BYTES) throw new PublicApiError();
        pending += decoder.decode(value, { stream: true });
      }
      const lines = pending.split('\n');
      pending = lines.pop()!;
      for (const line of lines) {
        if (!line.trim()) continue;
        onLine(JSON.parse(line));
      }
      if (done) break;
    }
    if (pending.trim()) throw new SyntaxError('The stream ended inside a line.');
  } finally {
    await reader.cancel().catch(() => {});
  }
}

export async function post<T>(path: string, body: Record<string, unknown>, signal?: AbortSignal, progress?:(source:ContentSourceStatus)=>void): Promise<T> {
  const response = await send(path, body, signal, Boolean(progress));
  if (progress && response.headers.get('content-type')?.includes(NDJSON)) {
    let result: T | undefined;
    try {
      await readNdjson(response, line => {
        const event = line as { type?: unknown; source?: { id?: unknown; status?: unknown }; result?: unknown; error?: { code?: string; message?: string }; status?: number; sources?: ContentSourceStatus[] };
        if (event?.type === 'source') {
          if (typeof event.source?.id !== 'string' || typeof event.source.status !== 'string') throw new PublicApiError();
          progress(event.source as ContentSourceStatus);
        }
        else if (event?.type === 'result') result = event.result as T;
        else if (event?.type === 'error') throw new PublicApiError({ code: event.error?.code, message: event.error?.message, status: event.status, sources: event.sources });
      });
      if (result === undefined) throw new SyntaxError('The stream ended without a result.');
      return result;
    } catch (error) {
      if (error instanceof PublicApiError || signal?.aborted) throw error;
      throw new PublicApiError({ code: 'CONTENT_UNAVAILABLE', message: 'The sources could not finish answering. Please try again.' });
    }
  }
  if (!response.ok) throw await failure(response);
  return await response.json().catch(() => ({})) as T;
}

/** Books per POST /holdings/lookup (server validation.js parseHoldingsLookup). */
export const HOLDINGS_LOOKUP_LIMIT = 100;

export const publicApi = Object.freeze({

  async resolveLibrary(libraryId: string): Promise<PublicLibrary> {
    const data = await post<{ library: PublicLibrary }>('/libraries/resolve', { libraryId });
    return data.library;
  },

  async resolveLibraryLink(slug: string, signal?: AbortSignal): Promise<PublicLibrary> {
    const data = await post<{ library: PublicLibrary }>('/libraries/resolve-link', { slug }, signal);
    return data.library;
  },

  async searchBooks(
    input: string | { query?: string; filters?: import('./types').BookSearchFilters; preferredLibraryId?: string },
    signal?: AbortSignal,
    libraryId?: string,
    offset?: number,
  ): Promise<{ kind: 'exact'; book: PublicBook } | { kind: 'candidates'; candidates: PublicBook[]; nextOffset?: number | null; partial?: boolean; closestOnly?: boolean; catalog?: { libraryId: string; name: string; hasMore: boolean }; catalogUnavailable?: boolean; catalogSearchUrl?: string }> {
    const payload = typeof input === 'string'
      ? { query: input }
      : {
          ...(input.query ? { query: input.query } : {}),
          ...(input.filters?.title ? { title: input.filters.title } : {}),
          ...(input.filters?.author ? { author: input.filters.author } : {}),
          ...(input.filters?.isbn ? { isbn: input.filters.isbn } : {}),
          ...(input.filters?.subject ? { subject: input.filters.subject } : {}),
          ...(input.filters?.language ? { language: input.filters.language } : {}),
          ...(input.preferredLibraryId ? { preferredLibraryId: input.preferredLibraryId } : {}),
        };
    return post('/books/search', { ...payload, ...(libraryId ? { libraryId } : {}), ...(offset !== undefined ? { offset } : {}) }, signal);
  },
  async enrichBook(bookKey: string, signal?: AbortSignal): Promise<PublicBook> {
    const result = await post<{ book: PublicBook }>('/books/enrich', { bookKey }, signal);
    return result.book;
  },

  async discoverLibraries(filters: LibraryDiscovery, signal?: AbortSignal): Promise<PublicLibraryPage> {
    return post('/libraries/discover', { ...filters, limit: 25 }, signal);
  },

  async discoverAreas(filters: { country?: string; region?: string } = {}, signal?: AbortSignal): Promise<LibraryAreas> {
    return post('/libraries/areas', filters, signal);
  },

  /** A library catalog record is read only for its own library, which must be the chosen one. */
  async resolveBook(bookKey: string, libraryId?: string | null): Promise<PublicBook> {
    const catalog = bookKey.startsWith('v1:catalog:') && libraryId && bookKey.startsWith('v1:catalog:' + libraryId + ':');
    const data = await post<{ book: PublicBook }>('/books/resolve', catalog ? { bookKey, libraryId } : { bookKey });
    return data.book;
  },

  // One-shelf (plan 3.5): stored answers only, no catalog request. At most
  // HOLDINGS_LOOKUP_LIMIT books per call. Anything other than "found" or
  // "not_found" is dropped.
  async holdingsLookup(
    libraryId: string,
    books: Array<{ bookKey: string; isbn13?: string; workId?: string; title?: string }>,
    signal?: AbortSignal,
  ): Promise<Record<string, 'found' | 'not_found'>> {
    const data = await post<{ answers?: unknown }>('/holdings/lookup', { libraryId, books: books.slice(0, HOLDINGS_LOOKUP_LIMIT) }, signal);
    const answers: Record<string, 'found' | 'not_found'> = {};
    if (data.answers && typeof data.answers === 'object' && !Array.isArray(data.answers))
      for (const [bookKey, answer] of Object.entries(data.answers as Record<string, unknown>))
        if (answer === 'found' || answer === 'not_found') answers[bookKey] = answer;
    return answers;
  },

  // One-shelf book page (plan 3.5): the stored answer, else one live check.
  // Anything the client does not recognise is "unknown" (couldn't check),
  // never "not found". catalogUrl is kept only when it is an http(s) link.
  // `reason` (why a check could not answer) is kept only for "unknown" and
  // "unconfirmed", and only when it is one the app knows.
  async holdingsCheck(libraryId: string, bookKey: string, signal?: AbortSignal): Promise<HoldingsCheck> {
    const data = await post<{ answer?: unknown; reason?: unknown; catalogUrl?: unknown; catalogLinkKind?: unknown; matches?: unknown; alert?: unknown }>('/holdings/check', { libraryId, bookKey }, signal);
    const answer = data.answer === 'found' || data.answer === 'not_found' || data.answer === 'unconfirmed' ? data.answer : 'unknown';
    const reason = (answer === 'unknown' || answer === 'unconfirmed') && (CHECK_REASONS as readonly unknown[]).includes(data.reason) ? data.reason as CheckReason : undefined;
    const catalogUrl = webLink(data.catalogUrl);
    const catalogLinkKind = data.catalogLinkKind;
    const matches = answer === 'found' ? catalogMatches(data.matches) : [];
    return { answer, ...(reason ? { reason } : {}), ...(catalogUrl ? { catalogUrl } : {}), ...(catalogUrl && (catalogLinkKind === 'record' || catalogLinkKind === 'search' || catalogLinkKind === 'catalog') ? { catalogLinkKind } : {}),
      ...(matches.length ? { matches } : {}), ...(answer === 'not_found' && data.alert === true ? { alert: true as const } : {}) };
  },

  // Book alert by email (remember-us plan, pick 1). The address goes only in
  // this request body: never in an address, the browser's storage or an event.
  // 'sent' also when the server sent nothing new (it never says whether an
  // address already has an alert).
  async bookAlert(input: { email: string; libraryId: string; bookKey: string }): Promise<'sent'> {
    await post<unknown>('/alerts', { email: input.email, libraryId: input.libraryId, bookKey: input.bookKey });
    return 'sent';
  },
  /** Which book and library a confirm link is for; reads only, switches nothing on. */
  async previewBookAlert(token: string): Promise<{ status: 'pending' | 'confirmed'; title: string; library: string } | { status: 'expired' }> {
    const data = await post<{ status?: unknown; title?: unknown; library?: unknown }>('/alerts/preview', { token });
    return (data.status === 'pending' || data.status === 'confirmed') && typeof data.title === 'string' && typeof data.library === 'string'
      ? { status: data.status, title: data.title, library: data.library } : { status: 'expired' };
  },
  /** The confirm page's "Yes, send me this alert" press, with the link's token (read from the page address after "#"). */
  async confirmBookAlert(token: string): Promise<{ status: 'confirmed'; title: string; library: string } | { status: 'expired' }> {
    const data = await post<{ status?: unknown; title?: unknown; library?: unknown }>('/alerts/confirm', { token });
    return data.status === 'confirmed' && typeof data.title === 'string' && typeof data.library === 'string'
      ? { status: 'confirmed', title: data.title, library: data.library } : { status: 'expired' };
  },
  /** A stop link's token: one alert, or every alert of the address. */
  async stopBookAlert(token: string): Promise<{ scope: 'one' | 'all' }> {
    const data = await post<{ scope?: unknown }>('/alerts/stop', { token });
    return { scope: data.scope === 'all' ? 'all' : 'one' };
  },

  // One-shelf background check for search results (plan 5.7): NDJSON lines
  // Each found mark can carry a catalog record link and the catalog's
  // matching rows; a book can be marked again when its rows arrive. The
  // terminal line names the books found absent or whose check failed.
  async holdingsSearch(libraryId: string, query: string, bookKeys: readonly string[], onMark: (bookKey: string, catalogUrl?: string, matches?: CatalogMatch[]) => void, signal?: AbortSignal): Promise<HoldingsSearchDone> {
    const asked = [...new Set(bookKeys)].slice(0, 12);
    const response = await send('/holdings/search', { libraryId, query, books: asked.map(bookKey => ({ bookKey })) }, signal, true);
    if (!response.ok) throw await failure(response);
    if (!response.headers.get('content-type')?.includes(NDJSON)) throw new PublicApiError();
    const wanted = new Set(asked);
    const found = new Set<string>();
    let done: HoldingsSearchDone | null = null;
    const askedKeys = (input: unknown) => Array.isArray(input)
      ? [...new Set(input.filter((key): key is string => typeof key === 'string' && wanted.has(key)))] : [];
    await readNdjson(response, line => {
      if (done) return;
      if (!line || typeof line !== 'object' || Array.isArray(line)) throw new PublicApiError();
      const event = line as Record<string, unknown>;
      if (event.type === 'mark') {
        if (event.answer === 'found' && typeof event.bookKey === 'string' && wanted.has(event.bookKey)) {
          found.add(event.bookKey);
          const matches = catalogMatches(event.matches);
          onMark(event.bookKey, webLink(event.catalogUrl), matches.length ? matches : undefined);
        }
      } else if (event.type === 'done') {
        const couldNotCheck = askedKeys(event.couldntCheck).filter(key => !found.has(key));
        done = {
          unchecked: askedKeys(event.unchecked),
          notFound: askedKeys(event.notFound).filter(key => !found.has(key) && !couldNotCheck.includes(key)),
          couldntCheck: couldNotCheck,
          ...(event.skipped === true ? { skipped: true } : {}),
        };
      }
    });
    if (!done) throw new PublicApiError();
    return done;
  },

  // Shelf suggestions (plan 2026-11-14, Part 2): one public book's related
  // books, the same for every reader, so Vercel's CDN and the browser keep the
  // answer (server suggestions.js RELATED_CACHE). The address holds that
  // book's key only: an ISBN or Open Library work key, never search text.
  // No cookies are sent outside preview. suggestions/serverSource.ts reads the
  // answer defensively; `partial` marks a list the server cut short.
  async relatedSuggestions(bookKey: string, signal?: AbortSignal): Promise<{ books: unknown[]; partial: boolean }> {
    const data = await get<{ books?: unknown; partial?: unknown }>('/suggestions/related?' + new URLSearchParams({ book: bookKey }), signal);
    return { books: Array.isArray(data.books) ? data.books : [], partial: data.partial === true || !Array.isArray(data.books) };
  },

  // Library-backed popular suggestions: top popular readable books verified
  // in `libraryId`'s harvested catalog DB (zero live catalog requests, empty
  // for live-only or unharvested libraries). Fails open to `{ books: [] }`.
  async librarySuggestions(libraryId: string, signal?: AbortSignal): Promise<{ books: unknown[] }> {
    try {
      const data = await get<{ books?: unknown }>('/suggestions/library?' + new URLSearchParams({ libraryId }), signal);
      return { books: Array.isArray(data.books) ? data.books : [] };
    } catch (error) {
      if (isAbortError(error)) throw error;
      return { books: [] };
    }
  },

  async suggestionSeed(signal?: AbortSignal): Promise<string | null> {
    try {
      const data = await get<{ country?: unknown }>('/suggestions/seed', signal);
      return data.country === 'US' || data.country === 'IN' ? data.country : null;
    } catch {
      return null;
    }
  },

  // A suggestion opened or saved: counted in the anonymous log, nothing else.
  async suggestionEvent(body: SuggestionEvent): Promise<void> {
    await post('/suggestions/events', body);
  },

  // "Ask us to add a library", sent only by its Send request button: the
  // library's name and city, and the optional name and email for a reply.
  async libraryRequest(text: string, contact: ContactDetails = {}): Promise<void> {
    await post('/library-requests', { text, ...contactFields(contact) });
  },

  // Report a problem: the reader's words plus the screen, library and book
  // shown, and the optional name and email for a reply. No account or device
  // identifier is attached.
  async problemReport(report: { text: string; screen?: ProblemScreen; libraryId?: string; bookKey?: string; appVersion?: string } & ContactDetails): Promise<void> {
    const { name, email, ...rest } = report;
    await post('/problem-reports', { ...rest, ...contactFields({ name, email }) });
  },
});

/**
 * A name and email a reader may leave to get a reply (server
 * catalog-store/requests.js): both optional, kept 90 days. Empty fields are
 * left out of the request.
 */
export type ContactDetails = { name?: string; email?: string };
function contactFields({ name, email }: ContactDetails): ContactDetails {
  const fields: ContactDetails = {};
  if (name?.trim()) fields.name = name.trim();
  if (email?.trim()) fields.email = email.trim();
  return fields;
}

/** Screens a problem report may name (server catalog-store/requests.js SCREENS). */
export const PROBLEM_SCREENS = ['shelf', 'search', 'book', 'library', 'panel', 'account', 'scan', 'other'] as const;
export type ProblemScreen = typeof PROBLEM_SCREENS[number];

/** Why a check could not answer (server catalog-lookup/outcome.js REASONS). */
export const CHECK_REASONS = ['unconfirmed', 'timeout', 'unavailable', 'blocked', 'unrecognized', 'budget', 'unsupported', 'configuration', 'cancelled', 'busy', 'details'] as const;
export type CheckReason = typeof CHECK_REASONS[number];
/** One of the library's own catalog rows for a found book: title and author as the catalog shows them, and the record's link when there is one. */
export type CatalogMatch = { title: string; author?: string; url?: string };
/** At most this many catalog rows are shown for a found book (server libraryBookSearch.js MAX_MATCHES). */
export const MAX_CATALOG_MATCHES = 10;
export type HoldingsCheck = { answer: 'found' | 'not_found' | 'unconfirmed' | 'unknown'; reason?: CheckReason; catalogUrl?: string; catalogLinkKind?: 'record' | 'search' | 'catalog';
  /** A found answer's matching catalog rows, at most ten, best match first (the ISBN row, then the book's author's rows, then the exact title, ...). */
  matches?: CatalogMatch[];
  /** Under a "not found" answer: the reader may ask for a book alert by email (the server's switch and the library's rules allow it). */
  alert?: true };

function catalogMatches(input: unknown): CatalogMatch[] {
  if (!Array.isArray(input)) return [];
  return input.slice(0, MAX_CATALOG_MATCHES).flatMap((item): CatalogMatch[] => {
    if (!item || typeof item !== 'object') return [];
    const { title, author, url } = item as Record<string, unknown>;
    if (typeof title !== 'string' || !title.trim()) return [];
    const link = webLink(url);
    return [{ title: title.trim().slice(0, 300), ...(typeof author === 'string' && author.trim() ? { author: author.trim().slice(0, 300) } : {}), ...(link ? { url: link } : {}) }];
  });
}
type HoldingsSearchDone = { unchecked: string[]; notFound: string[]; couldntCheck: string[]; /** No check ran at all (background checks are off for this library). */ skipped?: boolean };

/** POST /suggestions/events (server validation.js parseSuggestionEvent): work and ISBN keys only. */
export type SuggestionEvent = { event: 'opened' | 'saved'; bookKey: string };

export function webLink(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 2000) return undefined;
  try { return ['http:', 'https:'].includes(new URL(value).protocol) ? value : undefined; } catch { return undefined; }
}
