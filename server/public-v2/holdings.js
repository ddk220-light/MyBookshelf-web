import { parsePublicBookKey, publicError } from './contracts.js';
import { catalogHandoffFor } from './catalog-handoff.js';
import { validateAndNormalize } from '../services/isbn.js';
import { identitiesFor, askedIdentity, storedAnswer } from '../services/catalog-lookup/record.js';
import { safeCatalogUrl as onCatalogOrigin } from '../services/catalog-lookup/observation.js';
import { REASONS } from '../services/catalog-lookup/outcome.js';
import { MAX_MATCHES } from '../services/libraryBookSearch.js';
import { parseLibraryRequest, parseProblemReport, SubmissionError } from '../catalog-store/requests.js';
import { storesAvailability } from '../catalog-store/policy.js';
import { PublicV2ValidationError, parseHoldingsCheck, parseHoldingsLookup, parseHoldingsSearch } from './validation.js';

// Holdings and submission routes (plan 3.5, 5.7). Still cookie-free: they
// use the catalog store, never the account database.
//
//   POST /holdings/lookup  stored answers only, no catalog request (shelf badges)
//   POST /holdings/check   stored answer, else one live check (book page),
//                          within a budget per library and per client
//   POST /holdings/search  NDJSON result marking (background check for results),
//                          within a budget per library and per client
//   POST /library-requests request to add a library: text and a count, plus
//                          an optional name and email (kept 90 days)
//   POST /problem-reports  report a problem, with the same optional details
//
// A "not found" answer carries `alert: true` when the reader may ask for a
// book alert there (catalog-store/alerts.js: alerts switched on, and a library
// whose rules allow background checks), so the app makes no extra request.
//
// The app's answers: found, not_found, unconfirmed (the catalog answered but
// did not prove this edition), unknown (couldn't check). `unconfirmed` stays
// on the wire as its own value; the app shows it as "Couldn't check right
// now", without "Try again" (plan A3). A failed, cancelled or timed-out check
// is never "not found", and a "not found" for one ISBN is never presented as
// "the library does not have this work".

const WORK_ID = /^OL\d+W$/;
const SEARCH_CAP_MS = 25_000; // the whole result-marking response ends by 25 s (5.7)
// The lookup run ends a little before the response cap, so a catalog that has
// not answered by then is reported in `couldntCheck` rather than cut off.
const LOOKUP_MARGIN_MS = 500;
const PROFILE_WAIT_MS = 10_000;
// The API function may run 120 s (vercel.json). A book-page request, with its
// record read and any check finishing in the background, ends its work a
// little before that.
export const FUNCTION_WORK_MS = 110_000;
// The reader's answer is due within 60 s of the request at the latest. The
// library's 45 s check (catalog-lookup/platforms.js) counts from the request
// itself, so the book's details come out of those 45 s and the answer
// normally arrives by about 45 s; this is the outer limit.
// The app waits a little longer than that (useLibraryAnswer). A check still
// running then finishes in the background (FUNCTION_WORK_MS).
export const CHECK_REPLY_MS = 60_000;
// The client name the weekly book-alert checks' budget is kept under.
export const ALERT_CHECK_CLIENT = 'book-alert-checks';

const settleWithin = (promise, ms) => new Promise(resolve => {
  const timer = setTimeout(() => resolve(null), Math.max(0, ms));
  Promise.resolve(promise).then(value => { clearTimeout(timer); resolve(value ?? null); }, () => { clearTimeout(timer); resolve(null); });
});

// Identity carried by a book key on its own (an ISBN key or an Open Library
// work key) and, for this library's own record, the record ID.
function keyIdentity(libraryId, bookKey) {
  const parsed = parsePublicBookKey(bookKey);
  const identity = { bookKey };
  if (parsed?.kind === 'isbn') identity.isbn13 = parsed.isbn13;
  if (parsed?.kind === 'source' && parsed.source === 'openlibrary' && WORK_ID.test(parsed.sourceRecordId)) identity.workId = parsed.sourceRecordId;
  if (parsed?.kind === 'catalog' && parsed.libraryId === libraryId) Object.assign(identity, { recordId: parsed.recordId, recordLibraryId: libraryId });
  return identity;
}

// Identity from the server's own resolution of the book key (never from the
// client), so a stored answer can only be written for what the key names.
function trustedIdentity(libraryId, bookKey, resolved) {
  const identity = keyIdentity(libraryId, bookKey);
  const isbn13 = validateAndNormalize(resolved?.isbn13 || '');
  if (isbn13 && !identity.isbn13) identity.isbn13 = isbn13;
  if (WORK_ID.test(resolved?.workId || '') && !identity.workId) identity.workId = resolved.workId;
  return identity;
}

// A "not found" for one ISBN answers only a book asked about by that ISBN.
// For a work (a book with an Open Library work ID) it means only that this
// edition is not listed.
function definiteNotFound(answer, book, libraryId) {
  if (answer.outcome !== 'not_found') return false;
  if (answer.evidence !== 'isbn_not_listed') return true;
  return askedIdentity(libraryId, book, 'work')?.kind === 'isbn13';
}

export function appAnswer(answer, book, libraryId) {
  if (answer?.outcome === 'found') return 'found';
  if (answer?.outcome === 'not_found') return definiteNotFound(answer, book, libraryId) ? 'not_found' : 'unconfirmed';
  if (answer?.outcome === 'couldnt_check' && answer.reason === 'unconfirmed') return 'unconfirmed';
  return 'unknown';
}

// Why an answer is "unknown" or "unconfirmed" (one of outcome.js REASONS), so
// the app can say what happened: a timeout, a library that does not allow
// outside checks, a catalog we cannot read yet, a catalog already busy with
// other checks, a book whose details could not be read. Never sent with
// "found" or "not found". (`budget`, a request cap running out, belongs to
// work the app does on its own and never comes from a reader's check.)
// Every "unknown" says why: an answer that names no known reason is
// `unavailable`, as outcome.js couldntCheck() gives it (a silent "unknown"
// on 23 November 2026 was a book-details failure that gave no reason).
export function answerReason(appValue, answer) {
  if (appValue === 'unconfirmed') return 'unconfirmed';
  if (appValue !== 'unknown') return undefined;
  return REASONS.includes(answer?.reason) ? answer.reason : 'unavailable';
}

// A failed read of the book's details, on stderr so that it shows in the
// platform's runtime logs: the error code only, never the book or any search
// text. Not under `node --test`.
function noteDetailsFailure(error) {
  if (process.env.NODE_TEST_CONTEXT) return;
  const code = typeof error?.code === 'string' && /^[A-Z0-9_]{1,40}$/.test(error.code) ? error.code : 'ERROR';
  try { console.error(`holdings check: book details unavailable (${code})`); } catch { /* A log line never alters a reply. */ }
}

// A promise-like value that starts its work the first time it is awaited.
function lazyProfile(start) {
  let promise = null;
  const run = () => (promise ||= start ? Promise.resolve().then(start) : Promise.resolve(null));
  return { then: (resolve, reject) => run().then(resolve, reject) };
}

// The catalog's own rows for a found book (up to ten, best match first,
// libraryBookSearch.js): title and author as the catalog shows them, and the
// record's link only when it is on the library's catalog address.
function shownMatches(matches, library, entry) {
  return (Array.isArray(matches) ? matches : []).slice(0, MAX_MATCHES).flatMap(match => {
    const title = typeof match?.title === 'string' ? match.title.trim().slice(0, 300) : '';
    if (!title) return [];
    const author = typeof match.author === 'string' ? match.author.trim().slice(0, 300) : '';
    const url = library.capabilities?.catalogLink ? onCatalogOrigin(match.url, library, entry) : undefined;
    return [{ title, ...(author ? { author } : {}), ...(url ? { url } : {}) }];
  });
}

const safeCatalogUrl = value => {
  if (typeof value !== 'string' || value.length > 2000) return undefined;
  try { return ['http:', 'https:'].includes(new URL(value).protocol) ? value : undefined; } catch { return undefined; }
};

export function createHoldingsRoutes({ directory, books, lookup, store, now = () => Date.now(), searchCapMs = SEARCH_CAP_MS, functionWorkMs = FUNCTION_WORK_MS,
  checkReplyMs = CHECK_REPLY_MS }) {
  const usage = event => { try { store.usage.record(event); } catch { /* The log never alters a response. */ } };
  // The book check's request budget (catalog-store/checkBudget.js): 'ok',
  // 'library' or 'client'. A missing or failing budget lets the check run.
  const budgetFor = async (libraryId, address) => {
    try { return (await store.checkBudget?.take({ libraryId, address })) || 'ok'; } catch { return 'ok'; }
  };
  // The same for a marking run (POST /holdings/search), with buckets of its own.
  const marksBudgetFor = async (libraryId, address) => {
    try { return (await store.marksBudget?.take({ libraryId, address })) || 'ok'; } catch { return 'ok'; }
  };
  // A library whose catalog policy forbids storing availability (BiblioCommons,
  // catalog-store/policy.js): nothing is read from the answer store, and its
  // log rows keep no book key and no found count, so the log never holds
  // which book it has.
  const keeps = libraryId => storesAvailability(libraryId, store.policyFor);
  const readStored = async (libraryId, identities) => {
    if (!identities.length || !keeps(libraryId)) return [];
    try {
      const rows = await store.answers.readAnswers(libraryId, identities);
      return Array.isArray(rows) ? rows : [];
    } catch { return []; } // Store down: nothing stored, never "not found".
  };

  const alertOffered = (libraryId, library, bookKey) => {
    try { return Boolean(store.alerts?.offered({ libraryId, library, bookKey })); } catch { return false; }
  };

  function libraryFor(libraryId) {
    const library = directory.resolve(libraryId);
    const entry = directory.entry?.(libraryId);
    return library && entry ? { library, entry } : null;
  }

  // Shelf badges: stored answers only, one database read, no catalog request.
  async function holdingsLookup(req, res) {
    const startedAt = now();
    const { libraryId, books: items } = parseHoldingsLookup(req.body);
    if (!libraryFor(libraryId)) return res.status(404).json(publicError('LIBRARY_NOT_FOUND', 'This library is not in the directory.'));
    const shelf = items.map(item => ({ ...keyIdentity(libraryId, item.bookKey), ...(item.isbn13 ? { isbn13: item.isbn13 } : {}),
      ...(item.workId ? { workId: item.workId } : {}), ...(item.title ? { title: item.title } : {}) }));
    const key = id => `${id.kind}\u0000${id.value}`;
    const identitiesOf = new Map(shelf.map(book => [book.bookKey, identitiesFor(libraryId, book)]));
    const rows = await readStored(libraryId, [...new Map([...identitiesOf.values()].flat().map(id => [key(id), id])).values()]);
    const answers = {};
    for (const book of shelf) {
      const own = new Set(identitiesOf.get(book.bookKey).map(key));
      const stored = storedAnswer(rows.filter(row => own.has(key(row))), askedIdentity(libraryId, book, 'work'));
      if (stored?.outcome === 'found') answers[book.bookKey] = 'found';
      else if (stored && definiteNotFound(stored, book, libraryId)) answers[book.bookKey] = 'not_found';
    }
    // Always-Hybrid: for unresolved shelf books that carry a title, check
    // `popular_holdings` by normalized title key (DB only, zero live requests).
    if (store.popularHoldings && keeps(libraryId)) {
      const unresolved = shelf.filter(book => !answers[book.bookKey] && book.title);
      if (unresolved.length) {
        try {
          const titleHits = await store.popularHoldings.searchHoldingsBatch(libraryId, unresolved);
          for (const [bookKey, hit] of titleHits) {
            if (hit?.outcome === 'found') answers[bookKey] = 'found';
          }
        } catch { /* Fail open: no badge, never "not found". */ }
      }
    }
    res.json({ answers });
    return { durationMs: now() - startedAt };
  }

  // Book page: stored answer, else one live check through the lookup layer.
  async function holdingsCheck(req, res) {
    const startedAt = now();
    const { libraryId, bookKey, parsed } = parseHoldingsCheck(req.body);
    const found = libraryFor(libraryId);
    if (!found) return res.status(404).json(publicError('LIBRARY_NOT_FOUND', 'This library is not in the directory.'));
    const { library, entry } = found;
    // Another library's catalog record is not read for this library: it
    // cannot be identified here without a request to that other catalog.
    if (parsed?.kind === 'catalog' && parsed.libraryId !== libraryId) {
      res.json({ answer: 'unknown', reason: 'unsupported' });
      usage({ kind: 'book_check', libraryId, ...(keeps(libraryId) ? { bookKey } : {}), outcome: 'unknown', durationMs: now() - startedAt });
      return undefined;
    }
    // The catalog's robots.txt is read (once a day per catalog) while the book
    // is resolved, not after it in front of the first catalog request.
    if (library.capabilities?.publicAvailability) try { lookup.prepare?.(entry); } catch { /* the check reads it itself */ }
    let resolved = null, metadataFailed = false;
    // This library's own record is read under its host slot and deadline. A
    // book whose details are in the repository (the California pages' and
    // the Indian shelves' books) is checked by them, with no Open Library
    // read first (metadata.js checkDetails, knownBooks.js).
    try { resolved = parsed?.kind === 'catalog' && typeof lookup.readRecord === 'function'
      ? await lookup.readRecord({ library: entry, recordId: parsed.recordId, read: () => books.resolve(bookKey) })
      : await (typeof books.checkDetails === 'function' ? books.checkDetails(bookKey) : books.resolve(bookKey)); }
    catch (error) { metadataFailed = true; noteDetailsFailure(error); }
    if (!resolved && !metadataFailed) return res.status(404).json(publicError('BOOK_NOT_FOUND', 'No public book details were found.'));
    const book = {
      ...trustedIdentity(libraryId, bookKey, resolved),
      ...(Array.isArray(resolved?.isbns) && resolved.isbns.length ? { isbns: resolved.isbns } : {}),
      title: resolved?.title || '',
      authors: resolved?.authors || [],
    };
    const handoff = catalogHandoffFor({ entry, library, book: resolved || (book.isbn13 ? { isbn13: book.isbn13 } : undefined) });
    // The answer's own link is used only when the adapter said it is this
    // book's record (`catalogLinkKind` carried from the provider through the
    // answer and the stored row); otherwise the reader gets the handoff link.
    const reply = (answer, source, found = null) => {
      const recordUrl = answer === 'found' && library.capabilities?.catalogLink && found?.catalogLinkKind === 'record'
        ? onCatalogOrigin(found.catalogUrl, library, entry) : undefined;
      const catalogUrl = recordUrl || safeCatalogUrl(handoff?.catalogUrl);
      const reason = answerReason(answer, found);
      const matches = answer === 'found' ? shownMatches(found?.matches, library, entry) : [];
      const alert = answer === 'not_found' && alertOffered(libraryId, library, bookKey);
      res.json({ answer, ...(reason ? { reason } : {}), ...(catalogUrl ? { catalogUrl, catalogLinkKind: recordUrl ? 'record' : handoff.catalogLinkKind } : {}),
        ...(matches.length ? { matches } : {}), ...(alert ? { alert: true } : {}) });
      usage({ kind: 'book_check', libraryId, ...(keeps(libraryId) ? { bookKey } : {}), outcome: answer, ...(source ? { source } : {}), durationMs: now() - startedAt });
    };
    const stored = await lookup.storedFor({ library: entry, book });
    // The weekly alert check looks again past a stored "not found" (kept 30
    // days), so a book that arrived since is seen within the week; a stored
    // "found" is still used.
    if (stored && !(weeklyChecks.has(req) && appAnswer(stored, book, libraryId) !== 'found')) {
      try { lookup.noteStored?.({ library: entry, book, answer: stored, durationMs: now() - startedAt }); } catch { /* The log never alters a response. */ }
      return reply(appAnswer(stored, book, libraryId), 'stored', stored);
    }
    // A library whose catalog the app cannot read.
    if (!library.capabilities?.publicAvailability) return reply('unknown', null, { reason: 'unsupported' });
    // Metadata unavailable and nothing in the key to check by: couldn't check,
    // because the book's details, not the library's catalog, failed
    // (`details`; the catalog was not asked and its health is not touched).
    if (metadataFailed && !book.isbn13 && !book.recordId) return reply('unknown', null, { reason: 'details' });
    // Over the library's or this client's budget of live checks: couldn't
    // check (`busy`), and the catalog is not asked.
    if (await budgetFor(libraryId, req.ip) !== 'ok') return reply('unknown', null, { reason: 'busy' });
    const controller = new AbortController();
    const abandon = () => { if (!res.writableEnded) controller.abort(); };
    res.on('close', abandon);
    try {
      // A check still running at its deadline answers "unknown" now and
      // finishes in the background, storing what it finds for the next look
      // (plan A2, step 3). The reader leaving no longer cancels a started check.
      // `books` names a work's latest edition ISBN for a catalog that can
      // only be searched by ISBN (an Open Library read, never a catalog one).
      const answer = await lookup.lookupBook({ library: entry, publicLibrary: library, book, books,
        editionScope: 'work', signal: controller.signal, storedChecked: true, background: store.config?.backgroundChecksEnabled !== false,
        // The library's 45 s counts from the reader's tap (`askedAt`): the
        // record read and the book's details come out of it,
        // so the answer is due about 45 s after the request, well inside the
        // reply limit (CHECK_REPLY_MS) and the app's wait (CHECK_TIMEOUT_MS).
        askedAt: startedAt, deadlineAt: startedAt + checkReplyMs, finishBy: startedAt + functionWorkMs });
      if (controller.signal.aborted) return undefined;
      return reply(appAnswer(answer, book, libraryId), answer.source || 'live', answer);
    } finally {
      res.off('close', abandon);
    }
  }

  // Background check for search results (5.7): NDJSON lines
  //   {"type":"mark","bookKey":"…","answer":"found","catalogUrl":"…","catalogLinkKind":"record","matches":[…]}   per found book
  //   {"type":"done","unchecked":["…"],"notFound":["…"],"couldntCheck":["…"]}   always last
  // `catalogUrl` is the book's own record in this library's catalog, only when
  // the catalog adapter said the link is that record and it is on the
  // library's catalog address (absent otherwise, e.g. for a search link);
  // `catalogLinkKind` is then always "record". `matches` is the same list as
  // a book check's (shape, cap, links), from the rows of this one search; a
  // stored find has none, and its mark is sent again with them when the
  // search shows that book.
  // `notFound` lists only definite answers: the asked identity is not listed
  // (a work with a complete edition list, or a book asked by its ISBN). A row
  // that did not match is never "not found". `couldntCheck` lists books this
  // run asked the catalog about without a usable answer (the search failed
  // or ran out of time). `unchecked`, kept for older clients, lists every
  // book that is neither marked nor in `notFound` (so it includes
  // `couldntCheck`, books whose rows did not match, and books not asked).
  // No mark never means "not in the library".
  // `skipped: true` is on the last line only when no check ran at all
  // (background checks are off for this library), so the app shows no
  // verdict for a search that was never made.
  const identify = key => (typeof books.summary === 'function' ? books.summary(key) : books.resolve(key));

  async function holdingsSearch(req, res) {
    const startedAt = now();
    const deadlineAt = startedAt + searchCapMs;
    const { libraryId, query, books: items } = parseHoldingsSearch(req.body);
    const found = libraryFor(libraryId);
    if (!found) return res.status(404).json(publicError('LIBRARY_NOT_FOUND', 'This library is not in the directory.'));
    const { library, entry } = found;
    res.status(200);
    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const write = line => { if (!res.writableEnded && !res.destroyed) res.write(`${JSON.stringify(line)}\n`); };
    const keys = items.map(item => item.bookKey);
    const marked = new Set(), answered = new Set(), failed = new Set();
    const sources = new Set();
    // The record address goes out only when the library allows links and it
    // is on the library's own catalog address.
    // Only a link the adapter said is the book's own record is sent.
    const recordLink = item => (library.capabilities?.catalogLink && item.catalogLinkKind === 'record'
      ? onCatalogOrigin(item.catalogUrl, library, entry) : undefined);
    const finish = outcome => {
      const unchecked = keys.filter(key => !marked.has(key) && !answered.has(key));
      write({ type: 'done', unchecked, notFound: keys.filter(key => answered.has(key)), couldntCheck: unchecked.filter(key => failed.has(key)),
        ...(outcome === 'skipped' ? { skipped: true } : {}) });
      if (!res.writableEnded) res.end();
      usage({ kind: 'result_marks', queryText: query, libraryId, outcome, resultCount: keys.length, ...(keeps(libraryId) ? { foundCount: marked.size } : {}),
        ...(sources.size ? { source: sources.size > 1 ? 'mixed' : [...sources][0] } : {}), durationMs: now() - startedAt });
    };
    if (!store.config.backgroundChecksEnabled || store.policyFor(libraryId)?.backgroundChecks === false || !library.capabilities?.publicAvailability) {
      return finish('skipped');
    }
    // Over the library's or this client's budget of marking runs (a library
    // page's search box starts one on arrival, and anyone can link to it):
    // every book is "couldn't check", never "not found", and the catalog is
    // not asked.
    if (await marksBudgetFor(libraryId, req.ip) !== 'ok') {
      for (const key of keys) failed.add(key);
      return finish('busy');
    }
    const controller = new AbortController();
    const abandon = () => { if (!res.writableEnded) controller.abort(); };
    res.on('close', abandon);
    let iterator = null, capTimer;
    try {
      // Identities come from the server's own record of each key: the search
      // that produced these results has cached each book's title, authors and
      // work ID, which is all marking needs (`summary`); a full resolution
      // would cost paced Open Library reads per book before the catalog
      // search could start.
      // A library catalog record key is never resolved here: resolving it reads
      // that library's catalog outside every request budget, host gate and
      // circuit, and twelve keys per request would let anyone hammer a
      // catalog. Such a book is answered from the store by its own record, or
      // when it is opened.
      const resolutions = new Map(keys.map(key => [key, parsePublicBookKey(key)?.kind === 'catalog' ? Promise.resolve(null)
        : settleWithin(identify(key), Math.min(PROFILE_WAIT_MS, deadlineAt - now()))]));
      const list = await Promise.all(items.map(async item => {
        const resolved = await resolutions.get(item.bookKey);
        const identity = trustedIdentity(libraryId, item.bookKey, resolved);
        // Marks are the one library search with the typed text and the title
        // matcher (catalog-lookup/index.js), which need only the title. Edition
        // profiles (Open Library reads) are used only by the ISBN-only
        // catalogs' strategies and start lazily, when such a run asks for one.
        return { ...identity, title: resolved?.title || '', authors: resolved?.authors || [],
          profile: lazyProfile(resolved && typeof books.searchProfile === 'function' ? () => books.searchProfile(item.bookKey, { editionScope: 'work' }) : null) };
      }));
      const byKey = new Map(list.map(book => [book.bookKey, book]));
      const lookupDeadline = deadlineAt - Math.min(LOOKUP_MARGIN_MS, Math.floor(searchCapMs / 4));
      iterator = lookup.markResults({ library: entry, publicLibrary: library, query, books: list, signal: controller.signal, deadlineAt: lookupDeadline })[Symbol.asyncIterator]();
      const capped = new Promise(resolve => { capTimer = setTimeout(() => resolve({ capped: true }), Math.max(0, deadlineAt - now())); });
      let outcome = 'done';
      while (true) {
        const step = await Promise.race([iterator.next(), capped]);
        if (step.capped) { outcome = 'partial'; controller.abort(); break; }
        if (step.done) break;
        const item = step.value;
        if (item.done) {
          for (const key of item.failed || []) failed.add(key);
          break;
        }
        if (controller.signal.aborted) { outcome = 'partial'; break; }
        if (item.source) sources.add(item.source);
        const book = byKey.get(item.bookKey);
        if (item.outcome === 'found') {
          marked.add(item.bookKey);
          const catalogUrl = recordLink(item);
          const matches = shownMatches(item.matches, library, entry);
          write({ type: 'mark', bookKey: item.bookKey, answer: 'found', ...(catalogUrl ? { catalogUrl, catalogLinkKind: 'record' } : {}),
            ...(matches.length ? { matches } : {}) });
        } else if (item.outcome === 'not_found' && book && definiteNotFound(item, book, libraryId)) {
          answered.add(item.bookKey);
        }
      }
      return finish(outcome);
    } catch {
      // Headers are sent: end the stream with every unanswered book unchecked.
      return finish('partial');
    } finally {
      clearTimeout(capTimer);
      res.off('close', abandon);
      // Ends the lookup run (frees the host's marking slot) without waiting.
      if (iterator?.return) Promise.resolve().then(() => iterator.return()).catch(() => {});
    }
  }

  // The weekly book-alert check (catalog-store/alertChecks.js) is exactly a
  // reader's tap on the book page: this same handler, with the same stored
  // answers (but not a stored "not found"), lookup, request budget and
  // "found" rule. Its budget is kept under
  // one client name; the answer comes back to the runner instead of a reply.
  const weeklyChecks = new WeakSet();
  async function checkLikeATap({ libraryId, bookKey }) {
    let body = null;
    const res = {
      statusCode: 200, writableEnded: false, destroyed: false,
      status(code) { this.statusCode = code; return this; },
      json(value) { body = value; this.writableEnded = true; return this; },
      on() { return this; }, off() { return this; }, once() { return this; },
    };
    const req = { body: { libraryId, bookKey }, ip: ALERT_CHECK_CLIENT };
    weeklyChecks.add(req);
    await holdingsCheck(req, res);
    if (res.statusCode !== 200 || !body) return { answer: 'unknown' };
    return { answer: body.answer, ...(body.reason ? { reason: body.reason } : {}) };
  }

  function submission(handler) {
    return async (req, res) => {
      let parsed;
      try { parsed = handler.parse(req.body); }
      catch (error) {
        if (error instanceof SubmissionError) throw new PublicV2ValidationError();
        throw error;
      }
      const result = await handler.submit(parsed, { address: req.ip });
      if (result === 'limited') return res.status(429).json(publicError('RATE_LIMITED', 'Please wait before trying again.'));
      return res.status(202).json({});
    };
  }

  return Object.freeze({
    holdingsLookup,
    holdingsCheck,
    holdingsSearch,
    checkLikeATap,
    libraryRequest: submission({ parse: parseLibraryRequest, submit: (value, context) => store.submissions.libraryRequest(value, context) }),
    problemReport: submission({ parse: parseProblemReport, submit: (value, context) => store.submissions.problemReport(value, context) }),
  });
}
