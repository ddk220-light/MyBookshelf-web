import { academicCatalogHandoff } from '../services/providers/academicCatalogHandoff.js';
import { polarisSite, searchUrl as polarisSearchUrl, searchTerm as polarisSearchTerm } from '../services/providers/polarisUrl.js';

const mainTitle = (title) => String(title || '').split(/\s*[:/]\s*/)[0].trim();

function trustedCatalogUrl(entry, library) {
  const value = entry?.catalogUrl || library?.catalogUrl;
  if (!value) return null;
  try {
    const url = new URL(String(value));
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return null;
    return url;
  } catch {
    return null;
  }
}

function catalogQuery(book) {
  if (typeof book?.isbn13 === 'string' && /^\d{13}$/.test(book.isbn13)) return book.isbn13;
  const values = [book?.title, ...(Array.isArray(book?.authors) ? book.authors : [])]
    .filter((value) => typeof value === 'string' && value.trim())
    .map((value) => value.trim());
  const query = values.join(' ').replace(/\s+/g, ' ').trim();
  return query ? query.slice(0, 500) : null;
}

function searchUrl(platform, catalogUrl, query, hasIsbn, entry) {
  let url;
  switch (platform) {
    case 'bc':
    case 'bibliocommons':
      url = new URL('/search', catalogUrl);
      url.searchParams.set('query', query);
      url.searchParams.set('searchType', 'keyword');
      return url;
    case 'aspen':
      // Aspen's any-field index, as the app's own check searches (providers/aspen.js
      // SEARCH_INDEX; coordinator decision, 24 November 2026): an ISBN's digits or
      // the title and author alike.
      url = new URL('/Search/Results', catalogUrl);
      url.searchParams.set('lookfor', query);
      url.searchParams.set('searchIndex', 'Keyword');
      return url;
    case 'vufind':
      url = new URL(`${entry.baseUrl.replace(/\/$/, '')}/Search/Results`);
      url.searchParams.set('lookfor', query);
      url.searchParams.set('type', hasIsbn ? 'ISN' : 'Title');
      if (entry.vufindInstitution) url.searchParams.append('filter[]', `institution:"${entry.vufindInstitution}"`);
      if (entry.vufindBuilding) url.searchParams.append('filter[]', `building:"${entry.vufindBuilding}"`);
      return url;
    case 'koha':
      url = new URL('/cgi-bin/koha/opac-search.pl', catalogUrl);
      url.searchParams.set('idx', hasIsbn ? 'nb' : 'kw');
      url.searchParams.set('q', query);
      for (const key of entry.kohaSearchUnscoped ? [] : ['limit', 'branch_group_limit']) {
        const scope = catalogUrl.searchParams.get(key);
        if (scope?.startsWith('branch:')) url.searchParams.set(key, scope);
      }
      if (entry.kohaBranchCode && !entry.kohaSearchUnscoped) {
        url.searchParams.set(entry.kohaLegacyHoldings ? 'branch_group_limit' : 'limit', `branch:${entry.kohaBranchCode}`);
      }
      return url;
    case 'chamo':
      if (!hasIsbn) return null;
      url = new URL('/search/query', catalogUrl);
      url.searchParams.set('term_1', query);
      url.searchParams.set('field_1', 'isbn');
      url.searchParams.set('match_1', 'MUST');
      return url;
    default:
      return null;
  }
}

// A family name: the part before a comma ("Kalam, A. P. J. Abdul"), else the
// last word that is not a suffix ("Martin Luther King Jr." is King).
function surname(author) {
  const name = String(author || '').replace(/\([^)]*\)/g, ' ').trim();
  if (!name) return '';
  if (name.includes(',')) return name.split(',')[0].trim();
  const words = name.split(/\s+/).filter(word => !/^(?:jr|sr|ii|iii|iv|phd|md)\.?$/i.test(word));
  return words.at(-1) || '';
}

// Polaris PowerPAC: the keyword search the app's own check makes
// (providers/polaris.js searchUrl: the entry's origin, the path its pages link,
// '' or '/polaris', and its context), for the book's main title and its first
// author's family name, as plain words. Never an ISBN: a keyword index need
// not hold ISBNs (Fairfax's does not), so a title-less book gets the catalog's
// front page. The link is always on the entry's own catalog origin.
function polarisSearch(entry, catalogUrl, book) {
  const title = typeof book?.title === 'string' && !/^ISBN[\s:]*[\dXx-]+$/i.test(book.title.trim()) ? mainTitle(book.title) : '';
  const term = polarisSearchTerm([title, surname(Array.isArray(book?.authors) ? book.authors[0] : '')].join(' '));
  if (!polarisSearchTerm(title) || /^[\d\sXx-]+$/.test(term)) return null;
  try {
    const url = new URL(polarisSearchUrl(polarisSite(entry), term));
    return url.origin === catalogUrl.origin ? url : null;
  } catch {
    return null;
  }
}

// This builds a browser handoff from a trusted directory entry and a canonical
// book DTO. It never accepts a URL or a query from the browser request.
// Browser links do not grant provider access. Anonymous HTTP reads require a
// separately reviewed library/origin pair in the provider policy.
export function catalogHandoffFor({ entry, library, book } = {}) {
  entry = entry?.alternateCatalogs?.find(route => route.preferForLookup) || entry;
  const catalogUrl = trustedCatalogUrl(entry, library);
  if (!catalogUrl) return null;
  if (entry?.platform === 'discovery-academic') return academicCatalogHandoff(entry, book);
  if (entry?.platform === 'egranthalaya' && catalogUrl.origin === 'https://eg4.nic.in'
      && /^[A-Za-z0-9_]{1,48}$/.test(entry.egranthalayaCluster || '')
      && /^[A-Z0-9_]{1,32}$/.test(entry.egranthalayaLibraryCode || '')) {
    const member = new URL('/OPAC/Default.aspx', catalogUrl);
    member.searchParams.set('CL_NAME', entry.egranthalayaCluster);
    member.searchParams.set('LIB_CODE', entry.egranthalayaLibraryCode);
    return { catalogUrl: member.toString(), catalogLinkKind: 'catalog' };
  }
  if (entry?.platform === 'polaris') {
    const search = polarisSearch(entry, catalogUrl, book);
    return { catalogUrl: (search || catalogUrl).toString(), catalogLinkKind: search ? 'search' : 'catalog' };
  }
  // TLC and Apollo have no search address a browser can open (TLC's search is
  // a POST, Apollo's runs in its page's script): the catalog's front page.
  const query = catalogQuery(book);
  const search = query && entry?.publicCatalogApi !== 'iith-opac-v1'
    && searchUrl(entry?.platform, catalogUrl, query, Boolean(book?.isbn13), entry);
  return {
    catalogUrl: (search || catalogUrl).toString(),
    catalogLinkKind: search ? 'search' : 'catalog',
  };
}
