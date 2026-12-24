import { readFileSync } from 'node:fs';
import { validateAndNormalize } from '../isbn.js';
import { catalogError } from './catalogMarkup.js';

export const ACADEMIC_CONFIGS = JSON.parse(readFileSync(new URL('./discoveryAcademicConfigs.json', import.meta.url), 'utf8'));

export function academicConfig(library) {
  const c = Object.hasOwn(ACADEMIC_CONFIGS, library?.academicCatalogId) ? ACADEMIC_CONFIGS[library.academicCatalogId] : null;
  if (!c) throw catalogError('Unknown approved academic catalog', 'CATALOG_CONFIGURATION_REQUIRED');
  if (c.externalOnly) throw catalogError('This catalog requires external search', 'CATALOG_UNSUPPORTED');
  return c;
}

export function handoffFor(c, book) {
  const exact = validateAndNormalize(book?.isbn13);
  const title = typeof book?.title === 'string' && !/^ISBN\s+\d/i.test(book.title) ? book.title.trim() : '';
  let u;
  if (c.kind === 'libaitech' && title) { u = new URL(c.url); u.search = new URLSearchParams({ search_in: '1', q: title.slice(0, 500), search_type: '1' }); }
  if (c.kind === 'libsoft' && title) { u = new URL('/qs.php', c.url); u.search = new URLSearchParams({ data: title.slice(0, 500), select: '10' }); }
  if (c.kind === 'iust' && (exact || title)) { u = new URL('/result.aspx', c.url); u.search = new URLSearchParams({ cmbval: exact ? 'ISBN/ISSN' : 'Title', search: exact || title.slice(0, 500), RDB: 'Contains', Typemate: 'All', colltype: 'All' }); }
  return { catalogUrl: u?.toString() || c.url, catalogLinkKind: u ? 'search' : 'catalog' };
}

export function academicCatalogHandoff(library, book) {
  return handoffFor(academicConfig(library), book);
}
