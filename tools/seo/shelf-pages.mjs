// Public library shelves and book pages (tools/seo/build-pages.mjs), from the
// checker's data (shared/seo-shelves.json, tools/seo/library-shelves.mjs).
// Every fact comes from the directory, the checker's record or Open Library
// as stored; a field the data lacks is left out.
import { MIN_SHELF, SHELF_SIZE, EXCLUDED_IDS, correctBookSlugs } from './shelves-core.mjs';
import { publicPlace, tidyAddress } from './public-place.mjs';

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const longDate = iso => { const [y, m, d] = iso.split('-').map(Number); return `${d} ${MONTHS[m - 1]} ${y}`; };
export const coverUrl = (id, size = 'M') => `https://covers.openlibrary.org/b/id/${encodeURIComponent(id)}-${size}.jpg`;
export const appBookPath = bookKey => '/app/books/' + encodeURIComponent(bookKey);
// The app's own library link (client SelectLibraryLink): choose the library,
// then open the book, which runs a fresh check there.
export const libraryBookPath = (selectionPath, bookKey) => `${selectionPath}?book=${encodeURIComponent(bookKey)}`;

/**
 * Which libraries get a shelf, and which books get a page.
 * `entries`: directory rows; `toPublic`: the public projection;
 * `manifest`: the reviewed guides; `shelves`: the checker's data;
 * `pool`: the book pool (its order is the shelf order); `removed`: IDs the
 * listed file removes. A library is published with at least five found books
 * that have Open Library details, a name and a state; a guide keeps its own
 * page and gains the shelf on the same terms.
 */
export function shelfPublication({ entries, toPublic, manifest, shelves, pool, removed = [], places }) {
  const out = new Set([...removed, ...EXCLUDED_IDS]);
  // Slugs from the earlier surname rule are corrected whichever checker saved
  // the file; titles are shown in title case (displayTitle).
  const stored = { ...(shelves.books || {}) };
  correctBookSlugs(stored);
  const bookDetails = Object.fromEntries(Object.entries(stored).map(([key, details]) => [key, { ...details, title: displayTitle(details.title) }]));
  const byId = new Map(entries.map(entry => [entry.id, entry]));
  const guides = new Map(manifest.map(item => [item.id, item]));
  const libraries = [];
  const slugs = new Set(manifest.map(item => item.slug));
  for (const [id, record] of Object.entries(shelves.libraries || {}).sort(([a], [b]) => (a < b ? -1 : 1))) {
    const entry = byId.get(id);
    if (!entry || entry.country !== 'IN' || out.has(id) || !entry.name || !entry.region) continue;
    const shelf = pool.filter(book => record.checks?.[book.bookKey]?.outcome === 'found' && bookDetails[book.bookKey])
      .slice(0, SHELF_SIZE).map(book => {
        const check = record.checks[book.bookKey];
        if (!DATE.test(check.on)) throw Error('Invalid check date: ' + id);
        return { bookKey: book.bookKey, details: bookDetails[book.bookKey], checkedOn: check.on };
      });
    if (shelf.length < MIN_SHELF) continue;
    const guide = guides.get(id) || null;
    const slug = guide ? guide.slug : record.slug;
    if (!SLUG.test(slug || '')) throw Error('Invalid library slug: ' + id);
    if (!guide) { if (slugs.has(slug)) throw Error('Library slug collision: ' + slug); slugs.add(slug); }
    const library = publicLibrary(toPublic(entry), entry, places);
    if (!library) continue;
    libraries.push({ id, slug, path: '/libraries/' + slug, guide, library, shelf,
      lastmod: shelf.map(item => item.checkedOn).sort().at(-1) });
  }
  const books = new Map();
  for (const row of libraries) for (const item of row.shelf) {
    const details = item.details;
    if (!books.has(item.bookKey)) {
      if (!SLUG.test(details.slug || '')) throw Error('Invalid book slug: ' + item.bookKey);
      books.set(item.bookKey, { bookKey: item.bookKey, details, path: '/books/' + details.slug, libraries: [] });
    }
    books.get(item.bookKey).libraries.push({ row, checkedOn: item.checkedOn });
  }
  const bookSlugs = new Set();
  for (const book of books.values()) {
    if (bookSlugs.has(book.details.slug)) throw Error('Book slug collision: ' + book.details.slug);
    bookSlugs.add(book.details.slug);
    book.libraries.sort((a, b) => (a.row.library.name < b.row.library.name ? -1 : 1));
    book.lastmod = book.libraries.map(item => item.checkedOn).sort().at(-1);
  }
  const bookList = [...books.values()].sort((a, b) => (a.details.title.toLowerCase() < b.details.title.toLowerCase() ? -1 : 1));
  return { libraries, books: bookList, bookByKey: books };
}

/**
 * The public projection of a library for these pages: the place shown comes
 * from the one place rule (public-place.mjs), and the published address has
 * its run-together parts separated. Libraries outside India are unchanged.
 */
export function publicLibrary(library, entry, places) {
  if (!library) return null;
  const out = { ...library };
  if (library.country === 'IN') {
    const place = publicPlace(library, entry, places);
    out.city = place.city || null;
    if (place.district) out.district = place.district; else delete out.district;
  }
  if (out.address) out.address = tidyAddress(out.address);
  return out;
}

// The library's place: its city, else its district, and its state (once:
// "Puducherry", not "Puducherry, Puducherry").
export const localityOf = library => library.city || (library.district ? `${library.district} district` : null);
export const placeOf = library => [...new Set([localityOf(library), library.region].filter(Boolean))].join(', ');

// Search results show about 60 characters of a title and 155 of a description.
export const TITLE_MAX = 60;
export const DESCRIPTION_MAX = 155;
/** The first option that fits, else the last (never cut mid-name). */
export const fit = (options, max) => options.find(text => text.length <= max) || options.at(-1);

// Words kept in lower case inside a title: articles, conjunctions and
// prepositions (the first and last word are always capitalised).
const MINOR = new Set(['a', 'an', 'the', 'and', 'but', 'or', 'nor', 'of', 'in', 'on', 'at', 'to', 'by', 'for', 'with', 'from', 'into']);
/**
 * Open Library's titles in title case for display: "Malgudi days" -> "Malgudi
 * Days", "The Home And The World" -> "The Home and the World". A lower-case
 * word gains a capital first letter; a minor word inside the title is lower
 * case. A word with other capitals ("ANSI", "IN", "iPhone") is never changed.
 */
export function displayTitle(title) {
  const words = String(title || '').split(' ');
  return words.map((word, i) => {
    const inside = i > 0 && i < words.length - 1;
    if (inside && MINOR.has(word.toLowerCase())) return /^\p{Lu}?\p{Ll}*$/u.test(word) ? word.toLowerCase() : word;
    return /^\p{Ll}[^\p{Lu}]*$/u.test(word) ? word.charAt(0).toUpperCase() + word.slice(1) : word;
  }).join(' ');
}

// The name and its city first (the city is added unless the name says it:
// "CPU Central Library Kota"), then "catalog".
const named = library => `${library.name}${library.city && !library.name.toLowerCase().includes(library.city.toLowerCase()) ? `, ${library.city}` : ''}`;
export const shelfTitle = library => fit([`${named(library)} — catalog and book search`, `${named(library)} — catalog and books`, `${named(library)} catalog`], TITLE_MAX);
export function shelfDescription(library, count) {
  const the = /^the\s/i.test(library.name) ? '' : 'the ', place = placeOf(library);
  const at = place ? ` (${place})` : '';
  return fit([
    `Search ${the}${library.name} catalog${at}: ${count} books found there, and a free book search that checks whether the library has a book.`,
    `Search ${the}${library.name} catalog${at}: ${count} books found there. Check any book for free.`,
    `${library.name}${at}: ${count} books found in its catalog. Check any book for free.`,
    `${library.name}: ${count} books found in its catalog. Check any book for free.`,
  ], DESCRIPTION_MAX);
}
// Indian library pages (final wording after five reviews, 4 December 2026;
// it replaces X003 on every generated page): the title, description, heading
// and "How to search" block name the library's catalogue, and say OPAC only
// where the page links to the library's own or shared catalogue.
// Five pages with search impressions keep the titles written for the words
// people search with; a reviewed guide keeps its X003 title (indiaGuideTitle).
export const INDIA_TITLE_OVERRIDES = {
  'anna-centenary-library': 'Anna Centenary Library, Chennai: Book Search',
  'kalaignar-centenary-library': 'Kalaignar Centenary Library, Madurai: Catalogue Search',
  'dattopant-thengadi-pustakalay': 'Dattopant Thengadi Pustakalay (Library), Rajkot: Book Search',
  'shree-chhatrapati-shivaji-maharajjee-pustakalay': 'Chhatrapati Shivaji Maharajjee Pustakalay (Library), Surat',
  'indian-institute-of-technology-mandi': 'IIT Mandi Library: Check If a Book Is There',
};
/** A reviewed guide's title, unchanged (X003): "<Library>, <City>: Check If a Book Is There", else "... Book Search". */
export const indiaGuideTitle = (library, slug) => INDIA_TITLE_OVERRIDES[slug] || fit([`${named(library)}: Check If a Book Is There`, `${named(library)}: Book Search`, `${library.name}: Book Search`], TITLE_MAX);

// Union catalogues: one catalogue that lists the books of many university
// libraries. It is not a university's own OPAC, so a page that links to one
// never says OPAC.
export const UNION_CATALOGUES = {
  'indcat.inflibnet.ac.in': { name: 'IndCat', what: 'the national union catalogue' },
  'kalnet.kshec.kerala.gov.in': { name: 'KALNET', what: 'Kerala’s union catalogue of academic libraries' },
};
const LIBRARY_WORD = /librar|pustakalay|granthalay|vachanalay/i;
const ACADEMIC_NAME = /universit|college|institute|\biit\b|\bnit\b|\biim\b|\biiit\b|school of|academy|vidyapeeth|mahavidyalaya|research/i;
const hostOf = url => { try { return new URL(url).host; } catch { return ''; } };
const IP_HOST = /^\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?$/;

/**
 * The class of every Indian library page, by path. `rows`: every Indian
 * library page ({ path, library }). `host` is 'union' for a union catalogue,
 * 'shared' when more than one page has the same catalogue address (an
 * e-Granthalaya cluster, for example), else 'own'. `opac` is true for an
 * academic library whose page links to its own or shared catalogue.
 */
export function indiaPageClasses(rows) {
  const uses = new Map();
  for (const row of rows) if (row.library.catalogUrl) uses.set(row.library.catalogUrl, (uses.get(row.library.catalogUrl) || 0) + 1);
  return new Map(rows.map(row => {
    const url = row.library.catalogUrl || '', catalogHost = hostOf(url), union = UNION_CATALOGUES[catalogHost] || null;
    const host = union ? 'union' : uses.get(url) > 1 ? 'shared' : 'own';
    const academic = ACADEMIC_NAME.test(row.library.name);
    return [row.path, { host, academic, opac: academic && host !== 'union', union, catalogHost, ip: IP_HOST.test(catalogHost) }];
  }));
}

/**
 * A library's name for these pages. `base` is the name with "Library" added
 * when it has no library word ("Goa University Library"); a place after the
 * last comma of such a name stays after it (`tail`: "Panaji"). `full` is both
 * ("Goa University Library, Panaji"), without a leading "The". `the` is
 * "the " when the directory's name starts with "The".
 */
export function indiaName(library) {
  const raw = String(library.name || '').trim().replace(/\s*,\s*/g, ', ');
  const the = /^the\s/i.test(raw) ? 'the ' : '', name = raw.replace(/^the\s+/i, '');
  if (LIBRARY_WORD.test(name)) return { name, base: name, tail: null, full: name, the };
  // The last comma outside brackets.
  const masked = name.replace(/\([^)]*\)/g, text => ' '.repeat(text.length)), at = masked.lastIndexOf(', ');
  const head = at > 0 ? name.slice(0, at) : null, tail = at > 0 ? name.slice(at + 2) : null;
  const place = head && ACADEMIC_NAME.test(head) && !/\band\b|&/i.test(masked.slice(at + 2)) && !ACADEMIC_NAME.test(masked.slice(at + 2));
  return place ? { name, base: `${head} Library`, tail, full: `${head} Library, ${tail}`, the } : { name, base: `${name} Library`, tail: null, full: `${name} Library`, the };
}
/** The town to add after the name: its city, else its district, unless the name already says it. */
function indiaPlace(library, n, { title = false } = {}) {
  if (n.tail) return null;
  const has = text => n.name.toLowerCase().includes(String(text).toLowerCase());
  if (library.city) return has(library.city) ? null : library.city;
  if (library.district) return has(library.district) ? null : `${library.district} ${title ? 'District' : 'district'}`;
  return null;
}
const GENERIC = /^(?:the\s+)?(?:(?:central|main|university|college|institute|district|public|city|state|general|reference)\s+)*library$/i;
const withoutBrackets = name => name.replace(/\s*\([^)]*\)/g, '').replace(/\s+,/g, ',').trim();
/** A name cut to `max` characters at a word (the last resort for a very long name): never mid-word, never ending on "of" or "and". */
function cutName(name, max) {
  const words = withoutBrackets(name).split(' ');
  while (words.length > 1 && (words.join(' ').length > max || MINOR.has(words.at(-1).toLowerCase()) || /^[-–—&]$/.test(words.at(-1)))) words.pop();
  return words.join(' ').replace(/[\s,;:.–—-]+$/, '');
}
/** The title options for one page, most complete first; every one fits TITLE_MAX. With `place`, each keeps the town. */
function indiaTitleOptions(library, cls, { place: keep = false } = {}) {
  const n = indiaName(library), place = indiaPlace(library, n, { title: true });
  const tails = cls.opac ? [': OPAC & Catalogue Search', ': OPAC Search', ': Book Search'] : [': Catalogue & Book Search', ': Book Search'];
  const options = [];
  if (keep) {
    if (place) options.push(...tails.map(tail => `${n.full}, ${place}${tail}`), `${n.name}, ${place}: Book Search`, `${cutName(n.name, TITLE_MAX - place.length - 15)}, ${place}: Book Search`, `${cutName(n.name, TITLE_MAX - place.length - 2)}, ${place}`);
    if (n.tail) options.push(...tails.map(tail => `${n.full}${tail}`));
  } else {
    const bare = withoutBrackets(n.name), parts = bare.split(', ');
    // "<Library>, <Town>" with the full words, then shorter words. A name that
    // already ends on its town keeps the town as long as it fits.
    if (place) options.push(`${n.full}, ${place}${tails[0]}`);
    options.push(`${n.full}${tails[0]}`);
    if (n.tail) options.push(...tails.slice(0, -1).map(tail => `${n.base}${tail}`));
    options.push(...tails.slice(1).map(tail => `${n.full}${tail}`), `${n.name}: Book Search`);
    if (n.tail) options.push(`${n.base}: Book Search`);
    // A long name: without its brackets, then the name alone, then its first parts, then cut at a word.
    options.push(`${bare}: Book Search`, n.full, n.base, n.name, bare);
    for (let count = parts.length - 1; count >= 1; count -= 1) { const text = parts.slice(0, count).join(', '); if (!GENERIC.test(text)) options.push(`${text}: Book Search`); }
    options.push(cutName(n.name, TITLE_MAX));
  }
  return options.filter(text => text.length <= TITLE_MAX);
}
/**
 * The title of every generated Indian library page, by path (at most
 * TITLE_MAX characters, never ending on a bare "OPAC", no two alike).
 * `rows`: { path, library }; `classes`: indiaPageClasses; `taken`: titles
 * other pages already have. Two pages that would share a title keep their
 * towns; the build stops if a title still repeats.
 */
export function indiaTitles(rows, classes, taken = []) {
  const slugOf = row => row.path.split('/').pop();
  const first = new Map(rows.map(row => [row.path, INDIA_TITLE_OVERRIDES[slugOf(row)] || indiaTitleOptions(row.library, classes.get(row.path))[0]]));
  const count = new Map();
  for (const title of [...taken, ...first.values()]) count.set(title, (count.get(title) || 0) + 1);
  const used = new Set([...taken, ...[...first.values()].filter(title => count.get(title) === 1)]);
  const out = new Map();
  for (const row of rows) {
    let title = first.get(row.path);
    if (count.get(title) > 1) {
      const cls = classes.get(row.path);
      title = [...indiaTitleOptions(row.library, cls, { place: true }), ...indiaTitleOptions(row.library, cls)].find(text => !used.has(text));
      if (!title) throw Error('No unique title for ' + row.path);
      used.add(title);
    }
    out.set(row.path, title);
  }
  return out;
}
/** One page's title on its own (tests and reports); indiaTitles also keeps titles apart. */
export const indiaTitle = (library, slug, cls) => INDIA_TITLE_OVERRIDES[slug] || indiaTitleOptions(library, cls)[0];

/** The search-result description: the same on shelf and tap pages, with no count of books. */
export function indiaDescription(library, cls) {
  const n = indiaName(library), place = indiaPlace(library, n);
  const by = library.capabilities?.isbnLookup === false ? 'by title or author' : 'by title, author or ISBN';
  const withLibrary = [...new Set([place ? `${n.the}${n.full}, ${place}` : null, `${n.the}${n.full}`].filter(Boolean))], names = [...new Set([...withLibrary, `${n.the}${n.name}`])];
  const long = cls.union
    ? name => `Check if ${name} has your book. Free search of ${cls.union.name}, the union catalogue that lists its books, ${by}. Not run by the library.`
    : name => `Check if ${name} has your book. Free search of its online catalogue${cls.opac ? ' (OPAC)' : ''} ${by}. Independent, not run by the library.`;
  const up = text => text.charAt(0).toUpperCase() + text.slice(1);
  return fit([
    ...withLibrary.map(long),
    ...withLibrary.map(name => (cls.union ? `Check if ${name} has your book. Free search of ${cls.union.name}, the union catalogue that lists its books. Not run by the library.`
      : `Check if ${name} has your book. Free ${cls.opac ? 'OPAC and catalogue' : 'catalogue'} search ${by}. Not run by the library.`)),
    ...(cls.union ? withLibrary.map(name => `Check if ${name} has your book. Free search of the ${cls.union.name} union catalogue. Not run by the library.`) : []),
    ...names.map(name => `Check if ${name} has your book. Free catalogue search by title or author. Not run by the library.`),
    ...names.map(name => `Check if ${name} has your book. Free catalogue search. Not run by the library.`),
    up(`${n.the}${n.name}: free catalogue search, not run by the library.`),
    `${cutName(n.name, DESCRIPTION_MAX - 53)}: free catalogue search, not run by the library.`,
  ], DESCRIPTION_MAX);
}
/** The page heading: "Search the <Library> catalogue for a book". */
export const indiaHeading = library => `Search the ${indiaName(library).full} catalogue for a book`;
/** The link text to a library page on a state page and the India hub. */
export const indiaLinkText = library => `${indiaName(library).full} catalogue`;
/**
 * The first words under the heading. "No account needed": the app's
 * /select/<slug> route and the check itself (POST /api/v2/availability, the
 * anonymous app) ask for no sign-in.
 */
export function indiaLede(library, cls) {
  const n = indiaName(library), by = library.capabilities?.isbnLookup === false ? 'by title or author' : 'by title, author or ISBN';
  const checks = cls.union ? `checks ${cls.union.name}, the union catalogue that lists its books,` : `checks the library’s online catalogue${cls.opac ? ' (OPAC)' : ''}`;
  return `Looking for a book at ${n.the}${n.full}? MyBookshelf ${checks} for you ${by}, so you know before you make the trip. MyBookshelf is free and independent, not run by the library. No account needed.`;
}
/**
 * The search box at the top of a library page (owner decisions, 4 December
 * 2026): a plain GET form to the library's /select/<slug> link with one
 * field, `find`. /page-search.js (page-search-script.mjs) moves the typed
 * text behind "#" on submit, so it reaches no server; without scripts the
 * form sends ?find=. The field is never called `q` (Google Analytics reads
 * that name as a site search). Nothing a reader types is ever written into a
 * page: the only variable here is the checked /select/ address.
 *
 * Returns '' when the library has no /select/ link of the expected shape or
 * its catalogue cannot be checked; the page then keeps its old button.
 * No "catalog" word, so India's spelling pass changes nothing in it.
 */
export const SEARCH_BOX_MAX = 100;
export const hasSearchBox = library => /^\/select\/[a-z0-9]+(?:-[a-z0-9]+)*$/.test(library?.selectionPath || '') && library?.capabilities?.publicAvailability === true;
/** A heading this long pushes the box off a 360x640 first screen at full size; the page then sets it smaller on phones (site.css .page-search-tight). */
export const SEARCH_BOX_LONG_HEADING = 60;
export function searchBox(library, { escape, heading = '' }) {
  if (!hasSearchBox(library)) return '';
  const tight = heading.length > SEARCH_BOX_LONG_HEADING ? ' page-search-tight' : '';
  const what = library.capabilities.isbnLookup === false ? 'Book title or author' : 'Book title, author or ISBN';
  const hint = `Type a ${what.charAt(0).toLowerCase() + what.slice(1)}`;
  return `<form class="page-search${tight}" action="${escape(library.selectionPath)}" method="get" role="search" data-page-search><label for="page-search-find">Does this library have your book?</label><div class="page-search-row"><input id="page-search-find" name="find" type="search" required maxlength="${SEARCH_BOX_MAX}" pattern=".*\\S.*" title="${escape(hint)}" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="search" aria-describedby="page-search-note" placeholder="${escape(what)}"><button class="button" type="submit">Check this library</button></div><p class="page-search-hint" data-page-search-hint role="alert" hidden>${escape(hint)} first.</p><p class="note" id="page-search-note">Free, no sign-up. MyBookshelf is independent of the library.</p></form>`;
}
/** The words on the button to the catalogue the page links to. */
export function indiaCatalogueButton(cls) {
  if (cls.union) return `${cls.union.name} union catalogue ↗`;
  if (cls.host === 'shared') return 'Library’s shared catalogue ↗';
  return cls.opac ? 'Library’s own OPAC ↗' : 'Library’s own catalogue ↗';
}
/**
 * The "How to search" block under the lede of a generated Indian library
 * page: MyBookshelf's check first, then the catalogue itself as a text link.
 * `checkedOn`: the shelf's last check date (shelf pages only). `hasBox`: the
 * page has the search box above (searchBox), so step 1 points to it; the
 * step keeps its catalogue words either way.
 */
export function catalogueFacts(library, cls, { escape, checkedOn = null, hasBox = false }) {
  const n = indiaName(library), url = library.catalogUrl, http = url?.startsWith('http:');
  const a = text => `<a href="${escape(url)}">${escape(text)}</a>`;
  const by = library.capabilities?.isbnLookup === false ? 'title or author' : 'title, author or ISBN';
  let own = '';
  if (url && cls.union) own = `Its books are listed in ${escape(cls.union.name)}, ${escape(cls.union.what)}, at ${a(cls.catalogHost + ' ↗')}. Your library’s own catalogue may show more.`;
  else if (url && cls.host === 'shared') own = `It is part of a shared ${cls.catalogHost === 'eg4.nic.in' ? 'e-Granthalaya ' : ''}catalogue at ${a(cls.catalogHost + ' ↗')}; pick this library there.`;
  else if (url) own = cls.ip ? `${a('the library’s catalogue ↗')}.` : `${a(cls.catalogHost + ' ↗')}.`;
  if (own && http && cls.ip) own += ' This link uses HTTP, which is not encrypted.';
  return `<section class="catalogue-facts" aria-labelledby="catalogue-facts-heading"><h2 id="catalogue-facts-heading">${escape(`How to search the ${n.full} catalogue${cls.opac ? ' (OPAC)' : ''}`)}</h2><ol><li><strong>Let MyBookshelf check for you:</strong> ${hasBox ? `type a ${by} in the search box above to see whether` : `type a ${by}, pick this library, and see whether`} ${cls.union ? escape(cls.union.name) : 'its catalogue'} lists the book.</li>${own ? `<li><strong>Or open ${cls.union ? 'the union catalogue' : 'the library’s own catalogue'}:</strong> ${own}</li>` : ''}</ol>${checkedOn ? `<p>Books MyBookshelf found in this catalogue, last checked ${escape(longDate(checkedOn))}, are below.</p>` : ''}<p>Borrowing follows the library’s own rules; ask the library before you visit.</p></section>`;
}
/** "catalog" as "catalogue" in a page's words (never inside a tag or a host name: addresses and attributes are left alone). */
export const catalogueSpelling = html => html.split(/(<[^>]*>)/).map((part, i) => (i % 2 ? part : part.replace(/(?<![./-])\b([Cc])atalog(s?)\b(?!(?:\.[A-Za-z0-9]|[/-]))/g, '$1atalogue$2'))).join('');
// A book page: its title and first author first.
export function bookTitle(details) {
  const by = details.authors?.length ? `${details.title} by ${details.authors[0]}` : details.title;
  return fit([`${by} — find it in a library`, `${by} in libraries`, by], TITLE_MAX);
}
export function bookDescription(details, names) {
  const all = details.authors?.length ? ` by ${details.authors.join(', ')}` : '', first = details.authors?.length ? ` by ${details.authors[0]}` : '';
  const where = names.length === 1 ? `the catalog of ${names[0]}` : `the catalogs of ${names.length} Indian libraries`;
  const including = names.length > 1 ? `, including ${names.slice(0, 2).join(' and ')}` : '';
  const end = ' Check whether your library has it.';
  return fit([
    `${details.title}${all}: found in ${where}${including}.${end}`,
    `${details.title}${first}: found in ${where}${including}.${end}`,
    `${details.title}${first}: found in ${where}.${end}`,
    `${details.title}: found in ${where}.${end}`,
    `${details.title}: found in ${where}.`,
  ], DESCRIPTION_MAX);
}

/**
 * Structured data for a generated library page: what the page shows. The
 * page's own address (no official website: the directory has none), and a
 * PostalAddress with the published street address (library or campus
 * address with its source), the PIN when the address has exactly one, the
 * town shown, the state and the country.
 */
export function libraryStructuredData(library, url) {
  const street = library.address && library.addressSourceUrl && ['library', 'campus'].includes(library.addressScope) ? library.address : null;
  const pins = street ? [...new Set(street.replace(/(?<!\d)(\d{3})\s(\d{3})(?!\d)/g, '$1$2').match(/(?<!\d)[1-9]\d{5}(?!\d)/g) || [])] : [];
  return { '@context': 'https://schema.org', '@type': 'Library', '@id': url + '#library', name: library.name, url, subjectOf: url,
    address: { '@type': 'PostalAddress', ...(street ? { streetAddress: street } : {}), ...(pins.length === 1 ? { postalCode: pins[0] } : {}),
      ...(library.city ? { addressLocality: library.city } : {}), ...(library.region ? { addressRegion: library.region } : {}), addressCountry: library.country || 'IN' } };
}

/**
 * Structured data for a generated Indian library page: the page is
 * MyBookshelf's page about the library, never the library's own website.
 * A WebPage (named by its title, part of the MyBookshelf site) whose `about`
 * is the Library with its name and address; the Library has no `url`
 * (the directory has no official website for it, so there is no `sameAs`).
 */
export function indiaLibraryStructuredData(library, url, { title, origin }) {
  const { address, name } = libraryStructuredData(library, url);
  return { '@context': 'https://schema.org', '@type': 'WebPage', '@id': url + '#webpage', name: title, url,
    isPartOf: { '@type': 'WebSite', name: 'MyBookshelf', url: origin + '/' },
    about: { '@type': 'Library', name, address } };
}

/** HTML of the shelf section on a library page. */
export function shelfSection(row, { escape, bookByKey }) {
  const items = row.shelf.map(item => {
    const book = bookByKey.get(item.bookKey), d = item.details;
    const cover = d.coverId
      ? `<img class="cover" src="${escape(coverUrl(d.coverId))}" alt="" width="120" height="180" loading="lazy" decoding="async">`
      : `<span class="cover cover-fallback" aria-hidden="true">${escape(d.title)}</span>`;
    const checkLink = row.library.selectionPath
      ? `<a class="shelf-app-link" href="${escape(libraryBookPath(row.library.selectionPath, item.bookKey))}" rel="nofollow">Check live in app<span class="sr-only">: ${escape(d.title)}</span>&nbsp;→</a>`
      : '';
    return `<li class="shelf-book"><a class="shelf-link" href="${escape(book.path)}">${cover}<span class="shelf-title">${escape(d.title)}</span></a>${d.authors?.length ? `<p class="shelf-author">${escape(d.authors.join(', '))}</p>` : ''}<p class="note">Found in the catalog · checked ${escape(longDate(item.checkedOn))}</p>${checkLink}</li>`;
  }).join('');
  return `<section class="shelf-section" aria-labelledby="shelf-heading"><h2 id="shelf-heading">Books found in this library’s catalog</h2><p>MyBookshelf’s catalog check found each of these books in ${escape(row.library.name)}’s catalog on the date shown. Open a book to see the other libraries that have it, or check it again.</p><ul class="shelf">${items}</ul><p class="note">A catalog listing is not a copy count, a due date or a shelf location. Ask the library about borrowing.</p></section>`;
}

/** Structured data for the shelf: an ItemList of its books. */
export function shelfItemList(row, { origin, bookByKey, word = 'catalog' }) {
  return { '@context': 'https://schema.org', '@type': 'ItemList', name: `Books found in the ${row.library.name} ${word}`,
    itemListElement: row.shelf.map((item, index) => ({ '@type': 'ListItem', position: index + 1, name: item.details.title, url: origin + bookByKey.get(item.bookKey).path })) };
}

// Sharing on WhatsApp (app-plans Build C; follow-up 2 December 2026): a plain
// link to WhatsApp's own share address, no script. The shared address is the
// page itself with the campaign values only (utm_source whatsapp, utm_medium
// share, utm_campaign guide_share or book_share): never search text. Each
// message says only what the page shows (a book found in a catalogue on a
// date), never copies, due dates or "available".
export const whatsappHref = text => 'https://wa.me/?text=' + encodeURIComponent(text);
export const sharedPageUrl = (url, campaign) => `${url}?utm_source=whatsapp&utm_medium=share&utm_campaign=${encodeURIComponent(campaign)}`;
const sharedName = name => String(name).trim().replace(/^the\s+/i, '');
export const libraryShareText = name => `📚 Looking for a book? Check the ${sharedName(name)} catalogue for it, free, before you go:`;
export function bookShareText(title, names) {
  const found = names.length === 1 ? `was found in the ${sharedName(names[0])} catalogue` : `was found in the catalogues of ${names.length} Indian libraries`;
  return `📚 “${title}” ${found}. See where, and check your own library, free:`;
}
/** The share line under a page's heading: the message, then the page's shared address. */
export function shareLine(text, url, { escape, label = 'Share on WhatsApp' }) {
  return `<p class="share-line"><a class="share-link" href="${escape(whatsappHref(text + ' ' + url))}" target="_blank" rel="noopener noreferrer">${escape(label)}<span class="sr-only">, opens in a new tab</span></a></p>`;
}
/**
 * The line on an Indian library page that asks the reader to pass the page on
 * to someone who uses the library: "studies at" for a college or university
 * library, "uses" for a public one. `kind` is libraryKind's (shelves-core).
 */
export function libraryShareLine(name, kind, url, { escape }) {
  const who = kind === 'academic' ? 'studies at' : 'uses';
  const href = whatsappHref(libraryShareText(name) + ' ' + url);
  return `<p class="share-line">Know someone who ${who} ${escape(name)}? <a class="share-link" href="${escape(href)}" target="_blank" rel="noopener noreferrer">Send them this page on WhatsApp<span class="sr-only">, opens in a new tab</span></a></p>`;
}
