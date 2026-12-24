// US library pages (owner decisions, 23 November 2026), built by
// tools/seo/build-pages.mjs: one page per offered US library of a catalog
// family with pages (PAGE_PLATFORMS: BiblioCommons, TLC, Koha, Aspen Discovery, Polaris PowerPAC, Apollo,
// Evergreen (the Georgia PINES systems);
// shared/seo-us-libraries.json, written by tools/seo/us-pages.mjs), with the
// directory's facts and ten popular US books, a mix of its own from the US
// list (shared/us-book-pool.json, bookMix), that a
// reader can check at that library, live, on a tap (/library-check.js,
// tools/seo/library-check-script.mjs). Nothing is checked in advance, on any
// US page (USA plan, section 9): BiblioCommons' terms forbid automated
// collection and TLC's, ByWater's and Aspen's are unread, so none of their availability
// is ever stored (server/data/catalog-policies.json); of the Polaris libraries
// only Denver, Fairfax and Riverside allow storing, and Apollo (Biblionix) does; their pages check on a tap too. Georgia PINES's terms are unread, so it is live-only. The books are popular books to check,
// never books known to be there: the pages make no found claim, and no
// structured data lists them. California was first; every state follows the
// same rule.
import { createHash } from 'node:crypto';
import { coverUrl, libraryBookPath, placeOf, localityOf, fit, TITLE_MAX, DESCRIPTION_MAX } from './shelf-pages.mjs';

// The books on each page: ten of the US list, chosen per library (bookMix).
export const CHECK_BOOKS = 10;
// The US list's groups. Every page has at least one of each, where the list
// has one (owner, 24 November 2026: "Vary per library", with a spread of
// groups on every page), and at most GROUP_MOST of one.
export const BOOK_GROUPS = Object.freeze(['classic', 'fiction', 'nonfiction', 'children', 'ya', 'spanish']);
export const GROUP_MOST = 3;

/** The US list's books a page can show: an Open Library work with a cover. */
export function checkBooks(pool) {
  return (pool?.books || []).filter(book => WORK.test(book.bookKey || '') && /^\d+$/.test(book.coverId || ''));
}
const authorKey = name => String(name || '').normalize('NFKD').replace(/\p{M}+/gu, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
// A book's place in a library's order: a hash of the library's ID and the
// book's work key, so the order is the same on every build and one library's
// order says nothing about another's.
const mixRank = (id, book) => createHash('sha256').update(`${id}\n${book.bookKey}`).digest('hex');

/**
 * A library's ten books (owner, 24 November 2026: "each page gets a stable mix
 * of 10 books from the US book list, chosen per library, so pages look less
 * alike"). The list in a seeded shuffle, the library's own order (mixRank):
 * first each group's first book in that order, then the next books in it,
 * at most GROUP_MOST of one group and one book per author; shown in that
 * order. It depends only on the library's ID and the list: the same library
 * always gets the same ten, and no other library's books change it. Adding
 * a book to the list changes only the pages where the new book ranks among
 * their ten. `groups` and `most` default to the US list's; the India pages
 * (tools/seo/india-pages.mjs) pass their own.
 */
export function bookMix(id, books, size = CHECK_BOOKS, { groups: spread = BOOK_GROUPS, most = GROUP_MOST } = {}) {
  if (!id) throw Error('bookMix needs a library ID');
  const order = books.map(book => ({ book, at: mixRank(id, book) })).sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0)).map(item => item.book);
  const chosen = new Set(), authors = new Set(), groups = new Map();
  const fits = (book, limit = most) => !chosen.has(book) && !authors.has(authorKey(book.author)) && (groups.get(book.group) || 0) < limit;
  const take = book => { chosen.add(book); authors.add(authorKey(book.author)); groups.set(book.group, (groups.get(book.group) || 0) + 1); };
  for (const group of spread) {
    const book = order.find(item => item.group === group && fits(item));
    if (book && chosen.size < size) take(book);
  }
  for (const book of order) if (chosen.size < size && fits(book)) take(book);
  // A short list fills the page without the group limit.
  for (const book of order) if (chosen.size < size && fits(book, Infinity)) take(book);
  return order.filter(book => chosen.has(book));
}

/**
 * A page's books as a short fingerprint (`mix` in shared/seo-us-libraries.json):
 * what the page shows of them (work key, title, author, cover), in order. When
 * it changes, the page changed, and tools/seo/us-pages.mjs dates it again.
 */
export function bookMixKey(books) {
  return createHash('sha256').update(JSON.stringify(books.map(book => [book.bookKey, book.title, book.author, book.coverId]))).digest('hex').slice(0, 12);
}
// The catalog families the pages cover: BiblioCommons, TLC (LS2 PAC,
// CARL.X CARL•Connect Discovery; USA plan step 3), Koha (the US Koha
// libraries, mostly at ByWater; step 4), Aspen Discovery (step 5), Polaris
// PowerPAC (step 6), Apollo (Biblionix; step 7) and Evergreen (the Georgia PINES member systems; step 8).
// Each answers one live search per tap (Polaris's is
// PowerPAC's own chain of plain requests, Apollo's its two, PINES's its search and the found records). "Check all 10" is offered only where the
// catalog sets no Crawl-delay (USA plan section 9): ByWater's
// Cloudflare-managed robots.txt sets none, nor does Biblionix's; Aspen's own file sets 20 s
// (Greenville, Metro OKC: `crawlDelaySeconds` on the entry) and gapines.org's 1 s (every PINES system), so those pages
// check one book per tap. A library on a front-page host gets its page only
// once it is offered, which waits on its host's front-page result
// (services/directory.js).
export const PAGE_PLATFORMS = Object.freeze(['bc', 'tlc', 'koha', 'aspen', 'polaris', 'apollo', 'evergreen']);
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const WORK = /^v1:openlibrary:OL\d+W$/;
const COUNT_NAMES = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten', 'Eleven', 'Twelve'];
const countName = count => COUNT_NAMES[count] || String(count);
const byName = (a, b) => a.library.name.localeCompare(b.library.name, 'en');

/** A state's anchor on /libraries: "us-california", "us-new-jersey". */
export const stateAnchor = state => 'us-' + String(state).normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
/** States in the order /libraries shows them: `first` in its order, then the others alphabetically. */
export function stateOrder(states, first = []) {
  const rank = state => (first.includes(state) ? first.indexOf(state) : first.length);
  return [...new Set(states)].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b, 'en'));
}
/**
 * The library as its page shows it: the directory's facts, with the city
 * from shared/seo-us-cities.json where that file has one (the system's city
 * in the IMLS survey; null shows the state only).
 */
export function withCity(library, correction) {
  if (!library || !correction) return library;
  return { ...library, city: correction.city ?? null };
}

/**
 * The pages: one per library in `pages.libraries` (shared/seo-us-libraries.json)
 * that is in the directory, a US library of a family with pages in the state the file
 * records, and checkable; a reviewed guide keeps its own slug and text and
 * gains the section. `pool` is the US list, from which each page shows its
 * own ten (bookMix); `cities` the city corrections. A page's date
 * (`lastmod`, the date its content last changed) is the newest of the page's
 * own `on` (added, its state changed, or its ten books changed: its `mix` is
 * checked against its books here), its city correction's `on`, and the `on`
 * of the pages its "More libraries" links show.
 */
export function checkPublication({ entries, toPublic, manifest, pages, pool, removed = [], cities = {} }) {
  if (!DATE.test(pool?.updatedOn || '')) throw Error('The US list needs updatedOn (YYYY-MM-DD)');
  const books = checkBooks(pool);
  if (books.length < CHECK_BOOKS) throw Error('The US list needs ten books with a work key and a cover');
  const byId = new Map(entries.map(entry => [entry.id, entry]));
  const guides = new Map(manifest.map(item => [item.id, item]));
  const out = new Set([...removed, ...(pages.leftOut || []).map(item => item.id)]);
  const slugs = new Set(), ids = new Set();
  const libraries = [];
  for (const { id, slug: given, state, on, mix } of pages.libraries || []) {
    if (ids.has(id) || out.has(id)) throw Error('A US page is listed twice or also left out: ' + id);
    ids.add(id);
    const entry = byId.get(id);
    if (!entry) continue;
    if (entry.country !== 'US' || !PAGE_PLATFORMS.includes(entry.platform)) throw Error('Not a US library of a family with pages: ' + id);
    if (!state || entry.region !== state) throw Error(`Not a ${state || 'listed'} library: ${id} (run node tools/seo/us-pages.mjs)`);
    if (!DATE.test(on || '')) throw Error('A US page needs the date it changed (on): ' + id);
    const guide = guides.get(id) || null;
    const slug = guide ? guide.slug : given;
    if (!SLUG.test(slug || '')) throw Error('Invalid library slug: ' + id);
    if (slugs.has(slug)) throw Error('Library slug collision: ' + slug);
    slugs.add(slug);
    const correction = cities[id] || null;
    if (correction && !DATE.test(correction.on || '')) throw Error('A city correction needs its date (on): ' + id);
    // The page's date covers its books only while its fingerprint is theirs.
    const own = bookMix(id, books);
    if (mix !== bookMixKey(own)) throw Error(`A US page's books changed since its date: ${id} (run node tools/seo/us-pages.mjs)`);
    const library = withCity(toPublic(entry), correction);
    if (!library?.capabilities?.publicAvailability || !library.selectionPath) continue;
    libraries.push({ id, slug, path: '/libraries/' + slug, guide, library, books: own, on, cityOn: correction?.on || null,
      checkAll: !(Number(entry.crawlDelaySeconds) > 0) });
  }
  for (const row of libraries) {
    row.related = sameStatePages(row, libraries);
    row.lastmod = [row.on, row.cityOn, ...row.related.map(other => other.on)].filter(Boolean).sort().at(-1);
  }
  const states = stateOrder(libraries.map(row => row.library.region), pages.firstStates || [])
    .map(state => ({ state, anchor: stateAnchor(state), libraries: libraries.filter(row => row.library.region === state).sort(byName) }));
  return { libraries, books, states, date: libraries.map(row => row.lastmod).sort().at(-1) || null };
}

// High-CTR US title: "<Library>, <City>: Catalog & Book Search" (unless the name already includes the city).
export function checkTitle(library) {
  const city = library.city && !library.name.toLowerCase().includes(library.city.toLowerCase()) ? `${library.name}, ${library.city}` : library.name;
  return fit([
    `${city}: Catalog & Book Search`,
    `${city}: Book Search`,
    `${library.name}: Catalog & Book Search`,
    `${library.name}: Book Search`,
    city,
    library.name,
  ], TITLE_MAX);
}
const the = library => (/^the\s/i.test(library.name) ? '' : 'the ');
/** The generated summary for a page without a reviewed guide: facts only. */
export function checkSummary(library) {
  const place = placeOf(library);
  return `${library.name}${place ? ` in ${place}` : ''}: search its catalog for any book, or tap popular books below to check live. Free, independent, no sign-up needed.`;
}
export function checkDescription(library) {
  const place = placeOf(library), at = place ? ` (${place})` : '';
  return fit([
    `Check if ${the(library)}${library.name}${at} has your book. Free online catalog search by title, author, or ISBN — check popular books live when you tap.`,
    `Check if ${the(library)}${library.name}${at} has your book. Free online catalog search — check popular books live when you tap.`,
    `${library.name}${at}: free catalog and book search. Check popular books live when you tap.`,
    `${library.name}: free catalog and book search, live when you tap.`,
  ], DESCRIPTION_MAX);
}

// What a page says when its library's catalog does not let the app check
// (English only, as the rest of the section). An Indian page spells it
// "catalogue", through the page's own catalogueSpelling (build-pages.mjs).
// What the page's words about tapping "Check" become, in place, when the
// page gives way to its links (`data-off` on each `data-check-intro`; the
// script swaps the words and hides nothing, so no book moves). About as long
// as the words they replace.
export const OFF_WORDS = Object.freeze({
  intro: 'MyBookshelf can’t check this library’s catalog for you right now, so each book has a link to search the library’s own catalog yourself. Nothing was checked for this page.',
  note: 'The link searches the library’s own catalog for the book’s title, so a result can be another edition. A catalog listing is not a copy count, a due date or a shelf location.',
  canCheck: 'MyBookshelf can’t check this library’s catalog for you right now. Use the link under each book on this page to search the library’s own catalog.',
});
export const CHECK_OFF_NOTE = 'We can’t check this library’s catalog for you right now. Use the link under each book.';
export const OWN_SEARCH_TEXT = 'Search for this book in the library’s catalog ↗';
export const OWN_CATALOG_TEXT = 'Open the library’s catalog ↗';
const webUrl = value => {
  try {
    const url = new URL(String(value));
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password ? url : null;
  } catch { return null; }
};

/**
 * A row's link to the library's own catalog: `{ href, search }`. `href` is the
 * catalog's front page (the library's own catalog address, or the handoff's
 * own page of that catalog where it has no search: an e-Granthalaya member's
 * page); `search` a search for this book, or null where the catalog has no
 * address for one. Null for a library with no catalog address. The handoff's
 * link is used only on the origin of the library's own catalog address.
 */
export function ownCatalogLink(row, book, ownSearch = null) {
  const home = webUrl(row?.library?.catalogUrl);
  if (!home) return null;
  const handoff = typeof ownSearch === 'function' ? ownSearch(row, book) : null;
  const url = webUrl(handoff?.catalogUrl);
  // A search kept in the address's fragment cannot be carried without it: the front page.
  if (!url || url.origin !== home.origin || (handoff.catalogLinkKind === 'search' && url.hash)) return { href: home.href, search: null };
  return handoff.catalogLinkKind === 'search' ? { href: home.href, search: url.pathname.slice(1) + url.search } : { href: url.href, search: null };
}

/**
 * HTML of the "Popular books" section. Each row: the cover, title and
 * author, a "Check at <library>" button (hidden until the script runs, so
 * nothing is offered that cannot work) and a plain link that opens the book
 * in the app with this library chosen, where the check runs. The answer
 * goes in the row's answer box, empty until a tap. `stored`: whether the
 * catalog's answers may be kept (catalog-store/policy.js); when not, the
 * section says no answer is kept. A catalog with a Crawl-delay
 * (`row.checkAll` false) gets no "Check all" button. `audience` and `heading`
 * say whose list the books come from (the India pages: "widely read in
 * India"); `bookPath(bookKey)` gives a book's own /books page, if it has one,
 * and its title links there.
 *
 * Each row also carries a link to the library's own catalog, hidden like the
 * button (`data-own-search`), and the section a note (`data-check-off`): the
 * script shows them, and hides the buttons, when this library's catalog does
 * not let the app check (GET /api/v2/libraries/check-status, or the first
 * such answer on the page), so a reader is never left with buttons that
 * cannot work. `ownSearch(row, book)` gives the link (build-pages.mjs: the
 * app's own handoff, server/public-v2/catalog-handoff.js, for the book's
 * title and author, never an ISBN): a search for the book where the catalog
 * has an address for one, else its front page. Only a link on the library's
 * own catalog origin is used; any other falls back to the catalog's front
 * page (ownCatalogLink).
 *
 * The link's `href` is always the catalog's front page: no page links a
 * search address (no search text in any link, so no crawler is sent to
 * search a library's catalog). The search for the book is the value of its
 * `data-own-search` attribute, which the script makes the link's address
 * only when it shows the link to a reader (empty where the catalog has no
 * search address: the link stays "Open the library's catalog"). It holds
 * the search's path and query only, never a whole address.
 *
 * The note comes after the list, so showing it moves no book. When the page
 * gives way to its links, the script also changes the words about tapping
 * "Check" in place (each `data-check-intro` to its `data-off`; "They are
 * books to check, not books known to be in..." stays), makes the heading
 * `data-check-heading` and "search this library's catalog", and makes each
 * row's link to the app "Save to your shelf". `data-own-search` has no
 * leading slash and no fragment.
 */
export function checkSection(row, { escape, stored = false, audience = 'popular in US public libraries', heading = 'Popular books', bookPath = () => null, ownSearch = null }) {
  const l = row.library;
  const items = row.books.map(book => {
    const title = escape(book.title), page = bookPath(book.bookKey);
    const own = ownCatalogLink(row, book, ownSearch);
    return `<li class="check-book" data-book-key="${escape(book.bookKey)}" data-title="${title}"><img class="cover" src="${escape(coverUrl(book.coverId))}" alt="" width="72" height="108" loading="lazy" decoding="async"><div class="check-body"><p class="shelf-title">${page ? `<a href="${escape(page)}">${title}</a>` : title}</p><p class="shelf-author">${escape(book.author)}</p><div class="check-actions"><button type="button" class="button button-secondary" data-check hidden>Check<span class="sr-only">: ${title} at ${escape(l.name)}</span></button>${own ? `<a class="check-own" data-own-search="${escape(own.search || '')}" href="${escape(own.href)}" rel="nofollow" hidden>${OWN_CATALOG_TEXT}<span class="sr-only">: ${title}</span></a>` : ''}<a href="${escape(libraryBookPath(l.selectionPath, book.bookKey))}" rel="nofollow">Check in the app<span class="sr-only">: ${title}</span>&nbsp;→</a></div><div class="check-answer" data-check-answer aria-live="polite"></div></div></li>`;
  }).join('');
  return `<section class="check-section" id="popular-books" aria-labelledby="check-heading" data-library-check data-library-id="${escape(row.id)}" data-library-country="${escape(l.country)}" data-check-heading="${escape(heading)}"><h2 id="check-heading">${escape(heading)}: check this library’s catalog</h2><p>${countName(row.books.length)} books that are ${escape(audience)}. They are books to check, not books known to be in ${escape(l.name)}. <span data-check-intro data-off="${escape(OFF_WORDS.intro)}">When you tap “Check”, MyBookshelf searches the library’s own catalog for that book once, right then. Nothing is checked before you tap${stored ? '' : ', and no answer is kept'}.</span></p>${row.checkAll === false ? '' : `<div class="check-all"><button type="button" class="button" data-check-all hidden>Check all ${row.books.length}</button><span class="note" data-check-progress></span></div>`}<ul class="check-list">${items}</ul><p class="note check-off" data-check-off hidden><span data-nosnippet>${CHECK_OFF_NOTE}</span></p><p class="note"><span data-check-intro data-off="${escape(OFF_WORDS.note)}">The check looks for the book’s title in the catalog, so a find can be another edition. A catalog listing is not a copy count, a due date or a shelf location. If the catalog doesn’t answer, MyBookshelf says it couldn’t check, never that the book isn’t there.</span> Covers from Open Library.</p></section>`;
}

/** Other pages in the same state, for a page's "More libraries" links (by name, at most eight). */
export function sameStatePages(row, rows, limit = 8) {
  return rows.filter(other => other.id !== row.id && other.library.region === row.library.region).sort(byName).slice(0, limit);
}

export { localityOf };
