import { mkdir, readFile, writeFile, copyFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import manifest from '../../shared/seo-libraries.json' with { type: 'json' };
import { getAllLibraries } from '../../server/services/directory.js';
import { toPublicLibrary } from '../../server/public-v2/directory.js';
import { catalogHandoffFor } from '../../server/public-v2/catalog-handoff.js';
import { SOURCE_REPOSITORY_URL } from '../../shared/source-repository.mjs';
import { analyticsScriptSource, analyticsSettingOn, siteVerificationToken } from '../../shared/analytics.mjs';
import { googleTagFor } from '../../shared/google-tag.mjs';
import { blockHtml, inline, policyBlocks, policyEffectiveDate, policyHtml } from './policy-html.mjs';
import { POLICY_EFFECTIVE_DATE } from '../../shared/policy-effective-date.mjs';
import { shelfPublication, shelfSection, shelfItemList, indiaGuideTitle, indiaPageClasses, indiaTitles, indiaDescription, indiaHeading, indiaLede, indiaCatalogueButton, catalogueFacts, searchBox, hasSearchBox, catalogueSpelling, indiaLibraryStructuredData, bookTitle, bookDescription, libraryStructuredData, placeOf, localityOf, longDate, coverUrl, appBookPath, libraryBookPath, TITLE_MAX, DESCRIPTION_MAX, shareLine, sharedPageUrl, libraryShareLine, bookShareText } from './shelf-pages.mjs';
import { emptyShelves, libraryKind } from './shelves-core.mjs';
import { INDEXNOW_KEY, keyFileName } from './indexnow-core.mjs';
import { OFF_WORDS, checkPublication, checkSection, checkTitle, checkDescription, checkSummary, stateAnchor } from './check-pages.mjs';
import { libraryCheckScriptSource } from './library-check-script.mjs';
import { pageSearchScriptSource } from './page-search-script.mjs';
import { indiaCheckPublication, indiaBooks } from './india-pages.mjs';
import { readGuides, guidePath, guideArticle, guideIndex, guideSchema, moreGuides, GUIDES_LABEL } from './guide-pages.mjs';
import { indiaStatePages, stateTitle, stateDescription, stateBody, stateStructuredData, INDIA_HUB_PATH, relatedLibraries, relatedHtml, indiaBreadcrumb, indiaBreadcrumbData, indiaHubTitle, indiaHubDescription, indiaHubBody, indiaHubStructuredData, indiaSitemapPaths, indiaSitemap, US_HUB_PATH, usStatePages, usStateTitle, usStateDescription, usStateBody, usStateStructuredData, usBreadcrumb, usBreadcrumbData, usHubTitle, usHubDescription, usHubBody, usHubStructuredData, usSitemapPaths } from './state-pages.mjs';
import { storesAvailability } from '../../server/catalog-store/policy.js';
import { existsSync, readFileSync } from 'node:fs';

export const origin = 'https://mybookshelf.cloud';
// The public contact on every page (owner decision, plan section 7).
export const contactEmail = 'privacy@mybookshelf.cloud';
// The reading shelf is the site's root address (plan C1): the root page is
// the app itself, made indexable. Its title is also the app's own title on
// that page (client/src/v2/ui/AppFrame.tsx).
export const rootTitle = 'MyBookshelf — Find out if your library has a book';
export const rootDescription = 'Keep a reading shelf of the books you want to read and see whether your library has each one. Search by title, author or ISBN, or scan a barcode.';
export const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export const jsonLd = value => JSON.stringify(value).replace(/</g, '\\u003c').replace(/\u2028/g,'\\u2028').replace(/\u2029/g,'\\u2029');
// The page title: the page's own words, then " | MyBookshelf" when the whole
// still fits the length search results show.
export const fullTitle = title => `${title} | MyBookshelf`.length <= TITLE_MAX ? `${title} | MyBookshelf` : title;
// A description longer than search results show ends at its last full
// sentence that fits; it is never cut mid-sentence with an ellipsis.
export function fitDescription(text) {
  if (text.length <= DESCRIPTION_MAX) return text;
  const cut = text.slice(0, DESCRIPTION_MAX + 1);
  const stop = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '), /[.!?]$/.test(cut) ? cut.length - 1 : -1);
  return stop > 60 ? cut.slice(0, stop + 1) : text;
}
export const guideCount = count => `${count} ${count === 1 ? 'guide' : 'guides'}`;
const NUMBER_WORDS = ['zero','one','two','three','four','five','six','seven','eight','nine','ten','eleven','twelve','thirteen','fourteen','fifteen','sixteen','seventeen','eighteen','nineteen','twenty'];
export const countWord = (count, capital = false) => {
  const word = NUMBER_WORDS[count] ?? String(count);
  return capital ? word.charAt(0).toUpperCase() + word.slice(1) : word;
};
const root = fileURLToPath(new URL('../../', import.meta.url));

// The app's Tamil and Hindi (client/src/v2/i18n). An Indian library page links
// to its library in a language only once review.json approves that language,
// so a link never opens the app in English.
const LANGUAGE_LINKS = [['ta', 'தமிழில் தேடுங்கள்'], ['hi', 'हिंदी में खोजें']];
export function approvedAppLanguages(ledgerPath = resolve(root, 'client/src/v2/i18n/review.json')) {
  try {
    const languages = JSON.parse(readFileSync(ledgerPath, 'utf8')).languages || {};
    return LANGUAGE_LINKS.map(([code]) => code).filter(code => languages[code]?.approved === true);
  } catch { return []; }
}
export function languageLinks(path, approved = approvedAppLanguages()) {
  const links = LANGUAGE_LINKS.filter(([code]) => path && approved.includes(code))
    .map(([code, words]) => `<a href="${escape(path + (path.includes('?') ? '&' : '?') + 'lang=' + code)}"${String(path).startsWith('/select/') ? ' rel="nofollow"' : ''} lang="${code}" hreflang="${code}">${words}</a>`);
  return links.length ? `<small class="language-links">${links.join(' · ')}</small>` : '';
}
// The public library shelves and book pages (shared/seo-shelves.json, written
// by tools/seo/library-shelves.mjs; the pool gives the shelf order).
export function shelfData(dir = root) {
  const read = (path, fallback) => existsSync(resolve(dir, path)) ? JSON.parse(readFileSync(resolve(dir, path), 'utf8')) : fallback;
  return { shelves: read('shared/seo-shelves.json', emptyShelves()), pool: read('shared/seo-book-pool.json', { books: [] }).books.filter(book => book.bookKey),
    removed: (read('server/data/india-catalogs-listed.json', { removed: [] }).removed || []).map(item => item.id) };
}
export function shelfPages({ shelves, pool, removed } = shelfData(), entries = getAllLibraries(), publication = manifest) {
  return shelfPublication({ entries, toPublic: toPublicLibrary, manifest: publication, shelves, pool, removed });
}
// The US library pages (shared/seo-us-libraries.json, generated by
// tools/seo/us-pages.mjs), their city corrections (shared/seo-us-cities.json)
// and the US list (shared/us-book-pool.json): popular books checked live on a
// reader's tap.
export function checkData(dir = root) {
  const read = (path, fallback) => existsSync(resolve(dir, path)) ? JSON.parse(readFileSync(resolve(dir, path), 'utf8')) : fallback;
  // A library on the US list's removed list (server/data/us-catalogs-listed.json)
  // never has a page: it must be left out here too.
  return { pages: read('shared/seo-us-libraries.json', { firstStates: [], libraries: [], leftOut: [] }), pool: read('shared/us-book-pool.json', null),
    removed: (read('server/data/us-catalogs-listed.json', { removed: [] }).removed || []).map(item => item.id),
    cities: read('shared/seo-us-cities.json', { cities: {} }).cities || {} };
}
export function checkPages({ pages, pool, removed = [], cities = {} } = checkData(), entries = getAllLibraries(), publication = manifest) {
  if (!pool || !pages.libraries?.length) return { libraries: [], books: [], states: [], date: null };
  return checkPublication({ entries, toPublic: toPublicLibrary, manifest: publication, pages, pool, removed, cities });
}
// The India tap-to-check pages (shared/seo-in-libraries.json, generated by
// tools/seo/india-pages.mjs): widely read books (the shelf pool, with the
// covers the checker stored) checked live on a reader's tap, for well-known
// Indian libraries without a page of found books. `shelf` is the shelf
// publication: a library with a page of found books gets no tap page.
export function indiaCheckData(dir = root) {
  const read = (path, fallback) => existsSync(resolve(dir, path)) ? JSON.parse(readFileSync(resolve(dir, path), 'utf8')) : fallback;
  return { pages: read('shared/seo-in-libraries.json', { libraries: [], leftOut: [] }),
    books: indiaBooks(read('shared/seo-book-pool.json', { books: [] }), read('shared/seo-shelves.json', emptyShelves())),
    removed: (read('server/data/india-catalogs-listed.json', { removed: [] }).removed || []).map(item => item.id) };
}
export function indiaCheckPages(shelf = shelfPages(), { pages, books, removed = [] } = indiaCheckData(), entries = getAllLibraries(), publication = manifest) {
  if (!pages.libraries?.length) return { libraries: [], date: null };
  return indiaCheckPublication({ entries, toPublic: toPublicLibrary, manifest: publication, pages, books, removed, shelfIds: new Set(shelf.libraries.map(row => row.id)) });
}
/**
 * A page row's link to the library's own catalog (check-pages.mjs
 * checkSection): the app's own handoff (server/public-v2/catalog-handoff.js)
 * for the book's title and author, never an ISBN. A search for the book where
 * the catalog has an address for one (Polaris, Koha, Aspen, BiblioCommons...),
 * else the catalog's front page (TLC, Apollo).
 */
export function ownCatalogSearch(entries = getAllLibraries()) {
  const byId = new Map(entries.map(entry => [entry.id, entry]));
  return (row, book) => {
    const entry = byId.get(row.id);
    return entry ? catalogHandoffFor({ entry, library: row.library, book: { title: book.title, authors: book.author ? [book.author] : [] } }) : null;
  };
}
// The script that runs the checks, written to /library-check.js.
export const CHECK_SCRIPT_PATH = '/library-check.js';
// The script behind the library pages' search box, written to /page-search.js.
export const PAGE_SEARCH_SCRIPT_PATH = '/page-search.js';
export function publishedLibraries(entries = getAllLibraries(), publication = manifest) {
  const ids = new Set(), slugs = new Set();
  return publication.map(item => {
    if (ids.has(item.id) || slugs.has(item.slug) || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(item.slug)) throw Error('Invalid publication manifest');
    ids.add(item.id); slugs.add(item.slug);
    const row = entries.find(entry => entry.id === item.id);
    if (!row || !item.summary || !item.access || new URL(item.officialUrl).protocol !== 'https:') throw Error('Missing reviewed library content: '+item.id);
    return {...item, library: toPublicLibrary(row), path: '/libraries/'+item.slug};
  });
}
/**
 * The root page (plan C1): the app shell Vite built, made indexable. Its
 * title, description, robots, canonical link and Open Graph tags are replaced,
 * WebSite structured data and the Search Console tag (when set) are added,
 * and readers without scripts get a link to /about. /app/index.html stays the
 * noindex copy of the same shell for every other in-app address.
 */
export function rootShell(html, { siteVerification = null } = {}) {
  const head = `<title>${escape(rootTitle)}</title><meta name="description" content="${escape(rootDescription)}"><meta name="robots" content="index, follow"><link rel="canonical" href="${origin}/"><meta property="og:type" content="website"><meta property="og:title" content="${escape(rootTitle)}"><meta property="og:description" content="${escape(rootDescription)}"><meta property="og:url" content="${origin}/"><script type="application/ld+json">${jsonLd([{'@context':'https://schema.org','@type':'WebSite',name:'MyBookshelf',url:origin+'/',description:rootDescription}])}</script>`
    + (siteVerification ? `<meta name="google-site-verification" content="${escape(siteVerification)}">` : '');
  const noscript = '<noscript><p>The reading shelf needs JavaScript. You can still read <a href="/about">about MyBookshelf</a>, explore <a href="/libraries">featured libraries</a> or get <a href="/support">help</a>.</p></noscript>';
  if (!/<title>[\s\S]*?<\/title>/i.test(html) || !/<body[^>]*>/i.test(html)) throw Error('The app shell has no title or body');
  return html
    .replace(/\s*<meta\s+(?:name|property)="(?:description|robots|og:type|og:title|og:description|og:url|google-site-verification)"[^>]*>/gi, '')
    .replace(/\s*<link\s+rel="canonical"[^>]*>/gi, '')
    .replace(/<title>[\s\S]*?<\/title>/i, () => head)
    .replace(/\s*<noscript>[\s\S]*?<\/noscript>/gi, '')
    .replace(/<body[^>]*>/i, body => body + noscript);
}
/** The About text (docs/policy/about.md): its first paragraph and its "## " sections. */
export function aboutText(markdown) {
  const blocks = policyBlocks(markdown);
  const at = heading => {
    const start = blocks.findIndex(block => block.type === 'h2' && block.text === heading);
    if (start < 0) throw Error('About: missing section ' + heading);
    const end = blocks.findIndex((block, index) => index > start && block.type === 'h2');
    return blocks.slice(start + 1, end < 0 ? undefined : end).filter(block => !(block.type === 'p' && /^Contact:/.test(block.text)));
  };
  const lede = blocks.find(block => block.type === 'p')?.text;
  if (!lede) throw Error('About: missing introduction');
  return { lede, section: at, list: heading => {
    const list = at(heading).find(block => block.type === 'ul');
    if (!list) throw Error('About: no list under ' + heading);
    return list.items;
  } };
}
// Build settings, both off by default (plan 4.6.1, Phase 11):
//   VITE_ANALYTICS_ENABLED=true   cookieless page visits on every public page (/insights.js)
//   GOOGLE_SITE_VERIFICATION=<token>  Search Console's meta tag on the root page only
// The policy texts' effective date is not a build setting: it is committed in
// shared/policy-effective-date.mjs, so /privacy
// is the approved text (docs/policy/privacy.md, with the native-app section
// kept) and /terms is published in every build, with the same date as the
// app's Privacy and Terms pages. A VITE_POLICY_EFFECTIVE_DATE setting is ignored.
export function pageSettings(env = process.env) {
  return { analytics: analyticsSettingOn(env.VITE_ANALYTICS_ENABLED), siteVerification: siteVerificationToken(env.GOOGLE_SITE_VERIFICATION),
    policyEffectiveDate: policyEffectiveDate(POLICY_EFFECTIVE_DATE),
    // Google's snippet, unchanged, on Vercel's production build only; '' otherwise (shared/google-tag.mjs).
    googleTag: googleTagFor(env) };
}
export async function buildPages(output = resolve(root, 'client/dist'), settings = pageSettings(), shelf = shelfPages(), check = checkPages(), guides = readGuides(root), india = indiaCheckPages(shelf)) {
  const shelfById = new Map(shelf.libraries.map(row => [row.id, row]));
  const shelfOnly = shelf.libraries.filter(row => !row.guide);
  const checkById = new Map(check.libraries.map(row => [row.id, row]));
  const checkOnly = check.libraries.filter(row => !row.guide);
  // A guide with a US page section shows the same city as that section (the
  // system's city from shared/seo-us-cities.json, where it has one).
  const rows = publishedLibraries().map(row => checkById.has(row.id) ? { ...row, library: { ...row.library, city: checkById.get(row.id).library.city } } : row);
  // One address per library page: a US page never takes an Indian shelf page's slug.
  const taken = new Set(shelfOnly.map(row => row.path));
  for (const row of checkOnly) if (taken.has(row.path) || rows.some(guide => guide.path === row.path)) throw Error('Library slug collision: ' + row.path);
  // An India tap page takes no address of a guide, a shelf page or a US page.
  const indiaOnly = india.libraries;
  for (const row of checkOnly) taken.add(row.path);
  for (const row of indiaOnly) { if (taken.has(row.path) || rows.some(guide => guide.path === row.path)) throw Error('Library slug collision: ' + row.path); taken.add(row.path); }
  if (check.libraries.length || indiaOnly.length) await writeFile(resolve(output, CHECK_SCRIPT_PATH.slice(1)), libraryCheckScriptSource());
  // Every India library page as one list of rows (state-pages.mjs): the
  // state pages, the India hub, the same-state links and /sitemap-india.xml
  // are all built from it: reviewed guides ('guide'), pages of found books
  // ('shelf') and the India tap-to-check pages ('tap', found 0, dated by their
  // own page, so a state with only tap pages still has a real date).
  const indiaRow=(r,kind,lastmod=shelfById.get(r.id)?.lastmod)=>({id:r.id,path:r.path,library:r.library,kind,summary:r.summary,found:shelfById.get(r.id)?.shelf.length||0,lastmod});
  const indiaItems = [...rows.filter(r=>r.library.country==='IN').map(r=>indiaRow(r,'guide')),...shelfOnly.map(r=>indiaRow(r,'shelf')),...indiaOnly.map(r=>indiaRow(r,'tap',r.lastmod))];
  // One page per Indian state with published library pages, at
  // /libraries/<state>-libraries, and the hub at /libraries/india; neither
  // ever takes a library page's address, tap pages included (the build stops instead).
  const states = indiaStatePages(indiaItems, [...rows,...shelfOnly,...checkOnly,...indiaOnly].map(r=>r.path));
  const statePage = region => states.byState.get(region);
  const indiaHub = { pages: states.pages, items: indiaItems, featured: indiaItems.filter(r=>r.kind==='guide') };
  const indiaRelated = row => relatedLibraries(row, indiaItems);
  const usItems = [...rows.filter(r=>r.library.country==='US').map(r=>({id:r.id,path:r.path,library:r.library,kind:'guide',summary:r.summary,lastmod:checkById.get(r.id)?.lastmod||null})),...checkOnly.map(r=>({id:r.id,path:r.path,library:r.library,kind:'tap',lastmod:r.lastmod}))];
  const usStates = usStatePages(usItems, [...rows,...shelfOnly,...checkOnly,...indiaOnly,...states.pages,{path:INDIA_HUB_PATH}].map(r=>r.path));
  const usStatePage = region => usStates.byState.get(region);
  const usHub = { pages: usStates.pages, items: usItems, featured: usItems.filter(r=>r.kind==='guide') };
  const checkScript = `<script src="${CHECK_SCRIPT_PATH}" defer></script>`;
  // The search box at the top of a library page whose catalogue can be
  // checked (shelf-pages.mjs searchBox), directly under the heading, and its
  // script. A page without one keeps the old button. `settings.searchBox:
  // false` builds the pages as they were before the box: only the test that
  // proves the ranking text did not change uses it.
  const boxes = settings.searchBox !== false;
  const boxFor = (l, heading = '') => boxes ? searchBox(l,{escape,heading}) : '';
  const boxScript = l => boxes && hasSearchBox(l) ? `<script src="${PAGE_SEARCH_SCRIPT_PATH}" defer></script>` : '';
  const oldButton = l => l.selectionPath && !boxFor(l) ? `<a class="button" href="${escape(l.selectionPath)}" rel="nofollow">Find a book to check here →</a>` : '';
  if (boxes) await writeFile(resolve(output, PAGE_SEARCH_SCRIPT_PATH.slice(1)), pageSearchScriptSource());
  if (settings.analytics) await writeFile(resolve(output,'insights.js'), analyticsScriptSource());
  // The static pages load the visit counter; the app (at / and under /app/)
  // starts its own from its bundle when the build turns it on. The Google tag is
  // first in every page's head on Vercel's production build only (settings.googleTag;
  // the app's is in client/index.html, left out of other builds by vite.config.js).
  const extraHead = settings.analytics ? '<script src="/insights.js" defer></script>' : '';
  await mkdir(resolve(output,'app'), {recursive:true});
  await copyFile(resolve(output,'index.html'), resolve(output,'app/index.html'));
  await writeFile(resolve(output,'index.html'), rootShell(await readFile(resolve(output,'index.html'),'utf8'), settings));
  const source = SOURCE_REPOSITORY_URL;
  const link = (url,label) => `<a href="${escape(url)}">${escape(label)}</a>`;
  const brandIcon = '<svg width="24" height="24" viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M2.5 5.2C2.5 4.5 3.1 4 3.8 4H9c1.5 0 2.6.7 3 1.8.4-1.1 1.5-1.8 3-1.8h5.2c.7 0 1.3.5 1.3 1.2v13.1c0 .7-.6 1.2-1.3 1.2H15c-1.5 0-2.6.6-3 1.5-.4-.9-1.5-1.5-3-1.5H3.8c-.7 0-1.3-.5-1.3-1.2V5.2Z" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/><path d="M12 5.8v15.1" stroke="currentColor" stroke-width="1.4"/><path d="M15.2 4v7.6l1.8-1.3 1.8 1.3V4" fill="#963222"/></svg>';
  // Visitor guides (docs/guides, tools/seo/guide-pages.mjs); the nav and footer link them when there are any,
  // and each library page a guide is about links its guide.
  const guideFor = new Map();
  for (const guide of guides) for (const slug of guide.check) if (!guideFor.has(slug)) guideFor.set(slug, guide);
  const guideLink = slug => guideFor.has(slug) ? link(guideFor.get(slug).path, 'Timings, fees and how to join →') : '';
  const nav = `<a class="skip" href="#content">Skip to content</a><header class="site-header"><a class="brand" href="/" aria-label="MyBookshelf, my reading shelf">${brandIcon}MyBookshelf</a><nav aria-label="Main navigation">${link('/about','About')}${link('/how-it-works','How it works')}${link('/libraries','Libraries')}${guides.length?link(guidePath(),GUIDES_LABEL):''}${shelf.books.length?link('/books','Books'):''}${link('/support','Help')}${link('/privacy','Privacy')}</nav><a class="button" href="/">Open my reading shelf</a></header>`;
  const landingNav = `<a class="skip" href="#content">Skip to content</a><header class="site-header site-header-landing"><a class="brand" href="/" aria-label="MyBookshelf, my reading shelf">${brandIcon}MyBookshelf</a><nav aria-label="Main navigation">${link('/libraries','Libraries')}${shelf.books.length?link('/books','Books'):''}</nav><a class="button" href="/">Open my reading shelf</a></header>`;
  const actionsRow = inner => (inner ? `<div class="actions">${inner}</div>` : '');
  const ownCatalogAction = (url, label) => (url ? `<div class="catalog-own-action"><a class="button button-secondary" href="${escape(url)}">${escape(label)}</a>${url.startsWith('http:')?'<small>Catalog link uses HTTP, which is not encrypted.</small>':''}</div>` : '');
  const foot = `<footer><div class="footer-top"><div class="footer-about"><p class="brand">MyBookshelf</p><p>An independent, open-source project. Not affiliated with any library. Free, no account required, no ads.</p></div><nav aria-label="Footer">${[['/about','About'],['/how-it-works','How it works'],['/libraries','Libraries'],...(guides.length?[[guidePath(),GUIDES_LABEL]]:[]),...(shelf.books.length?[['/books','Books']]:[]),['/support','Help'],['/privacy','Privacy'],...(settings.policyEffectiveDate?[['/terms','Terms']]:[]),['/open-source','Open source'],[source,'Source code']].map(([a,b])=>link(a,b)).join('')}</nav></div><small>© 2026 Deepak Ravikumar · Code: AGPL-3.0 · Original directory data: CC BY 4.0. Third-party material retains its own terms. Place data: ${link('https://www.geonames.org/','GeoNames')} (CC BY 4.0).</small></footer>`;
  const paths=[], lastmods=new Map();
  async function page(path,title,description,body,{index=true,schema=[],className,file,lastmod,head='',image=null,brand=true,landing=false}={}) {
    description = fitDescription(description);
    // A page whose own data describes the WebPage (an Indian or US generated library page) is not described twice.
    const structured=schema.some(item=>item['@type']==='WebPage')?schema:[{'@context':'https://schema.org','@type':'WebPage',name:title,url:origin+path},...schema];
    const json = jsonLd(structured);
    const html=`<!doctype html><html lang="en"><head>${settings.googleTag||''}<meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(brand?fullTitle(title):title)}</title><meta name="description" content="${escape(description)}"><meta name="robots" content="${index?'index, follow':'noindex, follow'}"><link rel="canonical" href="${origin+path}"><meta property="og:type" content="website"><meta property="og:title" content="${escape(title)}"><meta property="og:description" content="${escape(description)}"><meta property="og:url" content="${origin+path}"><meta property="og:site_name" content="MyBookshelf">${image?`<meta property="og:image" content="${escape(image.url)}"><meta property="og:image:alt" content="${escape(image.alt)}"><meta name="twitter:card" content="summary">`:`<meta property="og:image" content="${origin}/og/site.png"><meta name="twitter:card" content="summary_large_image">`}<meta name="theme-color" content="#ffffff"><link rel="icon" href="/favicon.svg" type="image/svg+xml"><link rel="icon" type="image/png" sizes="192x192" href="/icon-192.png"><link rel="apple-touch-icon" href="/apple-touch-icon.png"><link rel="manifest" href="/manifest.webmanifest"><link rel="stylesheet" href="/site.css"><script type="application/ld+json">${json}</script>${extraHead}${head}</head><body class="${className?className:path.startsWith('/libraries/')?'library-page':path==='/libraries'?'directory-page':path==='/404'?'not-found-page':'article-page'}">${landing?landingNav:nav}<main id="content">${body}</main>${foot}</body></html>`;
    const dest=resolve(output,file || path.slice(1)+'.html');
    await mkdir(dirname(dest),{recursive:true}); await writeFile(dest,html);
    if(index) paths.push(path);
    if(index && lastmod) lastmods.set(path,lastmod);
  }
  // A library page's breadcrumb data; India/US and the library's state page sit between.
  const breadcrumbData=(name,path,country,area)=>country==='IN'?indiaBreadcrumbData({area,name,path},origin):country==='US'?usBreadcrumbData({area,name,path},origin):({'@context':'https://schema.org','@type':'BreadcrumbList',itemListElement:[{'@type':'ListItem',position:1,name:'Libraries',item:origin+'/libraries'},{'@type':'ListItem',position:2,name,item:origin+path}]});
  const cards = items => `<ul class="library-grid">${items.map(r=>`<li><p class="eyebrow">${escape([r.library.city,r.library.region].filter(Boolean).join(' · '))}</p><h3>${link(r.path,r.library.name)}</h3><p>${escape(r.summary)}</p>${link(r.path,'Explore this library →')}</li>`).join('')}</ul>`;
  // The root page is the reading shelf itself (rootShell above); the old
  // landing page's content is the About page below.
  paths.push('/');
  const countries={IN:'India',US:'United States',JP:'Japan'};
  // Every published Indian library page (guides and shelves), by state.
  const indian=indiaItems;
  const libraryCount=count=>`${count} ${count===1?'library':'libraries'}`;
  const indiaStates=[...Map.groupBy(indian,r=>r.library.region||'Other').entries()].sort(([a],[b])=>a.localeCompare(b,'en'));
  const byState=indian.length>rows.filter(r=>r.library.country==='IN').length?`<section id="india-by-state" class="state-index"><h2>Indian libraries by state <small>· ${indian.length} libraries</small></h2><p>${indiaOnly.length?'Each library page either shows books MyBookshelf found in that library’s catalog, with the date of the check, or lets you check widely read books in its catalog with one tap.':'Each library page shows books MyBookshelf found in that library’s catalog, with the date of the check.'}</p>${indiaStates.map(([state,items])=>`<h3>${statePage(state)?`${link(statePage(state).path,state)} <small>· ${libraryCount(items.length)}</small>`:escape(state)}</h3><ul class="state-list">${items.sort((a,b)=>a.library.name.localeCompare(b.library.name,'en')).map(r=>`<li>${link(r.path,r.library.name)}${localityOf(r.library)?` <small>· ${escape(localityOf(r.library))}</small>`:''}</li>`).join('')}</ul>`).join('')}</section>`:'';
  // The US pages, guides included, by state (the file's first states, then
  // the others alphabetically): popular books to check on a tap.
  const usState=check.libraries.length?`<section id="us-by-state" class="state-index"><h2>United States libraries by state <small>· ${libraryCount(check.libraries.length)}</small></h2><p>Each library page lists popular books you can check in that library’s own catalog. A check runs only when you tap${check.libraries.every(r=>!storesAvailability(r.id))?', and no answer is kept':''}.</p>${check.states.map(group=>`<h3 id="${escape(group.anchor)}">${usStatePage(group.state)?link(usStatePage(group.state).path,group.state):escape(group.state)} <small>· ${libraryCount(group.libraries.length)}</small></h3><ul class="state-list">${group.libraries.map(r=>`<li>${link(r.path,r.library.name)}${localityOf(r.library)?` <small>· ${escape(localityOf(r.library))}</small>`:''}</li>`).join('')}</ul>`).join('')}</section>`:'';
  const allPages=[...rows.map(r=>({path:r.path,name:r.library.name})),...shelfOnly.map(r=>({path:r.path,name:r.library.name})),...indiaOnly.map(r=>({path:r.path,name:r.library.name})),...checkOnly.map(r=>({path:r.path,name:r.library.name}))];
  // The Indian pages after the guides, in words: found books, then the tap pages.
  const indiaMore=indiaOnly.length?`, ${shelfOnly.length+indiaOnly.length} more Indian libraries: ${shelfOnly.length} with books found in their catalogs and ${indiaOnly.length} where one tap checks a widely read book`:'';
  const hubDescription=checkOnly.length
    ?`Explore ${countWord(rows.length)} featured guides${indiaMore||(shelfOnly.length?`, ${shelfOnly.length} more Indian library catalogs with books found there`:'')} and ${checkOnly.length} more US library catalogs with popular books to check. The app offers a larger directory for finding and choosing your library.`
    :`Explore ${countWord(rows.length)} featured library guides in India, the United States and Japan${indiaMore||(shelfOnly.length?`, and ${shelfOnly.length} more Indian library catalogs with books found there`:'')}. The app offers a larger directory for finding and choosing your library.`;
  await page('/libraries','Explore featured libraries',hubDescription,`<p class="eyebrow">Your library, a little closer</p><h1>Explore the libraries</h1><p class="lede">${countWord(rows.length,true)} featured guides to get started${indiaOnly.length?`, and ${shelfOnly.length+indiaOnly.length} more Indian libraries by state: ${shelfOnly.length} with books found in their catalogs, and ${indiaOnly.length} where one tap checks whether the library has a widely read book`:shelfOnly.length?`, and ${shelfOnly.length} more Indian libraries by state, each with books found in its catalog`:''}.${checkOnly.length?` In the United States, ${check.libraries.length} library pages in ${check.states.length} states let you check popular books in each catalog.`:''} Find more libraries through search and Near me in the app.</p><a class="button" href="/app/libraries">Find my library</a>${guides.length?`<p class="guides-link">Going in person? ${link(guidePath(),GUIDES_LABEL)} give timings, fees and how to join.</p>`:''}${Object.entries(countries).map(([code,name])=>`<section id="${code.toLowerCase()}"><h2>${name} <small>· ${rows.filter(r=>r.library.country===code).length} featured</small></h2>${cards(rows.filter(r=>r.library.country===code))}${code==='IN'&&states.pages.length?`<p>${link(INDIA_HUB_PATH,`Browse all ${indiaItems.length} Indian libraries by state →`)}</p>`:''}${code==='US'&&usStates.pages.length?`<p>${link(US_HUB_PATH,`Browse all ${usItems.length} United States libraries by state →`)}</p>`:''}</section>`).join('')}${byState}${usState}${shelf.books.length?`<p>${link('/books','Books found in these libraries →')}</p>`:''}`,{schema:[{'@context':'https://schema.org','@type':'ItemList',itemListElement:allPages.map((r,i)=>({'@type':'ListItem',position:i+1,name:r.name,url:origin+r.path}))}],lastmod:[...shelf.libraries.map(r=>r.lastmod),...(check.date?[check.date]:[]),...(india.date?[india.date]:[])].sort().at(-1)});
  // A plain WhatsApp link under an Indian library page's heading (no script):
  // "Know someone who studies at / uses <Library>? Send them this page".
  const libraryShare=(l,path)=>libraryShareLine(l.name,libraryKind(l.name),sharedPageUrl(origin+path,'guide_share'),{escape});
  const shelfHtml=row=>row?shelfSection(row,{escape,bookByKey:shelf.bookByKey}):'';
  const ownSearch=ownCatalogSearch();
  const checkHtml=row=>row?checkSection(row,{escape,stored:storesAvailability(row.id),ownSearch}):'';
  // An India tap page's books: widely read in India, each title linked to its book page where it has one.
  const indiaCheckHtml=row=>checkSection(row,{escape,stored:storesAvailability(row.id),audience:'widely read in India',heading:'Widely read books',bookPath:key=>shelf.bookByKey.get(key)?.path||null,ownSearch});
  // Answers from a catalog whose terms forbid storing availability are never kept.
  const noStoreNote=id=>storesAvailability(id)?'':'<p>Answers from this catalog are never stored: each check is a new search of the catalog.</p>';
  // Every generated Indian library page (found books, tap to check): its
  // catalogue class (own, shared, union; OPAC only for an academic library's
  // own or shared catalogue) and its title, which no other Indian page has.
  const indiaGenerated=[...shelfOnly,...indiaOnly];
  const indiaClasses=indiaPageClasses([...rows.filter(r=>r.library.country==='IN'),...indiaGenerated]);
  const indiaPageTitles=indiaTitles(indiaGenerated,indiaClasses,rows.filter(r=>r.library.country==='IN').map(r=>indiaGuideTitle(r.library,r.path.split('/').pop())));
  for(const row of rows) {
    const l=row.library,c=l.capabilities;
    const choose=l.selectionPath;
    const own=shelfById.get(row.id), checks=checkById.get(row.id), india=l.country==='IN', us=l.country==='US';
    const area=india?statePage(l.region):us?usStatePage(l.region):null;
    const crumb=india?indiaBreadcrumb({area,name:l.name},{escape,link}):us?usBreadcrumb({area,name:l.name},{escape,link}):`<nav class="breadcrumbs" aria-label="Breadcrumb">${link('/','Home')} / ${link('/libraries','Libraries')} / <span>${escape(l.name)}</span></nav>`;
    await page(row.path,india?indiaGuideTitle(l,row.path.split('/').pop()):l.name+' — books and catalog',row.summary,`${crumb}<div class="library-heading"><p class="eyebrow">${escape([l.city,l.region,countries[l.country]].filter(Boolean).join(' · '))}</p><h1>${escape(l.name)}</h1>${boxFor(l)}<p class="lede">${escape(row.summary)}</p>${actionsRow(`${oldButton(l)}${guideLink(row.slug)}${india?languageLinks(choose):''}`)}${india?libraryShare(l,row.path):''}</div>${shelfHtml(own)}${checkHtml(checks)}<div class="detail-grid"><section><h2>What MyBookshelf can check here</h2><p>${c.publicAvailability?'Check whether this library has a book.':'Open the library’s own catalog to look for a book.'}</p>${checks?noStoreNote(row.id):''}<p>If the catalog doesn’t answer, MyBookshelf says it couldn’t check, never that the book isn’t there.</p></section><section><h2>Before you visit</h2><p>${escape(row.access)}</p>${ownCatalogAction(l.catalogUrl,'Library’s own catalog ↗')}${l.address&&l.addressSourceUrl?`<h3>${l.addressScope==='campus'?'Campus address':'Published address'}</h3><p>${escape(l.address)}</p>${link(l.addressSourceUrl,'Address source ↗')}`:''}<p>${link(row.officialUrl,'Official library website ↗')}</p>${india?relatedHtml(row,indiaRelated(row),{escape,link,area}):rows.some(other=>other.library.country===l.country && other.id!==l.id)?`<div class="related-guides"><h3>More guides in ${countries[l.country]}</h3>${rows.filter(other=>other.library.country===l.country && other.id!==l.id).map(other=>link(other.path,other.library.name)).join('')}${us&&area&&area.libraries.length>1?link(area.path,`All ${libraryCount(area.libraries.length)} in ${area.state} →`):''}${us?link(US_HUB_PATH,'Libraries in every US state →'):''}</div>`:''}</section></div>${l.branches?.length && !(l.branches.length === 1 && l.branches[0].name === l.name)?`<section><h2>${l.branchClassification==='complete'?l.branchCount+' classified library branches':'Catalog locations'}</h2><p>Location names from the directory; these are not live book holdings.</p><ul class="columns">${l.branches.map(b=>`<li>${escape(b.name)}${b.kind==='locker'?' · Pickup locker':b.kind==='mobile'?' · Mobile service':''}</li>`).join('')}</ul></section>`:''}<section class="trust"><h2>Find, check, save</h2><p>Choose this library in the app, find a book${c.isbnLookup?' or scan its ISBN':''}<span data-check-intro data-off="">, and open the book for a fresh catalog check</span>. Save it to your reading shelf for later. Borrowing happens through the library.</p><p>MyBookshelf is independent and is not operated by or affiliated with ${escape(l.name)}.</p>${l.attribution?`<p>Availability attribution: ${link(l.attribution.url,l.attribution.label)}</p>`:''}${link('mailto:'+contactEmail+'?subject='+encodeURIComponent('Library correction: '+l.name),'Report a problem with these details')}</section>`,{landing:true,schema:[{'@context':'https://schema.org','@type':'Library',name:l.name,url:row.officialUrl,subjectOf:origin+row.path,address:{'@type':'PostalAddress',...(l.address&&l.addressScope==='library'&&l.addressSourceUrl?{streetAddress:l.address}:{}),...(l.city?{addressLocality:l.city}:{}),...(l.region?{addressRegion:l.region}:{}),addressCountry:l.country}},breadcrumbData(l.name,row.path,l.country,area),...(own?[shelfItemList(own,{origin,bookByKey:shelf.bookByKey})]:[])],lastmod:[own?.lastmod,checks?.lastmod].filter(Boolean).sort().at(-1),head:(checks?checkScript:'')+boxScript(l)});
  }
  // Library pages generated from the directory and the checker (no reviewed
  // guide): the directory's facts only, and the shelf.
  for(const row of shelfOnly) {
    const l=row.library,c=l.capabilities,area=statePage(l.region);
    const access=l.accessNote||'Check membership, access and borrowing rules with the library before visiting. A catalog listing does not grant borrowing rights.';
    const cls=indiaClasses.get(row.path),title=indiaPageTitles.get(row.path);
    await page(row.path,title,indiaDescription(l,cls),catalogueSpelling(`${indiaBreadcrumb({area,name:l.name},{escape,link})}<div class="library-heading"><p class="eyebrow">${escape([localityOf(l),l.region,'India'].filter(Boolean).join(' · '))}</p><h1>${escape(indiaHeading(l))}</h1>${boxFor(l,indiaHeading(l))}<p class="lede">${escape(indiaLede(l,cls))}</p>${actionsRow(`${oldButton(l)}${guideLink(row.slug)}${languageLinks(l.selectionPath)}`)}${libraryShare(l,row.path)}</div>${catalogueFacts(l,cls,{escape,checkedOn:row.lastmod,hasBox:Boolean(boxFor(l))})}${shelfHtml(row)}<div class="detail-grid"><section><h2>What MyBookshelf can check here</h2><p>${c.publicAvailability?'Check whether this library has a book: MyBookshelf searches the library’s own catalog when you open a book.':'Open the library’s own catalog to look for a book.'}</p><p>If the catalog doesn’t answer, MyBookshelf says it couldn’t check, never that the book isn’t there.</p></section><section><h2>Before you visit</h2><p>${escape(access)}</p>${ownCatalogAction(l.catalogUrl,indiaCatalogueButton(cls))}${l.address&&l.addressSourceUrl?`<h3>${l.addressScope==='campus'?'Campus address':'Published address'}</h3><p>${escape(l.address)}</p>${link(l.addressSourceUrl,'Address source ↗')}`:''}${relatedHtml(row,indiaRelated(row),{escape,link,area})}</section></div><section class="trust"><h2>Find, check, save</h2><p>Choose this library in the app, find a book${c.isbnLookup?' or scan its ISBN':''}<span data-check-intro data-off="">, and open the book for a fresh catalog check</span>. Save it to your reading shelf for later. Borrowing happens through the library.</p><p>MyBookshelf is independent and is not operated by or affiliated with ${escape(l.name)}. Library details come from MyBookshelf’s library directory.</p>${link('mailto:'+contactEmail+'?subject='+encodeURIComponent('Library correction: '+l.name),'Report a problem with these details')}</section>`),{landing:true,schema:[indiaLibraryStructuredData(l,origin+row.path,{title,origin}),breadcrumbData(l.name,row.path,'IN',area),shelfItemList(row,{origin,bookByKey:shelf.bookByKey,word:'catalogue'})],lastmod:row.lastmod,head:boxScript(l),brand:false});
  }
  // The Indian state pages: each state's library pages, with town and books found.
  for(const area of states.pages) {
    await page(area.path,stateTitle(area.state),stateDescription(area),stateBody(area,{escape,link,others:states.pages.filter(other=>other!==area)}),{className:'directory-page state-page',schema:stateStructuredData(area,origin),lastmod:area.lastmod});
  }
  // The India hub: every state with a page, how many libraries in each, and
  // the reviewed guides as the best-known libraries.
  if(states.pages.length) await page(INDIA_HUB_PATH,indiaHubTitle(),indiaHubDescription(indiaHub),indiaHubBody(indiaHub,{escape,link}),{className:'directory-page state-page india-hub',schema:indiaHubStructuredData(indiaHub,origin),lastmod:states.pages.map(p=>p.lastmod).filter(Boolean).sort().at(-1)});
  // The US state pages and US hub: every state with published US library pages.
  for(const area of usStates.pages) {
    await page(area.path,usStateTitle(area.state),usStateDescription(area),usStateBody(area,{escape,link,others:usStates.pages.filter(other=>other!==area)}),{className:'directory-page state-page',schema:usStateStructuredData(area,origin),lastmod:area.lastmod});
  }
  if(usStates.pages.length) await page(US_HUB_PATH,usHubTitle(),usHubDescription(usHub),usHubBody(usHub,{escape,link}),{className:'directory-page state-page us-hub',schema:usHubStructuredData(usHub,origin),lastmod:usStates.pages.map(p=>p.lastmod).filter(Boolean).sort().at(-1)});
  // US pages without a reviewed guide (owner decisions, 23 November 2026):
  // the directory's facts only, and popular books to check on a tap.
  for(const row of checkOnly) {
    const l=row.library,c=l.capabilities,others=row.related;
    const state=l.region, area=usStatePage(state), title=checkTitle(l);
    const access='Check library-card eligibility, borrowing and pickup rules with the library. A catalog listing does not grant borrowing rights.';
    await page(row.path,title,checkDescription(l),`${usBreadcrumb({area,name:l.name},{escape,link})}<div class="library-heading"><p class="eyebrow">${escape([localityOf(l),l.region,'United States'].filter(Boolean).join(' · '))}</p><h1>${escape(l.name)}</h1>${boxFor(l)}<p class="lede">${escape(checkSummary(l))}</p>${actionsRow(oldButton(l))}</div>${checkHtml(row)}<div class="detail-grid"><section><h2>What MyBookshelf can check here</h2><p>${c.publicAvailability?`<span data-check-intro data-off="${escape(OFF_WORDS.canCheck)}">Check whether this library has a book: MyBookshelf searches the library’s own catalog when you open a book in the app or tap “Check” here.</span>`:'Open the library’s own catalog to look for a book.'}</p>${noStoreNote(row.id)}<p>If the catalog doesn’t answer, MyBookshelf says it couldn’t check, never that the book isn’t there.</p></section><section><h2>Before you visit</h2><p>${escape(access)}</p>${ownCatalogAction(l.catalogUrl,'Library’s own catalog ↗')}${l.address&&l.addressSourceUrl?`<h3>Published address</h3><p>${escape(l.address)}</p>${link(l.addressSourceUrl,'Address source ↗')}`:''}${others.length||area?`<div class="related-guides">${others.length?`<h3>More libraries in ${escape(state)}</h3>${others.map(other=>link(other.path,other.library.name)).join('')}`:''}${area&&area.libraries.length>1?link(area.path,`All ${libraryCount(area.libraries.length)} in ${area.state} →`):''}${link(US_HUB_PATH,'Libraries in every US state →')}</div>`:''}</section></div><section class="trust"><h2>Find, check, save</h2><p>Choose this library in the app, find a book${c.isbnLookup?' or scan its ISBN':''}<span data-check-intro data-off="">, and open the book for a fresh catalog check</span>. Save it to your reading shelf for later. Borrowing happens through the library.</p><p>MyBookshelf is independent and is not operated by or affiliated with ${escape(l.name)}. Library details come from MyBookshelf’s library directory.</p>${link('mailto:'+contactEmail+'?subject='+encodeURIComponent('Library correction: '+l.name),'Report a problem with these details')}</section>`,{landing:true,schema:[indiaLibraryStructuredData(l,origin+row.path,{title,origin}),breadcrumbData(l.name,row.path,'US',area)],lastmod:row.lastmod,head:checkScript+boxScript(l)});
  }
  // India tap-to-check pages (tools/seo/india-pages.mjs): the directory's
  // facts, the India access sentence, and ten widely read books to check on a
  // tap, one book per tap. Nothing is checked in advance and nothing claims a
  // book is there: no shelf, no ItemList.
  for(const row of indiaOnly) {
    const l=row.library,c=l.capabilities,area=statePage(l.region);
    const access=l.accessNote||'Check membership, access and borrowing rules with the library before visiting. A catalog listing does not grant borrowing rights.';
    const cls=indiaClasses.get(row.path),title=indiaPageTitles.get(row.path);
    await page(row.path,title,indiaDescription(l,cls),catalogueSpelling(`${indiaBreadcrumb({area,name:l.name},{escape,link})}<div class="library-heading"><p class="eyebrow">${escape([localityOf(l),l.region,'India'].filter(Boolean).join(' · '))}</p><h1>${escape(indiaHeading(l))}</h1>${boxFor(l,indiaHeading(l))}<p class="lede">${escape(indiaLede(l,cls))}</p>${actionsRow(`${oldButton(l)}${languageLinks(l.selectionPath)}`)}${libraryShare(l,row.path)}</div>${catalogueFacts(l,cls,{escape,hasBox:Boolean(boxFor(l))})}${indiaCheckHtml(row)}<div class="detail-grid"><section><h2>What MyBookshelf can check here</h2><p>${c.publicAvailability?`<span data-check-intro data-off="${escape(OFF_WORDS.canCheck)}">Check whether this library has a book: MyBookshelf searches the library’s own catalog when you open a book in the app or tap “Check” here.</span>`:'Open the library’s own catalog to look for a book.'}</p>${noStoreNote(row.id)}<p>If the catalog doesn’t answer, MyBookshelf says it couldn’t check, never that the book isn’t there.</p></section><section><h2>Before you visit</h2><p>${escape(access)}</p>${ownCatalogAction(l.catalogUrl,indiaCatalogueButton(cls))}${l.address&&l.addressSourceUrl?`<h3>${l.addressScope==='campus'?'Campus address':'Published address'}</h3><p>${escape(l.address)}</p>${link(l.addressSourceUrl,'Address source ↗')}`:''}${relatedHtml(row,indiaRelated(row),{escape,link,area})}</section></div><section class="trust"><h2>Find, check, save</h2><p>Choose this library in the app, find a book${c.isbnLookup?' or scan its ISBN':''}<span data-check-intro data-off="">, and open the book for a fresh catalog check</span>. Save it to your reading shelf for later. Borrowing happens through the library.</p><p>MyBookshelf is independent and is not operated by or affiliated with ${escape(l.name)}. Library details come from MyBookshelf’s library directory.</p>${link('mailto:'+contactEmail+'?subject='+encodeURIComponent('Library correction: '+l.name),'Report a problem with these details')}</section>`),{landing:true,schema:[indiaLibraryStructuredData(l,origin+row.path,{title,origin}),breadcrumbData(l.name,row.path,'IN',area)],lastmod:row.lastmod,head:checkScript+boxScript(l),brand:false});
  }
  // Book pages: every book on a published shelf (Open Library details as
  // stored by the checker) and the libraries whose shelf has it.
  for(const book of shelf.books) {
    const d=book.details,key=book.bookKey;
    const by=d.authors?.length?d.authors.join(', '):'';
    const found=book.libraries.map(({row,checkedOn})=>`<li><div>${link(row.path,row.library.name)}${placeOf(row.library)?` <small>· ${escape(placeOf(row.library))}</small>`:''}<p class="note">Found in the catalog · checked ${escape(longDate(checkedOn))}</p></div>${row.library.selectionPath?`<a href="${escape(libraryBookPath(row.library.selectionPath,key))}" rel="nofollow">Check it now at this library →</a>`:''}</li>`).join('');
    const names=book.libraries.map(({row})=>row.library.name);
    await page(book.path,bookTitle(d),bookDescription(d,names),`<nav class="breadcrumbs" aria-label="Breadcrumb">${link('/','Home')} / ${link('/books','Books')} / <span>${escape(d.title)}</span></nav><div class="book-heading">${d.coverId?`<img class="book-cover" src="${escape(coverUrl(d.coverId,'L'))}" alt="Cover of ${escape(d.title)}" width="180" height="270" decoding="async">`:`<span class="book-cover cover-fallback" aria-hidden="true">${escape(d.title)}</span>`}<div><p class="eyebrow">Book</p><h1>${escape(d.title)}</h1>${by?`<p class="lede">by ${escape(by)}</p>`:''}<div class="actions"><a class="button" href="${escape(appBookPath(key))}">Check my library</a></div>${shareLine(bookShareText(d.title,names),sharedPageUrl(origin+book.path,'book_share'),{escape,label:'Share this book on WhatsApp'})}</div></div><section aria-labelledby="found-heading"><h2 id="found-heading">Found in these libraries</h2><p>MyBookshelf’s catalog check found this book in each library’s own catalog on the date shown. Checking again opens the book in the app with that library chosen.</p><ul class="found-list">${found}</ul><p class="note">A catalog listing is not a copy count, a due date or a shelf location. If a check fails, MyBookshelf says it couldn’t check, never that the book isn’t there.</p></section>${d.description||d.isbns?.length?`<section class="book-about"><h2>About this book</h2>${d.description?`<p>${escape(d.description)}</p><p class="note">Description from ${link(d.openLibraryUrl,'Open Library')}.</p>`:''}${d.isbns?.length?`<p>ISBN: ${d.isbns.map(escape).join(', ')}</p>`:''}</section>`:''}<section class="trust"><h2>Find, check, save</h2><p>Open the book in MyBookshelf, choose your library, and see whether its catalog has it. Save it to your reading shelf for later. Book details come from ${link(d.openLibraryUrl,'Open Library')}.</p><p>MyBookshelf is independent and is not operated by or affiliated with any of these libraries.</p></section>`,{landing:true,className:'book-page',lastmod:book.lastmod,image:d.coverId?{url:coverUrl(d.coverId,'L'),alt:`Cover of ${d.title}`}:null,schema:[{'@context':'https://schema.org','@type':'Book',name:d.title,url:origin+book.path,...(d.authors?.length?{author:d.authors.map(name=>({'@type':'Person',name}))}:{}),...(d.isbns?.length?{isbn:d.isbns[0]}:{}),...(d.coverId?{image:coverUrl(d.coverId,'L')}:{}),sameAs:d.openLibraryUrl},{'@context':'https://schema.org','@type':'BreadcrumbList',itemListElement:[{'@type':'ListItem',position:1,name:'Books',item:origin+'/books'},{'@type':'ListItem',position:2,name:d.title,item:origin+book.path}]}]});
  }
  if (shelf.books.length) await page('/books','Books found in Indian libraries',`${shelf.books.length} books found in the catalogs of ${shelf.libraries.length} Indian libraries, each with the libraries that have it and a free check for your own library.`,`<p class="eyebrow">Books</p><h1>Books found in Indian libraries</h1><p class="lede">Each book was found in at least one library’s own catalog by MyBookshelf’s catalog check. Open a book to see which libraries have it.</p><ul class="book-index">${shelf.books.map(book=>`<li>${link(book.path,book.details.title)}${book.details.authors?.length?` <small>· ${escape(book.details.authors.join(', '))}</small>`:''}<small> · ${book.libraries.length} ${book.libraries.length===1?'library':'libraries'}</small></li>`).join('')}</ul><p>${link('/libraries#india-by-state','Indian libraries by state →')}</p>`,{className:'directory-page',lastmod:shelf.books.map(b=>b.lastmod).sort().at(-1),schema:[{'@context':'https://schema.org','@type':'ItemList',itemListElement:shelf.books.map((b,i)=>({'@type':'ListItem',position:i+1,name:b.details.title,url:origin+b.path}))}]});
  // About (plan C1b, C2): the old landing page's content and the one About
  // text the app shows too (docs/policy/about.md), laid out as the About board.
  const about=aboutText(await readFile(resolve(root,'docs/policy/about.md'),'utf8'));
  const step=item=>{ const [,head,rest]=/^\*\*([^*]+?)\.?\*\*\s*(.+)$/.exec(item) || []; if(!head) throw Error('About: a step needs a bold name'); return `<li><h3>${escape(head)}</h3><p>${inline(rest)}</p></li>`; };
  const corrections=about.section('Corrections and questions').map(blockHtml).join('')
    .replace('Write to us',()=>link('mailto:'+contactEmail,'Write to us')).replace('open an issue',()=>link(SOURCE_REPOSITORY_URL+'/issues/new','open an issue'));
  await page('/about','About MyBookshelf',about.lede,`<section class="hero"><div><h1>Find out if your library has a book, before you go.</h1><p class="lede">${inline(about.lede)}</p><div class="actions"><a class="button button-large" href="/">Open my reading shelf</a>${link('/libraries','Browse featured libraries')}</div></div><figure class="bookshelf-preview" aria-label="An example reading shelf"><div class="hero-shelf" aria-hidden="true"><div class="book one"><small>Paulo Coelho</small><span>The<br>Alchemist</span><i></i></div><div class="book two"><small>A. P. J. Abdul Kalam</small><span>Wings<br>of Fire</span><i></i></div><div class="book three"><small>R. K. Narayan</small><span>Malgudi<br>Days</span><i></i></div><span class="plank"></span></div><figcaption class="preview-caption"><span class="preview-check" aria-hidden="true">✓</span><div><strong>In your library</strong><p>Wings of Fire · Anna Centenary Library, Chennai</p></div></figcaption></figure></section><section class="home-steps" id="how"><h2>How it works</h2><ol class="steps">${about.list('How it works').map(step).join('')}</ol></section><section class="home-details"><div class="public-card"><h2>Built to be trusted</h2><ul class="feature-list">${about.list('Built to be trusted').map(item=>`<li>${inline(item)}</li>`).join('')}</ul></div><div class="public-card"><h2>Explore featured libraries</h2><ul class="country-guides">${[['IN','India'],['US','United States'],['JP','Japan']].map(([code,name])=>`<li><a href="/libraries#${code.toLowerCase()}"><span>${name}</span><span>${guideCount(rows.filter(r=>r.library.country===code).length)}</span></a></li>`).join('')}</ul><p class="note">${countWord(rows.length,true)} reviewed guides to start. Find more libraries by searching for your city or library in the app.</p>${link('/libraries','Explore all featured libraries →')}</div></section><section class="about-uses"><h2>What you can do</h2><ul class="feature-list">${about.list('What you can do').map(item=>`<li>${inline(item)}</li>`).join('')}</ul></section><section><h2>Who makes it</h2><div class="maker-card"><span class="maker-monogram" aria-hidden="true">DR</span><div><strong>Deepak Ravikumar</strong><p>Product manager and creator of MyBookshelf.</p><p>${link('https://www.linkedin.com/in/deepakdhanavel/','LinkedIn')} · ${link('mailto:'+contactEmail,contactEmail)}</p></div></div></section><section><h2>Corrections and questions</h2>${corrections}</section>`,{className:'about-page',schema:[{'@context':'https://schema.org','@type':'AboutPage',url:origin+'/about',about:{'@type':'Person',name:'Deepak Ravikumar',jobTitle:'Product manager',sameAs:'https://www.linkedin.com/in/deepakdhanavel/'}}]});
  // The check as the app makes it (owner decision, 20 November 2026;
  // server/services/libraryBookSearch.js): one any-field search of the chosen
  // library's catalog per book, the 80% title-word rule, ISBN for ISBN-only
  // catalogs, and found / not found / couldn't check.
  await page('/how-it-works','How MyBookshelf works','How MyBookshelf finds books and checks your library’s own catalog: one search for each book, answered found, not found or couldn’t check.',`<h1>Find. Check. Keep.</h1><p class="lede">A book search and a library check answer different questions.</p><section><h2>Find a book</h2><p>Search by title, author or ISBN — with typo tolerance and optional filters for title, author, ISBN, subject and language. Barcode scanning happens on your device. Book details can come from Google Books, Open Library, or the selected library catalog.</p><h2>Check the catalog</h2><p>For each book, MyBookshelf makes one search of your chosen library’s own catalog, across all its fields, for the book’s title (without any subtitle). A catalog entry is a find when at least 80% of the words in the book’s title appear in the entry’s title. A catalog that can only be searched by ISBN is asked for the book’s ISBN instead. Where a library’s public catalog permits storing availability, recent public availability can answer quickly before MyBookshelf falls back to a live check.</p><p>The answer is found, not found, or couldn’t check. Not found means the catalog answered and no entry matched. Couldn’t check means the search failed or took too long; it never means the library lacks the book.</p><p>A find matches title words, so it can be another edition, or another book with the same words in its title. The book’s page lists the catalog entries that matched when the catalog gives them. Ask the library about copies and borrowing.</p><h2>Ratings, reviews and saving for later</h2><p>Anyone can leave a public star rating, quick reader notes, a favourite line or a written review without an account. Average ratings appear on book covers and right below library availability on each book page. Without an account, your reading shelf stays in this browser. An optional account keeps your reading shelf, your library, your Viewed before list and your linked reviews on any device you sign in on. A library’s answer can be up to 30 days old.</p></section><section><h2>Different catalogs, one check</h2><ul class="feature-list"><li>Most catalogs: one search for the book’s title, across all fields.</li><li>Catalogs searched only by ISBN: one search for the book’s ISBN, the one you scanned or typed, or else a recent edition’s. Calil checks Japanese library catalogs this way.</li><li>Website links: use the official catalog when an in-app check is not supported.</li></ul></section><section class="trust"><h2>Privacy in plain words</h2><p>No account is needed and there is no advertising. Without an account, your reading shelf stays in this browser. With an optional account, your saved books, chosen library, Viewed before list and linked reviews are kept in it. Public reviews are visible to everyone, so please keep personal details out of them. Location is used once for Near me and not stored. Hosting and other providers process network requests and may keep operational logs.</p>${link('/privacy','Read the privacy policy →')}</section>`);
  await page('/open-source','Source code and licences','MyBookshelf’s web application is licensed under AGPL-3.0. Find the source, contribution instructions, data attribution and ways to report library corrections.',`<h1>Made to be read, inside and out.</h1><p class="lede">MyBookshelf’s web application is free software under AGPL-3.0.</p><p><a class="button" href="${source}">View the source on GitHub ↗</a></p><section><h2>Code and data</h2><p>AGPL-3.0 permits commercial use and requires corresponding source to be offered for covered modifications, including network use. The licence text in the repository controls.</p><p>Original directory contributions use CC BY 4.0. Dependencies, fonts, library information and other third-party material retain their own terms. See the repository’s NOTICE for credits and data sources.</p><h2>Contribute</h2><p>Follow the README to run the web app and public API. Report a bug or correct library details with an official source. Please keep library card numbers, PINs and other private information out of public issues.</p></section>`);
  for(const name of settings.policyEffectiveDate ? ['support'] : ['privacy','support']) {
    const original=await readFile(resolve(root,'client/public-app/'+name+'.html'),'utf8');
    const content=original.match(/<main[^>]*>([\s\S]*?)<\/main>/i)?.[1];
    if(!content) throw Error('Missing legal page body');
    await page('/'+name,name==='privacy'?'Privacy policy':'Help and support',name==='privacy'?'How MyBookshelf handles your reading shelf, library requests, camera and location, with separate information for the archived native apps.':'Help with your reading shelf on a phone or a computer: finding and scanning books, choosing a library, the answers, and your account.',`<article class="prose">${content.replace(/<nav[\s\S]*?<\/nav>/,'').replace(/<footer[\s\S]*?<\/footer>/,'')}</article>`,{file:name+'.html'});
  }
  if (settings.policyEffectiveDate) {
    // The approved texts replace the website sections; the archived native
    // apps keep their own section, unchanged, below (plan 9, row 14).
    const date = settings.policyEffectiveDate;
    const privacy = policyHtml(await readFile(resolve(root,'docs/policy/privacy.md'),'utf8'), { effectiveDate: date });
    const terms = policyHtml(await readFile(resolve(root,'docs/policy/terms.md'),'utf8'), { effectiveDate: date });
    const old = await readFile(resolve(root,'client/public-app/privacy.html'),'utf8');
    const native = old.match(/<\/section>([\s\S]*?)<footer>/i)?.[1];
    if (!native || !/Library card and PIN/.test(native)) throw Error('Missing native app privacy section');
    await page('/privacy','Privacy policy','How MyBookshelf handles accounts, your reading shelf, the anonymous search log, visit counts, location and camera.',
      `<article class="prose"><h1>${escape(privacy.title)}</h1>${privacy.html}<p>${link('/terms','Terms')}</p><section id="native-apps"><h2>MyBookshelf native apps (iPhone and Android)</h2>${native.replace(/<h2>/g,'<h3>').replace(/<\/h2>/g,'</h3>')}</section></article>`,{file:'privacy.html'});
    await page('/terms','Terms','The terms for using MyBookshelf: who may use it, what it is and is not, and fair use.',
      `<article class="prose"><h1>${escape(terms.title)}</h1>${terms.html}<p>${link('/privacy','Privacy')}</p></article>`,{file:'terms.html'});
  }
  // Visitor guides, built after every other page so each link a guide makes is
  // checked against a page that exists (a guide never links to a missing page).
  if (guides.length) {
    const libraryRows = [...rows, ...shelfOnly, ...indiaOnly, ...checkOnly];
    const known = new Set([...paths, ...guides.map(g => g.path), guidePath(), ...libraryRows.map(r => r.library.selectionPath).filter(Boolean)]);
    // Each library a guide covers: its page, its check link and what its shelf found.
    const libraries = new Map(libraryRows.map(r => {
      const own = shelfById.get(r.id);
      return [r.path.slice('/libraries/'.length), { name: r.library.name, path: r.path, selectionPath: r.library.selectionPath, found: own?.shelf.length || 0, checkedOn: own?.lastmod }];
    }));
    for (const guide of guides) {
      const { body, links } = guideArticle(guide, { libraries, others: moreGuides(guide, guides) });
      for (const href of links) if (!known.has(href)) throw Error(`Guide ${guide.slug} links to a page that does not exist: ${href}`);
      await page(guide.path, guide.title, guide.description, body, { landing: true, schema: guideSchema(guide, origin), lastmod: guide.updated });
    }
    await page(guidePath(), 'Visitor guides to Indian libraries', 'Timings, fees, what to bring and how to join India’s public libraries, and a free way to see if your book is there before you travel.',
      guideIndex(guides), { className: 'directory-page', lastmod: guides.map(g => g.updated).sort().at(-1) });
  }
  await page('/404','Page not found','Find a book, explore featured libraries, or open your reading shelf.',`<p class="eyebrow">Nothing on this page</p><h1>We couldn’t find that page.</h1><p class="lede">Try a library guide or head back to your reading shelf.</p><div class="actions"><a class="button" href="/libraries">Explore libraries</a>${link('/','Open my reading shelf →')}</div>`,{index:false,file:'404.html'});
  // /sitemap.xml stays as it was (everything); /sitemap-india.xml and
  // /sitemap-us.xml split regional hubs, state pages and library pages for Search Console.
  const indiaPaths=states.pages.length?indiaSitemapPaths(indiaHub,indiaItems).filter(p=>paths.includes(p)):[];
  const usPaths=usStates.pages.length?usSitemapPaths(usHub,usItems).filter(p=>paths.includes(p)):[];
  // /select/ (the app's library links, already noindex) is closed to crawlers: a
  // library page's search box is a GET form there, and a crawler that fills in
  // forms must not start catalogue searches. No page ever links a ?find= address.
  await writeFile(resolve(output,'robots.txt'),`User-agent: *\nDisallow: /api/\nDisallow: /select/\nSitemap: ${origin}/sitemap.xml\n${indiaPaths.length?`Sitemap: ${origin}/sitemap-india.xml\n`:''}${usPaths.length?`Sitemap: ${origin}/sitemap-us.xml\n`:''}`);
  if(indiaPaths.length) await writeFile(resolve(output,'sitemap-india.xml'),indiaSitemap(indiaPaths,{indexed:new Set(paths),lastmods,origin,escape}));
  if(usPaths.length) await writeFile(resolve(output,'sitemap-us.xml'),indiaSitemap(usPaths,{indexed:new Set(paths),lastmods,origin,escape}));
  await writeFile(resolve(output,keyFileName()),INDEXNOW_KEY);
  await writeFile(resolve(output,'sitemap.xml'),`<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${paths.map(p=>`<url><loc>${origin+escape(p)}</loc>${lastmods.has(p)?`<lastmod>${lastmods.get(p)}</lastmod>`:''}</url>`).join('')}</urlset>`);
  await writeFile(resolve(output,'seo-report.json'),JSON.stringify({libraryPages:rows.map(r=>r.path),shelfLibraryPages:shelf.libraries.map(r=>r.path),checkLibraryPages:check.libraries.map(r=>r.path),indiaCheckLibraryPages:indiaOnly.map(r=>r.path),statePages:states.pages.map(r=>r.path),indiaHub:states.pages.length?INDIA_HUB_PATH:null,indiaSitemapPages:indiaPaths,usStatePages:usStates.pages.map(r=>r.path),usHub:usStates.pages.length?US_HUB_PATH:null,usSitemapPages:usPaths,bookPages:shelf.books.map(b=>b.path),indexablePages:paths,source},null,2));
  console.log(`Built ${rows.length} library guides, ${shelfOnly.length} more library pages, ${indiaOnly.length} India tap-to-check pages, ${checkOnly.length} more US library pages, ${states.pages.length} Indian state pages, ${usStates.pages.length} US state pages, ${shelf.books.length} book pages and ${paths.length} sitemap URLs.`);
}
if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) await buildPages(process.argv[2]);
