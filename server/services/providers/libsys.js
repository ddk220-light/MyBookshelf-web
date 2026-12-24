import { cachedTask, enqueueTask, getJson, operationDeadline } from './http.js';
import { isbnMatches, normalizeAvailability, notFound, unknown } from './contract.js';
import { validateAndNormalize } from '../isbn.js';
import { classifyHttpFailure, createHostCoolOff, sanitizeCatalogTerm } from './connectorBase.js';
import { createRefusalLatch } from './refusalLatch.js';
import { storesAvailability } from '../../catalog-store/policy.js';

const stateCache = new Map();
const DEFAULT_CLUSTER = 'https://cluster1opacservices.libsys10.in';
const refusals = createRefusalLatch();
const coolOff = createHostCoolOff();

function libsysError(code, message, extra = {}) {
  return Object.assign(new Error(message), { code, ...extra });
}

function configuredBase(library) {
  let parsed;
  try { parsed = new URL(library?.baseUrl); } catch { /* rejected below */ }
  if (!parsed || parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    throw libsysError('CATALOG_CONFIGURATION_REQUIRED', 'LibSys requires a configured HTTPS catalog origin');
  }
  return parsed.toString().replace(/\/$/, '');
}

function cookiesFrom(headers, previous = '') {
  const values = new Map();
  for (const part of previous.split(/;\s*/).filter(Boolean)) {
    const separator = part.indexOf('=');
    if (separator > 0) values.set(part.slice(0, separator), part.slice(separator + 1));
  }
  let setCookies = headers?.getSetCookie?.() || [];
  if (!setCookies.length) {
    const combined = headers?.get?.('set-cookie');
    if (combined) setCookies = combined.split(/,(?=\s*[^;,=]+=[^;,]+)/);
  }
  for (const cookie of setCookies) {
    const [nameValue] = cookie.split(';');
    const separator = nameValue.indexOf('=');
    if (separator > 0) values.set(nameValue.slice(0, separator).trim(), nameValue.slice(separator + 1));
  }
  return [...values].map(([name, value]) => `${name}=${value}`).join('; ');
}

function tokenFromResponse(response) {
  const data = response?.json;
  const header = response?.headers?.get?.('authorization') || response?.headers?.get?.('x-auth-token');
  return (header ? header.replace(/^Bearer\s+/i, '') : null)
    || data?.jwt || data?.token || data?.accessToken || data?.data?.jwt || data?.data?.token;
}

function updateState(state, response) {
  state.cookies = cookiesFrom(response?.headers, state.cookies);
  const token = tokenFromResponse(response);
  if (token) state.token = token;
  return response;
}

function headersFor(state, json = false) {
  return {
    ...(json ? { 'Content-Type': 'application/json' } : {}),
    ...(state.token ? { Authorization: state.token } : {}),
    ...(state.cookies ? { Cookie: state.cookies } : {}),
  };
}

function responseRecords(data) {
  const records = data?.records || data?.results || data?.data?.records || data?.data?.results
    || data?.data?.resultList || data?.resultList;
  if (Array.isArray(records)) return records;
  return null;
}

function hasExplicitZero(data) {
  if (!data || typeof data !== 'object') return false;
  for (const container of [data, data.data]) {
    if (!container || typeof container !== 'object') continue;
    for (const key of ['totalRecords', 'totalCount', 'total', 'count', 'numFound', 'totalHits']) {
      if (container[key] === 0 || container[key] === '0') return true;
    }
  }
  return false;
}

function isbnFieldValues(value, output = []) {
  if (!value || typeof value !== 'object') return output;
  for (const [key, child] of Object.entries(value)) {
    if (/isbn/i.test(key) && ['string', 'number'].includes(typeof child)) output.push(String(child));
    else if (child && typeof child === 'object') isbnFieldValues(child, output);
  }
  return output;
}

function verifyResult(data, isbn) {
  return (responseRecords(data) || []).find((record) => isbnFieldValues(record).some((candidate) => isbnMatches(candidate, isbn)));
}

function authorsFrom(record) {
  const raw = record?.authors ?? record?.author ?? record?.authorName ?? record?.authorname ?? record?.creator;
  const list = Array.isArray(raw) ? raw : raw != null ? [raw] : [];
  return [...new Set(list.map(cleanText).filter(Boolean))].slice(0, 10);
}

function recordUrlFrom(record, base) {
  const raw = record?.url || record?.recordUrl || record?.detailsUrl;
  if (!raw) return null;
  try {
    const resolved = new URL(raw, `${base}/`);
    const origin = new URL(base).origin;
    if (resolved.origin === origin && ['http:', 'https:'].includes(resolved.protocol)) return resolved.toString();
  } catch { /* ignore invalid link */ }
  return null;
}

export function parseLibsysSearch(json, base) {
  const list = responseRecords(json);
  if (list === null) {
    if (hasExplicitZero(json)) return [];
    throw libsysError('CATALOG_UNRECOGNIZED', 'LibSys did not return a recognized search response');
  }
  if (!list.length) return [];
  const seen = new Set();
  const rows = [];
  for (const record of list) {
    if (!record || typeof record !== 'object') continue;
    const recordId = String(record.id ?? record.recordId ?? record.recordNo ?? record.bibId ?? record.controlNo ?? record.titleNo ?? '').trim();
    const title = cleanText(record.title || record.titleName || record.titlename || record.bibTitle || record.name);
    if (!title) continue;
    const dedupeKey = recordId || title.toLowerCase();
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    const isbns = [...new Set(isbnFieldValues(record).map(validateAndNormalize).filter(Boolean))];
    const format = cleanText(record.materialType || record.documentType || record.format || record.itemType || record.mediaType);
    const catalogUrl = recordUrlFrom(record, base);
    rows.push({
      ...(recordId ? { recordId } : {}),
      title,
      authors: authorsFrom(record),
      isbns,
      ...(format ? { format } : {}),
      ...(catalogUrl ? { catalogUrl, catalogLinkKind: 'record' } : {}),
    });
  }
  return rows;
}

function numberFrom(object, keys) {
  for (const key of keys) {
    const value = object?.[key];
    if (value !== '' && value != null && Number.isFinite(Number(value))) return Number(value);
  }
  return undefined;
}

function flattenHoldings(data) {
  const candidates = [data?.holdings, data?.items, data?.copies, data?.data?.holdings, data?.data?.items, data?.data?.copies];
  return candidates.find(Array.isArray) || [];
}

function availableHolding(holding) {
  const status = String(holding?.status ?? holding?.availability ?? holding?.clr ?? '').trim().toLowerCase();
  if (['1', 'true', 'available', 'on shelf', 'onshelf'].includes(status)) return true;
  if (/not available|unavailable|issued|checked out|lost|withdrawn/.test(status)) return false;
  return Boolean(holding?.available === true || holding?.isAvailable === true);
}

function cleanText(value) {
  if (value == null) return null;
  const text = String(value).replace(/<[^>]+>/g, ' ').replace(/&nbsp;/gi, ' ').replace(/\s+/g, ' ').trim();
  return text || null;
}

export function parseLibsysAvailability(record, details) {
  const holdings = flattenHoldings(details);
  let availableCopies = numberFrom(details, ['availableCopies', 'availableCount', 'available'])
    ?? numberFrom(details?.data, ['availableCopies', 'availableCount', 'available']);
  let copies = numberFrom(details, ['totalCopies', 'totalCount', 'copies'])
    ?? numberFrom(details?.data, ['totalCopies', 'totalCount', 'copies']);
  if (holdings.length) {
    copies ??= holdings.length;
    availableCopies ??= holdings.filter(availableHolding).length;
  }

  const hover = cleanText(record?.siteInfoStrHover);
  const combined = `${hover || ''} ${cleanText(details?.message) || ''}`;
  if (availableCopies == null) {
    const count = combined.match(/(?:available(?:\s+copies?)?|copies?\s+available)\s*:?\s*(\d+)/i);
    if (count) availableCopies = Number(count[1]);
  }
  if (copies == null) {
    const count = combined.match(/(?:total(?:\s+copies?)?|copies?)\s*:?\s*(\d+)/i);
    if (count) copies = Number(count[1]);
  }
  if (availableCopies == null && ['0', '1'].includes(String(record?.clr))) availableCopies = Number(record.clr);
  copies ??= availableCopies;

  const recognized = availableCopies != null;
  const first = holdings[0] || {};
  return {
    recognized,
    availableCopies,
    copies,
    branch: cleanText(record?.siteInfoStrHover || record?.branchName || record?.locationName
      || first.branchName || first.locationName || first.libraryName),
    callNumber: cleanText(record?.callNo || record?.callNumber || first.callNo || first.callNumber),
  };
}

function serviceUrlFrom(settings) {
  const candidate = settings?.serviceUrl || settings?.apiUrl || settings?.baseUrl
    || settings?.data?.serviceUrl || settings?.data?.apiUrl;
  if (!candidate) return DEFAULT_CLUSTER;
  try {
    const url = new URL(candidate);
    return ['http:', 'https:'].includes(url.protocol) ? url.toString().replace(/\/$/, '') : DEFAULT_CLUSTER;
  } catch {
    return DEFAULT_CLUSTER;
  }
}

async function bootstrapStrict(base, deadlineAt) {
  const baseHost = new URL(base).host;
  if (refusals.has(baseHost)) throw libsysError('CATALOG_PROVIDER_BLOCKED', 'LibSys access was refused');
  coolOff.assertOpen(baseHost);
  let settings = await getJson(`${base}/property-settings.json`, { deadlineAt, retries: 0 });
  if (!settings.ok || settings.unreadable) {
    if ([401, 403, 429].includes(settings.status)) {
      throw classifyHttpFailure(settings, settings.text, { host: baseHost, latch: refusals, coolOff, label: 'LibSys' });
    }
    settings = await getJson(`${base}/assets/property-settings.json`, { deadlineAt, retries: 0 });
  }
  const settingsFailure = classifyHttpFailure(settings, settings.text, { host: baseHost, latch: refusals, coolOff, label: 'LibSys' });
  if (settingsFailure) throw settingsFailure;
  if (settings.unreadable) throw libsysError('CATALOG_UNRECOGNIZED', 'LibSys settings were unreadable');
  const state = { token: null, locationId: null, cookies: cookiesFrom(settings.headers), serviceUrl: serviceUrlFrom(settings.json) };
  updateState(state, settings);
  const serviceHost = new URL(state.serviceUrl).host;
  if (refusals.has(serviceHost)) throw libsysError('CATALOG_PROVIDER_BLOCKED', 'LibSys service access was refused');
  coolOff.assertOpen(serviceHost);

  let response = await getJson(`${state.serviceUrl}/isLSDiscovery`, {
    deadlineAt,
    retries: 0,
    // LibSys uses this sentinel to issue the first anonymous rotating JWT;
    // omitting the header returns 401.
    headers: { ...headersFor(state), Authorization: state.token || 'Bearer null' },
  });
  updateState(state, response);
  let failure = classifyHttpFailure(response, response.text, { host: serviceHost, latch: refusals, coolOff, label: 'LibSys' });
  if (failure) throw failure;
  if (response.unreadable) throw libsysError('CATALOG_UNRECOGNIZED', 'LibSys discovery response was unreadable');

  response = await getJson(`${state.serviceUrl}/getLocationDetailByUrl`, {
    method: 'POST', deadlineAt, retries: 0, headers: headersFor(state, true), body: JSON.stringify({ portalUrl: base, urlType: 2 }),
  });
  updateState(state, response);
  failure = classifyHttpFailure(response, response.text, { host: serviceHost, latch: refusals, coolOff, label: 'LibSys' });
  if (failure) throw failure;
  if (response.unreadable) throw libsysError('CATALOG_UNRECOGNIZED', 'LibSys location response was unreadable');
  state.locationId = response.json?.locationId || response.json?.data?.locationId || response.json?.data?.id || null;
  if (state.locationId == null) throw libsysError('CATALOG_UNRECOGNIZED', 'LibSys did not return a location ID');

  response = await getJson(`${state.serviceUrl}/isLSDiscovery`, { deadlineAt, retries: 0, headers: headersFor(state) });
  updateState(state, response);
  failure = classifyHttpFailure(response, response.text, { host: serviceHost, latch: refusals, coolOff, label: 'LibSys' });
  if (failure) throw failure;
  if (response.unreadable) throw libsysError('CATALOG_UNRECOGNIZED', 'LibSys session response was unreadable');
  return state;
}

async function bootstrap(base, deadlineAt) {
  try { return await bootstrapStrict(base, deadlineAt); }
  catch { return null; }
}

function detailsPayload(record, state) {
  return {
    locationId: state.locationId,
    recordId: record.id || record.recordId || record.bibId || record.controlNo,
    ...(record.id ? { id: record.id } : {}),
  };
}

async function performCheck(base, isbn, deadlineAt, retry = true) {
  let state = stateCache.get(base);
  if (!state) {
    state = await bootstrap(base, deadlineAt);
    if (!state) return unknown();
    stateCache.set(base, state);
  }
  const search = await getJson(`${state.serviceUrl}/searchResult/`, {
    method: 'POST', deadlineAt, headers: headersFor(state, true),
    body: JSON.stringify({
      searchdata: isbn,
      db: '1',
      locationId: state.locationId,
      appliedFilters: { [state.locationId]: [state.locationId] },
      pageNo: '1',
      recPerPage: 10,
      sortByVal: 'Title',
      freshRequest: true,
    }),
  });
  updateState(state, search);
  if ((search.status === 401 || search.status === 403) && retry) {
    stateCache.delete(base);
    return performCheck(base, isbn, deadlineAt, false);
  }
  if (!search.ok || search.unreadable) return unknown();
  const record = verifyResult(search.json, isbn);
  if (!record) return notFound();

  let details = null;
  const recordId = record.id || record.recordId || record.bibId || record.controlNo;
  if (recordId != null) {
    const response = await getJson(`${state.serviceUrl}/details/`, {
      method: 'POST', deadlineAt, headers: headersFor(state, true), body: JSON.stringify(detailsPayload(record, state)),
    });
    updateState(state, response);
    if (response.ok && !response.unreadable) details = response.json;
  }
  const parsed = parseLibsysAvailability(record, details);
  const rawUrl = record.url || record.recordUrl || record.detailsUrl;
  let url = null;
  try { if (rawUrl) url = new URL(rawUrl, `${base}/`).toString(); } catch { /* ignored */ }
  if (!parsed.recognized) return unknown({ branch: parsed.branch, callNumber: parsed.callNumber, url, metadataId: recordId });
  return normalizeAvailability({
    status: parsed.availableCopies > 0 ? 'available' : 'checked_out',
    branch: parsed.branch,
    copies: parsed.copies,
    availableCopies: parsed.availableCopies,
    heldCopies: 0,
    callNumber: parsed.callNumber,
    url,
    catalogLinkKind: 'record',
    metadataId: recordId,
  });
}

async function performKeywordSearch(base, term, deadlineAt, retry = true) {
  let state = stateCache.get(base);
  if (!state) {
    state = await bootstrapStrict(base, deadlineAt);
    stateCache.set(base, state);
  }
  const serviceHost = new URL(state.serviceUrl).host;
  if (refusals.has(serviceHost)) throw libsysError('CATALOG_PROVIDER_BLOCKED', 'LibSys service access was refused');
  coolOff.assertOpen(serviceHost);

  const search = await getJson(`${state.serviceUrl}/searchResult/`, {
    method: 'POST', deadlineAt, retries: 0, headers: headersFor(state, true),
    body: JSON.stringify({
      searchdata: term,
      db: '1',
      locationId: state.locationId,
      appliedFilters: {},
      pageNo: '1',
      recPerPage: 20,
      sortByVal: 'Title',
      freshRequest: true,
    }),
  });
  updateState(state, search);
  if ((search.status === 401 || search.status === 403) && retry) {
    stateCache.delete(base);
    return performKeywordSearch(base, term, deadlineAt, false);
  }
  const failure = classifyHttpFailure(search, search.text, { host: serviceHost, latch: refusals, coolOff, label: 'LibSys' });
  if (failure) throw failure;
  if (search.unreadable) throw libsysError('CATALOG_UNRECOGNIZED', 'LibSys search response was unreadable JSON');
  return parseLibsysSearch(search.json, base);
}

// The one library search (libraryBookSearch.js): keyword search against the
// LibSys SPA JSON `/searchResult/` endpoint, scoped to this library's
// `locationId`. Never caches book-level answers when catalog policy forbids it.
export async function librarySearch(library, term) {
  const base = configuredBase(library);
  const cleaned = sanitizeCatalogTerm(term);
  if (!cleaned) throw libsysError('CATALOG_QUERY_UNSUPPORTED', 'Nothing to search for');
  const deadlineAt = operationDeadline();
  const key = `libsys:rows:${library.id || library.slug || base}:${cleaned.toLowerCase()}`;
  return cachedTask(key, () => enqueueTask(`libsys:${base}`, () => performKeywordSearch(base, cleaned, deadlineAt), { deadlineAt }),
    { deadlineAt, shouldCache: () => storesAvailability(library?.id) });
}

export async function checkAvailability(library, isbn) {
  const base = library.baseUrl.replace(/\/$/, '');
  const deadlineAt = operationDeadline();
  const key = `availability:libsys:${library.slug || base}:${isbn}`;
  try {
    return await cachedTask(key, () => enqueueTask(`libsys:${base}`, () => performCheck(base, isbn, deadlineAt), { deadlineAt }),
      { deadlineAt, shouldCache: (value) => value.status !== 'unknown' && storesAvailability(library?.id) });
  } catch (err) {
    console.error('LibSys availability check failed:', err.message);
    return unknown();
  }
}

export function clearLibsysCache() {
  stateCache.clear();
  refusals.clear();
  coolOff.clear();
}

export { cookiesFrom, tokenFromResponse };
