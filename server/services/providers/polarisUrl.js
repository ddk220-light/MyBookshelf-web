import { publicCatalogOrigin } from './publicCatalogOrigin.js';

export const SEARCH_TYPE = 'Keyword';
export const SEARCH_BY = 'KW';
export const FORMAT_LIMIT = 'TOM=*';
export const DEFAULT_CTX = '1.1033.0.0.1';
export const DEFAULT_PATH = '/polaris';
const PATHS = new Set(['', '/polaris']);
const CTX = /^\d{1,6}\.\d{4}\.\d{1,3}\.\d{1,3}\.\d{1,4}$/;

function catalogError(code, message) {
  return Object.assign(new Error(message), { code });
}

/** The catalog origin, path and context of a directory entry; throws when the entry is not usable. */
export function polarisSite(library) {
  const origin = publicCatalogOrigin(library);
  if (!origin) throw catalogError('CATALOG_CONFIGURATION_REQUIRED', 'The Polaris catalog address is not configured');
  const path = library.polarisPath ?? DEFAULT_PATH;
  if (!PATHS.has(path)) throw catalogError('CATALOG_CONFIGURATION_REQUIRED', 'Invalid Polaris catalog path');
  const ctx = library.polarisCtx ?? DEFAULT_CTX;
  if (!CTX.test(ctx)) throw catalogError('CATALOG_CONFIGURATION_REQUIRED', 'Invalid Polaris catalog context');
  return { origin: origin.origin, path, ctx };
}

export function searchTerm(term) {
  return String(term || '').replace(/[\\+!():^[\]"{}~*?|&/<>=#%;,]/g, ' ').replace(/(^|\s)-+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160);
}

/** The first request's address: a keyword search of every format, as the site's own search links make it. */
export function searchUrl(site, term) {
  const query = [`ctx=${site.ctx}`, `type=${SEARCH_TYPE}`, `term=${encodeURIComponent(searchTerm(term))}`, `by=${SEARCH_BY}`, 'sort=RELEVANCE',
    `limit=${FORMAT_LIMIT}`, 'query=', 'page=0'].join('&');
  return `${site.origin}${site.path}/search/searchresults.aspx?${query}`;
}
