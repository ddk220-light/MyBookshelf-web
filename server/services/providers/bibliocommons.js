import { cachedTask, getJson, operationDeadline } from './http.js';
import { normalizeAvailability, notFound, unknown } from './contract.js';
import { validateAndNormalize } from '../isbn.js';
import { storesAvailability } from '../../catalog-store/policy.js';
import { createRefusalLatch } from './refusalLatch.js';
import { classifyHttpFailure, createHostCoolOff, sanitizeCatalogTerm } from './connectorBase.js';

const GATEWAY_HOST = 'gateway.bibliocommons.com';
const refusals = createRefusalLatch();
const coolOff = createHostCoolOff();

export function clearBibliocommonsRefusals() {
  refusals.clear();
  coolOff.clear();
}

// This is intentionally the same public (no-login) catalog identity and request
// shape as the native BiblioCommons clients. It is not a browser disguise: it
// identifies this web service and points to its public privacy information.
const PUBLIC_WEB_HEADERS = Object.freeze({
  'User-Agent': 'MyBookshelf/1.0 (Web; +https://mybookshelf.cloud/privacy)',
});

// BiblioCommons' terms forbid harvesting or capturing its content, so the
// reviewed catalog policy says nothing is stored for its libraries
// (server/data/catalog-policies.json, owner decision 23 November 2026): no
// answer or row is kept in this adapter's short in-memory cache either. Two
// readers asking at the same moment still share the one request in flight.
const keepFor = slug => storesAvailability(`bc:${slug}`);

function catalogError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

function checkGatewayOpen() {
  if (refusals.has(GATEWAY_HOST)) {
    throw catalogError('CATALOG_PROVIDER_BLOCKED', 'BiblioCommons access was refused; this host is paused for a while');
  }
  coolOff.assertOpen(GATEWAY_HOST);
}

async function searchCatalog(slug, query, deadlineAt) {
  checkGatewayOpen();
  const clean = sanitizeCatalogTerm(query);
  const url = `https://gateway.bibliocommons.com/v2/libraries/${encodeURIComponent(slug)}/bibs/search?query=${encodeURIComponent(clean)}&searchType=keyword&pageSize=40`;
  const response = await getJson(url, { deadlineAt, retries: 0, headers: PUBLIC_WEB_HEADERS });
  const failure = classifyHttpFailure(response, response.text, { host: GATEWAY_HOST, latch: refusals, coolOff, label: 'BiblioCommons' });
  if (failure) return { reachable: false, data: null, error: failure };
  if (response.unreadable) return { reachable: false, data: null, error: catalogError('CATALOG_UNRECOGNIZED', 'BiblioCommons returned unreadable JSON') };
  return { reachable: true, data: response.json, error: null };
}

async function getAvailability(slug, metadataId, deadlineAt) {
  checkGatewayOpen();
  const url = `https://gateway.bibliocommons.com/v2/libraries/${encodeURIComponent(slug)}/bibs/${encodeURIComponent(metadataId)}/availability`;
  const response = await getJson(url, { deadlineAt, retries: 0, headers: PUBLIC_WEB_HEADERS });
  const failure = classifyHttpFailure(response, response.text, { host: GATEWAY_HOST, latch: refusals, coolOff, label: 'BiblioCommons' });
  if (failure) return { reachable: false, data: null, error: failure };
  if (response.unreadable) return { reachable: false, data: null, error: catalogError('CATALOG_UNRECOGNIZED', 'BiblioCommons returned unreadable JSON') };
  return { reachable: true, data: response.json, error: null };
}

function firstCatalogMatch(data, isbn) {
  if (!(data?.catalogSearch?.pagination?.count > 0) || !Array.isArray(data?.catalogSearch?.results)) return null;
  const bibs = data.entities?.bibs || {};
  if (isbn) {
    const exact = data.catalogSearch.results.find(result => bibs[result.representative]?.briefInfo?.isbns?.some(value => validateAndNormalize(value) === validateAndNormalize(isbn)));
    if (exact) return { metadataId: exact.representative, bibInfo: bibs[exact.representative] };
  }
  for (const format of ['BK', 'LPRINT']) {
    const hit = data.catalogSearch.results.find((result) => bibs[result.representative]?.briefInfo?.format === format);
    if (hit?.representative) return { metadataId: hit.representative, bibInfo: bibs[hit.representative] };
  }
  const metadataId = data.catalogSearch.results[0]?.representative;
  return metadataId ? { metadataId, bibInfo: bibs[metadataId] } : null;
}

function locationsFrom(data) {
  return Object.values(data?.entities?.bibItems || {}).flatMap((item) => {
    const name = typeof item?.branchName === 'string' ? item.branchName.trim() : '';
    if (!name) return [];
    const rawStatus = item?.availability?.status;
    return [{ name, status: rawStatus === 'AVAILABLE' ? 'available' : rawStatus ? 'unavailable' : 'unknown' }];
  });
}

// This performs the same sequence as iOS/Android:
// 1. start title/author and bare-ISBN searches through `searchType=keyword`;
// 2. prefer the ISBN result; 3. retrieve that bib's public availability record.
// BiblioCommons' documented `searchType=isbn` route is not reliable, hence the
// bare ISBN is deliberately a keyword query in all three clients.
async function lookupPublicCatalog(slug, isbn, title, author, { skipEmptyTitle = false } = {}) {
  const webBase = `https://${slug}.bibliocommons.com`;
  const key = `availability:bc:${slug}:${isbn || ''}:${title || ''}:${author || ''}:${skipEmptyTitle}`;
  const deadlineAt = operationDeadline();
  try {
    return await cachedTask(key, async () => {
      const titleAuthorQuery = [title, author].filter((value) => typeof value === 'string' && value.trim()).join(' ');
      // Native starts this request even when metadata is sparse, so retain the
      // same reachability signal rather than treating an empty title as a
      // provider outage.
      const titleAuthorSearch = skipEmptyTitle && !titleAuthorQuery
        ? Promise.resolve({ reachable: true, data: { catalogSearch: { pagination: { count: 0 }, results: [] } }, error: null })
        : searchCatalog(slug, titleAuthorQuery, deadlineAt);
      const isbnSearch = isbn
        ? searchCatalog(slug, isbn, deadlineAt)
        : Promise.resolve({ reachable: false, data: null, error: null });
      const [titleAuthor, byIsbn] = await Promise.all([titleAuthorSearch, isbnSearch]);
      const isbnMatch = firstCatalogMatch(byIsbn.data, isbn);
      const titleAuthorMatch = firstCatalogMatch(titleAuthor.data);

      // Match native behavior: if the ISBN search found nothing and the
      // title/author request did not reach the catalog, this is an outage, not
      // a catalog miss.
      if (!isbnMatch && !titleAuthor.reachable) return { kind: 'unavailable', error: titleAuthor.error || byIsbn.error || null };
      const match = isbnMatch || titleAuthorMatch;
      if (!match) {
        return {
          kind: 'not_found',
          // A successful bare-ISBN query with no result is the only public
          // evidence strong enough for the anonymous web to say "not found".
          recognizedExact: Boolean(isbn && byIsbn.reachable && byIsbn.data?.catalogSearch?.pagination?.count === 0),
        };
      }

      const { metadataId, bibInfo } = match;
      const url = `${webBase}/v2/record/${encodeURIComponent(metadataId)}`;
      const availability = await getAvailability(slug, metadataId, deadlineAt);
      const availData = availability.data;
      const availInfo = availData?.entities?.availabilities?.[metadataId];
      const base = {
        callNumber: bibInfo?.briefInfo?.callNumber || null,
        catalogUrl: url,
        catalogLinkKind: 'record',
        metadataId,
        matchKind: isbnMatch?.bibInfo?.briefInfo?.isbns?.some(value => validateAndNormalize(value) === validateAndNormalize(isbn)) ? 'exact_isbn' : 'possible_match',
      };
      if (!availability.reachable || !availInfo) return { kind: 'unavailable', error: availability.error || null };

      const availableCopies = Number(availInfo.availableCopies) || 0;
      const totalCopies = Number(availInfo.totalCopies) || 0;
      const heldCopies = Number(availInfo.heldCopies) || 0;
      const status = availableCopies > 0 ? 'available'
        : availInfo.circulationType === 'REQUEST' || heldCopies > 0 ? 'waitlist' : 'checked_out';
      const items = Object.values(availData?.entities?.bibItems || {});
      const branch = (items.find((item) => item.availability?.status === 'AVAILABLE') || items[0])?.branchName || null;
      return {
        kind: 'observation', status, branch, copies: totalCopies, availableCopies, heldCopies,
        locations: locationsFrom(availData), ...base,
      };
    }, { deadlineAt, shouldCache: (value) => value.kind !== 'unavailable' && keepFor(slug) });
  } catch (err) {
    console.error('BiblioCommons availability check failed:', err.message);
    return { kind: 'unavailable', error: /^CATALOG_/.test(err?.code || '') ? err : null };
  }
}

// Compatibility shape retained for the retired legacy server routes.
export async function checkAvailability(slug, isbn, title, author) {
  const result = await lookupPublicCatalog(slug, isbn, title, author);
  if (result.kind === 'unavailable') return unknown();
  if (result.kind === 'not_found') return notFound();
  return normalizeAvailability({
    status: result.status, branch: result.branch, copies: result.copies,
    availableCopies: result.availableCopies, heldCopies: result.heldCopies,
    callNumber: result.callNumber, url: result.catalogUrl, catalogLinkKind: 'record', metadataId: result.metadataId,
  });
}

// Anonymous web v2 uses this richer form so it can preserve match confidence,
// locations, and a real provider failure rather than flattening them to an
// unhelpful "catalog unrecognized" result.
export async function checkPublicAvailability(slug, isbn, title, author) {
  const result = await lookupPublicCatalog(slug, isbn, title, author, { skipEmptyTitle: true });
  if (result.kind === 'unavailable') throw result.error || catalogError('CATALOG_UNAVAILABLE', 'BiblioCommons did not complete the public catalog lookup');
  if (result.kind === 'not_found') {
    if (!result.recognizedExact) throw catalogError('CATALOG_UNRECOGNIZED', 'BiblioCommons did not provide an exact ISBN match');
    return { outcome: 'not_found', matchKind: 'none', recognizedExact: true };
  }
  return {
    outcome: result.status === 'available' ? 'available' : 'none_available',
    matchKind: result.matchKind,
    availableCopies: result.availableCopies,
    totalCopies: result.copies,
    callNumber: result.callNumber,
    catalogUrl: result.catalogUrl,
    catalogLinkKind: 'record',
    locations: result.locations,
  };
}

// One keyword search (one request) and every row of its page, in the
// gateway's order, each with the gateway's own format code (`BK`, `EBOOK`,
// `DVD`, `MUSIC_CD`, ...). Every format counts as a find; the format only
// orders the card, the same for every catalog (rowFormats.js, owner decisions
// 23 November 2026: books first, films and music last). The first results for
// "the hobbit" are recordings and films, so nothing is capped here.
function searchRows(slug, query) {
  const deadlineAt = operationDeadline();
  return cachedTask(`bc:rows:${slug}:${query}`, async () => {
    const result = await searchCatalog(slug, query, deadlineAt);
    if (!result.reachable) throw result.error || catalogError('CATALOG_UNAVAILABLE', 'Catalog search unavailable');
    if (!Array.isArray(result.data?.catalogSearch?.results)) throw catalogError('CATALOG_UNRECOGNIZED', 'Catalog search unavailable');
    const bibs = result.data.entities?.bibs || {};
    return result.data.catalogSearch.results.flatMap(item => {
      const id = item?.representative, bib = bibs[id], info = bib?.briefInfo;
      if (!id || !info?.title) return [];
      const catalogUrl = `https://${slug}.bibliocommons.com/v2/record/${encodeURIComponent(id)}`;
      const availability = bib.availability;
      return [{ recordId: id, title: [info.title, info.subtitle].filter(Boolean).join(': '), authors: info.authors || [],
        isbns: info.isbns || [], language: info.primaryLanguage, ...(typeof info.format === 'string' && info.format ? { format: info.format } : {}),
        catalogUrl, catalogLinkKind: 'record',
        observation: { outcome: availability?.status === 'AVAILABLE' ? 'available' : availability?.availableCopies === 0 && availability?.totalCopies > 0 ? 'none_available' : 'in_catalog',
          matchKind: 'possible_match', catalogUrl, catalogLinkKind: 'record',
          ...(Number.isInteger(availability?.availableCopies) ? { availableCopies: availability.availableCopies } : {}),
          ...(Number.isInteger(availability?.totalCopies) ? { totalCopies: availability.totalCopies } : {}),
          callNumber: info.callNumber } }];
    });
  }, { deadlineAt, shouldCache: () => keepFor(slug) });
}

// The one library search (libraryBookSearch.js): every row of one keyword
// (any-field) search, with its format.
export async function searchResultRows(slug, query) {
  return searchRows(slug, query);
}

export async function login(slug, cardNumber, pin) {
  const apiKey = process.env.FIRECRAWL_API_KEY;
  if (!apiKey) return { valid: false, reason: 'unreachable' };
  const loginUrl = `https://${slug}.bibliocommons.com/user/login?destination=%2Fuser_dashboard`;
  try {
    const deadlineAt = operationDeadline();
    const res = await getJson('https://api.firecrawl.dev/v1/scrape', {
      method: 'POST',
      deadlineAt,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ url: loginUrl, formats: ['html'], actions: [
        { type: 'wait', milliseconds: 2000 },
        { type: 'click', selector: 'input[data-js="username_login"]' },
        { type: 'write', text: cardNumber },
        { type: 'click', selector: 'input[data-js="user_pin"]' },
        { type: 'write', text: pin },
        { type: 'click', selector: 'input[data-js="button_login"]' },
        { type: 'wait', milliseconds: 5000 },
      ] }),
    });
    if (!res.ok || res.unreadable) return { valid: false, reason: 'unreachable' };
    const html = res.json?.data?.html || '';
    if (/bibliocommons\.com\/holds|notifications_button|data-js="user_logout"|href="\/user_dashboard"[^>]*>My Account/i.test(html)) return { valid: true, reason: 'ok' };
    if (/cp-login-error|login information.*invalid|username or password/i.test(html)) return { valid: false, reason: 'invalid' };
    return { valid: false, reason: 'unreachable' };
  } catch (err) {
    console.error('BiblioCommons login failed:', err.message);
    return { valid: false, reason: 'unreachable' };
  }
}
