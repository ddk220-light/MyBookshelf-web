import { Router } from 'express';
import { publicError } from './contracts.js';
import { createPublicDirectoryService } from './directory.js';
import { createPublicBookService } from './metadata.js';
import { createPublicCatalogBookService } from './catalogBooks.js';
import { createDiscoveryService } from './discovery.js';
import { createPlaceSearch } from './places.js';
import { createRedactedTelemetrySink } from './telemetry.js';
import { mountContentRoutes } from './content.js';
import { createCatalogLookup } from '../services/catalog-lookup/index.js';
import { createLookupRecorder } from '../services/catalog-lookup/record.js';
import { createCatalogStore } from '../catalog-store/index.js';
import { createHoldingsRoutes } from './holdings.js';
import { createSuggestionRoutes } from './suggestions.js';
import { createReviewRoutes } from './reviews.js';
import { mailTitle, parseAlertRequest } from '../catalog-store/alerts.js';
import { SubmissionError } from '../catalog-store/requests.js';
import { ReviewValidationError } from '../catalog-store/reviews.js';
import { CHECKABLE, catalogKeyOf } from '../catalog-store/health.js';
import { getAllLibraries } from '../services/directory.js';
import {
  PublicV2ValidationError,
  parseBookResolve,
  parseBookSearch,
  parseLibraryResolve,
  parseLibrarySelection,
  parseDiscovery,
  parsePlaceSearch,
} from './validation.js';

function createIpRateLimiter({ limit = 60, windowMs = 60_000, now = () => Date.now() } = {}) {
  const entries = new Map();
  return (req, res, next) => {
    const key = req.ip || 'unknown';
    const current = entries.get(key);
    const value = !current || current.resetAt <= now() ? { count: 0, resetAt: now() + windowMs } : current;
    value.count += 1;
    entries.set(key, value);
    if (entries.size > 5_000) {
      for (const [ip, entry] of entries) if (entry.resetAt <= now()) entries.delete(ip);
    }
    if (value.count > limit) return res.status(429).json(publicError('RATE_LIMITED', 'Please wait before trying again.'));
    return next();
  };
}

function emit(telemetry, event) {
  try { telemetry.emit(event); } catch { /* Telemetry can never alter a lookup response. */ }
}

function route(telemetry, operation, handler) {
  return async (req, res) => {
    const startedAt = Date.now();
    try {
      await handler(req, res);
      emit(telemetry, { operation, outcome: String(res.statusCode), durationMs: Date.now() - startedAt });
    } catch (error) {
      if (error instanceof PublicV2ValidationError || error instanceof ReviewValidationError) {
        res.status(400).json(publicError('INVALID_REQUEST', 'The request is invalid.'));
        emit(telemetry, { operation, outcome: '400', errorCode: 'INVALID_REQUEST', durationMs: Date.now() - startedAt });
        return;
      }
      if (error?.code === 'BOOK_METADATA_UNAVAILABLE') {
        res.status(503).json(publicError('METADATA_UNAVAILABLE', 'Book details are temporarily unavailable.'));
        emit(telemetry, { operation, outcome: '503', errorCode: 'METADATA_UNAVAILABLE', durationMs: Date.now() - startedAt });
        return;
      }
      if (error?.code === 'CATALOG_UNSUPPORTED') {
        res.status(400).json(publicError('CATALOG_UNSUPPORTED', 'Title search is not available for this library. Choose All books to search.'));
        emit(telemetry, { operation, outcome: '400', errorCode: 'CATALOG_UNSUPPORTED', durationMs: Date.now() - startedAt });
        return;
      }
      if (error?.code === 'CATALOG_QUERY_UNSUPPORTED') {
        // The catalog answered that it cannot run this search (for example
        // native-script text); that is not an outage and not an empty result.
        res.status(400).json(publicError('CATALOG_QUERY_UNSUPPORTED', 'This library’s catalog searches only in English (Latin) letters. Try a romanised spelling, or search All books.'));
        emit(telemetry, { operation, outcome: '400', errorCode: 'CATALOG_QUERY_UNSUPPORTED', durationMs: Date.now() - startedAt });
        return;
      }
      if (error?.code === 'PLACE_SEARCH_UNAVAILABLE') {
        res.status(503).json(publicError(error.code, error.message));
        emit(telemetry, { operation, outcome: '503', errorCode: error.code, durationMs: Date.now() - startedAt });
        return;
      }
      const code = error?.code === 'CATALOG_TIMEOUT' ? 'CATALOG_TIMEOUT' : 'CATALOG_UNAVAILABLE';
      res.status(503).json(publicError(code, code === 'CATALOG_TIMEOUT' ? 'The catalog timed out. Please try again.' : 'The public catalog is temporarily unavailable.'));
      emit(telemetry, { operation, outcome: '503', errorCode: code, durationMs: Date.now() - startedAt });
    }
  };
}

// The operational log (catalog-store/usageLog.js) is written after the
// response is sent, only when USAGE_LOG_ENABLED is on. It is the only place
// search text is stored; telemetry and platform logs never carry it.
function afterResponse(res, store, event) {
  if (!store.usage.enabled) return;
  res.once('finish', () => {
    try { const value = event(); if (value) store.usage.record(value); } catch { /* The log never alters a response. */ }
  });
}

// Where a book alert's found email leads: the library's own link with the
// book (it chooses that library and checks the book there), else the book page.
// GET /libraries/check-status: whether a library page should offer its "Check"
// buttons (catalog-store/health.js checkStatus). The same answer for every
// reader of a library, so the CDN keeps it 15 minutes when the health record
// was read; any other answer keeps the router's `no-store`.
export const CHECK_STATUS_CACHE = 'public, s-maxage=900';
const statusPath = '/libraries/check-status';
const STATUS_LIBRARY_ID = /^[a-z][a-z0-9_-]{0,31}:[A-Za-z0-9_-]{1,120}$/;

/** For a library ID, the IDs of the other directory entries of the same catalog (catalogKeyOf). */
export function createCatalogSiblings(entries = getAllLibraries) {
  let byKey = null, keyOf = null;
  return libraryId => {
    if (!byKey) {
      byKey = new Map(); keyOf = new Map();
      for (const entry of typeof entries === 'function' ? entries() : entries) {
        const key = entry?.id && catalogKeyOf(entry);
        if (!key) continue;
        keyOf.set(entry.id, key);
        if (!byKey.has(key)) byKey.set(key, []);
        byKey.get(key).push(entry.id);
      }
    }
    const key = keyOf.get(libraryId);
    return key ? byKey.get(key).filter(id => id !== libraryId) : null;
  };
}

export function alertBookPath(library, bookKey) {
  return library?.selectionPath ? `${library.selectionPath}?${new URLSearchParams({ book: bookKey })}` : `/app/books/${encodeURIComponent(bookKey)}`;
}

// `/api/v2` neither reads nor creates identity state. It uses the catalog
// store (stored answers, library health, the anonymous log and submissions,
// which may carry a name and email a reader chose to leave, kept 90 days),
// never the account database.
export function createPublicV2Router({
  directory = createPublicDirectoryService(),
  discovery = createDiscoveryService(),
  places = createPlaceSearch(),
  books = null,
  availability = null,
  rateLimit = {},
  checkStatusRateLimit = {},
  telemetry = createRedactedTelemetrySink(),
  content,
  catalogStore = null,
  lookup = null,
  holdingsOptions = {},
  suggestionOptions = {},
  catalogSiblings = createCatalogSiblings(),
} = {}) {
  const router = Router();
  const bookService = books || createPublicBookService({ catalogs: createPublicCatalogBookService({ directory }) });
  // Without a configured database the store keeps answers and health in this
  // instance's memory, drops the log and holds submissions in memory.
  const store = catalogStore || createCatalogStore();
  const catalogLookup = lookup || createCatalogLookup({
    recorder: createLookupRecorder({ answers: store.answers, health: store.health, telemetry, policyFor: store.policyFor, defer: store.defer }),
    // A book-page check still running at its deadline finishes under waitUntil.
    defer: store.defer,
    hostGate: store.hostGate,
    // No rows cache for a library whose policy forbids storing availability.
    policyFor: store.policyFor,
    // Always-Hybrid popular catalog DB reader (found hits only; live fallback on miss).
    popularHoldings: store.popularHoldings,
  });
  const holdings = createHoldingsRoutes({ directory, books: bookService, lookup: catalogLookup, store, ...holdingsOptions });
  // Shelf suggestions: Open Library only (public related lists), never a catalog request.
  const suggestions = createSuggestionRoutes({ store, ...suggestionOptions });
  const reviews = createReviewRoutes({ directory, books: bookService, store });

  router.use((req, res, next) => {
    // This boundary neither reads nor creates identity state. These headers also
    // prevent a public lookup response being stored as a personal browser cache.
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    next();
  });
  router.use(statusPath, createIpRateLimiter({ limit: 120, ...checkStatusRateLimit }));
  // Whether this library's page should offer its "Check" buttons:
  // `{ checkable }` and nothing else (no reason, count, time or error code).
  // It reads the health record in our own database, never a catalog. A
  // library the directory does not know, one with no health row, an instance
  // without the database and a failed read all answer checkable: the buttons
  // are the default, and the next tap finds out. Only `libraryId` is read:
  // any other query key is refused, so the CDN never keeps one answer under
  // many addresses. The CDN keeps an answer only when the health record was
  // actually read; every other answer keeps the router's `no-store`. A page
  // view asks this once, from its own rate-limit bucket (above), so it never
  // uses up a reader's "Check" taps.
  router.get(statusPath, route(telemetry, 'check_status', async (req, res) => {
    const query = req.query || {};
    const libraryId = query.libraryId;
    if (Object.keys(query).some(key => key !== 'libraryId') || typeof libraryId !== 'string' || !STATUS_LIBRARY_ID.test(libraryId)) throw new PublicV2ValidationError();
    const siblings = catalogSiblings(libraryId);
    let status = CHECKABLE;
    if (siblings && store.durable && typeof store.health?.checkStatus === 'function') {
      try { status = await store.health.checkStatus(libraryId, { siblings }); }
      catch { status = CHECKABLE; }
    }
    // ...and only under the one address the pages ask for, so one library's
    // answer has one entry at the CDN however the query is spelled.
    const canonical = `${req.baseUrl}${statusPath}?libraryId=${encodeURIComponent(libraryId)}`;
    if (status?.read === true && req.originalUrl === canonical) res.setHeader('Cache-Control', CHECK_STATUS_CACHE);
    res.json({ checkable: status?.checkable !== false });
  }));
  router.use(createIpRateLimiter(rateLimit));
  mountContentRoutes(router, content);

  router.post('/places/search', route(telemetry, 'place_search', async (req, res) => {
    const startedAt = Date.now();
    const parsed = parsePlaceSearch(req.body);
    const found = await places(parsed);
    afterResponse(res, store, () => ({ kind: 'library_finder', queryText: parsed.query, outcome: found.length ? 'results' : 'none',
      resultCount: found.length, durationMs: Date.now() - startedAt }));
    res.json({ places: found });
  }));

  router.post('/libraries/discover', route(telemetry, 'directory_search', async (req, res) => {
    const startedAt = Date.now();
    const parsed = parseDiscovery(req.body);
    let result = discovery.search(parsed);
    // Bounded external place-center fallback (never invents library coordinates):
    // when offline text + Indian/US place tables find 0 hits for a plausible
    // foreign town or unindexed 5-digit postal code, ask Photon once for a search center.
    const plausiblePlace = parsed.query && !parsed.lat && !parsed.placeId && !parsed.bounds
      && (/^\d{5}$/.test(parsed.query) || (parsed.query.length >= 4 && /[aeiouy]/i.test(parsed.query) && !/[^\p{L}\p{N}\s,.'-]/u.test(parsed.query)));
    if (!result.total && plausiblePlace && typeof places === 'function') {
      try {
        const found = await places({ query: parsed.query, country: parsed.country });
        const top = Array.isArray(found) ? found.find(p => Number.isFinite(p?.lat) && Number.isFinite(p?.lon)) : null;
        if (top) {
          const near = discovery.search({ ...parsed, query: '', lat: top.lat, lon: top.lon });
          if (near.total > 0) {
            result = {
              ...near,
              closestOnly: true,
              area: near.area || { id: top.id, label: top.label, name: top.label.split(',')[0], lat: top.lat, lon: top.lon, country: top.country || parsed.country || null, region: top.region || null, scope: 'locality' },
            };
          }
        }
      } catch { /* Place geocoder fallback is strictly optional; keep offline result. */ }
    }
    // "Near me" is a count only: never the coordinates or any text.
    const nearMe = parsed.lat !== undefined;
    if (nearMe || parsed.query) {
      afterResponse(res, store, () => ({ kind: nearMe ? 'near_me' : 'library_finder', ...(nearMe ? {} : { queryText: parsed.query }),
        outcome: result.total ? 'results' : 'none', resultCount: result.total || 0, durationMs: Date.now() - startedAt }));
    }
    res.json(result);
  }));
  router.post('/libraries/areas', route(telemetry, 'directory_browse', async (req, res) => {
    res.json(discovery.areas(parseDiscovery(req.body)));
  }));

  router.post('/libraries/resolve', route(telemetry, 'directory_resolve', async (req, res) => {
    const { libraryId } = parseLibraryResolve(req.body);
    const library = directory.resolve(libraryId);
    if (!library) return res.status(404).json(publicError('LIBRARY_NOT_FOUND', 'This library is not in the directory.'));
    return res.json({ library });
  }));

  router.post('/libraries/resolve-link', route(telemetry, 'directory_resolve', async (req, res) => {
    const { slug } = parseLibrarySelection(req.body);
    const library = directory.resolveSelection(slug);
    if (!library) return res.status(404).json(publicError('LIBRARY_NOT_FOUND', 'This library link was not found.'));
    return res.json({ library });
  }));

  router.post('/books/search', route(telemetry, 'book_search', async (req, res) => {
    const startedAt = Date.now();
    const parsed = parseBookSearch(req.body);
    if (parsed.libraryId && !directory.resolve(parsed.libraryId)) return res.status(404).json(publicError('LIBRARY_NOT_FOUND', 'This library is not in the directory.'));
    // Logged after the response, success or failure (only the first page).
    if (!parsed.offset) {
      const logQuery = parsed.query || [parsed.title, parsed.author, parsed.subject, parsed.language, parsed.isbn].filter(Boolean).join(' ').slice(0, 160);
      afterResponse(res, store, () => {
        const count = res.locals.bookResults;
        return { kind: 'book_search', queryText: logQuery, ...(parsed.libraryId ? { libraryId: parsed.libraryId } : {}),
          outcome: res.statusCode >= 500 ? 'error' : count ? 'results' : 'none', ...(Number.isInteger(count) ? { resultCount: count } : {}),
          source: parsed.libraryId ? 'live' : 'public_data', durationMs: Date.now() - startedAt };
      });
    }
    const result = await bookService.search(parsed);
    if (result?.fallbackDegraded) {
      telemetry.record?.({ event: 'book_search_fallback_degraded', status: result.fallbackErrorStatus || 'unavailable' });
    }
    res.locals.bookResults = result.kind === 'exact' ? 1 : Array.isArray(result.candidates) ? result.candidates.length : 0;
    if (result.kind === 'invalid') return res.status(400).json(publicError('INVALID_REQUEST', 'Enter a valid ISBN or search by title or author.'));
    if (result.kind === 'not_found') return res.status(404).json(publicError('BOOK_NOT_FOUND', 'No public book details were found.'));
    return res.json(result);
  }));

  router.post('/books/enrich', route(telemetry, 'book_resolve', async (req, res) => {
    const { bookKey, parsed } = parseBookResolve(req.body);
    if (!bookKey || parsed?.kind !== 'catalog') return res.status(400).json(publicError('INVALID_REQUEST', 'Choose a catalog book.'));
    const book = await bookService.enrich(bookKey);
    if (!book) return res.status(404).json(publicError('BOOK_NOT_FOUND', 'No public book details were found.'));
    return res.json({ book });
  }));

  router.post('/books/resolve', route(telemetry, 'book_resolve', async (req, res) => {
    const { bookKey, parsed } = parseBookResolve(req.body);
    if (!bookKey) return res.status(404).json(publicError('BOOK_NOT_FOUND', 'No public book details were found.'));
    let book;
    if (parsed.kind === 'catalog') {
      // A library's own record is read only for that library, named in the
      // request, and under its host slot and request cap.
      if (req.body?.libraryId !== parsed.libraryId || typeof catalogLookup.readRecord !== 'function')
        throw Object.assign(new Error('Book details are unavailable'), { code: 'BOOK_METADATA_UNAVAILABLE' });
      const entry = directory.entry?.(parsed.libraryId);
      if (!entry) return res.status(404).json(publicError('BOOK_NOT_FOUND', 'No public book details were found.'));
      const controller = new AbortController();
      const abandon = () => { if (!res.writableEnded) controller.abort(); };
      res.on('close', abandon);
      try {
        book = await catalogLookup.readRecord({ library: entry, recordId: parsed.recordId, read: () => bookService.resolve(bookKey), signal: controller.signal })
          .catch(error => { if (error?.code === 'CATALOG_UNSUPPORTED') throw Object.assign(new Error('Book details are unavailable'), { code: 'BOOK_METADATA_UNAVAILABLE' }); throw error; });
      } finally { res.off('close', abandon); }
    } else {
      book = await bookService.resolve(bookKey);
    }
    if (!book) return res.status(404).json(publicError('BOOK_NOT_FOUND', 'No public book details were found.'));
    return res.json({ book });
  }));

  router.post('/holdings/lookup', route(telemetry, 'holdings_lookup', holdings.holdingsLookup));
  router.post('/holdings/check', route(telemetry, 'holdings_check', holdings.holdingsCheck));
  router.post('/holdings/search', route(telemetry, 'holdings_search', holdings.holdingsSearch));
  router.get('/suggestions/related', route(telemetry, 'suggestions_related', suggestions.related));
  router.get('/suggestions/library', route(telemetry, 'suggestions_library', suggestions.library));
  router.post('/suggestions/events', route(telemetry, 'suggestion_event', suggestions.suggestionEvent));
  router.post('/library-requests', route(telemetry, 'library_request', holdings.libraryRequest));
  router.post('/problem-reports', route(telemetry, 'problem_report', holdings.problemReport));
  router.post('/reviews/summary', route(telemetry, 'reviews_summary', reviews.summary));
  router.post('/reviews/list', route(telemetry, 'reviews_list', reviews.list));
  router.post('/reviews/recent', route(telemetry, 'reviews_recent', reviews.recent));
  router.post('/reviews/mine', route(telemetry, 'reviews_mine', reviews.mine));
  router.post('/reviews/save', route(telemetry, 'reviews_save', reviews.save));
  router.post('/reviews/delete', route(telemetry, 'reviews_delete', reviews.remove));
  router.post('/reviews/helpful', route(telemetry, 'reviews_helpful', reviews.helpful));

  // Book alerts (catalog-store/alerts.js). Switched off, these answer exactly
  // as an unknown endpoint. The email address is never logged, put in
  // telemetry or sent back.
  const alerts = store.alerts;
  // Off, the routes answer exactly as an unknown endpoint (anonymousApp.js).
  const alertsOff = res => res.status(404).json({ error: { code: 'NOT_FOUND', message: 'This public catalog endpoint does not exist.' } });
  const tokenOf = body => (body && typeof body === 'object' && !Array.isArray(body) && typeof body.token === 'string' ? body.token : '');
  router.post('/alerts', route(telemetry, 'book_alert', async (req, res) => {
    if (!alerts?.available) return alertsOff(res);
    let parsed;
    try { parsed = parseAlertRequest(req.body); }
    catch (error) {
      if (!(error instanceof SubmissionError)) throw error;
      return res.status(400).json(error.code === 'INVALID_EMAIL' ? publicError('INVALID_EMAIL', 'Enter one email address.') : publicError('INVALID_REQUEST', 'The request is invalid.'));
    }
    const library = directory.resolve(parsed.libraryId);
    if (!library) return res.status(404).json(publicError('LIBRARY_NOT_FOUND', 'This library is not in the directory.'));
    if (!alerts.offered({ libraryId: parsed.libraryId, library, bookKey: parsed.bookKey })) {
      return res.status(400).json(publicError('ALERT_NOT_OFFERED', 'Alerts are not available for this library.'));
    }
    // The title in the emails is the server's own record of the book, never text from the request.
    let details;
    try { details = await (typeof bookService.checkDetails === 'function' ? bookService.checkDetails(parsed.bookKey) : bookService.resolve(parsed.bookKey)); }
    catch { throw Object.assign(new Error('Book details are unavailable'), { code: 'BOOK_METADATA_UNAVAILABLE' }); }
    const title = mailTitle(details?.title);
    if (!title) return res.status(404).json(publicError('BOOK_NOT_FOUND', 'No public book details were found.'));
    const result = await alerts.request(parsed, { address: req.ip, libraryName: library.name, title, bookPath: alertBookPath(library, parsed.bookKey) });
    if (result === 'limited') return res.status(429).json(publicError('RATE_LIMITED', 'Please wait before trying again.'));
    return res.status(202).json({});
  }));
  // The confirm page asks which book and library first; only its button confirms.
  router.post('/alerts/preview', route(telemetry, 'book_alert_preview', async (req, res) => {
    if (!alerts?.available) return alertsOff(res);
    return res.json(await alerts.preview(tokenOf(req.body)));
  }));
  router.post('/alerts/confirm', route(telemetry, 'book_alert_confirm', async (req, res) => {
    if (!alerts?.available) return alertsOff(res);
    return res.json(await alerts.confirm(tokenOf(req.body)));
  }));
  router.post('/alerts/stop', route(telemetry, 'book_alert_stop', async (req, res) => {
    if (!alerts?.available) return alertsOff(res);
    const stopped = await alerts.stop(tokenOf(req.body));
    if (!stopped) return res.status(400).json(publicError('INVALID_REQUEST', 'The request is invalid.'));
    return res.json(stopped);
  }));
  // List-Unsubscribe-Post (RFC 8058): the mail app POSTs here with
  // "List-Unsubscribe=One-Click"; the token for this one alert is in the address.
  router.post('/alerts/unsubscribe', route(telemetry, 'book_alert_stop', async (req, res) => {
    if (!alerts?.available) return alertsOff(res);
    const stopped = await alerts.stop(typeof req.query?.token === 'string' ? req.query.token : '');
    if (!stopped) return res.status(400).json(publicError('INVALID_REQUEST', 'The request is invalid.'));
    return res.status(200).json({});
  }));

  router.get('/suggestions/seed', (req, res) => {
    // One-shot country hint from Vercel's edge header for cold-open book
    // suggestions before a reader chooses a library. Never logged or stored.
    const raw = String(req.headers['x-vercel-ip-country'] || '').trim().toUpperCase();
    const country = raw === 'US' ? 'US' : raw === 'IN' ? 'IN' : null;
    res.setHeader('Vary', 'x-vercel-ip-country');
    res.setHeader('Cache-Control', 'no-store');
    return res.json({ country });
  });

  // For the weekly book-alert check in the daily job (application.js).
  router.bookAlerts = Object.freeze({
    check: holdings.checkLikeATap,
    library: libraryId => directory.resolve(libraryId),
    bookPath: ({ libraryId, bookKey }) => alertBookPath(directory.resolve(libraryId), bookKey),
  });
  // For rich Open Graph link previews on /app/books/:bookKey and /select/:slug?book=...
  router.sharePreview = Object.freeze({ bookService, directory });
  router.bookService = bookService;

  return router;
}
