// One public page per Indian state, and the India hub at /libraries/india
// that lists them (tools/seo/build-pages.mjs). A state page lists every
// published Indian library page in that state (reviewed guides and shelves),
// each with its town and the number of books found in its catalog, so a
// reader who searches for their state's library catalogues lands on one list.
// A state gets a page only when it has at least one published library page.
// Every fact comes from the library pages' own data; nothing is checked here.
import { fit, localityOf, indiaLinkText, TITLE_MAX, DESCRIPTION_MAX } from './shelf-pages.mjs';

/** "Tamil Nadu" -> "tamil-nadu" (accents dropped, any other mark a hyphen). */
export const stateSlug = state => String(state).normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
/** The state page's address: /libraries/<state>-libraries. */
export const statePath = state => `/libraries/${stateSlug(state)}-libraries`;

/**
 * The state pages from the published Indian library pages. `items`: rows of
 * { path, library, found, lastmod } (`found`: books on the library's shelf,
 * or 0 for a guide without one). `taken`: every library page's path; a state
 * page never takes one (the build stops instead).
 */
export function indiaStatePages(items, taken = []) {
  const used = new Set(taken);
  if (used.has(INDIA_HUB_PATH)) throw Error('India hub slug collision: ' + INDIA_HUB_PATH);
  used.add(INDIA_HUB_PATH);
  const groups = Map.groupBy(items.filter(item => item.library.country === 'IN' && item.library.region), item => item.library.region);
  const pages = [...groups.entries()].sort(([a], [b]) => a.localeCompare(b, 'en')).map(([state, libraries]) => {
    const path = statePath(state);
    if (!stateSlug(state) || used.has(path)) throw Error('State page slug collision: ' + path);
    used.add(path);
    const sorted = [...libraries].sort((a, b) => a.library.name.localeCompare(b.library.name, 'en'));
    return { state, path, libraries: sorted, lastmod: sorted.map(item => item.lastmod).filter(Boolean).sort().at(-1) || null };
  });
  return { pages, byState: new Map(pages.map(page => [page.state, page])) };
}

const libraryCount = count => `${count} ${count === 1 ? 'library' : 'libraries'}`;
const bookCount = count => `${count} ${count === 1 ? 'book' : 'books'}`;

export const stateTitle = state => fit([`Library catalogues in ${state} — check a book free`, `Library catalogues in ${state}`], TITLE_MAX);
export function stateDescription(page) {
  const n = page.libraries.length;
  const ask = n === 1 ? `See if ${page.libraries[0].library.name} in ${page.state} has your book.` : `See which of ${n} libraries in ${page.state} have your book.`;
  const where = n === 1 ? 'the library’s' : 'each library’s';
  return fit([`${ask} MyBookshelf searches ${where} own online catalogue (OPAC). Free, no account needed.`,
    `${ask} MyBookshelf searches ${where} online catalogue (OPAC), free.`,
    `Library catalogues in ${page.state}: see if a library has your book. Free, no account needed.`], DESCRIPTION_MAX);
}

// What the state's library pages show: found books, or (the India tap-to-check
// pages, kind 'tap') widely read books to check on a tap, never a found claim.
const pagesSay = libraries => {
  const taps = libraries.filter(item => item.kind === 'tap').length;
  if (!taps) return 'Each library page shows books MyBookshelf found in that library’s catalogue, with the date of the check.';
  if (taps === libraries.length) return `${libraries.length === 1 ? 'The library’s page lets' : 'Each library page lets'} you check widely read books in its catalogue with one tap.`;
  return 'Each library page either shows books MyBookshelf found in that library’s catalogue, with the date of the check, or lets you check widely read books in its catalogue with one tap.';
};
/** The page body. `escape` and `link` are the build's own. */
export function stateBody(page, { escape, link, others = [] }) {
  const n = page.libraries.length;
  const card = ({ path, library, found, kind }) => {
    const place = localityOf(library);
    return `<li>${place ? `<p class="eyebrow">${escape(place)}</p>` : ''}<h3>${link(path, indiaLinkText(library))}</h3>${found ? `<p>${escape(bookCount(found))} found in its catalogue</p>` : kind === 'guide' ? '<p>A guide to this library and its catalogue</p>' : '<p>Check a book in its catalogue</p>'}${library.selectionPath ? `<a href="${escape(library.selectionPath)}" rel="nofollow">Check a book here<span class="sr-only"> at ${escape(library.name)}</span>&nbsp;→</a>` : link(path, 'See this library →')}</li>`;
  };
  return indiaBreadcrumb({ area: page }, { escape, link })
    + `<p class="eyebrow">${escape(page.state)} · India · ${escape(libraryCount(n))}</p><h1>Library catalogues in ${escape(page.state)}</h1>`
    + `<p class="lede">Find out if a library in ${escape(page.state)} has the book you want, before you make the trip. Choose a library, find your book, and MyBookshelf searches that library’s own online catalogue (OPAC) for you. It’s free, with no account and no ads.</p>`
    + `<section aria-labelledby="state-libraries"><h2 id="state-libraries">${n === 1 ? 'The library' : `${n} libraries`} you can check in ${escape(page.state)}</h2><p>${pagesSay(page.libraries)} Tap “Check a book here” to look for the book you want.</p><ul class="library-grid">${page.libraries.map(card).join('')}</ul></section>`
    + `<section class="home-steps"><h2>How it works</h2><ol class="steps"><li><h3>Choose your library</h3><p>Pick one of the libraries above.</p></li><li><h3>Find a book</h3><p>Search by title, author or ISBN, or scan the barcode.</p></li><li><h3>See if it’s there</h3><p>Found, not found or couldn’t check, from the library’s own catalogue. Save books to your reading shelf for later.</p></li></ol></section>`
    + `<section class="trust"><h2>Don’t see your library?</h2><p>The app knows many more Indian libraries. Search for your town or your library’s name to find it.</p><a class="button" href="/app/libraries">Find my library</a><p>MyBookshelf is independent and is not operated by or affiliated with these libraries. Borrowing happens through the library.</p></section>`
    + (others.length ? `<section class="state-index"><h2>Libraries in other states</h2><ul class="state-list">${others.map(other => `<li>${link(other.path, other.state)} <small>· ${escape(libraryCount(other.libraries.length))}</small></li>`).join('')}</ul><p>${link(INDIA_HUB_PATH, 'All Indian states and well-known libraries →')}</p></section>` : `<p>${link(INDIA_HUB_PATH, 'All Indian states and well-known libraries →')}</p>`);
}

/** BreadcrumbList and ItemList structured data for the page. */
export function stateStructuredData(page, origin) {
  return [
    indiaBreadcrumbData({ area: page }, origin),
    { '@context': 'https://schema.org', '@type': 'ItemList', name: `Library catalogues in ${page.state}`, numberOfItems: page.libraries.length,
      itemListElement: page.libraries.map((item, i) => ({ '@type': 'ListItem', position: i + 1, name: item.library.name, url: origin + item.path })) },
  ];
}

// ---- The India hub, same-state links and the India sitemap (2 December 2026)
//
// Everything below works from one list of India page rows, so a new kind of
// India library page joins every one of them by adding its rows to that list:
// { id, path, library, found, lastmod, kind, summary? }, `kind` being 'guide'
// (a reviewed guide), 'shelf' (a page of found books) or any other kind (for
// example the tap-to-check pages, 'tap'), and `found` the books on its shelf.

/** The India hub: every state with a page, its libraries and the best-known ones. */
export const INDIA_HUB_PATH = '/libraries/india';

/**
 * Each state's and union territory's land neighbours (shared land borders),
 * for same-state links when a state has fewer than six other library pages.
 * Island territories have none.
 */
export const NEIGHBOURS = {
  'Andaman and Nicobar Islands': [],
  'Andhra Pradesh': ['Telangana', 'Karnataka', 'Tamil Nadu', 'Odisha', 'Chhattisgarh', 'Puducherry'],
  'Arunachal Pradesh': ['Assam', 'Nagaland'],
  'Assam': ['Arunachal Pradesh', 'Nagaland', 'Manipur', 'Mizoram', 'Meghalaya', 'Tripura', 'West Bengal'],
  'Bihar': ['Uttar Pradesh', 'Jharkhand', 'West Bengal'],
  'Chandigarh': ['Punjab', 'Haryana'],
  'Chhattisgarh': ['Madhya Pradesh', 'Uttar Pradesh', 'Jharkhand', 'Odisha', 'Telangana', 'Andhra Pradesh', 'Maharashtra'],
  'Dadra and Nagar Haveli and Daman and Diu': ['Gujarat', 'Maharashtra'],
  'Delhi': ['Haryana', 'Uttar Pradesh'],
  'Goa': ['Maharashtra', 'Karnataka'],
  'Gujarat': ['Rajasthan', 'Madhya Pradesh', 'Maharashtra', 'Dadra and Nagar Haveli and Daman and Diu'],
  'Haryana': ['Punjab', 'Himachal Pradesh', 'Rajasthan', 'Uttar Pradesh', 'Delhi', 'Chandigarh'],
  'Himachal Pradesh': ['Jammu and Kashmir', 'Ladakh', 'Punjab', 'Haryana', 'Uttarakhand', 'Uttar Pradesh'],
  'Jammu and Kashmir': ['Ladakh', 'Himachal Pradesh', 'Punjab'],
  'Jharkhand': ['Bihar', 'West Bengal', 'Odisha', 'Chhattisgarh', 'Uttar Pradesh'],
  'Karnataka': ['Goa', 'Maharashtra', 'Telangana', 'Andhra Pradesh', 'Tamil Nadu', 'Kerala'],
  'Kerala': ['Karnataka', 'Tamil Nadu', 'Puducherry'],
  'Ladakh': ['Jammu and Kashmir', 'Himachal Pradesh'],
  'Lakshadweep': [],
  'Madhya Pradesh': ['Rajasthan', 'Uttar Pradesh', 'Chhattisgarh', 'Maharashtra', 'Gujarat'],
  'Maharashtra': ['Gujarat', 'Madhya Pradesh', 'Chhattisgarh', 'Telangana', 'Karnataka', 'Goa', 'Dadra and Nagar Haveli and Daman and Diu'],
  'Manipur': ['Nagaland', 'Assam', 'Mizoram'],
  'Meghalaya': ['Assam'],
  'Mizoram': ['Assam', 'Manipur', 'Tripura'],
  'Nagaland': ['Assam', 'Arunachal Pradesh', 'Manipur'],
  'Odisha': ['West Bengal', 'Jharkhand', 'Chhattisgarh', 'Andhra Pradesh'],
  'Puducherry': ['Tamil Nadu', 'Kerala', 'Andhra Pradesh'],
  'Punjab': ['Jammu and Kashmir', 'Himachal Pradesh', 'Haryana', 'Rajasthan', 'Chandigarh'],
  'Rajasthan': ['Punjab', 'Haryana', 'Uttar Pradesh', 'Madhya Pradesh', 'Gujarat'],
  'Sikkim': ['West Bengal'],
  'Tamil Nadu': ['Kerala', 'Karnataka', 'Andhra Pradesh', 'Puducherry'],
  'Telangana': ['Maharashtra', 'Chhattisgarh', 'Andhra Pradesh', 'Karnataka'],
  'Tripura': ['Assam', 'Mizoram'],
  'Uttar Pradesh': ['Uttarakhand', 'Himachal Pradesh', 'Haryana', 'Delhi', 'Rajasthan', 'Madhya Pradesh', 'Chhattisgarh', 'Jharkhand', 'Bihar'],
  'Uttarakhand': ['Himachal Pradesh', 'Uttar Pradesh'],
  'West Bengal': ['Sikkim', 'Assam', 'Bihar', 'Jharkhand', 'Odisha'],
};

/** Most books found first, then by name: a stable order for links. */
export const byFoundThenName = (a, b) => (b.found || 0) - (a.found || 0) || a.library.name.localeCompare(b.library.name, 'en');
/** Reviewed guides first (the best-known libraries), then by found books and name. */
const byBestKnown = (a, b) => (a.kind === 'guide' ? 0 : 1) - (b.kind === 'guide' ? 0 : 1) || byFoundThenName(a, b);

export const RELATED_MIN = 6, RELATED_MAX = 10;
/**
 * Links from an India library or guide page to other India library pages:
 * up to ten in its own state (most books found first, then by name). Only
 * when its state has fewer than six other pages, the rest up to six come
 * from neighbouring states, then from the best-known libraries elsewhere.
 */
export function relatedLibraries(row, items) {
  const others = items.filter(other => other.path !== row.path && other.library.country === 'IN');
  const region = row.library.region;
  const sameState = region ? others.filter(other => other.library.region === region).sort(byFoundThenName).slice(0, RELATED_MAX) : [];
  const need = Math.max(0, RELATED_MIN - sameState.length);
  const near = new Set(NEIGHBOURS[region] || []);
  const nearby = others.filter(other => near.has(other.library.region)).sort(byFoundThenName).slice(0, need);
  const used = new Set([...sameState, ...nearby].map(other => other.path));
  const national = others.filter(other => other.library.region !== region && !used.has(other.path)).sort(byBestKnown).slice(0, need - nearby.length);
  return { sameState, nearby, national };
}

/** The links block on an India library or guide page. `area`: its state page, if any. */
export function relatedHtml(row, related, { escape, link, area }) {
  const item = (other, withState) => `<a href="${escape(other.path)}">${escape(withState && other.library.region ? `${other.library.name} · ${other.library.region}` : other.library.name)}</a>`;
  const state = row.library.region;
  return `<div class="related-guides">`
    + (related.sameState.length ? `<h3>More libraries in ${escape(state)}</h3>${related.sameState.map(other => item(other, false)).join('')}` : '')
    + (related.nearby.length ? `<h3>Libraries in nearby states</h3>${related.nearby.map(other => item(other, true)).join('')}` : '')
    + (related.national.length ? `<h3>Well-known libraries elsewhere in India</h3>${related.national.map(other => item(other, true)).join('')}` : '')
    + (area && area.libraries.length > 1 ? link(area.path, `All ${libraryCount(area.libraries.length)} in ${area.state} →`) : '')
    + link(INDIA_HUB_PATH, 'Libraries in every Indian state →')
    + `</div>`;
}

/** The visible breadcrumb of an India page: Home / Libraries / India / <State> / <name>. */
export function indiaBreadcrumb({ area, name }, { escape, link }) {
  const parts = [link('/', 'Home'), link('/libraries', 'Libraries')];
  if (name || area) parts.push(link(INDIA_HUB_PATH, 'India'));
  if (area && name) parts.push(link(area.path, area.state));
  parts.push(`<span>${escape(name || (area ? area.state : 'India'))}</span>`);
  return `<nav class="breadcrumbs" aria-label="Breadcrumb">${parts.join(' / ')}</nav>`;
}
/** The same trail as BreadcrumbList data (starting at Libraries, as every page's does). */
export function indiaBreadcrumbData({ area, name, path }, origin) {
  const trail = [['Libraries', '/libraries'], ['India', INDIA_HUB_PATH]];
  if (area) trail.push([area.state, area.path]);
  if (name) trail.push([name, path]);
  const unique = trail.filter(([, at], i) => trail.findIndex(([, other]) => other === at) === i);
  return { '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: unique.map(([label, at], i) => ({ '@type': 'ListItem', position: i + 1, name: label, item: origin + at })) };
}

// The hub page's words.
export const indiaHubTitle = () => fit(['Library catalogues in India — check a book free', 'Library catalogues in India'], TITLE_MAX);
export function indiaHubDescription(hub) {
  const n = hub.items.length, s = hub.pages.length;
  return fit([`Check your library’s catalogue for any book, free. ${n} libraries in ${s} Indian states and union territories, each searched in its own online catalogue (OPAC).`,
    `Check your library’s catalogue for any book, free. ${n} libraries in ${s} Indian states and union territories.`,
    'Check your library’s catalogue for any book, free.'], DESCRIPTION_MAX);
}
/** The hub: `pages` (state pages), `items` (every India library page row), `featured` (best-known rows with a summary). */
export function indiaHubBody(hub, { escape, link }) {
  const n = hub.items.length, s = hub.pages.length;
  const card = row => `<li><p class="eyebrow">${escape([localityOf(row.library), row.library.region].filter(Boolean).join(' · '))}</p><h3>${link(row.path, indiaLinkText(row.library))}</h3>${row.summary ? `<p>${escape(row.summary)}</p>` : ''}${link(row.path, 'Explore this library →')}</li>`;
  return indiaBreadcrumb({}, { escape, link })
    + `<p class="eyebrow">Library catalogues in India · ${escape(libraryCount(n))}</p><h1>Check your library’s catalogue for any book, free</h1>`
    + `<p class="lede">Want to know if your library has a book before you make the trip? Choose your state and your library, then search for the book. MyBookshelf looks it up in that library’s own online catalogue (OPAC) and tells you whether it was found. No account, no ads.</p>`
    + `<section class="state-index" aria-labelledby="india-states"><h2 id="india-states">Choose your state <small>· ${escape(`${s} states and union territories`)}</small></h2><p>Each state page lists the libraries MyBookshelf can check there, with how many books were already found in each catalogue.</p><ul class="state-list">${hub.pages.map(page => `<li>${link(page.path, page.state)} <small>· ${escape(libraryCount(page.libraries.length))}</small></li>`).join('')}</ul></section>`
    + (hub.featured.length ? `<section aria-labelledby="india-featured"><h2 id="india-featured">Well-known libraries</h2><ul class="library-grid">${hub.featured.map(card).join('')}</ul></section>` : '')
    + `<section class="home-steps"><h2>How it works</h2><ol class="steps"><li><h3>Choose your library</h3><p>Pick your state, then your library.</p></li><li><h3>Find a book</h3><p>Search by title, author or ISBN, or scan the barcode.</p></li><li><h3>See if it’s there</h3><p>Found, not found or couldn’t check, from the library’s own catalogue. Save books to your reading shelf for later.</p></li></ol></section>`
    + `<section class="trust"><h2>Don’t see your library?</h2><p>The app knows many more Indian libraries. Search for your town or your library’s name to find it.</p><a class="button" href="/app/libraries">Find my library</a><p>MyBookshelf is independent and is not operated by or affiliated with these libraries. Borrowing happens through the library.</p></section>`;
}
export function indiaHubStructuredData(hub, origin) {
  return [indiaBreadcrumbData({}, origin),
    { '@context': 'https://schema.org', '@type': 'ItemList', name: 'Library catalogues in India by state', numberOfItems: hub.pages.length,
      itemListElement: hub.pages.map((page, i) => ({ '@type': 'ListItem', position: i + 1, name: page.state, url: origin + page.path })) }];
}

/** The India sitemap's addresses: the hub, the state pages, then every India library page. */
export const indiaSitemapPaths = (hub, items) => [INDIA_HUB_PATH, ...hub.pages.map(page => page.path), ...items.map(row => row.path)];
/** /sitemap-india.xml (or /sitemap-us.xml) from those addresses and the build's own dates (only pages that are indexed). */
export function indiaSitemap(paths, { indexed, lastmods, origin, escape }) {
  const listed = [...new Set(paths)].filter(path => indexed.has(path));
  return `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${listed.map(path => `<url><loc>${origin + escape(path)}</loc>${lastmods.has(path) ? `<lastmod>${lastmods.get(path)}</lastmod>` : ''}</url>`).join('')}</urlset>`;
}

// ---- The United States hub, state pages and US sitemap

export const US_HUB_PATH = '/libraries/us';
export const usStatePath = state => `/libraries/${stateSlug(state)}-libraries`;

export function usStatePages(items, taken = []) {
  const used = new Set(taken);
  if (used.has(US_HUB_PATH)) throw Error('US hub slug collision: ' + US_HUB_PATH);
  used.add(US_HUB_PATH);
  const groups = Map.groupBy(items.filter(item => item.library.country === 'US' && item.library.region), item => item.library.region);
  const pages = [...groups.entries()].sort(([a], [b]) => a.localeCompare(b, 'en')).map(([state, libraries]) => {
    const path = usStatePath(state);
    if (!stateSlug(state) || used.has(path)) throw Error('US state page slug collision: ' + path);
    used.add(path);
    const sorted = [...libraries].sort((a, b) => a.library.name.localeCompare(b.library.name, 'en'));
    return { state, path, libraries: sorted, lastmod: sorted.map(item => item.lastmod).filter(Boolean).sort().at(-1) || null };
  });
  return { pages, byState: new Map(pages.map(page => [page.state, page])) };
}

export const usStateTitle = state => fit([`Public library catalogs in ${state} — check a book free`, `Library catalogs in ${state} — book search`, `Library catalogs in ${state}`], TITLE_MAX);
export function usStateDescription(page) {
  const n = page.libraries.length;
  const ask = n === 1 ? `Check if ${page.libraries[0].library.name} in ${page.state} has your book.` : `Check which of ${n} public libraries in ${page.state} have your book.`;
  return fit([
    `${ask} Free online catalog search by title, author, or ISBN — no sign-up needed.`,
    `${ask} Free online catalog search — no sign-up needed.`,
    `Public library catalogs in ${page.state}: check if a library has your book. Free, no sign-up needed.`,
  ], DESCRIPTION_MAX);
}

/** The visible breadcrumb of a US page: Home / Libraries / United States / <State> / <name>. */
export function usBreadcrumb({ area, name }, { escape, link }) {
  const parts = [link('/', 'Home'), link('/libraries', 'Libraries')];
  if (name || area) parts.push(link(US_HUB_PATH, 'United States'));
  if (area && name) parts.push(link(area.path, area.state));
  parts.push(`<span>${escape(name || (area ? area.state : 'United States'))}</span>`);
  return `<nav class="breadcrumbs" aria-label="Breadcrumb">${parts.join(' / ')}</nav>`;
}
export function usBreadcrumbData({ area, name, path }, origin) {
  const trail = [['Libraries', '/libraries'], ['United States', US_HUB_PATH]];
  if (area) trail.push([area.state, area.path]);
  if (name) trail.push([name, path]);
  const unique = trail.filter(([, at], i) => trail.findIndex(([, other]) => other === at) === i);
  return { '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: unique.map(([label, at], i) => ({ '@type': 'ListItem', position: i + 1, name: label, item: origin + at })) };
}

export function usStateBody(page, { escape, link, others = [] }) {
  const n = page.libraries.length;
  const card = ({ path, library, kind }) => {
    const place = localityOf(library);
    return `<li>${place ? `<p class="eyebrow">${escape(place)}</p>` : ''}<h3>${link(path, library.name)}</h3><p>${kind === 'guide' ? 'Guide and live catalog check' : 'Live catalog search and popular books to check'}</p>${library.selectionPath ? `<a href="${escape(library.selectionPath)}" rel="nofollow">Check a book here<span class="sr-only"> at ${escape(library.name)}</span>&nbsp;→</a>` : link(path, 'See this library →')}</li>`;
  };
  return usBreadcrumb({ area: page }, { escape, link })
    + `<p class="eyebrow">${escape(page.state)} · United States · ${escape(libraryCount(n))}</p><h1>Public library catalogs in ${escape(page.state)}</h1>`
    + `<p class="lede">Check whether a public library in ${escape(page.state)} has the book you want before you visit or place a hold. Pick a library below to search its catalog live by title, author, or ISBN — free, independent, and no sign-up needed.</p>`
    + `<section aria-labelledby="state-libraries"><h2 id="state-libraries">${n === 1 ? 'The library' : `${n} libraries`} you can check in ${escape(page.state)}</h2><p>Each library page lets you search any book live or tap popular titles to check that library’s own catalog.</p><ul class="library-grid">${page.libraries.map(card).join('')}</ul></section>`
    + `<section class="home-steps"><h2>How it works</h2><ol class="steps"><li><h3>Choose your library</h3><p>Pick one of the libraries above.</p></li><li><h3>Find a book</h3><p>Search by title, author, or ISBN, or scan a barcode.</p></li><li><h3>See if it’s there</h3><p>Found, not found, or couldn’t check, live from the library’s own catalog. Save books to your reading shelf for later.</p></li></ol></section>`
    + `<section class="trust"><h2>Don’t see your library?</h2><p>The app searches even more US public libraries by city, ZIP, or library name.</p><a class="button" href="/app/libraries">Find my library</a><p>MyBookshelf is independent and is not operated by or affiliated with these libraries. Borrowing happens through the library.</p></section>`
    + (others.length ? `<section class="state-index"><h2>Libraries in other states</h2><ul class="state-list">${others.map(other => `<li>${link(other.path, other.state)} <small>· ${escape(libraryCount(other.libraries.length))}</small></li>`).join('')}</ul><p>${link(US_HUB_PATH, 'All US states and public libraries →')}</p></section>` : `<p>${link(US_HUB_PATH, 'All US states and public libraries →')}</p>`);
}

export function usStateStructuredData(page, origin) {
  return [
    usBreadcrumbData({ area: page }, origin),
    { '@context': 'https://schema.org', '@type': 'ItemList', name: `Public library catalogs in ${page.state}`, numberOfItems: page.libraries.length,
      itemListElement: page.libraries.map((item, i) => ({ '@type': 'ListItem', position: i + 1, name: item.library.name, url: origin + item.path })) },
  ];
}

const stateCountWords = count => `${count} ${count === 1 ? 'state' : 'states'}`;
export const usHubTitle = () => fit(['Public library catalogs in the US — check a book free', 'US public library catalogs — check a book free'], TITLE_MAX);
export function usHubDescription(hub) {
  const n = hub.items.length, s = hub.pages.length;
  return fit([
    `Check your US public library’s catalog for any book, free. ${n} libraries across ${stateCountWords(s)}, searched live by title, author, or ISBN. No sign-up needed.`,
    `Check your US public library’s catalog for any book, free. ${n} libraries across ${stateCountWords(s)}. No sign-up needed.`,
    'Check your US public library’s catalog for any book, free.',
  ], DESCRIPTION_MAX);
}
export function usHubBody(hub, { escape, link }) {
  const n = hub.items.length, s = hub.pages.length;
  const card = row => `<li><p class="eyebrow">${escape([localityOf(row.library), row.library.region].filter(Boolean).join(' · '))}</p><h3>${link(row.path, row.library.name)}</h3>${row.summary ? `<p>${escape(row.summary)}</p>` : ''}${link(row.path, 'Explore this library →')}</li>`;
  return usBreadcrumb({}, { escape, link })
    + `<p class="eyebrow">United States public libraries · ${escape(libraryCount(n))}</p><h1>Check your US library’s catalog for any book, free</h1>`
    + `<p class="lede">See if your local public library has a book before you visit or buy. Choose your state and library, then search live by title, author, or ISBN. Free, independent, with no account and no ads.</p>`
    + `<section class="state-index" aria-labelledby="us-states"><h2 id="us-states">Choose your state <small>· ${escape(stateCountWords(s))}</small></h2><p>Each state page lists every public library MyBookshelf can check live there.</p><ul class="state-list">${hub.pages.map(page => `<li>${link(page.path, page.state)} <small>· ${escape(libraryCount(page.libraries.length))}</small></li>`).join('')}</ul></section>`
    + (hub.featured.length ? `<section aria-labelledby="us-featured"><h2 id="us-featured">Featured US libraries</h2><ul class="library-grid">${hub.featured.map(card).join('')}</ul></section>` : '')
    + `<section class="home-steps"><h2>How it works</h2><ol class="steps"><li><h3>Choose your library</h3><p>Pick your state, then your local public library.</p></li><li><h3>Find a book</h3><p>Search by title, author, or ISBN, or scan the barcode.</p></li><li><h3>See if it’s there</h3><p>Found, not found, or couldn’t check, live from the library’s own catalog. Save books to your reading shelf for later.</p></li></ol></section>`
    + `<section class="trust"><h2>Don’t see your library?</h2><p>The app searches even more US public libraries by city or name.</p><a class="button" href="/app/libraries">Find my library</a><p>MyBookshelf is independent and is not operated by or affiliated with these libraries. Borrowing happens through the library.</p></section>`;
}
export function usHubStructuredData(hub, origin) {
  return [usBreadcrumbData({}, origin),
    { '@context': 'https://schema.org', '@type': 'ItemList', name: 'US public library catalogs by state', numberOfItems: hub.pages.length,
      itemListElement: hub.pages.map((page, i) => ({ '@type': 'ListItem', position: i + 1, name: page.state, url: origin + page.path })) }];
}
export const usSitemapPaths = (hub, items) => [US_HUB_PATH, ...hub.pages.map(page => page.path), ...items.map(row => row.path)];
