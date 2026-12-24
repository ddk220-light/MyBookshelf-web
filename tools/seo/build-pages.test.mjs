import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { POLICY_EFFECTIVE_DATE, PLACEHOLDER_PATTERN, policyEffectiveDate, withEffectiveDate } from '../../shared/policy-effective-date.mjs';
import { approvedAppLanguages, languageLinks, publishedLibraries, escape, jsonLd, origin, countWord, rootShell, rootTitle, aboutText, contactEmail, shelfPages, shelfData, checkPages, checkData, indiaCheckPages, CHECK_SCRIPT_PATH } from './build-pages.mjs';
import { checkPublication, bookMix, bookMixKey, checkBooks, BOOK_GROUPS, CHECK_BOOKS, GROUP_MOST, PAGE_PLATFORMS, stateAnchor, stateOrder, withCity } from './check-pages.mjs';
import { usPageList, pageCandidates, linkSlug, formatPageList, populationRanking, topCoverage, TOP_LIBRARIES } from './us-pages.mjs';
import { libraryCheckScriptSource, installLibraryChecks } from './library-check-script.mjs';
import { HTML_SECURITY_POLICY } from '../../shared/security-policy.mjs';
import { readGuides } from './guide-pages.mjs';
import { GOOGLE_TAG_SNIPPET } from '../../shared/google-tag.mjs';
import { libraryShareLine, searchBox, hasSearchBox, catalogueFacts, SEARCH_BOX_MAX } from './shelf-pages.mjs';
import { installPageSearch, pageSearchScriptSource } from './page-search-script.mjs';
import { libraryKind } from './shelves-core.mjs';
import usList from '../../shared/us-book-pool.json' with { type: 'json' };
import usPages from '../../shared/seo-us-libraries.json' with { type: 'json' };
import usCities from '../../shared/seo-us-cities.json' with { type: 'json' };
import manifest from '../../shared/seo-libraries.json' with { type: 'json' };
import { createUsListing, getAllLibraries, usListing } from '../../server/services/directory.js';
import { toPublicLibrary } from '../../server/public-v2/directory.js';
import { libraryLinks } from '../../server/public-v2/libraryLinks.js';
import * as stateModule from './state-pages.mjs';

// One page per Indian state with a published library page (guides and
// shelves), and the India hub that lists them.
// The Indian state pages + India hub, and the US state pages + US hub.
const stateCount = (shelf, india = indiaCheckPages(shelf), check = checkPages()) =>
  new Set([...publishedLibraries().filter(r => r.library.country === 'IN'), ...shelf.libraries, ...india.libraries].map(r => r.library.region)).size + 1
  + new Set([...publishedLibraries().filter(r => r.library.country === 'US'), ...check.libraries].map(r => r.library.region)).size + 1;
test('publication is exactly seven India, four US, one Japan; remaining directory stays usable', () => {
  const pages=publishedLibraries(), counts={};
  for(const p of pages) counts[p.library.country]=(counts[p.library.country] || 0)+1;
  assert.deepEqual(counts,{IN:7,US:4,JP:1});
  assert.ok(getAllLibraries().length > pages.length);
  for(const page of pages) assert.deepEqual(page.library,toPublicLibrary(getAllLibraries().find(r=>r.id===page.id)));
  assert.deepEqual(pages.map(p=>p.path),publishedLibraries(getAllLibraries().toReversed()).map(p=>p.path));
});
test('publication rejects missing IDs and collisions rather than generating misleading pages', () => {
  assert.throws(()=>publishedLibraries([],manifest));
  assert.throws(()=>publishedLibraries(getAllLibraries(),[manifest[0],manifest[0]]));
});
test('HTML and JSON-LD cannot escape into executable markup', () => {
  assert.equal(escape('<script>"&'), '&lt;script&gt;&quot;&amp;');
  assert.ok(!jsonLd({name:'</script><script>alert(1)</script>'}).includes('<'));
});
// The smallest app shell Vite could build: its head, the noscript note and the root.
const APP_SHELL = '<!doctype html><html lang="en"><head><meta charset="UTF-8"><title>My reading shelf</title><meta name="description" content="app"><meta name="robots" content="noindex, follow"><meta property="og:title" content="x"></head><body><noscript><p>Old note</p></noscript><div id="root"></div><script type="module" src="/assets/app.js"></script></body></html>';

test('the root page is the app shell made indexable, with the Search Console tag and a link to About for readers without scripts', () => {
  const html = rootShell(APP_SHELL, { siteVerification: 'token123' });
  assert.equal((html.match(/<title>/g) || []).length, 1);
  assert.ok(html.includes(`<title>${escape(rootTitle)}</title>`));
  assert.ok(html.includes('<meta name="robots" content="index, follow">') && !html.includes('noindex'));
  assert.ok(html.includes(`<link rel="canonical" href="${origin}/">`));
  assert.equal((html.match(/name="description"/g) || []).length, 1);
  assert.equal((html.match(/property="og:title"/g) || []).length, 1);
  assert.ok(html.includes('<meta name="google-site-verification" content="token123">'));
  const data = JSON.parse(html.match(/<script type="application\/ld\+json">([^<]+)<\/script>/)[1]);
  assert.deepEqual(data.map(item => [item['@type'], item.url]), [['WebSite', origin + '/']]);
  assert.match(html, /<body><noscript><p>[^<]*<a href="\/about">about MyBookshelf<\/a>/);
  assert.ok(!html.includes('Old note') && html.includes('<div id="root"></div><script type="module" src="/assets/app.js"></script>'));
  assert.ok(!rootShell(APP_SHELL).includes('google-site-verification'));
  assert.throws(() => rootShell('<p>no shell</p>'));
  // The app keeps the same title on that page.
  assert.ok(readFileSync('client/src/v2/ui/AppFrame.tsx', 'utf8').includes(`export const ROOT_TITLE = '${rootTitle}';`));
});
test('one About text: the public page and the app read docs/policy/about.md', () => {
  const about = aboutText(readFileSync('docs/policy/about.md', 'utf8'));
  assert.match(about.lede, /^MyBookshelf keeps a reading shelf/);
  assert.deepEqual(about.list('How it works').map(item => item.match(/^\*\*([^*]+)\*\*/)[1]), ['Find a book.', 'Choose your library.', 'See if it’s there.']);
  assert.equal(about.list('Built to be trusted').length, 4);
  const uses = about.list('What you can do').join(' ');
  for (const words of ['mybookshelf.cloud', 'title, author or ISBN', 'barcode', '**Change**', '**In your library**', '**Not in your library**', '**Couldn’t check right now**', 'suggested books', 'link we email you', 'password', 'join your account', 'On a computer'])
    assert.ok(uses.includes(words), words);
  assert.ok(readFileSync('docs/policy/about.md', 'utf8').includes('Contact: ' + contactEmail));
  // A missing introduction or section stops the build rather than publishing a gap.
  assert.throws(() => aboutText('# About\n'));
  assert.throws(() => aboutText('# About\n\nIntro.\n').list('How it works'));
  if (existsSync('client/dist/about.html')) {
    const page = readFileSync('client/dist/about.html', 'utf8');
    for (const item of about.list('Built to be trusted')) assert.ok(page.includes(escape(item)), item);
    assert.ok(page.includes('<a class="button button-large" href="/">Open my reading shelf</a>'));
    assert.ok(page.includes(`<a href="mailto:${contactEmail}">Write to us</a>`));
    assert.ok(!/gmail|myBookshelf|Version/.test(page));
  }
});
test('built output contains only published library pages and indexable canonical sitemap URLs', () => {
  const report=JSON.parse(readFileSync('client/dist/seo-report.json'));
  assert.equal(report.libraryPages.length,12);
  // Twenty URLs (with /terms: the policy texts carry their committed date),
  // plus the library pages with a shelf that have no guide, the California
  // pages that have no guide, the India tap-to-check pages, the book pages, /books,
  // the Indian state pages and the India hub.
  const shelf=shelfPages(), check=checkPages(), india=indiaCheckPages(shelf), extra=shelf.libraries.filter(r=>!r.guide).length+check.libraries.filter(r=>!r.guide).length+india.libraries.length+shelf.books.length+(shelf.books.length?1:0)+stateCount(shelf,india);
  assert.deepEqual(report.shelfLibraryPages,shelf.libraries.map(r=>r.path));
  assert.deepEqual(report.checkLibraryPages,check.libraries.map(r=>r.path));
  assert.deepEqual(report.indiaCheckLibraryPages,india.libraries.map(r=>r.path));
  assert.deepEqual(report.bookPages,shelf.books.map(b=>b.path));
  assert.ok(report.indexablePages.includes('/terms'));
  const guides=readGuides('.'), guidePages=guides.length?guides.length+1:0;
  assert.equal(report.indexablePages.length,20+extra+guidePages);
  for(const path of report.indexablePages) {
    const html=readFileSync('client/dist/'+(path==='/'?'index':path.slice(1))+'.html','utf8');
    assert.ok(html.includes('content="index, follow"'),path);
    assert.ok(html.includes('rel="canonical" href="'+origin+path+'"'),path);
    for(const match of html.matchAll(/href="(\/[^"#?]*)(?:[?#][^"]*)?"/g)) {
      const target=match[1];
      if(/^\/(app|select)\//.test(target)) continue;
      assert.ok(existsSync('client/dist'+target) || existsSync('client/dist'+target+'.html') || target==='/', 'Broken link: '+target);
    }
  }
  assert.ok(readFileSync('client/dist/404.html','utf8').includes('noindex, follow'));
  assert.ok(readFileSync('client/dist/app/index.html','utf8').includes('noindex, follow'));
  // The root page is the app itself, indexable; the app's other addresses stay noindex.
  assert.ok(report.indexablePages.includes('/'));
  const root=readFileSync('client/dist/index.html','utf8'), shell=readFileSync('client/dist/app/index.html','utf8');
  assert.ok(root.includes('<div id="root"></div>') && root.includes('"@type":"WebSite"'));
  assert.equal(root.match(/<script type="module"[^>]*>/)?.[0], shell.match(/<script type="module"[^>]*>/)?.[0]);
  assert.ok(!shell.includes('rel="canonical"') && !shell.includes('"@type":"WebSite"'));
  assert.ok(!readFileSync('client/dist/sitemap.xml','utf8').includes('/app/'));
  assert.ok(!existsSync('client/dist/site.js'));
  assert.ok(!existsSync('client/dist/libraries/toronto-public-library.html'));
  assert.ok(!readFileSync('client/dist/robots.txt','utf8').includes('Disallow: /app'));
});
test('the built bundle and pages carry the policy date and no placeholder such as [EFFECTIVE DATE]', () => {
  const files=dir=>readdirSync(dir).flatMap(name=>statSync(join(dir,name)).isDirectory()?files(join(dir,name)):[join(dir,name)]);
  const found=[];
  for(const file of files('client/dist').filter(f=>/\.(html|js|css|json|xml|txt|webmanifest)$/.test(f))) {
    const text=readFileSync(file,'utf8');
    const hit=text.match(PLACEHOLDER_PATTERN)?.[0] || (/\.(html|xml)$/.test(file) && text.match(/\{\{[^}]*\}\}/)?.[0]);
    if(hit) found.push(file+': '+hit);
  }
  assert.deepEqual(found,[]);
  const line=`Effective ${POLICY_EFFECTIVE_DATE}.`;
  const bundle=readdirSync('client/dist/assets').filter(f=>f.endsWith('.js')).map(f=>readFileSync('client/dist/assets/'+f,'utf8')).join('');
  assert.ok(bundle.includes(line),'the app bundle has the dated texts');
  assert.ok(readFileSync('client/dist/privacy.html','utf8').includes(`<p>${line}</p>`));
  assert.ok(readFileSync('client/dist/terms.html','utf8').includes(`<p>${line} MyBookshelf is run by Deepak Ravikumar, India.</p>`));
  // The site's date format ("20 November 2026"), and a value the policy check accepts.
  assert.match(POLICY_EFFECTIVE_DATE,/^\d{1,2} (January|February|March|April|May|June|July|August|September|October|November|December) \d{4}$/);
  assert.equal(policyEffectiveDate(POLICY_EFFECTIVE_DATE),POLICY_EFFECTIVE_DATE);
  assert.throws(()=>withEffectiveDate('Effective [EFFECTIVE DATE]. [NAME]'),/placeholder/);
});
test('new South Indian guides are published with HTTPS official sites and honest counts in the copy', () => {
  const pages=publishedLibraries();
  for (const id of ['koha:kalaignar-centenary-library','koha:ernakulam-public-library','egranthalaya:pylib-rrlpy']) {
    const page=pages.find(p=>p.id===id);
    assert.ok(page,id);
    assert.equal(new URL(page.officialUrl).protocol,'https:');
    assert.ok(page.summary.length > 40 && page.access.length > 20);
  }
  assert.equal(countWord(11,true),'Eleven');
  const anna=pages.find(p=>p.id==='koha:anna-centenary-library');
  // The adapter supports both title/author search and exact ISBN lookup; the
  // guide summary and the directory note must say the same.
  assert.ok(anna.library.capabilities.titleSearch && anna.library.capabilities.isbnLookup);
  assert.match(anna.summary,/title or author, or look up an exact ISBN/);
  assert.match(anna.library.accessNote,/title or author, or look up an exact ISBN/);
  if (existsSync('client/dist/about.html')) {
    const home=readFileSync('client/dist/about.html','utf8'), hub=readFileSync('client/dist/libraries.html','utf8');
    assert.ok(home.includes(countWord(pages.length,true)+' reviewed guides') && !home.includes('Nine reviewed'));
    assert.ok(hub.includes(countWord(pages.length,true)+' featured guides'));
    // "Find my library" opens the app's library picker directly (the
    // /app/libraries address does that); the shelf alone does not.
    assert.ok(hub.includes('<a class="button" href="/app/libraries">Find my library</a>'));
    assert.ok(!hub.includes('Choose your library in the app'));
  }
});
test('analytics and Search Console are off by default and, when set, add only the same-origin script and the root-page tag', async () => {
  const { buildPages, pageSettings } = await import('./build-pages.mjs');
  const { mkdtemp, writeFile, readFile, rm, readdir } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  // The Google tag only on Vercel's production build (google-tag.test.mjs).
  assert.deepEqual(pageSettings({}), { analytics: false, siteVerification: null, policyEffectiveDate: POLICY_EFFECTIVE_DATE, googleTag: '' });
  assert.deepEqual(pageSettings({ VITE_ANALYTICS_ENABLED: 'true', GOOGLE_SITE_VERIFICATION: '"><script>' }), { analytics: true, siteVerification: null, policyEffectiveDate: POLICY_EFFECTIVE_DATE, googleTag: '' });
  if (existsSync('client/dist/index.html') && !pageSettings().analytics) {
    assert.ok(!existsSync('client/dist/insights.js'));
    for (const file of ['index.html', 'about.html', 'libraries.html']) {
      const html = readFileSync('client/dist/' + file, 'utf8');
      assert.ok(!html.includes('insights') && !html.includes('google-site-verification'), file);
    }
  }
  const out = await mkdtemp(join(tmpdir(), 'pages-'));
  try {
    await writeFile(join(out, 'index.html'), APP_SHELL);
    const token = 'abcDEF0123456789_-xyzABC';
    await buildPages(out, { analytics: true, siteVerification: token });
    const script = await readFile(join(out, 'insights.js'), 'utf8');
    assert.match(script, /\/_vercel\/insights\/script\.js/);
    assert.ok(!/document\.cookie|localStorage|https?:\/\/(?!mybookshelf\.cloud)/.test(script), 'no cookie, storage or other host');
    const pages = (await readdir(out)).filter(name => name.endsWith('.html'));
    for (const name of pages) {
      const html = await readFile(join(out, name), 'utf8');
      if (name === 'index.html') {
        // The root page is the app, which starts its own visit counter from its bundle.
        assert.ok(html.includes(`<meta name="google-site-verification" content="${token}">`));
        assert.ok(!html.includes('/insights.js'));
        continue;
      }
      assert.ok(!html.includes('google-site-verification'), name);
      assert.ok(html.includes('<script src="/insights.js" defer></script>'), name);
      assert.ok(!html.replace(GOOGLE_TAG_SNIPPET, '').includes('<script>'), 'no inline script but the Google tag (CSP)');
    }
    assert.ok((await readFile(join(out, 'libraries', 'anna-centenary-library.html'), 'utf8')).includes('/insights.js'));
    assert.ok(!(await readFile(join(out, 'app', 'index.html'), 'utf8')).includes('google-site-verification'));
  } finally { await rm(out, { recursive: true, force: true }); }
});

test('every build publishes the policy texts with the committed date and keeps the native-app section', async () => {
  const { buildPages, pageSettings } = await import('./build-pages.mjs');
  const { mkdtemp, writeFile, readFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  // The date is committed (shared/policy-effective-date.mjs); a build setting cannot change it.
  assert.equal(pageSettings({}).policyEffectiveDate, POLICY_EFFECTIVE_DATE);
  assert.equal(pageSettings({ VITE_POLICY_EFFECTIVE_DATE: '1 December 2026' }).policyEffectiveDate, POLICY_EFFECTIVE_DATE);
  const out = await mkdtemp(join(tmpdir(), 'pages-'));
  try {
    await writeFile(join(out, 'index.html'), APP_SHELL);
    await buildPages(out, pageSettings({}));
    const privacy = await readFile(join(out, 'privacy.html'), 'utf8');
    assert.ok(privacy.includes(`<p>Effective ${POLICY_EFFECTIVE_DATE}.</p><h2>Who we are</h2><p>MyBookshelf is a free, independent website and web app at mybookshelf.cloud. It is run by Deepak Ravikumar, India.`));
    // The standard sections, in order, and nothing else at that level before the native apps.
    const headings = [...privacy.split('id="native-apps"')[0].matchAll(/<h2>([^<]+)<\/h2>/g)].map(match => match[1]);
    assert.deepEqual(headings, ['Who we are', 'Scope', 'Information we collect', 'How we use information', 'What we never do', 'Service providers',
      'How long we keep information', 'Your choices and rights', 'Children', 'Changes', 'Contact']);
    assert.match(privacy, /log-in link/);
    assert.match(privacy, /When you sign in, the books on your reading\s+shelf in that browser are added to your account/);
    assert.match(privacy, /<th scope="row">Optional name and email with a request or report<\/th><td>90 days<\/td>/);
    assert.match(privacy, /<a href="mailto:privacy@mybookshelf\.cloud">privacy@mybookshelf\.cloud<\/a>/);
    assert.ok(!/Pwned|What changed|gmail/i.test(privacy), 'no Have I Been Pwned, no change notice, no personal address');
    assert.ok(!privacy.includes('[EFFECTIVE DATE]') && !privacy.includes('Draft for owner'));
    // The published texts start with their title: no reviewers' note ("> Draft ...") above it.
    for (const name of ['privacy', 'terms', 'about']) assert.match(readFileSync(`docs/policy/${name}.md`, 'utf8'), /^# \S/, name);
    // Every service provider is named: GitHub runs the nightly backup, Vercel keeps it encrypted.
    assert.match(privacy, /<th scope="row">GitHub<\/th><td>Running the nightly backup of the accounts database\. The copy is encrypted as it is made, and only the encrypted file is kept, with Vercel\. Only we hold the key that opens it\.<\/td>/);
    assert.match(privacy, /<th scope="row">Vercel<\/th><td>[^<]*, encrypted backups of the accounts database, [^<]*<\/td>/);
    // Visit counts (27 November 2026): one row for the analytics services, how long the counts are kept, in the policy and in the older page's copy.
    assert.match(privacy, /<th scope="row">Analytics services, including Google Analytics<\/th><td>Counting visits \(see <strong>Visit counts<\/strong>\)<\/td>/);
    assert.match(privacy, /<th scope="row">Visit counts<\/th><td>Up to 14 months in our reports<\/td>/);
    assert.match(privacy, /<th scope="row">Google Search Console<\/th><td>[^<]*It adds nothing to our pages\.<\/td>/);
    for (const text of [privacy, readFileSync('client/public-app/privacy.html', 'utf8')]) {
      for (const words of ['We use analytics services, including Google Analytics,', 'your search words or your account', 'Apart from what the analytics services keep'])
        assert.ok(text.replace(/\s+/g, ' ').includes(words), words);
      assert.ok(!/13 months|advertising features|European Economic Area|Vercel Web Analytics/.test(text));
    }
    assert.match(await readFile(join(out, 'terms.html'), 'utf8'), /We use analytics services to understand how MyBookshelf is used\. See Privacy\./);
    // How it works: the one check as the app makes it (20 November 2026), no old rules.
    const how = await readFile(join(out, 'how-it-works.html'), 'utf8');
    for (const words of ['one search of your chosen library’s own catalog, across all its fields', 'at least 80% of the words in the book’s title', 'can only be searched by ISBN',
      'found, not found, or couldn’t check', 'it never means the library lacks the book'])
      assert.ok(how.includes(words), words);
    assert.ok(!/edition matching|title and author check/i.test(how));
    assert.match(how, /<meta name="description" content="How MyBookshelf finds books and checks your library’s own catalog: one search for each book, answered found, not found or couldn’t check\.">/);
    assert.ok(!privacy.includes('Account recently viewed history is off until you turn it on'), 'the old website text is gone');
    assert.match(privacy, /<h2>MyBookshelf native apps \(iPhone and Android\)<\/h2>[\s\S]*<h3>Library card and PIN<\/h3>/);
    assert.match(privacy, /<a href="\/terms">Terms<\/a>/);
    const terms = await readFile(join(out, 'terms.html'), 'utf8');
    assert.match(terms, /You must be 18 or older, or have a parent&#39;s or guardian&#39;s permission\./);
    assert.ok(terms.includes('privacy@mybookshelf.cloud') && !/gmail/.test(terms));
    assert.ok((await readFile(join(out, 'about.html'), 'utf8')).includes('<a href="/terms">Terms</a>'), 'the footer links the published Terms');
    const report = JSON.parse(await readFile(join(out, 'seo-report.json'), 'utf8'));
    const shelf = shelfPages();
    assert.equal(report.indexablePages.length, 20 + shelf.libraries.filter(r => !r.guide).length + checkPages().libraries.filter(r => !r.guide).length + indiaCheckPages(shelf).libraries.length + shelf.books.length + (shelf.books.length ? 1 : 0) + (readGuides('.').length ? readGuides('.').length + 1 : 0) + stateCount(shelf));
    assert.ok(report.indexablePages.includes('/terms'));
  } finally { await rm(out, { recursive: true, force: true }); }
});

// A small shelf data set on real directory libraries and pool books.
function fixtureShelves({ count = 6 } = {}) {
  const { pool, removed } = shelfData();
  const books = {}, checks = {};
  pool.slice(0, 12).forEach((b, i) => {
    books[b.bookKey] = { slug: `fixture-book-${i}`, title: b.title, authors: [b.author], openLibraryUrl: `https://openlibrary.org/works/${b.bookKey.split(':').pop()}`, fetchedOn: '2026-11-21',
      ...(i % 2 ? { coverId: '9153819' } : {}), ...(i === 0 ? { description: 'A short description <b>with</b> "quotes".', isbns: ['9788173711466'], firstPublished: 1999 } : {}) };
  });
  const found = n => Object.fromEntries(pool.slice(0, n).map((b, i) => [b.bookKey, { outcome: 'found', on: i === 1 ? '2026-11-22' : '2026-11-21', matchTitle: b.title }]));
  const withFailures = { ...found(count), [pool[count].bookKey]: { outcome: 'couldnt_check', on: '2026-11-21', reason: 'timeout' }, [pool[count + 1].bookKey]: { outcome: 'not_found', on: '2026-11-21' } };
  const shelves = { libraries: {
    'egranthalaya:jklibraries-srsjammu': { slug: 'srs-central-library', checks: withFailures },
    'koha:anna-centenary-library': { slug: 'ignored-for-a-guide', checks: found(10) },
    'koha:iim-visakhapatnam': { slug: 'iim-visakhapatnam-library', checks: found(4) },
    'koha:goa-dhe-cescaccs': { slug: 'ces-college', checks: found(10) },
  }, books };
  return { shelves, pool, removed };
}
test('shelves: five or more found books make a page, fewer do not; guides gain the shelf; excluded libraries never appear', () => {
  const shelf = shelfPages(fixtureShelves());
  assert.deepEqual(shelf.libraries.map(r => r.path).sort(), ['/libraries/anna-centenary-library', '/libraries/srs-central-library']);
  const srs = shelf.libraries.find(r => r.id === 'egranthalaya:jklibraries-srsjammu');
  assert.equal(srs.shelf.length, 6);
  assert.equal(srs.lastmod, '2026-11-22');
  assert.equal(shelf.libraries.find(r => r.id === 'koha:anna-centenary-library').guide.slug, 'anna-centenary-library');
  assert.equal(shelf.libraries.find(r => r.id === 'koha:anna-centenary-library').shelf.length, 10);
  // A failed check is not on the shelf and is not "not found" on any page.
  assert.ok(!srs.shelf.some(item => item.bookKey === fixtureShelves().pool[6].bookKey));
  assert.equal(shelfPages(fixtureShelves({ count: 4 })).libraries.length, 1);
  // Book pages: every book on a published shelf, with every library that has it.
  assert.equal(shelf.books.length, 10);
  const first = shelf.bookByKey.get(fixtureShelves().pool[0].bookKey);
  assert.deepEqual(first.libraries.map(item => item.row.id), ['koha:anna-centenary-library', 'egranthalaya:jklibraries-srsjammu']);
  // Slug clashes and bad slugs stop the build.
  const bad = fixtureShelves();
  bad.shelves.libraries['egranthalaya:jklibraries-srsjammu'].slug = 'anna-centenary-library';
  assert.throws(() => shelfPages(bad), /collision/);
  const ugly = fixtureShelves();
  ugly.shelves.books[ugly.pool[0].bookKey].slug = 'Bad Slug';
  assert.throws(() => shelfPages(ugly), /slug/);
});
test('library and book pages: shelf section, links both ways, sitemap with check dates, no search text in URLs, CSP-safe HTML', async () => {
  const { buildPages } = await import('./build-pages.mjs');
  const { mkdtemp, writeFile, readFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const out = await mkdtemp(join(tmpdir(), 'pages-'));
  try {
    await writeFile(join(out, 'index.html'), APP_SHELL);
    const shelf = shelfPages(fixtureShelves());
    await buildPages(out, { analytics: false, siteVerification: null, policyEffectiveDate: null }, shelf, undefined, []);
    const read = path => readFile(join(out, path.slice(1) + '.html'), 'utf8');
    const srs = await read('/libraries/srs-central-library');
    // The town its own catalog page publishes (india-library-regions.json `places`) is in the title.
    assert.match(srs, /<title>SRS Central Library, Jammu: Catalogue &amp; Book Search<\/title>/);
    assert.ok(srs.includes('<h1>Search the SRS Central Library catalogue for a book</h1>'));
    assert.match(srs, /<p class="eyebrow">Jammu · Jammu and Kashmir · India<\/p>/);
    assert.match(srs, /<h2 id="shelf-heading">Books found in this library’s catalogue<\/h2>/);
    assert.equal((srs.match(/<li class="shelf-book">/g) || []).length, 6);
    assert.ok(srs.includes('Found in the catalogue · checked 22 November 2026'));
    assert.ok(srs.includes('loading="lazy"') && srs.includes('src="https://covers.openlibrary.org/b/id/9153819-M.jpg"'));
    assert.ok(srs.includes('not operated by or affiliated with SRS Central Library'));
    assert.ok(srs.includes('couldn’t check, never that the book isn’t there'));
    assert.ok(!/copies available|due back|floor \d|shelf number/i.test(srs));
    assert.ok(!srs.includes('Official library website'), 'no official site the directory lacks');
    const data = JSON.parse(srs.match(/<script type="application\/ld\+json">([^<]+)<\/script>/)[1]);
    // The page is MyBookshelf's page about the library, never the library's own website.
    assert.deepEqual(data.map(item => item['@type']), ['WebPage', 'BreadcrumbList', 'ItemList']);
    assert.equal(data[0].name, 'SRS Central Library, Jammu: Catalogue & Book Search');
    assert.deepEqual(data[0].isPartOf, { '@type': 'WebSite', name: 'MyBookshelf', url: origin + '/' });
    assert.equal(data[0].about['@type'], 'Library');
    assert.equal(data[0].about.name, 'SRS Central Library');
    assert.ok(!('url' in data[0].about) && !('sameAs' in data[0].about));
    assert.equal(data[2].name, 'Books found in the SRS Central Library catalogue');
    assert.equal(data[2].itemListElement.length, 6);
    // The guide keeps its reviewed content and gains the shelf.
    const anna = await read('/libraries/anna-centenary-library');
    assert.ok(anna.includes('What MyBookshelf can check here') && anna.includes('Books found in this library’s catalog'));
    assert.equal((anna.match(/<li class="shelf-book">/g) || []).length, 10);
    // No page for fewer than five books, or for an excluded library.
    const { existsSync: exists } = await import('node:fs');
    assert.ok(!exists(join(out, 'libraries/iim-visakhapatnam-library.html')) && !exists(join(out, 'libraries/ces-college.html')));
    // Book page: Book data, a link to each library page and a check at that library.
    const book = shelf.books.find(b => b.details.slug === 'fixture-book-0');
    const page = await read(book.path);
    assert.ok(page.includes('<meta name="robots" content="index, follow">') && page.includes(`<link rel="canonical" href="${origin}${book.path}">`));
    assert.ok(page.includes('href="/libraries/srs-central-library"') && page.includes('href="/libraries/anna-centenary-library"'));
    assert.ok(page.includes(`href="/app/books/${encodeURIComponent(book.bookKey)}">Check my library</a>`));
    assert.ok(page.includes(`href="/select/srs-central-library?book=${encodeURIComponent(book.bookKey)}"`));
    assert.ok(page.includes('A short description &lt;b&gt;with&lt;/b&gt; &quot;quotes&quot;.') && page.includes('Description from <a href="https://openlibrary.org/works/'));
    // Open Library's earliest listed edition is not shown (often a reprint year).
    assert.ok(!page.includes('Earliest edition') && !page.includes('1999'));
    // The top navigation links the book index on every public page.
    assert.match(page, /<nav aria-label="Main navigation">.*<a href="\/books">Books<\/a>.*<\/nav>/);
    assert.match(srs, /<nav aria-label="Main navigation">.*<a href="\/books">Books<\/a>.*<\/nav>/);
    const bookData = JSON.parse(page.match(/<script type="application\/ld\+json">([^<]+)<\/script>/)[1]);
    const ld = bookData.find(item => item['@type'] === 'Book');
    assert.deepEqual([ld.name, ld.author[0].name, ld.isbn, ld.url], [book.details.title, book.details.authors[0], '9788173711466', origin + book.path]);
    assert.ok(bookData.some(item => item['@type'] === 'BreadcrumbList'));
    // Share on WhatsApp (Build C; follow-up 2 December 2026): a plain link
    // under the heading, no script; the shared address is the page with
    // campaign values only (guide_share for library pages, book_share for books).
    const shareOf = (html, label, lead = '') => {
      const match = html.match(new RegExp(`<p class="share-line">${lead}<a class="share-link" href="([^"]+)" target="_blank" rel="noopener noreferrer">${label}<span class="sr-only">, opens in a new tab</span></a></p>`));
      assert.ok(match, 'no share line: ' + label);
      const href = match[1].replace(/&#39;/g, "'").replace(/&amp;/g, '&');
      assert.ok(href.startsWith('https://wa.me/?text='));
      assert.ok(!/[\s"<>“”📚]/u.test(href), 'the message is encoded');
      return decodeURIComponent(href.slice('https://wa.me/?text='.length));
    };
    // "studies at" for a college or university library, "uses" for a public one.
    assert.equal(libraryKind('SRS Central Library'), 'public');
    const srsShare = shareOf(srs, 'Send them this page on WhatsApp', 'Know someone who uses SRS Central Library\\? ');
    assert.equal(srsShare, `📚 Looking for a book? Check the SRS Central Library catalogue for it, free, before you go: ${origin}/libraries/srs-central-library?utm_source=whatsapp&utm_medium=share&utm_campaign=guide_share`);
    assert.match(shareOf(anna, 'Send them this page on WhatsApp', 'Know someone who uses Anna Centenary Library\\? '), /Anna Centenary Library catalogue.*\/libraries\/anna-centenary-library\?utm_source=whatsapp&utm_medium=share&utm_campaign=guide_share$/);
    const academicLine = libraryShareLine('Example College Library', libraryKind('Example College Library'), 'https://example.test/p', { escape: text => String(text) });
    assert.ok(academicLine.startsWith('<p class="share-line">Know someone who studies at Example College Library? <a class="share-link" href="https://wa.me/?text='), academicLine);
    for (const html of [srs, anna]) assert.ok(!html.includes('Share this library on WhatsApp'));
    const bookShare = shareOf(page, 'Share this book on WhatsApp');
    assert.equal(bookShare, `📚 “${book.details.title}” was found in the catalogues of ${book.libraries.length} Indian libraries. See where, and check your own library, free: ${origin}${book.path}?utm_source=whatsapp&utm_medium=share&utm_campaign=book_share`);
    for (const message of [srsShare, bookShare]) assert.ok(!/available|cop(y|ies)|due |q=|search=/i.test(message), message);
    for (const html of [srs, anna, page]) assert.ok(!/<script(?![^>]*(?:application\/ld\+json|googletagmanager))[^>]*>[^<]*wa\.me/.test(html) && !html.includes('onclick'), 'no script for sharing');
    // The book's cover is the link preview (Open Library); other pages keep the site image. Every page names the site.
    const covered = shelf.books.find(b => b.details.coverId), coveredPage = await read(covered.path);
    assert.ok(coveredPage.includes(`<meta property="og:image" content="https://covers.openlibrary.org/b/id/${covered.details.coverId}-L.jpg"><meta property="og:image:alt" content="Cover of ${covered.details.title}"><meta name="twitter:card" content="summary">`));
    for (const html of [srs, page]) assert.ok(html.includes(`<meta property="og:image" content="${origin}/og/site.png"><meta name="twitter:card" content="summary_large_image">`) && !html.includes('og:image:alt'));
    for (const html of [srs, anna, page]) assert.equal((html.match(/<meta property="og:site_name" content="MyBookshelf">/g) || []).length, 1);
    // Library page links to the book page, and the indexes link to both.
    assert.ok(srs.includes(`href="${book.path}"`));
    const hub = await readFile(join(out, 'libraries.html'), 'utf8'), index = await readFile(join(out, 'books.html'), 'utf8');
    // Jammu and Kashmir: the fixture's shelf page and the state's tap pages.
    const jk = 1 + indiaCheckPages(shelf).libraries.filter(r => r.library.region === 'Jammu and Kashmir').length;
    assert.ok(hub.includes('id="india-by-state"') && hub.includes('href="/libraries/srs-central-library"') && hub.includes(`<h3><a href="/libraries/jammu-and-kashmir-libraries">Jammu and Kashmir</a> <small>· ${jk} ${jk === 1 ? 'library' : 'libraries'}</small></h3>`) && hub.includes('href="/books"'));
    for (const b of shelf.books) assert.ok(index.includes(`href="${b.path}"`), b.path);
    // Sitemap: every new page, with the date of its data.
    const sitemap = await readFile(join(out, 'sitemap.xml'), 'utf8');
    assert.ok(sitemap.includes(`<loc>${origin}/libraries/srs-central-library</loc><lastmod>2026-11-22</lastmod>`));
    assert.ok(sitemap.includes(`<loc>${origin}${book.path}</loc><lastmod>2026-11-21</lastmod>`));
    assert.ok(sitemap.includes(`<loc>${origin}/books</loc>`));
    assert.ok(!sitemap.includes('/select/') && !sitemap.includes('/app/'));
    const report = JSON.parse(await readFile(join(out, 'seo-report.json'), 'utf8'));
    assert.equal(report.indexablePages.length, 19 + 1 + checkPages().libraries.filter(r => !r.guide).length + indiaCheckPages(shelf).libraries.length + shelf.books.length + 1 + stateCount(shelf));
    for (const path of report.indexablePages) {
      const html = await readFile(join(out, path === '/' ? 'index.html' : path.slice(1) + '.html'), 'utf8');
      // CSP 'self': no inline style or handler, no inline script but JSON-LD and the Google tag, images only from allowed hosts.
      assert.ok(!/\sstyle=|\son[a-z]+=/i.test(html), path);
      assert.ok(!/<script(?![^>]*(?:type="application\/ld\+json"|type="module"|src="\/))/.test(html.replace(GOOGLE_TAG_SNIPPET, '')), path);
      for (const m of html.matchAll(/<img[^>]+src="([^"]+)"/g)) assert.match(m[1], /^https:\/\/covers\.openlibrary\.org\/b\/id\/\d+-[ML]\.jpg$/, path);
      // No search text in any URL: no q= parameter, and select links carry only the book key.
      for (const m of html.matchAll(/href="([^"]+)"/g)) {
        assert.ok(!/[?&](q|query|search)=/i.test(m[1]), m[1]);
        if (m[1].startsWith('/select/')) assert.match(m[1], /^\/select\/[a-z0-9-]+(\?(book=v1%3A[a-z]+%3A[A-Za-z0-9]+|lang=(ta|hi)))?$/);
        if (m[1].startsWith('/') && !/^\/(app|select)\//.test(m[1])) {
          const target = m[1].split(/[?#]/)[0];
          assert.ok(target === '/' || exists(join(out, target.slice(1) + '.html')) || exists(join(out, target.slice(1))) || /^\/(site\.css|favicon|icon-192\.png|apple-touch|manifest|og\/)/.test(target) || ['/privacy','/support'].includes(target) || target === '/terms', 'Broken link: ' + target + ' on ' + path);
        }
      }
    }
  } finally { await rm(out, { recursive: true, force: true }); }
});

// ---- California pages: popular books checked live on a tap (23 November 2026)

test('the US list: 30 to 120 distinctive books in six groups, each an Open Library work with a cover and an ISBN, dated', () => {
  assert.match(usList.updatedOn, /^\d{4}-\d{2}-\d{2}$/);
  const books = usList.books;
  assert.ok(books.length >= 30 && books.length <= 120, String(books.length));
  assert.deepEqual([...new Set(books.map(book => book.group))].sort(), ['children', 'classic', 'fiction', 'nonfiction', 'spanish', 'ya']);
  for (const book of books) {
    assert.match(book.bookKey, /^v1:openlibrary:OL\d+W$/, book.title);
    assert.match(book.coverId, /^\d+$/, book.title);
    assert.match(book.isbn, /^97[89]\d{10}$/, book.title);
    assert.ok(book.title.trim() && book.author.trim(), book.title);
    // Two or more different words besides a leading article (the matcher drops it), and none of the titles it would confuse.
    assert.ok(book.title.split(/\s+/).length >= 2, book.title);
    assert.ok(new Set(book.title.toLowerCase().replace(/^(the|an?) /, '').split(/[^\p{L}\p{N}']+/u).filter(Boolean)).size >= 2, book.title);
    assert.ok(!/1984|Nineteen Eighty|Sorcerer|Philosopher|piedra filosofal/i.test(book.title), book.title);
  }
  assert.equal(new Set(books.map(book => book.bookKey)).size, books.length);
  assert.equal(new Set(books.map(book => book.coverId)).size, books.length);
  // The app's twenty (its first-open US seed) come first, a mix of the groups, one book per author: the first forty of
  // 23 November 2026 stay in their order, and books added later go at the end.
  assert.ok(new Set(books.slice(0, CHECK_BOOKS).map(book => book.group)).size >= 5);
  assert.equal(new Set(books.slice(0, 20).map(book => book.author)).size, 20);
  assert.deepEqual(books.slice(0, 3).map(book => book.title), ['Remarkably Bright Creatures', 'To Kill a Mockingbird', "Charlotte's Web"]);
  assert.equal(books[39].title, 'Pedro Páramo');
  // Every group has more books than one page takes of it, so pages differ.
  for (const group of BOOK_GROUPS) assert.ok(books.filter(book => book.group === group).length > GROUP_MOST, group);
});

// The 30 California pages' slugs before the pages went nationwide (23 November
// 2026). Slugs are kept forever.
const CALIFORNIA_SLUGS = {
  'bc:aclibrary': 'alameda-county-library', 'bc:beverlyhills': 'beverly-hills-public-library', 'bc:burlingame': 'burlingame-public-library',
  'bc:ccclib': 'contra-costa-county-library', 'bc:dalycity': 'daly-city-public-library', 'bc:glac': 'glendale-library-arts-culture',
  'bc:hayward': 'hayward-public-library', 'bc:lakecountyca': 'lake-county-library', 'bc:livermorelibrary': 'livermore-public-library',
  'bc:marinlibrary': 'marin-county-free-library', 'bc:menlopark': 'menlo-park-library', 'bc:napalibrary': 'napa-county-library',
  'bc:oaklandlibrary': 'oakland-public-library', 'bc:paloalto': 'palo-alto-city-library', 'bc:pleasantonlibrary': 'pleasanton-public-library',
  'bc:rcpl': 'redwood-city-public-library', 'bc:richmondlibrary': 'richmond-public-library-california', 'bc:sbl': 'san-bruno-public-library',
  'bc:sdcl': 'san-diego-county-library', 'bc:sfpl': 'san-francisco-public-library', 'bc:sjpl': 'san-jose-public-library',
  'bc:smcl': 'san-mateo-county-libraries', 'bc:smplibrary': 'san-mateo-public-library', 'bc:sclibrary': 'santa-clara-city-library',
  'bc:sccl': 'santa-clara-county-library', 'bc:smpl': 'santa-monica-public-library', 'bc:sonoma': 'sonoma-county-library',
  'bc:ssf': 'south-san-francisco-public-library', 'bc:sunnyvale': 'sunnyvale-public-library', 'bc:ylpl': 'yorba-linda-public-library',
};

test('US pages: every offered US BiblioCommons, TLC, Koha, Aspen, Polaris, Apollo or Evergreen library has a page, or is left out with a reason; the list is generated and current', () => {
  const offered = pageCandidates(getAllLibraries()).map(entry => entry.id);
  const listed = usPages.libraries.map(item => item.id), out = usPages.leftOut.map(item => item.id);
  assert.equal(new Set([...listed, ...out]).size, listed.length + out.length, 'no library is in both lists');
  assert.deepEqual(listed.toSorted(), offered.filter(id => !out.includes(id)).toSorted(), 'every offered library not left out has a page');
  // Only BiblioCommons, TLC, Koha, Aspen, Polaris, Apollo and Evergreen libraries in the United States, none removed from finding a library or waiting; Canada is untouched.
  for (const entry of getAllLibraries().filter(item => listed.includes(item.id))) {
    assert.equal(entry.country, 'US', entry.id);
    assert.ok(PAGE_PLATFORMS.includes(entry.platform), entry.id);
    assert.ok(['legacy', 'verified', 'connected'].includes(usListing(entry)), entry.id);
  }
  // Every offered TLC library has a page; the ones waiting on their identity have none.
  const tlc = getAllLibraries().filter(entry => entry.platform === 'tlc');
  assert.deepEqual(tlc.filter(entry => usListing(entry) === 'connected').map(entry => entry.id).filter(id => !listed.includes(id)), []);
  assert.ok(tlc.filter(entry => usListing(entry) === 'waiting').length > 0);
  assert.deepEqual(tlc.filter(entry => usListing(entry) === 'waiting' && listed.includes(entry.id)), []);
  // A US Koha library has a page only once it is offered: none waiting, none on a host whose front-page result is not in or not open.
  const koha = getAllLibraries().filter(entry => entry.platform === 'koha' && entry.country === 'US');
  assert.ok(koha.length > 0);
  assert.deepEqual(koha.filter(entry => listed.includes(entry.id) !== (usListing(entry) === 'connected')).map(entry => entry.id), []);
  // The same for Aspen: Greenville (no front-page host, no wall seen) has its page; the rest wait on their hosts' results
  // (CLEVNET and MAIN among them since the coordinator's decision of 24 November 2026).
  const aspen = getAllLibraries().filter(entry => entry.platform === 'aspen' && entry.country === 'US');
  assert.deepEqual(aspen.filter(entry => listed.includes(entry.id) !== (usListing(entry) === 'connected')).map(entry => entry.id), []);
  assert.ok(listed.includes('aspen:greenville-sc'));
  assert.ok(!listed.includes('aspen:_itw_clevnet') && !listed.includes('aspen:_itw_mainlib'));
  // And for Polaris: the libraries on hosts with no robots.txt and no wall seen (Denver, Fairfax, Miami-Dade, Livingston Parish,
  // Carroll County, Riverside, SHARE's 208 members, the 28 Southern Adirondack and Mohawk Valley members their catalog's own list
  // names) and on the front-page hosts the production run of 24 November 2026 found open have their pages; the gated and the
  // waiting ones none.
  const polaris = getAllLibraries().filter(entry => entry.platform === 'polaris');
  assert.deepEqual(polaris.filter(entry => listed.includes(entry.id) !== (usListing(entry) === 'connected')).map(entry => entry.id), []);
  assert.equal(polaris.filter(entry => listed.includes(entry.id)).length, 322);
  for (const id of ['polaris:denver-co', 'polaris:fairfax-county-va', 'polaris:riverside-ca', 'polaris:alexandria-va', 'polaris:dekalb-county-ga']) assert.ok(listed.includes(id), id);
  // And for Apollo: the catalogs agents saw without a wall (Clear Lake, Lawton; and the six whose catalog page an agent read on
  // 24 November 2026) and the two whose hosts the production front-page check found open (Killeen, Rolling Hills) have their pages.
  const apollo = getAllLibraries().filter(entry => entry.platform === 'apollo');
  assert.deepEqual(apollo.filter(entry => listed.includes(entry.id) !== (usListing(entry) === 'connected')).map(entry => entry.id), []);
  assert.deepEqual(apollo.filter(entry => listed.includes(entry.id)).map(entry => entry.id).sort(), ['apollo:anderson-county-ky', 'apollo:brownsville-tx',
    'apollo:clear-lake-ia', 'apollo:gilford-nh', 'apollo:horseshoe-bend-id', 'apollo:killeen-tx', 'apollo:lamar-county-ms', 'apollo:lawton-ok',
    'apollo:orange-city-ia', 'apollo:rolling-hills-consolidated-mo']);
  // And for Evergreen: every Georgia PINES system has its page (USA plan step 8); the network-wide gapines entry, split into
  // them, has none. gapines.org sets Crawl-delay 1, so the pages check one book per tap.
  const pines = getAllLibraries().filter(entry => entry.platform === 'evergreen');
  assert.deepEqual(pines.filter(entry => listed.includes(entry.id) !== (usListing(entry) === 'connected')).map(entry => entry.id), []);
  assert.equal(pines.filter(entry => listed.includes(entry.id)).length, 51);
  assert.ok(!listed.includes('evergreen:gapines'));
  assert.ok(checkPages().libraries.filter(row => row.id.startsWith('evergreen:')).every(row => row.checkAll === false && row.library.region === 'Georgia'));
  assert.ok(!getAllLibraries().some(entry => entry.country === 'CA' && listed.includes(entry.id)));
  // Every offered California entry is in one list, as before (San Bernardino's TLC entry and the California Koha entries wait).
  const california = getAllLibraries().filter(entry => entry.country === 'US' && entry.region === 'California'
    && ['legacy', 'verified', 'connected'].includes(usListing(entry))).map(entry => entry.id);
  assert.deepEqual(california.filter(id => !listed.includes(id) && !out.includes(id)), []);
  for (const item of usPages.leftOut) assert.ok(item.reason.length > 20 && /^\d{4}-\d{2}-\d{2}$/.test(item.on), item.id);
  // The list is what the generator writes (tools/seo/us-pages.mjs): nothing to add, move or date.
  assert.deepEqual(usPageList({ current: usPages, today: '2099-01-01' }), usPages);
  assert.equal(formatPageList(usPages), readFileSync('shared/seo-us-libraries.json', 'utf8'));
  for (const item of usPages.libraries) assert.match(item.on, /^\d{4}-\d{2}-\d{2}$/, item.id);
  // California keeps its 30 BiblioCommons pages and their slugs; Los Angeles (TLC) joins them.
  assert.deepEqual(Object.fromEntries(usPages.libraries.filter(item => item.state === 'California' && item.id.startsWith('bc:')).map(item => [item.id, item.slug])), CALIFORNIA_SLUGS);
  const lapl = usPages.libraries.find(item => item.id === 'tlc:lapl');
  assert.deepEqual({ id: lapl.id, slug: lapl.slug, state: lapl.state, mix: lapl.mix }, { id: 'tlc:lapl', slug: 'los-angeles-public-library', state: 'California',
    mix: bookMixKey(bookMix('tlc:lapl', checkBooks(usList))) });
  assert.ok(lapl.on >= '2026-11-24', lapl.on);
  const check = checkPages();
  assert.equal(check.libraries.length, listed.length);
  // The four reviewed guides keep their slugs; every other slug is the library's /select/ link name, or the
  // name it had before another library of the same name joined the directory, kept in
  // data/library-selection-aliases.json so it still selects the library (Rochester NY, since Rochester NH's Koha entry).
  const guides = check.libraries.filter(row => row.guide).map(row => row.path).sort();
  assert.deepEqual(guides, ['/libraries/alameda-county-library', '/libraries/san-francisco-public-library', '/libraries/san-mateo-county-libraries', '/libraries/santa-clara-county-library']);
  for (const row of check.libraries.filter(item => !item.guide)) {
    if (linkSlug(row.library.selectionPath) !== row.slug) assert.equal(libraryLinks.resolve(row.slug), row.id, row.id);
    assert.ok(!row.library.address && !row.library.officialUrl, 'only facts the directory has');
  }
  // Each page's ten are its own mix of the US list, and its mix field is their fingerprint.
  assert.deepEqual(check.books.map(book => book.bookKey), checkBooks(usList).map(book => book.bookKey));
  for (const row of check.libraries) {
    assert.deepEqual(row.books, bookMix(row.id, checkBooks(usList)), row.id);
    assert.equal(usPages.libraries.find(item => item.id === row.id).mix, bookMixKey(row.books), row.id);
  }
  // A slug clash, a page also left out, a library outside its state or a non-BiblioCommons library stops the build.
  const publication = pages => checkPublication({ entries: getAllLibraries(), toPublic: toPublicLibrary, manifest, pages, pool: usList });
  assert.throws(() => publication({ ...usPages, libraries: [...usPages.libraries, { id: 'bc:marinet', slug: 'marinet', state: 'California', on: '2026-11-23' }] }), /left out/);
  assert.throws(() => publication({ ...usPages, libraries: [usPages.libraries[1], { ...usPages.libraries[2], slug: usPages.libraries[1].slug }] }), /collision/);
  assert.throws(() => publication({ ...usPages, libraries: [{ ...usPages.libraries[0], state: 'Oregon' }] }), /Not a Oregon library/);
  assert.throws(() => publication({ ...usPages, libraries: [{ id: 'vega:_itw_nypl', slug: 'nypl', state: 'New York', on: '2026-11-23' }] }), /Not a US library of a family with pages/);
  assert.throws(() => publication({ ...usPages, libraries: [{ ...usPages.libraries[0], on: undefined }] }), /date/);
  assert.throws(() => checkPublication({ entries: getAllLibraries(), toPublic: toPublicLibrary, manifest, pages: usPages, pool: { ...usList, updatedOn: undefined } }), /updatedOn/);
  // A page whose books changed since its date (a mix that is not its books') stops the build until the list is made current.
  assert.throws(() => publication({ ...usPages, libraries: [{ ...usPages.libraries[0], mix: '000000000000' }] }), /books changed since its date/);
  assert.throws(() => publication({ ...usPages, libraries: [{ ...usPages.libraries[0], mix: undefined }] }), /books changed since its date/);
});

test('the generator keeps slugs and dates, adds a new library with its /select/ name and today, and drops one left out', () => {
  const current = { ...usPages, libraries: usPages.libraries.filter(item => item.id !== 'bc:seattle') };
  const next = usPageList({ current, today: '2027-01-05' });
  const seattle = next.libraries.find(item => item.id === 'bc:seattle');
  const seattleMix = bookMixKey(bookMix('bc:seattle', checkBooks(usList)));
  assert.deepEqual(seattle, { id: 'bc:seattle', slug: 'the-seattle-public-library', state: 'Washington', on: '2027-01-05', mix: seattleMix });
  assert.deepEqual(next.libraries.filter(item => item.id !== 'bc:seattle'), current.libraries);
  // A library whose state changed is dated again; a new left-out entry leaves the list.
  const moved = usPageList({ current: { ...usPages, libraries: usPages.libraries.map(item => item.id === 'bc:tacoma' ? { ...item, state: 'Oregon' } : item) }, today: '2027-01-05' });
  const tacomaMix = bookMixKey(bookMix('bc:tacoma', checkBooks(usList)));
  assert.deepEqual(moved.libraries.find(item => item.id === 'bc:tacoma'), { id: 'bc:tacoma', slug: 'tacoma-public-library', state: 'Washington', on: '2027-01-05', mix: tacomaMix });
  const out = usPageList({ current: { ...usPages, leftOut: [...usPages.leftOut, { id: 'bc:tacoma', reason: 'test', on: '2027-01-05' }] }, today: '2027-01-05' });
  assert.ok(!out.libraries.some(item => item.id === 'bc:tacoma'));
  // Order: the first states, then the others alphabetically; by name within a state.
  assert.deepEqual([...new Set(usPages.libraries.map(item => item.state))].slice(0, 4), ['California', 'Washington', 'New Jersey', 'Arizona']);
  assert.deepEqual(stateOrder(['Texas', 'New Jersey', 'Alaska', 'California', 'Washington'], usPages.firstStates), ['California', 'Washington', 'New Jersey', 'Alaska', 'Texas']);
  assert.equal(stateAnchor('New Jersey'), 'us-new-jersey');
  assert.throws(() => usPageList({ current: usPages }), /today/);
});

// ---- The per-library book mix (owner, 24 November 2026: "Vary per library")

const listBooks = () => checkBooks(usList);
const keysOf = books => books.map(book => book.bookKey);

test('book mix: the same library always gets the same ten, whatever the order of the list or the other libraries', () => {
  const books = listBooks();
  for (const id of ['bc:oaklandlibrary', 'tlc:lapl', 'polaris:denver-co', 'evergreen:athens-regional-library-system']) {
    const mix = bookMix(id, books);
    assert.equal(mix.length, CHECK_BOOKS, id);
    assert.deepEqual(keysOf(bookMix(id, books)), keysOf(mix), id);
    // The list's order is not the seed: a reversed or shuffled list gives the same ten in the same order.
    assert.deepEqual(keysOf(bookMix(id, books.toReversed())), keysOf(mix), id);
    assert.deepEqual(keysOf(bookMix(id, books.toSorted((a, b) => a.title.localeCompare(b.title)))), keysOf(mix), id);
  }
  // A known mix, so a change to the method shows up here (Oakland, the first California page).
  assert.equal(bookMixKey(bookMix('bc:oaklandlibrary', books)), usPages.libraries.find(item => item.id === 'bc:oaklandlibrary').mix);
  // Libraries differ: a few IDs give a few different mixes.
  assert.equal(new Set(['bc:oaklandlibrary', 'bc:sfpl', 'bc:seattle', 'tlc:lapl'].map(id => keysOf(bookMix(id, books)).join())).size, 4);
  assert.throws(() => bookMix('', books), /library ID/);
  // Each page's mix is that of its own ID alone; the other pages, and their order, play no part.
  for (const item of usPages.libraries) assert.equal(item.mix, bookMixKey(bookMix(item.id, books)), item.id);
  const fewer = usPageList({ current: { ...usPages, libraries: usPages.libraries.filter((item, i) => i % 2 === 0) }, today: '2027-01-05' });
  for (const item of fewer.libraries) assert.equal(item.mix, usPages.libraries.find(page => page.id === item.id).mix, item.id);
});

test('book mix: changing one library\'s books changes no other page and no other page\'s date', () => {
  const books = listBooks();
  // One page whose mix is out of date (as after its books changed) is dated again; every other page keeps its date.
  const stale = { ...usPages, libraries: usPages.libraries.map(item => item.id === 'bc:tacoma' ? { ...item, mix: 'stale0000000' } : item) };
  const next = usPageList({ current: stale, today: '2027-01-05' });
  assert.deepEqual(next.libraries.filter(item => item.on === '2027-01-05').map(item => item.id), ['bc:tacoma']);
  assert.deepEqual(next.libraries.find(item => item.id === 'bc:tacoma'), { ...usPages.libraries.find(item => item.id === 'bc:tacoma'), on: '2027-01-05' });
  // A book added to the list moves only the pages where it ranks among their ten; their dates move, the others' do not.
  const added = { ...usList, books: [...usList.books, { group: 'fiction', title: 'A Test Book of Many Words', author: 'Test Author', bookKey: 'v1:openlibrary:OL999999999W', isbn: '9780000000002', coverId: '1' }] };
  const after = usPageList({ current: usPages, today: '2027-01-05', pool: added });
  const changed = after.libraries.filter(item => item.on === '2027-01-05');
  assert.ok(changed.length > 0 && changed.length < usPages.libraries.length / 4, String(changed.length));
  for (const item of after.libraries) {
    const mix = bookMix(item.id, checkBooks(added));
    const before = usPages.libraries.find(page => page.id === item.id);
    if (mix.some(book => book.bookKey === 'v1:openlibrary:OL999999999W')) assert.equal(item.on, '2027-01-05', item.id);
    else {
      // The page that does not take the new book keeps the same ten, the same fingerprint and its date.
      assert.deepEqual(keysOf(mix), keysOf(bookMix(item.id, books)), item.id);
      assert.deepEqual(item, before, item.id);
    }
  }
});

test('book mix: every page has a spread of the six groups, at most three of one, ten different books and authors', () => {
  const check = checkPages();
  assert.ok(check.libraries.length > 500);
  for (const row of check.libraries) {
    assert.equal(row.books.length, CHECK_BOOKS, row.id);
    assert.equal(new Set(keysOf(row.books)).size, CHECK_BOOKS, row.id);
    assert.equal(new Set(row.books.map(book => book.author.toLowerCase())).size, CHECK_BOOKS, row.id);
    const groups = Object.groupBy(row.books, book => book.group);
    assert.deepEqual(Object.keys(groups).sort(), [...BOOK_GROUPS].sort(), row.id);
    assert.ok(Object.values(groups).every(list => list.length <= GROUP_MOST), row.id);
    for (const book of row.books) assert.ok(usList.books.some(item => item.bookKey === book.bookKey && item.title === book.title) && /^\d+$/.test(book.coverId), row.id);
  }
  // A short list (one book of most groups) still fills the page, past the group limit, with what it has.
  const short = [...BOOK_GROUPS.map((group, i) => ({ group, title: 'T' + i, author: 'A' + i, bookKey: `v1:openlibrary:OL${i + 1}W`, coverId: '1' })),
    ...[6, 7, 8, 9].map(i => ({ group: 'fiction', title: 'T' + i, author: 'A' + i, bookKey: `v1:openlibrary:OL${i + 1}W`, coverId: '1' }))];
  assert.equal(bookMix('bc:x', short).length, 10);
  // One book per author: two by one author never share a page.
  const twin = [...short.slice(0, 9), { ...short[9], author: 'A0' }];
  assert.equal(bookMix('bc:x', twin).length, 9);
});

test('book mix: pages are distinct, sharing on average fewer than two of their ten books', () => {
  const check = checkPages();
  const sets = check.libraries.map(row => new Set(keysOf(row.books)));
  let shared = 0, pairs = 0, most = 0;
  for (let i = 0; i < sets.length; i += 1) for (let j = i + 1; j < sets.length; j += 1) {
    let both = 0;
    for (const key of sets[i]) if (sets[j].has(key)) both += 1;
    shared += both; pairs += 1; most = Math.max(most, both);
  }
  // 24 November 2026, 710 pages and 80 books: 1.26 books in common on average, at most 7; no two pages alike.
  assert.ok(shared / pairs < 2, String(shared / pairs));
  assert.ok(most < CHECK_BOOKS, String(most));
  assert.equal(new Set(sets.map(set => [...set].sort().join())).size, sets.length);
  // Every book of the list is on some pages, none on most.
  const uses = new Map();
  for (const set of sets) for (const key of set) uses.set(key, (uses.get(key) || 0) + 1);
  assert.equal(uses.size, listBooks().length);
  assert.ok(Math.max(...uses.values()) < sets.length / 4);
});

// ---- The 500 largest offered US libraries (owner, 24 November 2026: "static pages for the biggest 500 libraries")

test('the 500 largest offered US libraries by population each have a page, or are a consortium catalog whose members have theirs', () => {
  const ranking = populationRanking();
  const offered = getAllLibraries().filter(entry => entry.country === 'US' && ['legacy', 'verified', 'connected'].includes(usListing(entry)));
  assert.equal(ranking.length, offered.length, 'every offered US library is ranked');
  for (let i = 1; i < ranking.length; i += 1) assert.ok((ranking[i - 1].population ?? -1) >= (ranking[i].population ?? -1), ranking[i].id);
  assert.equal(TOP_LIBRARIES, 500);
  const top = topCoverage({ file: usPages });
  assert.equal(top.length, 500);
  const without = top.filter(row => !row.slug);
  // Each one without a page is in leftOut: a consortium's shared catalog whose members have their own pages.
  for (const row of without) {
    assert.ok(row.leftOut, `#${row.rank} ${row.id} has no page and is not left out`);
    assert.ok(row.leftOut.sameCatalogAs && usPages.libraries.some(item => item.id === row.leftOut.sameCatalogAs), row.id);
  }
  assert.deepEqual(without.map(row => row.id), ['bc:ccslib', 'bc:llc', 'bc:marinet', 'bc:lplp', 'bc:pac2']);
  // Every page of the 500 is built (a checkable library with its page in the build).
  const built = new Set(checkPages().libraries.map(row => row.id));
  for (const row of top.filter(item => item.slug)) assert.ok(built.has(row.id), row.id);
  // 12 December 2026: Los Angeles first; the 500th serves 8,621 people (Hamlin Public Library, NY).
  assert.equal(top[0].id, 'tlc:lapl');
  assert.equal(top.at(-1).population, 8621);
  assert.ok(top.every(row => Number.isInteger(row.population)));
  // A library offered without a population row stops the ranking until the file is made again.
  assert.throws(() => populationRanking({ rows: [] }), /No population row/);
});

test('left out: consortium catalogs whose members have their own pages, schools, colleges and moved catalogs, each with a reason', () => {
  const byId = new Map(getAllLibraries().map(entry => [entry.id, entry]));
  const listed = new Set(usPages.libraries.map(item => item.id));
  const branches = id => (byId.get(id).branches || []).map(branch => branch.name).sort();
  const consortia = usPages.leftOut.filter(item => item.sameCatalogAs);
  assert.deepEqual(consortia.map(item => item.id).sort(), ['bc:ccslib', 'bc:llc', 'bc:lplp', 'bc:marinet', 'bc:pac2']);
  for (const item of consortia) {
    // The page it duplicates exists and shows the same locations.
    assert.ok(listed.has(item.sameCatalogAs), item.id);
    assert.deepEqual(branches(item.id), branches(item.sameCatalogAs), item.id);
    assert.ok(branches(item.id).length > 1, item.id);
  }
  // Kids' catalogs and the other school entries are already off the US list (us-catalogs-listed.json removed).
  for (const id of ['bc:indyplkids', 'bc:stplkids', 'bc:godfrey-lee']) assert.equal(usListing(byId.get(id)), 'removed', id);
  // School-and-public libraries that the IMLS survey lists as public libraries keep their pages.
  for (const id of ['bc:tahq', 'bc:thornapplekellogg']) assert.ok(listed.has(id), id);
});

test('city corrections: the system’s own city from the IMLS survey, with its record; never from a name', () => {
  const byId = new Map(getAllLibraries().map(entry => [entry.id, toPublicLibrary(entry)]));
  const listed = new Set(usPages.libraries.map(item => item.id));
  const cities = usCities.cities;
  assert.ok(Object.keys(cities).length >= 40);
  for (const [id, item] of Object.entries(cities)) {
    assert.ok(listed.has(id), 'only libraries with a page: ' + id);
    assert.match(item.on, /^\d{4}-\d{2}-\d{2}$/, id);
    // The value replaces what the directory still says.
    assert.equal(item.replaces, byId.get(id).city, id);
    if (item.city === null) { assert.ok(item.evidence.note.length > 60, id); continue; }
    // The city is the one in the IMLS record's address, which names the library system.
    assert.match(item.evidence.fscsKey, /^[A-Z]{2}\d{4}$/, id);
    assert.ok(item.evidence.address.endsWith(`, ${item.city.toUpperCase()}, ${item.evidence.fscsKey.slice(0, 2)} ${item.evidence.address.match(/(\d{5})$/)[1]}`), id);
    assert.ok(item.evidence.name.length > 3, id);
    assert.notEqual(item.city, item.replaces, id);
    // A correction of capitals only (a town with capitals inside its name) cites the system's own published spelling of
    // that town for the library at its IMLS address, never a guess (pre-release review, 24 November 2026).
    if (item.city.toLowerCase() === String(item.replaces).toLowerCase()) {
      assert.ok(/[a-z][A-Z]/.test(item.city), id);
      assert.ok(item.evidence.published.includes(item.city) && item.evidence.published.includes(item.evidence.fscsKey), id);
    }
  }
  // LaFayette and LaGrange, Georgia (PINES): IMLS writes them in capitals, the systems' own names keep the inner capital.
  assert.equal(cities['evergreen:cherokee-regional-ga'].city, 'LaFayette');
  assert.equal(cities['evergreen:troup-harris-regional-ga'].city, 'LaGrange');
  // San Diego County Library is in San Diego, not its 4S Ranch branch; MORE Libraries shows Wisconsin only.
  const check = checkPages();
  const row = id => check.libraries.find(item => item.id === id);
  assert.equal(row('bc:sdcl').library.city, 'San Diego');
  assert.equal(row('bc:sccl').library.city, 'Campbell');
  assert.equal(row('bc:more').library.city, null);
  assert.equal(row('evergreen:cherokee-regional-ga').library.city, 'LaFayette');
  assert.equal(row('evergreen:troup-harris-regional-ga').library.city, 'LaGrange');
  assert.equal(row('bc:seattle').library.city, 'Seattle', 'a library without a correction keeps the directory’s city');
  assert.deepEqual(withCity({ city: 'A', region: 'B' }, { city: null }), { city: null, region: 'B' });
  // The build never reads the research files.
  assert.ok(!/planning\//.test(readFileSync('tools/seo/check-pages.mjs', 'utf8') + readFileSync('tools/seo/build-pages.mjs', 'utf8') + readFileSync('tools/seo/us-pages.mjs', 'utf8') + JSON.stringify(usCities)));
});

// One build into a temporary folder, shared by the tests below.
let built = null;
after(async () => { if (built) { const { rm } = await import('node:fs/promises'); await rm(built.out, { recursive: true, force: true }); } });
async function buildOnce() {
  if (built) return built;
  const { buildPages } = await import('./build-pages.mjs');
  const { mkdtemp, writeFile } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const out = await mkdtemp(join(tmpdir(), 'check-pages-'));
  await writeFile(join(out, 'index.html'), APP_SHELL);
  await buildPages(out, { analytics: false, siteVerification: null, policyEffectiveDate: null });
  built = { out, read: path => readFileSync(join(out, path.slice(1) + '.html'), 'utf8') };
  return built;
}
const usPaths = () => checkPages().libraries.map(row => row.path);

test('US pages: the directory’s facts, ten books to check, a button and an app link per book, and no found claim', async () => {
  const { read } = await buildOnce();
  const oakland = read('/libraries/oakland-public-library');
  assert.match(oakland, /<title>Oakland Public Library: Catalog &amp; Book Search \| MyBookshelf<\/title>|<title>Oakland Public Library: Catalog &amp; Book Search<\/title>/);
  assert.match(oakland, /<meta name="description" content="Check if the Oakland Public Library \(Oakland, California\) has your book\.[^"]*popular books[^"]*">/);
  assert.match(oakland, /<p class="eyebrow">Oakland · California · United States<\/p>/);
  assert.ok(oakland.includes('<a class="button button-secondary" href="https://oaklandlibrary.bibliocommons.com/">Library’s own catalog ↗</a>'));
  assert.ok(oakland.includes('<h2 id="check-heading">Popular books: check this library’s catalog</h2>'));
  assert.ok(oakland.includes('They are books to check, not books known to be in Oakland Public Library.'));
  assert.ok(oakland.includes('Nothing is checked before you tap, and no answer is kept.'));
  assert.ok(oakland.includes('not operated by or affiliated with Oakland Public Library'));
  assert.ok(oakland.includes('couldn’t check, never that the book isn’t there'));
  assert.equal((oakland.match(/<li class="check-book" /g) || []).length, CHECK_BOOKS);
  assert.equal((oakland.match(/<button type="button" class="button button-secondary" data-check hidden>Check<span class="sr-only">: [^<]+ at Oakland Public Library<\/span><\/button>/g) || []).length, CHECK_BOOKS);
  assert.ok(oakland.includes('<button type="button" class="button" data-check-all hidden>Check all 10</button>'));
  // Oakland's own ten, in its order.
  const oaklandBooks = bookMix('bc:oaklandlibrary', checkBooks(usList));
  assert.deepEqual([...oakland.matchAll(/<li class="check-book" data-book-key="([^"]+)"/g)].map(match => match[1]), oaklandBooks.map(book => book.bookKey));
  for (const book of oaklandBooks) {
    assert.ok(oakland.includes(`data-book-key="${book.bookKey}"`), book.title);
    assert.ok(oakland.includes(`<a href="/select/oakland-public-library?book=${encodeURIComponent(book.bookKey)}" rel="nofollow">Check in the app<span class="sr-only">: `), book.title);
    assert.ok(oakland.includes(`src="https://covers.openlibrary.org/b/id/${book.coverId}-M.jpg"`), book.title);
  }
  assert.ok(oakland.includes('data-library-check data-library-id="bc:oaklandlibrary" data-library-country="US"'));
  // A catalog with a Crawl-delay (Greenville's Aspen Discovery, 20 s) checks one book per tap: no "Check all".
  const greenville = read('/libraries/greenville-county-library-system');
  assert.equal((greenville.match(/data-check hidden>Check<span class="sr-only">: [^<]+ at Greenville County Library System<\/span><\/button>/g) || []).length, CHECK_BOOKS);
  assert.ok(greenville.includes('Nothing is checked before you tap, and no answer is kept.'));
  assert.ok(!greenville.includes('data-check-all'));
  assert.ok(!oakland.includes('Official library website'), 'no official site the directory lacks');
  // Structured data: WebPage (about Library, no misleading official url) and 4-level BreadcrumbList only, nothing that lists the books.
  const data = JSON.parse(oakland.match(/<script type="application\/ld\+json">([^<]+)<\/script>/)[1]);
  assert.deepEqual(data.map(item => item['@type']), ['WebPage', 'BreadcrumbList']);
  assert.equal(data[0].about['@type'], 'Library');
  assert.ok(!('url' in data[0].about));
  assert.deepEqual(data[0].about.address, { '@type': 'PostalAddress', addressLocality: 'Oakland', addressRegion: 'California', addressCountry: 'US' });
  assert.deepEqual(data[1].itemListElement.map(item => item.item), ['/libraries', '/libraries/us', '/libraries/california-libraries', '/libraries/oakland-public-library'].map(path => origin + path));
  // A guide keeps its reviewed text and gains the same section.
  const sfpl = read('/libraries/san-francisco-public-library');
  const guide = manifest.find(item => item.id === 'bc:sfpl');
  assert.ok(sfpl.includes(`<p class="lede">${escape(guide.summary)}</p>`) && sfpl.includes(escape(guide.access)) && sfpl.includes('Official library website ↗'));
  assert.ok(sfpl.includes('Popular books: check this library’s catalog') && sfpl.includes('at San Francisco Public Library</span></button>'));
  assert.ok(sfpl.includes(`<script src="${CHECK_SCRIPT_PATH}" defer></script>`));
  const sfplData = JSON.parse(sfpl.match(/<script type="application\/ld\+json">([^<]+)<\/script>/)[1]);
  assert.deepEqual(sfplData.map(item => item['@type']), ['WebPage', 'Library', 'BreadcrumbList']);
  // Other states: the same page, in its state, with links to that state's pages and hubs.
  const seattle = read('/libraries/the-seattle-public-library');
  assert.match(seattle, /<title>The Seattle Public Library: Catalog &amp; Book Search(?: \| MyBookshelf)?<\/title>/);
  assert.match(seattle, /<meta name="description" content="Check if The Seattle Public Library \(Seattle, Washington\) has your book\.[^"]*">/);
  assert.ok(seattle.includes('<p class="eyebrow">Seattle · Washington · United States</p>'));
  assert.ok(seattle.includes('<a href="/libraries/us">United States</a> / <a href="/libraries/washington-libraries">Washington</a> / <span>The Seattle Public Library</span></nav>'));
  assert.ok(seattle.includes('They are books to check, not books known to be in The Seattle Public Library.'));
  assert.ok(seattle.includes('<h3>More libraries in Washington</h3>'));
  const washington = checkPages().libraries.filter(row => row.library.region === 'Washington');
  for (const m of seattle.slice(seattle.indexOf('More libraries in Washington')).matchAll(/href="(\/libraries\/[^"]+)"/g)) {
    if (m[1] === '/libraries/us' || m[1] === '/libraries/washington-libraries') continue;
    assert.ok(washington.some(row => row.path === m[1]), m[1]);
  }
  const kcls = read('/libraries/king-county-library-system');
  assert.ok(kcls.includes('<title>King County Library System, Issaquah: Catalog &amp; Book Search</title>'), 'the IMLS city, not "King County"');
  const sdcl = read('/libraries/san-diego-county-library');
  assert.ok(sdcl.includes('<p class="eyebrow">San Diego · California · United States</p>') && !sdcl.includes('4S Ranch ·'));
  const more = read('/libraries/more-libraries');
  assert.ok(more.includes('<p class="eyebrow">Wisconsin · United States</p>') && !more.includes('Francis Creek'));
  // No found claim, count, due date or shelf location on any US page.
  for (const path of usPaths()) {
    const html = read(path);
    assert.ok(!/Found in the catalog|Books found in this|found in its catalog|In your library|Not in your library|checked \d{1,2} [A-Z][a-z]+ \d{4}|"ItemList"/.test(html), path);
    assert.ok(!/copies available|available now|due back|on the shelf|floor \d|shelf number|call number/i.test(html), path);
    assert.ok(html.includes(`<script src="${CHECK_SCRIPT_PATH}" defer></script>`), path);
    // No search text in any address: book keys and library slugs only.
    for (const m of html.matchAll(/href="([^"]+)"/g)) assert.ok(!/[?&](q|query|search|term)=/i.test(m[1]), m[1]);
  }
});

test('an arrow link keeps a space before its arrow, and a breadcrumb’s last part is an item like the others', async () => {
  const { read } = await buildOnce();
  for (const path of ['/libraries/oakland-public-library', '/libraries/anna-centenary-library', '/libraries', '/', '/about', '/404', ...usPaths()]) {
    let html;
    try { html = read(path); } catch { continue; }
    // The link is a flex box (site.css): a plain space after a hidden word or before a text of its own is dropped.
    assert.ok(!/[^\s;][→↗]/.test(html.replace(GOOGLE_TAG_SNIPPET, '')), path);
    assert.ok(!/<\/span>\s[→↗]/.test(html), path);
    for (const [, crumbs] of html.matchAll(/<nav class="breadcrumbs"[^>]*>(.*?)<\/nav>/g)) assert.match(crumbs, / \/ <span>[^<]+<\/span>$/, path);
  }
  assert.ok(read('/libraries/oakland-public-library').includes('</span>&nbsp;→</a>'));
});

test('the check script is one external same-origin file: no inline script or style, and the CSP allows it', async () => {
  const { out, read } = await buildOnce();
  const script = readFileSync(join(out, CHECK_SCRIPT_PATH.slice(1)), 'utf8');
  assert.equal(script, libraryCheckScriptSource());
  // It calls only the app's own check endpoint, with no cookie, and keeps nothing.
  assert.ok(script.includes("'/api/v2/holdings/check'") && script.includes("credentials: 'omit'"));
  assert.ok(!/localStorage|sessionStorage|indexedDB|document\.cookie|https?:\/\/(?!mybookshelf\.cloud)[a-z]/i.test(script.replace(/new win\.URL\(value\)/, '')));
  assert.ok(!/innerHTML|insertAdjacentHTML|eval\(|new Function|\.style\b/.test(script), 'text and attributes only');
  const csp = JSON.parse(readFileSync('vercel.json', 'utf8')).services.web.routes[0].headers['Content-Security-Policy'];
  assert.equal(csp, HTML_SECURITY_POLICY);
  for (const path of usPaths()) {
    const html = read(path);
    assert.ok(!/<script(?![^>]*(?:type="application\/ld\+json"|src="\/library-check\.js"|src="\/page-search\.js" defer))/.test(html.replace(GOOGLE_TAG_SNIPPET, '')), path);
    assert.ok(!/\sstyle=|\son[a-z]+=/i.test(html), path);
  }
  // Pages without the section do not load it.
  assert.ok(!read('/libraries/anna-centenary-library').includes(CHECK_SCRIPT_PATH));
  assert.ok(!read('/about').includes(CHECK_SCRIPT_PATH));
});

// A fake `fetch` the test answers by hand, one request at a time.
// The page's one question about its library when it is read (GET
// /api/v2/libraries/check-status: our own health record, no book in it, never
// a catalog search) is answered at once and kept apart in `status`; `calls`
// are the checks.
function fakeFetch(statusReply = { checkable: true, reason: null }) {
  const calls = [], status = [];
  const fetch = (url, options) => {
    if (String(url).startsWith('/api/v2/libraries/check-status?')) {
      status.push({ url, options });
      return Promise.resolve({ ok: true, json: async () => statusReply });
    }
    return new Promise((resolve, reject) => { calls.push({ url, options, body: JSON.parse(options.body), resolve, reject }); });
  };
  const reply = (index, body, ok = true) => calls[index].resolve({ ok, json: async () => body });
  return { calls, status, fetch, reply };
}
const settle = () => new Promise(resolve => setTimeout(resolve, 5));

test('the check script sends nothing when the page loads; a tap is one check, and "Check all" checks one book after another', async () => {
  const { JSDOM } = await import('jsdom');
  const { read } = await buildOnce();
  const dom = new JSDOM(read('/libraries/oakland-public-library'), { url: origin + '/libraries/oakland-public-library', runScripts: 'outside-only' });
  const { window } = dom, doc = window.document;
  const api = fakeFetch();
  window.fetch = api.fetch;
  try {
    window.eval(libraryCheckScriptSource());
    await settle();
    // Loaded and run, as a crawler that runs scripts would: no request, buttons shown.
    assert.equal(api.calls.length, 0);
    const rows = [...doc.querySelectorAll('[data-book-key]')];
    const button = row => row.querySelector('[data-check]');
    const answer = row => row.querySelector('[data-check-answer]').textContent;
    assert.ok(rows.every(row => !button(row).hidden) && !doc.querySelector('[data-check-all]').hidden);
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(api.calls.length, 0, 'still nothing without a tap');
    // What the page did ask, once: whether this library can be checked at all. The library's ID only, no cookie, no book.
    assert.deepEqual(api.status.map(call => [call.url, call.options.method, call.options.credentials, call.options.body]),
      [['/api/v2/libraries/check-status?libraryId=bc%3Aoaklandlibrary', 'GET', 'omit', undefined]]);
    // It can: the links to the library's own catalog and the note stay hidden.
    assert.ok(rows.every(row => row.querySelector('[data-own-search]').hidden) && doc.querySelector('[data-check-off]').hidden);

    // A tap: one POST to the app's check, with the library and the book key only.
    button(rows[0]).click();
    await settle();
    assert.equal(api.calls.length, 1);
    const [first] = api.calls;
    assert.equal(first.url, '/api/v2/holdings/check');
    assert.deepEqual([first.options.method, first.options.credentials, first.options.headers['Content-Type']], ['POST', 'omit', 'application/json']);
    assert.deepEqual(first.body, { libraryId: 'bc:oaklandlibrary', bookKey: rows[0].getAttribute('data-book-key') });
    assert.match(answer(rows[0]), /Checking the library’s catalog/);
    assert.equal(button(rows[0]).disabled, true);
    // A second tap on the same book while it is checking asks nothing more.
    button(rows[0]).click();
    await settle();
    assert.equal(api.calls.length, 1);
    api.reply(0, { answer: 'found', catalogUrl: 'https://oaklandlibrary.bibliocommons.com/v2/record/S1', catalogLinkKind: 'record',
      matches: [{ title: 'Remarkably bright creatures : a novel', author: 'Van Pelt, Shelby', url: 'https://oaklandlibrary.bibliocommons.com/v2/record/S1' }] });
    await settle();
    assert.match(answer(rows[0]), /^Found in the catalog/);
    assert.match(answer(rows[0]), /It may be another edition/);
    assert.match(answer(rows[0]), /Remarkably bright creatures : a novel · Van Pelt, Shelby/);
    const link = rows[0].querySelector('.check-catalog');
    assert.deepEqual([link.getAttribute('href'), link.textContent], ['https://oaklandlibrary.bibliocommons.com/v2/record/S1', 'See this book in the library’s catalog ↗']);
    assert.match(button(rows[0]).textContent, /^Check again: /);

    // Check all: one request at a time, in order, each only after the last answered.
    doc.querySelector('[data-check-all]').click();
    await settle();
    assert.equal(api.calls.length, 2);
    assert.equal(doc.querySelector('[data-check-all]').disabled, true);
    assert.ok(rows.slice(1).every(row => /Waiting to check/.test(answer(row))));
    // A tap during "Check all" waits its turn: no second request at once.
    button(rows[5]).click();
    await settle();
    assert.equal(api.calls.length, 2);
    const replies = [
      { answer: 'not_found', catalogUrl: 'https://oaklandlibrary.bibliocommons.com/v2/search?query=x', catalogLinkKind: 'search' },
      { answer: 'unknown', reason: 'timeout' },
      { answer: 'unconfirmed' },
      // A lasting answer about this book alone. (One about the library's catalog, `blocked`, switches the whole
      // page to its links: tools/seo/library-check-script.test.mjs, with its words and its hidden button.)
      { answer: 'unknown', reason: 'unsupported' },
      'network',
      { answer: 'found' },
      { answer: 'surprise' },
      { answer: 'unknown', reason: 'busy' },
      { answer: 'unknown', reason: 'details' },
      // Twelve entries: the first ten are shown, in the reply's order (best match first).
      { answer: 'found', matches: Array.from({ length: 12 }, (_, index) => ({ title: `Entry ${index + 1}` })) },
    ];
    for (let index = 0; index < replies.length; index += 1) {
      // "Check all" is polite to a catalog in trouble: it stops at the first answer that the catalog did not answer in
      // time (the second reply), and sends none of the books still waiting. From there each book is tapped, in order.
      if (index >= 2) {
        assert.equal(api.calls.length, index + 1, `request ${index + 2} is not sent by the stopped run`);
        if (index === 2) {
          assert.ok(rows.slice(2).every(row => answer(row) === '' && !button(row).disabled && !button(row).hidden), 'the books not sent stay there to tap');
          assert.match(doc.querySelector('[data-check-progress]').textContent, /^Stopped after 2 of 10: the library’s catalog is not answering\. Tap a book to check it later\.$/);
        }
        button(rows[index]).click();
        await settle();
      }
      assert.equal(api.calls.length, index + 2, `request ${index + 2} only after ${index + 1} answered`);
      if (replies[index] === 'network') api.calls[index + 1].reject(new window.TypeError('offline'));
      else if (index === 7) api.reply(index + 1, {}, false);
      else api.reply(index + 1, replies[index]);
      await settle();
    }
    assert.equal(api.calls.length, 11);
    assert.equal(api.status.length, 1, 'the library was asked about once');
    // The order is the page's, the first book again first.
    assert.deepEqual(api.calls.slice(1).map(call => call.body.bookKey), rows.map(row => row.getAttribute('data-book-key')));
    assert.match(answer(rows[0]), /^Not found in the catalog/);
    assert.match(answer(rows[0]), /did not find it\. The library may still have another edition\./);
    assert.match(answer(rows[0]), /Search the library’s catalog yourself ↗/);
    assert.match(answer(rows[1]), /^Couldn’t check right now.*did not answer in time\. This does not mean the book is missing\./);
    assert.match(answer(rows[2]), /^Couldn’t check right now.*could not tell whether it has this book/);
    assert.match(answer(rows[3]), /We can’t read this library’s catalog for this book yet\. This does not mean the book is missing\./);
    assert.equal(button(rows[3]).hidden, true, 'no Check again for a book the catalog cannot be asked about');
    assert.match(answer(rows[4]), /^Couldn’t check right now.*couldn’t check the library’s catalog this time/);
    assert.match(answer(rows[6]), /^Couldn’t check right now/, 'an answer the page does not know is couldn’t check');
    assert.match(answer(rows[7]), /^Couldn’t check right now/, 'a failed reply is couldn’t check, never not found');
    // The book's details could not be read: the library is not blamed, and the reader may try again.
    assert.match(answer(rows[8]), /^Couldn’t check right now.*couldn’t get this book’s details to search the library’s catalog\. Try again in a minute\. This does not mean the book is missing\./);
    assert.equal(button(rows[8]).hidden, false);
    // As in the app (useLibraryAnswer: Try again for every "couldn't check"
    // but a lasting reason), each such row offers "Check again": a timeout,
    // a network failure, an unknown or failed reply, the book's details.
    for (const index of [1, 4, 6, 7, 8]) {
      assert.equal(button(rows[index]).hidden, false, `row ${index}`);
      assert.equal(button(rows[index]).disabled, false, `row ${index}`);
      assert.match(button(rows[index]).textContent, /^Check again: /, `row ${index}`);
    }
    assert.deepEqual([...rows[9].querySelectorAll('.check-matches li')].map(item => item.textContent), Array.from({ length: 10 }, (_, index) => `Entry ${index + 1}`));
    // (A run that every book answers ends "Checked N books.": tools/seo/library-check-script.test.mjs.)
    assert.match(doc.querySelector('[data-check-progress]').textContent, /^Stopped after 2 of 10/);
    assert.equal(doc.querySelector('[data-check-all]').disabled, false);
    // "Check again" answered from a stored find, which has no entries: those already shown stay.
    button(rows[9]).click();
    await settle();
    api.reply(11, { answer: 'found', catalogUrl: 'https://oaklandlibrary.bibliocommons.com/v2/record/S9', catalogLinkKind: 'record' });
    await settle();
    assert.equal(rows[9].querySelectorAll('.check-matches li').length, 10);
    assert.equal(rows[9].querySelector('.check-matches a').getAttribute('href'), 'https://oaklandlibrary.bibliocommons.com/v2/record/S9');
    // A book that is not found any more lists nothing.
    button(rows[9]).click();
    await settle();
    api.reply(12, { answer: 'not_found' });
    await settle();
    assert.equal(rows[9].querySelector('.check-matches'), null);
    // Only library IDs and book keys ever leave the page.
    for (const call of api.calls) {
      assert.deepEqual(Object.keys(call.body).sort(), ['bookKey', 'libraryId']);
      assert.ok(!call.url.includes('?'));
    }
  } finally { window.close(); }
});

test('the check script needs a page section and fetch: elsewhere it does nothing', async () => {
  const { JSDOM } = await import('jsdom');
  const { read } = await buildOnce();
  const dom = new JSDOM(read('/libraries/anna-centenary-library'), { runScripts: 'outside-only' });
  let calls = 0;
  dom.window.fetch = async () => { calls += 1; return { ok: true, json: async () => ({}) }; };
  assert.equal(installLibraryChecks(dom.window, dom.window.document), 0);
  assert.equal(calls, 0);
  const plain = new JSDOM(read('/libraries/oakland-public-library'));
  // No fetch (an old browser): the buttons stay hidden and the app links remain.
  delete plain.window.fetch;
  assert.equal(installLibraryChecks(plain.window, plain.window.document), 0);
  assert.ok([...plain.window.document.querySelectorAll('[data-check]')].every(item => item.hidden));
  assert.equal(plain.window.document.querySelectorAll('a[href^="/select/oakland-public-library?book="]').length, CHECK_BOOKS);
  dom.window.close(); plain.window.close();
});

test('the sitemap lists every US page with the date its content changed; the index groups them by state', async () => {
  const { out, read } = await buildOnce();
  const sitemap = readFileSync(join(out, 'sitemap.xml'), 'utf8');
  const check = checkPages();
  for (const row of check.libraries) assert.ok(sitemap.includes(`<loc>${origin}${row.path}</loc><lastmod>${row.lastmod}</lastmod>`), row.path);
  // A page's date: the newest of its own (added, moved, or its books changed), its city correction's and its related pages'; never the build date.
  for (const row of check.libraries) assert.equal(row.lastmod, [row.on, usCities.cities[row.id]?.on, ...row.related.map(other => other.on)].filter(Boolean).sort().at(-1), row.id);
  // The per-library book mix of 24 November 2026 changed every page's books, so no page is dated before that day.
  assert.ok(check.libraries.every(row => row.lastmod >= '2026-11-24'));
  const later = checkPublication({ entries: getAllLibraries(), toPublic: toPublicLibrary, manifest, pool: usList, cities: usCities.cities,
    pages: { ...usPages, libraries: usPages.libraries.map(item => item.id === 'bc:tacoma' ? { ...item, on: '2027-02-01' } : item) } });
  const at = id => later.libraries.find(row => row.id === id).lastmod;
  assert.equal(at('bc:tacoma'), '2027-02-01');
  assert.equal(at('bc:seattle'), '2027-02-01', 'Seattle links to Tacoma');
  assert.equal(at('bc:cantonpl'), check.libraries.find(row => row.id === 'bc:cantonpl').lastmod, 'another state is unchanged');
  // A page is dated by its related pages too.
  assert.ok(at('bc:chipublib') >= '2026-11-24', at('bc:chipublib'));
  const report = JSON.parse(readFileSync(join(out, 'seo-report.json'), 'utf8'));
  assert.deepEqual(report.checkLibraryPages, usPaths());
  for (const path of usPaths()) assert.ok(report.indexablePages.includes(path), path);
  for (const path of usPaths()) assert.ok(read(path).includes('<meta name="robots" content="index, follow">'), path);
  const hub = read('/libraries');
  assert.ok(hub.includes(`<section id="us-by-state" class="state-index"><h2>United States libraries by state <small>· ${usPaths().length} libraries</small></h2>`));
  for (const path of usPaths()) assert.ok(hub.includes(`href="${path}"`), path);
  assert.ok(hub.indexOf('id="india-by-state"') < hub.indexOf('id="us-by-state"'), 'next to the Indian groups');
  // California, Washington and New Jersey first, then the other states alphabetically, each linking to its US state hub page with its count.
  const groups = [...hub.matchAll(/<h3 id="(us-[a-z-]+)"><a href="(\/libraries\/[a-z-]+-libraries)">([^<]+)<\/a> <small>· (\d+) librar(?:y|ies)<\/small><\/h3>/g)].map(m => [m[1], m[3], Number(m[4]), m[2]]);
  const states = [...new Set(check.libraries.map(row => row.library.region))];
  assert.deepEqual(groups.map(group => group[1]), ['California', 'Washington', 'New Jersey', ...states.filter(state => !['California', 'Washington', 'New Jersey'].includes(state)).sort()]);
  for (const [anchor, state, count, stateHref] of groups) {
    assert.equal(anchor, stateAnchor(state));
    assert.equal(stateHref, stateModule.usStatePath(state));
    assert.equal(count, check.libraries.filter(row => row.library.region === state).length, state);
  }
  assert.equal(groups.reduce((sum, group) => sum + group[2], 0), usPaths().length);
  // California: 30 BiblioCommons libraries, Los Angeles (TLC), Riverside and Ontario (Polaris), Butte County, Corona and Salinas (Koha).
  assert.equal(groups.find(group => group[1] === 'California')[2], 36);
  // Illinois: its BiblioCommons libraries, SHARE's 208 Polaris members and SWAN's 95 Aspen members.
  assert.equal(groups.find(group => group[1] === 'Illinois')[2], 37 + 208 + 95);
  // Washington: 9 BiblioCommons libraries and Mid-Columbia (Polaris).
  assert.equal(groups.find(group => group[1] === 'Washington')[2], 10);
  // Each page's breadcrumb leads to its US state hub page.
  for (const row of check.libraries.filter(item => !item.guide)) assert.ok(read(row.path).includes(`<a href="${stateModule.usStatePath(row.library.region)}">${escape(row.library.region)}</a>`), row.path);
  // The index's date is its newest content (the US pages' or the India tap pages').
  assert.match(sitemap, new RegExp(`<loc>${origin}/libraries</loc><lastmod>${[check.date, indiaCheckPages().date].filter(Boolean).sort().at(-1)}</lastmod>`));
  // The 500 largest offered libraries' pages are all in it.
  for (const row of topCoverage({ file: usPages }).filter(item => item.slug)) {
    const path = check.libraries.find(page => page.id === row.id).path;
    assert.ok(sitemap.includes(`<loc>${origin}${path}</loc>`), path);
  }
  // One sitemap is enough (at most 50,000 URLs and 50 MB each), robots.txt names it, and no URL has a priority.
  const urls = (sitemap.match(/<url>/g) || []).length;
  assert.ok(urls > usPaths().length && urls < 50000, String(urls));
  assert.ok(Buffer.byteLength(sitemap) < 50 * 1024 * 1024);
  assert.ok(!sitemap.includes('<priority>'));
  assert.ok(readFileSync(join(out, 'robots.txt'), 'utf8').includes(`Sitemap: ${origin}/sitemap.xml\n`));
});

test('India pages are unchanged by the US pages: the same bytes with and without them', async () => {
  const { buildPages } = await import('./build-pages.mjs');
  const { mkdtemp, writeFile, rm, readdir } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { out } = await buildOnce();
  const without = await mkdtemp(join(tmpdir(), 'no-check-pages-'));
  try {
    await writeFile(join(without, 'index.html'), APP_SHELL);
    await buildPages(without, { analytics: false, siteVerification: null, policyEffectiveDate: null }, shelfPages(), { libraries: [], books: [], states: [], date: null });
    const files = async dir => (await readdir(dir, { recursive: true })).filter(name => name.endsWith('.html')).sort();
    const before = await files(without);
    const usStateFiles = checkPages().states.map(group => stateModule.usStatePath(group.state).slice(1) + '.html');
    const changed = new Set(['libraries.html', 'libraries/us.html', ...usStateFiles, ...usPaths().map(path => path.slice(1) + '.html')]);
    let compared = 0;
    for (const name of before) {
      if (changed.has(name)) continue;
      assert.equal(readFileSync(join(out, name), 'utf8'), readFileSync(join(without, name), 'utf8'), name);
      compared += 1;
    }
    // Every Indian library page and book page is among them.
    const indian = shelfPages().libraries.map(row => row.path.slice(1) + '.html');
    assert.ok(indian.length > 100 && indian.every(name => before.includes(name)));
    assert.ok(compared > indian.length);
    // The check script is there for the India tap-to-check pages only.
    assert.equal(existsSync(join(without, CHECK_SCRIPT_PATH.slice(1))), indiaCheckPages().libraries.length > 0);
  } finally { await rm(without, { recursive: true, force: true }); }
});

test('checkData reads the committed files', () => {
  const { pages, pool, cities } = checkData();
  assert.deepEqual(pages.firstStates, ['California', 'Washington', 'New Jersey']);
  assert.equal(pool.updatedOn, usList.updatedOn);
  assert.equal(cities['bc:sdcl'].city, 'San Diego');
});

test('the check script uses the app’s words for each answer (client LibraryAnswerCard)', () => {
  // The card's English lives in the app's English catalog (client/src/v2/i18n/en.ts, group answer).
  const catalog = readFileSync('client/src/v2/i18n/en.ts', 'utf8');
  const answer = catalog.slice(catalog.indexOf('\n  answer: {'), catalog.indexOf('\n  },', catalog.indexOf('\n  answer: {')));
  const line = key => answer.match(new RegExp('\\n    ' + key + ": '([^'\\n]+)'"))?.[1];
  const keys = ['notFoundDescription', 'unconfirmedDescription', 'reasonTimeout', 'reasonBlocked', 'reasonUnsupported', 'reasonBusy', 'reasonDetails',
    'reasonUnavailable', 'reasonOther', 'catalogOpen', 'catalogShort', 'catalogSearchYourself', 'catalogRecord', 'catalogSearch'];
  const phrases = keys.map(line);
  assert.ok(phrases.every(Boolean), 'every phrase is in en.ts');
  const script = libraryCheckScriptSource();
  for (const text of phrases) assert.ok(script.includes(text), text);
  assert.ok(script.includes(line('notMissing')));
});

test('a US library on a front-page host gets its tap-to-check page once its host\'s front-page result shows it open', () => {
  // Every front-page host open (a hypothetical result set): the connected libraries whose hosts the production run of
  // 24 November 2026 found walled, unreachable or moved join the list (15 Koha; 259 Aspen, CLEVNET and MAIN among them;
  // 6 Polaris). Those whose hosts it found open have their pages already (14 Koha; Nashville, Orange County FL, Metro OKC
  // and SWAN's 95 Aspen; 27 of the 33 gated Polaris, Alexandria and Finger Lakes's 15; the 7 TLC DNS leads; Rolling Hills
  // and Killeen); nothing else changes.
  const hosts = JSON.parse(readFileSync('server/data/front-page-hosts.json', 'utf8')).hosts.map(item => item.host);
  const listing = createUsListing({ results: hosts.map(host => ({ host, date: '2026-11-25', status: 200, wall: 'none' })) });
  const next = usPageList({ current: usPages, today: '2026-11-25', listing });
  const added = next.libraries.filter(item => !usPages.libraries.some(page => page.id === item.id));
  const byPlatform = Object.groupBy(added, item => item.id.split(':')[0]);
  assert.deepEqual(Object.fromEntries(Object.entries(byPlatform).map(([platform, items]) => [platform, items.length])), { koha: 15, aspen: 259, polaris: 6 });
  // A later library whose link name a page already has takes the name data/library-selection-aliases.json gives it:
  // its earlier /select/ name (Nashville, Tennessee, after Nashville, Illinois of SHARE) or one given by hand (Hinsdale,
  // Illinois, after Hinsdale, Massachusetts, and Cambridge, New York, after Cambridge, Massachusetts, whose IDs come first;
  // the Illinois and New York pages, made first, keep those names so the Massachusetts ones can take theirs): no clash,
  // and each name selects its library.
  const slugOf = id => (added.find(item => item.id === id) || usPages.libraries.find(item => item.id === id))?.slug;
  assert.equal(slugOf('aspen:nashville-tn'), 'nashville-public-library');
  assert.equal(slugOf('aspen:cwmars-hinsdale-public-library-ma'), 'hinsdale-public-library-hinsdale');
  assert.equal(slugOf('aspen:swan-hinsdale-public-library-il'), 'hinsdale-public-library-illinois');
  assert.equal(libraryLinks.resolve('hinsdale-public-library-illinois'), 'aspen:swan-hinsdale-public-library-il');
  assert.equal(slugOf('aspen:minuteman-cambridge-public-library-ma'), 'cambridge-public-library-cambridge');
  assert.equal(slugOf('polaris:sals-cambridge-public-library-ny'), 'cambridge-public-library-new-york');
  assert.equal(libraryLinks.resolve('cambridge-public-library-new-york'), 'polaris:sals-cambridge-public-library-ny');
  assert.equal(new Set(next.libraries.map(item => item.slug)).size, next.libraries.length);
  assert.ok(added.every(item => item.on === '2026-11-25'));
  assert.equal(next.libraries.length, usPages.libraries.length + added.length);
  const check = checkPublication({ entries: getAllLibraries(), toPublic: entry => toPublicLibrary(entry, { respectOfferStatus: false }), manifest, pages: next, pool: usList });
  const pages = check.libraries.filter(row => added.some(item => item.id === row.id));
  assert.equal(pages.length, added.length);
  for (const row of pages) {
    assert.ok(row.library.capabilities.publicAvailability, row.id);
    if (linkSlug(row.library.selectionPath) !== row.slug) assert.equal(libraryLinks.resolve(row.slug), row.id, row.id);
  }
  // "Check all 10" only where the catalog sets no Crawl-delay: Metro OKC's Aspen (Crawl-delay 20) checks one book per tap.
  assert.equal(check.libraries.find(row => row.id === 'aspen:metro-okc-ok').checkAll, false);
  assert.equal(pages.find(row => row.id === 'aspen:washoe-nv').checkAll, true);
  // A wall keeps the library off the list: with every front-page host walled (a hypothetical result set), the connected
  // libraries on those hosts have no page, and nothing else changes.
  const walled = createUsListing({ results: hosts.map(host => ({ host, date: '2026-11-25', status: 403, wall: '403' })) });
  const byId = new Map(getAllLibraries().map(entry => [entry.id, entry]));
  const onFrontPageHost = item => usListing(byId.get(item.id)) === 'connected'
    && hosts.includes(new URL(byId.get(item.id).baseUrl || byId.get(item.id).catalogUrl).hostname);
  assert.ok(usPages.libraries.some(onFrontPageHost));
  assert.deepEqual(usPageList({ current: usPages, today: '2026-11-25', listing: walled }),
    { ...usPages, libraries: usPages.libraries.filter(item => !onFrontPageHost(item)) });
});

test('Indian library pages link to the app in Tamil or Hindi only once that language is approved', async () => {
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const dir = mkdtempSync(join(tmpdir(), 'ledger-'));
  try {
    const ledger = languages => { const path = join(dir, 'review.json'); writeFileSync(path, JSON.stringify({ languages })); return path; };
    assert.deepEqual(approvedAppLanguages(ledger({ ta: { approved: false }, hi: { approved: false } })), []);
    assert.deepEqual(approvedAppLanguages(ledger({ ta: { approved: true }, hi: { approved: 'yes' } })), ['ta']);
    assert.deepEqual(approvedAppLanguages(join(dir, 'missing.json')), []);
  } finally { rmSync(dir, { recursive: true, force: true }); }
  assert.equal(languageLinks('/app/libraries/anna', []), '');
  assert.equal(languageLinks(undefined, ['ta', 'hi']), '');
  const both = languageLinks('/app/libraries/anna', ['ta', 'hi']);
  assert.match(both, /href="\/app\/libraries\/anna\?lang=ta" lang="ta" hreflang="ta">தமிழில் தேடுங்கள்</);
  assert.match(both, /href="\/app\/libraries\/anna\?lang=hi" lang="hi" hreflang="hi">हिंदी में खोजें</);
  assert.match(languageLinks('/app?library=x', ['hi']), /href="\/app\?library=x&amp;lang=hi"/);
});

// ---- Indian state pages: one page per state with published library pages (2 December 2026)

test('state pages: one per Indian state with a published library page, every library in it, canonical, in the sitemap, with breadcrumb and list data', async () => {
  const { read, out } = await buildOnce();
  const { stateSlug, statePath, indiaStatePages } = stateModule;
  const shelf = shelfPages();
  const taps = indiaCheckPages(shelf).libraries;
  const indian = [...publishedLibraries().filter(r => r.library.country === 'IN'), ...shelf.libraries.filter(r => !r.guide), ...taps];
  const report = JSON.parse(readFileSync(join(out, 'seo-report.json'), 'utf8'));
  // The states with only tap pages still get a state page.
  for (const state of ['Chandigarh', 'Mizoram', 'Sikkim', 'Tripura']) assert.ok(report.statePages.includes(statePath(state)), state);
  // A state page of tap pages never says books were found there.
  assert.ok(read('/libraries/sikkim-libraries').includes('lets you check widely read books in its catalogue with one tap.') && !read('/libraries/sikkim-libraries').includes('shows books MyBookshelf found'));
  assert.ok(read('/libraries/uttar-pradesh-libraries').includes('Each library page either shows books MyBookshelf found'));
  const regions = [...new Set(indian.map(r => r.library.region))].sort((a, b) => a.localeCompare(b, 'en'));
  assert.deepEqual(report.statePages, regions.map(statePath));
  assert.equal(statePath('Tamil Nadu'), '/libraries/tamil-nadu-libraries');
  assert.equal(stateSlug('Jammu and Kashmir'), 'jammu-and-kashmir');
  const sitemap = readFileSync(join(out, 'sitemap.xml'), 'utf8');
  for (const region of regions) {
    const path = statePath(region), html = read(path);
    const here = indian.filter(r => r.library.region === region);
    assert.ok(html.includes('<meta name="robots" content="index, follow">') && html.includes(`<link rel="canonical" href="${origin}${path}">`), path);
    assert.ok(html.includes(`<h1>Library catalogues in ${escape(region)}</h1>`), path);
    assert.match(html, /<title>[^<]{1,60}<\/title>/, path);
    assert.ok(html.match(/<meta name="description" content="([^"]*)">/)[1].length <= 155, path);
    // Every library page in the state, linked, and no other.
    const listed = [...html.slice(html.indexOf('class="library-grid"'), html.indexOf('</ul>', html.indexOf('class="library-grid"'))).matchAll(/<h3><a href="([^"]+)"/g)].map(m => m[1]);
    assert.deepEqual(listed.sort(), here.map(r => r.path).sort(), path);
    // The date of its newest library page (a tap page by its own date).
    const lastmod = here.map(r => shelf.libraries.find(s => s.id === r.id)?.lastmod || taps.find(t => t.id === r.id)?.lastmod).filter(Boolean).sort().at(-1);
    assert.ok(sitemap.includes(`<loc>${origin}${path}</loc>${lastmod ? `<lastmod>${lastmod}</lastmod>` : ''}`), path);
    const data = JSON.parse(html.match(/<script type="application\/ld\+json">([^<]+)<\/script>/)[1]);
    assert.deepEqual(data.map(item => item['@type']), ['WebPage', 'BreadcrumbList', 'ItemList'], path);
    assert.deepEqual(data[1].itemListElement.map(item => item.item), [origin + '/libraries', origin + '/libraries/india', origin + path]);
    assert.deepEqual(data[2].itemListElement.map(item => item.url).sort(), here.map(r => origin + r.path).sort());
    // Honest copy: books found, never copies, due dates or "available".
    assert.ok(!/copies available|due back|available now/i.test(html), path);
    // Its libraries link back to it in their breadcrumb, as the state's item in the data too.
    for (const row of here) {
      const page = read(row.path);
      assert.ok(page.includes(`<a href="/libraries">Libraries</a> / <a href="/libraries/india">India</a> / <a href="${path}">${escape(region)}</a> / <span>`), row.path);
      assert.ok(!page.includes('href="/libraries#india-by-state"'), row.path);
      const crumbs = JSON.parse(page.match(/<script type="application\/ld\+json">([^<]+)<\/script>/)[1]).find(item => item['@type'] === 'BreadcrumbList');
      assert.deepEqual(crumbs.itemListElement.map(item => item.item), [origin + '/libraries', origin + '/libraries/india', origin + path, origin + row.path], row.path);
    }
  }
  // The hub links every state page.
  const hub = readFileSync(join(out, 'libraries.html'), 'utf8');
  for (const region of regions) assert.ok(hub.includes(`<h3><a href="${statePath(region)}">${escape(region)}</a>`), region);
  // A library page's address is never a state page's: the build stops instead.
  assert.throws(() => indiaStatePages([{ path: '/libraries/kerala-public', library: { country: 'IN', region: 'Kerala', name: 'X' } }], ['/libraries/kerala-libraries']), /collision/);
  // No other country's library gets a state page.
  assert.equal(indiaStatePages([{ path: '/libraries/x', library: { country: 'US', region: 'Kerala', name: 'X' } }]).pages.length, 0);
});

test('state pages: no committed library slug is, or will be, an Indian state page address', () => {
  const { stateSlug } = stateModule;
  // Every state and union territory, and every region the Indian directory uses.
  const names = ['Andaman and Nicobar Islands', 'Andhra Pradesh', 'Arunachal Pradesh', 'Assam', 'Bihar', 'Chandigarh', 'Chhattisgarh', 'Dadra and Nagar Haveli and Daman and Diu', 'Delhi', 'Goa', 'Gujarat', 'Haryana', 'Himachal Pradesh', 'Jammu and Kashmir', 'Jharkhand', 'Karnataka', 'Kerala', 'Ladakh', 'Lakshadweep', 'Madhya Pradesh', 'Maharashtra', 'Manipur', 'Meghalaya', 'Mizoram', 'Nagaland', 'Odisha', 'Puducherry', 'Punjab', 'Rajasthan', 'Sikkim', 'Tamil Nadu', 'Telangana', 'Tripura', 'Uttar Pradesh', 'Uttarakhand', 'West Bengal',
    ...getAllLibraries().filter(r => r.country === 'IN' && r.region).map(r => r.region)];
  const reserved = new Set(names.map(name => stateSlug(name) + '-libraries'));
  const slugs = [...manifest.map(item => item.slug), ...Object.values(JSON.parse(readFileSync('shared/seo-shelves.json', 'utf8')).libraries || {}).map(item => item.slug), ...usPages.libraries.map(item => item.slug)];
  for (const slug of slugs) assert.ok(!reserved.has(slug), slug);
});

// ---- The India hub, same-state links and /sitemap-india.xml (2 December 2026)

const indiaLibraryPages = () => {
  const shelf = shelfPages();
  return [...publishedLibraries().filter(r => r.library.country === 'IN').map(r => ({ ...r, found: shelf.libraries.find(s => s.id === r.id)?.shelf.length || 0 })),
    ...shelf.libraries.filter(r => !r.guide).map(r => ({ ...r, found: r.shelf.length })),
    ...indiaCheckPages(shelf).libraries.map(r => ({ ...r, found: 0 }))];
};

test('India hub: every state page with its count, the reviewed guides, breadcrumb and list data, linked from /libraries, each state page and every India page', async () => {
  const { read, out } = await buildOnce();
  const { INDIA_HUB_PATH, statePath } = stateModule;
  const indian = indiaLibraryPages();
  const regions = [...new Set(indian.map(r => r.library.region))].sort((a, b) => a.localeCompare(b, 'en'));
  assert.equal(INDIA_HUB_PATH, '/libraries/india');
  const hub = read(INDIA_HUB_PATH);
  assert.ok(hub.includes('<meta name="robots" content="index, follow">') && hub.includes(`<link rel="canonical" href="${origin}/libraries/india">`));
  assert.match(hub, /<title>[^<]{1,60}<\/title>/);
  assert.ok(hub.match(/<meta name="description" content="([^"]*)">/)[1].length <= 155);
  assert.ok(hub.includes('<h1>Check your library’s catalogue for any book, free</h1>'));
  assert.ok(hub.includes('<a href="/">Home</a> / <a href="/libraries">Libraries</a> / <span>India</span>'));
  // Every state with a page, and its number of libraries.
  for (const region of regions) {
    const n = indian.filter(r => r.library.region === region).length;
    assert.ok(hub.includes(`<li><a href="${statePath(region)}">${escape(region)}</a> <small>· ${n} ${n === 1 ? 'library' : 'libraries'}</small></li>`), region);
  }
  // The best-known libraries: the reviewed Indian guides.
  for (const guide of publishedLibraries().filter(r => r.library.country === 'IN')) assert.ok(hub.includes(`<h3><a href="${guide.path}">`), guide.path);
  const data = JSON.parse(hub.match(/<script type="application\/ld\+json">([^<]+)<\/script>/)[1]);
  assert.deepEqual(data.map(item => item['@type']), ['WebPage', 'BreadcrumbList', 'ItemList']);
  assert.deepEqual(data[1].itemListElement.map(item => item.item), [origin + '/libraries', origin + '/libraries/india']);
  assert.deepEqual(data[2].itemListElement.map(item => item.url), regions.map(region => origin + statePath(region)));
  assert.ok(!/copies available|due back|available now|isn’t in|not in the library/i.test(hub));
  // Linked from /libraries, from every state page (breadcrumb and a link), and in every India page's breadcrumb.
  assert.ok(readFileSync(join(out, 'libraries.html'), 'utf8').includes('href="/libraries/india"'));
  for (const region of regions) {
    const page = read(statePath(region));
    assert.ok(page.includes('<a href="/libraries">Libraries</a> / <a href="/libraries/india">India</a> / <span>'), region);
  }
  for (const row of indian) assert.ok(read(row.path).includes('<a href="/libraries">Libraries</a> / <a href="/libraries/india">India</a> / '), row.path);
  // Other countries' guides keep their breadcrumb.
  for (const row of publishedLibraries().filter(r => r.library.country !== 'IN')) assert.ok(!read(row.path).includes('href="/libraries/india"'), row.path);
});

test('India hub: its address is never a library page\'s, and no committed slug is "india"', () => {
  const { indiaStatePages } = stateModule;
  assert.throws(() => indiaStatePages([], ['/libraries/india']), /India hub slug collision/);
  const slugs = [...manifest.map(item => item.slug), ...Object.values(JSON.parse(readFileSync('shared/seo-shelves.json', 'utf8')).libraries || {}).map(item => item.slug), ...usPages.libraries.map(item => item.slug)];
  assert.ok(!slugs.includes('india'));
});

test('same-state links: 6 to 10 other India pages, its own state first by books found then name; nearby and national picks only to reach six', async () => {
  const { read } = await buildOnce();
  const { relatedLibraries, NEIGHBOURS } = stateModule;
  const indian = indiaLibraryPages();
  const byFound = (a, b) => b.found - a.found || a.library.name.localeCompare(b.library.name, 'en');
  for (const row of indian) {
    const html = read(row.path);
    const block = html.slice(html.indexOf('<div class="related-guides">'), html.indexOf('</div>', html.indexOf('<div class="related-guides">')));
    const links = [...block.matchAll(/<a href="(\/libraries\/[^"]+)">/g)].map(m => m[1]).filter(path => path !== '/libraries/india' && !path.endsWith('-libraries'));
    assert.ok(links.length >= 6 && links.length <= 10, `${row.path}: ${links.length}`);
    assert.ok(!links.includes(row.path) && new Set(links).size === links.length, row.path);
    const same = indian.filter(other => other.path !== row.path && other.library.region === row.library.region).sort(byFound);
    assert.deepEqual(links.slice(0, Math.min(10, same.length)), same.slice(0, 10).map(other => other.path), row.path);
    if (same.length >= 6) assert.ok(!block.includes('nearby states') && !block.includes('elsewhere in India'), row.path);
    else for (const path of links.slice(same.length, links.length)) {
      const other = indian.find(item => item.path === path);
      assert.ok(other.library.region !== row.library.region, path);
    }
    // The fixed list of featured guides is gone from India pages.
    assert.ok(!html.includes('<h3>More guides in India</h3>'), row.path);
  }
  // Nearby states come before the rest of India, and only to reach six.
  const items = [
    { path: '/a', library: { country: 'IN', region: 'Puducherry', name: 'A' }, found: 5 },
    ...['B', 'C'].map(name => ({ path: '/' + name, library: { country: 'IN', region: 'Tamil Nadu', name }, found: 7 })),
    ...['D', 'E', 'F', 'G', 'H'].map(name => ({ path: '/' + name, library: { country: 'IN', region: 'Gujarat', name }, found: 10, kind: name === 'H' ? 'guide' : 'shelf' })),
  ];
  const picked = relatedLibraries(items[0], items);
  assert.deepEqual([picked.sameState, picked.nearby, picked.national].map(list => list.map(item => item.path)), [[], ['/B', '/C'], ['/H', '/D', '/E', '/F']]);
  assert.ok(NEIGHBOURS.Puducherry.includes('Tamil Nadu'));
  // Every neighbour is named both ways.
  for (const [state, near] of Object.entries(NEIGHBOURS)) for (const other of near) assert.ok(NEIGHBOURS[other]?.includes(state), `${state} / ${other}`);
});

test('/sitemap-india.xml: only India pages (hub, states, guides, library pages) with their real dates; robots.txt names both sitemaps; /sitemap.xml still lists everything', async () => {
  const { out } = await buildOnce();
  const { INDIA_HUB_PATH } = stateModule;
  const report = JSON.parse(readFileSync(join(out, 'seo-report.json'), 'utf8'));
  const india = readFileSync(join(out, 'sitemap-india.xml'), 'utf8'), all = readFileSync(join(out, 'sitemap.xml'), 'utf8');
  const entries = xml => [...xml.matchAll(/<url>(.*?)<\/url>/g)].map(m => m[1]);
  const indian = indiaLibraryPages().map(r => r.path);
  const expected = [INDIA_HUB_PATH, ...report.statePages, ...indian];
  assert.deepEqual(entries(india).map(entry => entry.match(/<loc>([^<]+)<\/loc>/)[1]), expected.map(path => origin + path));
  assert.deepEqual(report.indiaSitemapPages, expected);
  // The same entry, with the same date, as in /sitemap.xml: a real date on every one.
  const inAll = new Set(entries(all));
  for (const entry of entries(india)) assert.ok(inAll.has(entry) && /<lastmod>\d{4}-\d{2}-\d{2}<\/lastmod>$/.test(entry), entry);
  assert.ok(!/\/libraries\/(?!india\b)[^<]*-public-library|seattle|new-york/.test(india.replace(/ernakulam-public-library|visakhapatnam-public-library/g, '')), 'no US page');
  assert.equal(entries(all).length, report.indexablePages.length);
  assert.equal(readFileSync(join(out, 'robots.txt'), 'utf8'), `User-agent: *\nDisallow: /api/\nDisallow: /select/\nSitemap: ${origin}/sitemap.xml\nSitemap: ${origin}/sitemap-india.xml\nSitemap: ${origin}/sitemap-us.xml\n`);
  // /sitemap-us.xml lists the US hub, all US state pages, and every US library page with real dates.
  const usXml = readFileSync(join(out, 'sitemap-us.xml'), 'utf8');
  const usExpected = [stateModule.US_HUB_PATH, ...report.usStatePages, ...usPaths()];
  assert.equal(entries(usXml).length, usExpected.length);
  assert.ok(usXml.includes(`<loc>${origin}/libraries/us</loc>`));
  assert.ok(usXml.includes(`<loc>${origin}/libraries/california-libraries</loc>`));
  assert.ok(usXml.includes(`<loc>${origin}/libraries/oakland-public-library</loc>`));
  assert.ok(!usXml.includes('/libraries/anna-centenary-library'), 'no India page in US sitemap');
});

test('India rows: another kind of page (the tap-to-check pages) joins the state pages, links and India sitemap by adding rows', () => {
  const { indiaStatePages, relatedLibraries, indiaSitemapPaths, stateBody } = stateModule;
  const items = [
    ...['A', 'B'].map(name => ({ path: '/libraries/' + name.toLowerCase(), library: { country: 'IN', region: 'Kerala', name }, found: 10, kind: 'shelf', lastmod: '2026-11-20' })),
    { path: '/libraries/tap', library: { country: 'IN', region: 'Kerala', name: 'Aardvark Library', selectionPath: '/select/tap' }, found: 0, kind: 'tap', lastmod: '2026-12-01' },
  ];
  const states = indiaStatePages(items, items.map(r => r.path));
  assert.deepEqual(states.pages[0].libraries.map(r => r.path), ['/libraries/a', '/libraries/tap', '/libraries/b'], 'by name on the state page');
  assert.equal(states.pages[0].lastmod, '2026-12-01');
  assert.deepEqual(relatedLibraries(items[0], items).sameState.map(r => r.path), ['/libraries/b', '/libraries/tap'], 'found books first');
  assert.deepEqual(indiaSitemapPaths(states, items), ['/libraries/india', '/libraries/kerala-libraries', ...items.map(r => r.path)]);
  const body = stateBody(states.pages[0], { escape, link: (url, label) => `<a href="${escape(url)}">${escape(label)}</a>` });
  assert.ok(body.includes('<p>Check a book in its catalogue</p>') && !body.includes('A guide to this library'));
});

// ---- India tap-to-check pages (2 December 2026): widely read books checked live on a tap

const indiaPaths = () => indiaCheckPages().libraries.map(row => row.path);

test('India tap pages: indexable, canonical, ten widely read books to check, no found claim, page and breadcrumb data only', async () => {
  const { out, read } = await buildOnce();
  const india = indiaCheckPages();
  assert.ok(india.libraries.length >= 200, String(india.libraries.length));
  const aligarh = read('/libraries/government-district-library-aligarh');
  const row = india.libraries.find(item => item.id === 'egranthalaya:uplibraries-dlaligarh');
  assert.ok(aligarh.includes('<meta name="robots" content="index, follow">'));
  assert.ok(aligarh.includes(`<link rel="canonical" href="${origin}/libraries/government-district-library-aligarh">`));
  assert.ok(aligarh.includes('<meta name="description" content="Check if Government District Library, Aligarh has your book. Free catalogue search by title, author or ISBN. Not run by the library.">'));
  assert.ok(aligarh.includes('<h1>Search the Government District Library, Aligarh catalogue for a book</h1>'));
  assert.ok(aligarh.includes('<p class="eyebrow">Aligarh · Uttar Pradesh · India</p>'));
  assert.ok(aligarh.includes('<nav class="breadcrumbs" aria-label="Breadcrumb"><a href="/">Home</a> / <a href="/libraries">Libraries</a> / <a href="/libraries/india">India</a> / <a href="/libraries/uttar-pradesh-libraries">Uttar Pradesh</a> / <span>Government District Library, Aligarh</span></nav>'));
  assert.ok(aligarh.includes('<h2 id="check-heading">Widely read books: check this library’s catalogue</h2>'));
  assert.ok(aligarh.includes('Ten books that are widely read in India. They are books to check, not books known to be in Government District Library, Aligarh.'));
  assert.ok(aligarh.includes('data-library-check data-library-id="egranthalaya:uplibraries-dlaligarh" data-library-country="IN"'));
  assert.equal((aligarh.match(/<li class="check-book" /g) || []).length, CHECK_BOOKS);
  // Every button is hidden until the script runs; one book per tap, no "Check all".
  assert.equal((aligarh.match(/<button type="button" class="button button-secondary" data-check hidden>Check<span class="sr-only">: [^<]+ at Government District Library, Aligarh<\/span><\/button>/g) || []).length, CHECK_BOOKS);
  assert.ok(!aligarh.includes('data-check-all'));
  assert.ok(aligarh.includes(`<script src="${CHECK_SCRIPT_PATH}" defer></script>`));
  // Its own ten, in its order, each opening the app with this library chosen; a title links to its book page.
  assert.deepEqual([...aligarh.matchAll(/<li class="check-book" data-book-key="([^"]+)"/g)].map(match => match[1]), row.books.map(book => book.bookKey));
  const shelf = shelfPages();
  for (const book of row.books) {
    assert.ok(aligarh.includes(`<a href="/select/government-district-library-aligarh?book=${encodeURIComponent(book.bookKey)}" rel="nofollow">Check in the app<span class="sr-only">: `), book.title);
    const page = shelf.bookByKey.get(book.bookKey)?.path;
    if (page) assert.ok(aligarh.includes(`<p class="shelf-title"><a href="${page}">${escape(book.title)}</a></p>`), book.title);
  }
  const data = JSON.parse(aligarh.match(/<script type="application\/ld\+json">([^<]+)<\/script>/)[1]);
  assert.deepEqual(data.map(item => item['@type']), ['WebPage', 'BreadcrumbList']);
  assert.equal(data[0].about['@type'], 'Library');
  assert.ok(!('url' in data[0].about));
  assert.equal(data[0].about.address.addressRegion, 'Uttar Pradesh');
  assert.deepEqual(data[1].itemListElement.map(item => item.item), ['/libraries', '/libraries/india', '/libraries/uttar-pradesh-libraries', '/libraries/government-district-library-aligarh'].map(path => origin + path));
  // In the sitemap with its own date, in the report, and in the state index on /libraries.
  const sitemap = readFileSync(join(out, 'sitemap.xml'), 'utf8');
  for (const item of india.libraries) assert.ok(sitemap.includes(`<loc>${origin}${item.path}</loc><lastmod>${item.on}</lastmod>`), item.path);
  const report = JSON.parse(readFileSync(join(out, 'seo-report.json'), 'utf8'));
  assert.deepEqual(report.indiaCheckLibraryPages, indiaPaths());
  const hub = read('/libraries');
  const index = hub.slice(hub.indexOf('id="india-by-state"'), hub.indexOf('id="us-by-state"'));
  for (const path of indiaPaths()) assert.ok(index.includes(`href="${path}"`), path);
  assert.ok(index.includes('or lets you check widely read books in its catalog with one tap.'));
  assert.ok(hub.includes(`${india.libraries.length} where one tap checks whether the library has a widely read book`));
  // No found claim, count, due date or shelf location; no search text in any address.
  for (const path of indiaPaths()) {
    const html = read(path);
    assert.ok(html.includes('<meta name="robots" content="index, follow">') && html.includes(`<link rel="canonical" href="${origin}${path}">`), path);
    assert.ok(!/Found in the catalog|Books found in this|found in its catalog|books found there|In your library|Not in your library|checked \d{1,2} [A-Z][a-z]+ \d{4}|"ItemList"/.test(html), path);
    assert.ok(!/copies available|available now|due back|on the shelf|floor \d|shelf number|call number/i.test(html), path);
    assert.ok(!html.includes('data-check-all') && html.includes(`<script src="${CHECK_SCRIPT_PATH}" defer></script>`), path);
    assert.ok(!/<button[^>]*data-check(?![^>]*hidden)[^>]*>/.test(html), path);
    for (const m of html.matchAll(/href="([^"]+)"/g)) {
      assert.ok(!/[?&](q|query|search|term)=/i.test(m[1]), m[1]);
      if (m[1].startsWith('/select/')) assert.match(m[1], /^\/select\/[a-z0-9-]+(\?(book=v1%3Aopenlibrary%3AOL\d+W|lang=(ta|hi)))?$/);
    }
  }
});

test('India tap pages: state breadcrumb and page, "More libraries" links its state\'s pages, most books found first; a page of found books wins over a tap page', async () => {
  const { read } = await buildOnce();
  const india = indiaCheckPages(), shelf = shelfPages();
  const found = new Map(shelf.libraries.map(row => [row.path, row.shelf.length]));
  const inState = state => [...publishedLibraries(), ...shelf.libraries, ...india.libraries].filter(row => row.library.country === 'IN' && row.library.region === state).map(row => row.path);
  const html = read('/libraries/government-district-library-aligarh');
  const block = html.slice(html.indexOf('<div class="related-guides">'), html.indexOf('</div>', html.indexOf('<div class="related-guides">')));
  const links = [...block.slice(block.indexOf('More libraries in Uttar Pradesh')).matchAll(/<a href="(\/libraries\/[^"]+)">/g)].map(m => m[1]).filter(path => path !== '/libraries/india' && !path.endsWith('-libraries'));
  assert.equal(links.length, 10);
  for (const path of links) assert.ok(inState('Uttar Pradesh').includes(path), path);
  // Most books found first: Uttar Pradesh's pages of found books before its tap pages.
  const counts = links.map(path => found.get(path) || 0);
  assert.deepEqual(counts, [...counts].sort((a, b) => b - a), 'most books found first');
  // The state page and the hub are linked from the block; every tap page is on its state's page.
  assert.ok(block.includes('href="/libraries/uttar-pradesh-libraries"') && block.includes('href="/libraries/india"'));
  for (const row of india.libraries) {
    const page = read(row.path);
    const state = stateModule.statePath(row.library.region);
    assert.ok(page.includes(`<a href="${state}">${escape(row.library.region)}</a> / <span>${escape(row.library.name)}</span></nav>`), row.path);
    assert.ok(read(state).includes(`href="${row.path}"`), row.path);
  }
  // A library that reaches five found books gets its page of found books and no tap page.
  const first = india.libraries[0];
  const withShelf = indiaCheckPages({ libraries: [{ id: first.id }] });
  assert.ok(!withShelf.libraries.some(row => row.id === first.id));
  assert.equal(withShelf.libraries.length, india.libraries.length - 1);
});

test('the US books are unchanged by the India mix options: every committed US page keeps its ten', () => {
  const books = checkBooks(usList);
  for (const item of usPages.libraries) assert.equal(bookMixKey(bookMix(item.id, books)), item.mix, item.id);
  assert.deepEqual(bookMix('bc:oaklandlibrary', books), bookMix('bc:oaklandlibrary', books, CHECK_BOOKS, { groups: BOOK_GROUPS, most: GROUP_MOST }));
});

// The India wording after five reviews (4 December 2026): every generated
// Indian library page, found books or tap to check, with no split test.
const indiaGeneratedRows = () => { const shelf = shelfPages(); return [...shelf.libraries.filter(row => !row.guide), ...indiaCheckPages(shelf).libraries]; };
const metaOf = html => ({
  title: /<title>([^<]*)<\/title>/.exec(html)[1].replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"'),
  description: /<meta name="description" content="([^"]*)"/.exec(html)[1].replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"'),
  h1: /<h1>([^<]*)<\/h1>/.exec(html)[1].replace(/&amp;/g, '&').replace(/&#39;/g, "'"),
  // The page's words: what is between the tags of <main>, so no address counts.
  words: html.slice(html.indexOf('<main'), html.indexOf('</main>')).replace(/<[^>]*>/g, ' '),
});

test('India wording: every Indian library title fits 60 characters, is used once, never ends on "OPAC" and has no brand suffix', async () => {
  const { read } = await buildOnce();
  const { INDIA_TITLE_OVERRIDES } = await import('./shelf-pages.mjs');
  const rows = indiaGeneratedRows();
  assert.ok(rows.length >= 300, String(rows.length));
  const guides = publishedLibraries().filter(row => row.library.country === 'IN').map(row => row.path);
  assert.ok(guides.length >= 5);
  const titles = new Map();
  for (const path of [...guides, ...rows.map(row => row.path)]) {
    const { title } = metaOf(read(path));
    assert.ok(title.length <= 60, `${path}: ${title.length} ${title}`);
    assert.ok(!/OPAC$/.test(title), `${path}: ${title}`);
    assert.ok(!titles.has(title), `${title}: ${titles.get(title)} and ${path}`);
    titles.set(title, path);
  }
  for (const row of rows) {
    const html = read(row.path), { title } = metaOf(html);
    assert.ok(!title.includes('MyBookshelf') && (!title.includes('—') || row.library.name.includes('—')) && !/^The /.test(title), `${row.path}: ${title}`);
    // og:title is the title.
    assert.equal(/<meta property="og:title" content="([^"]*)"/.exec(html)[1].replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"'), title, row.path);
  }
  // The five hand-written titles are on their pages exactly (a reviewed guide's title keeps the site name after it, as before, where it fits).
  for (const [slug, title] of Object.entries(INDIA_TITLE_OVERRIDES)) assert.equal(metaOf(read('/libraries/' + slug)).title.replace(/ \| MyBookshelf$/, ''), title, slug);
});

test('India wording: descriptions fit 155 characters with no count of books, and no page says "the The"', async () => {
  const { read } = await buildOnce();
  for (const row of indiaGeneratedRows()) {
    const html = read(row.path), { description, h1, words } = metaOf(html);
    assert.ok(description.length <= 155 && /\.$/.test(description), `${row.path}: ${description.length} ${description}`);
    assert.ok(!/\d+ books|books found|found there|found in its/i.test(description), `${row.path}: ${description}`);
    assert.ok(/not run by the library/i.test(description), `${row.path}: ${description}`);
    assert.ok(!/\bthe the\b/i.test(description + ' ' + h1 + ' ' + words), row.path);
    assert.match(h1, /^Search the .+ catalogue for a book$/, row.path);
    assert.ok(words.includes('MyBookshelf is free and independent, not run by the library. No account needed.'), row.path);
    assert.ok(/How to search the .+ catalogue/.test(words) && words.includes('Borrowing follows the library’s own rules; ask the library before you visit.'), row.path);
    // One spelling on the page: "catalogue".
    assert.ok(!/\bcatalogs?\b/i.test(description + ' ' + words.replace(/\S+\.\S+/g, '')), row.path);
    // The split test of the earlier version is gone.
    const data = JSON.parse(html.match(/<script type="application\/ld\+json">([^<]+)<\/script>/)[1]);
    assert.ok(!data.some(item => item['@type'] === 'Library'), row.path);
    const about = data.find(item => item['@type'] === 'WebPage').about;
    assert.ok(about['@type'] === 'Library' && about.name === row.library.name && !('url' in about), row.path);
    assert.ok(data.some(item => item['@type'] === 'BreadcrumbList'), row.path);
  }
  const report = JSON.parse(readFileSync(join((await buildOnce()).out, 'seo-report.json'), 'utf8'));
  assert.ok(!('titleVariantPages' in report) && !('titleControlPages' in report));
});

test('India wording: a page that links to a union catalogue (IndCat, KALNET) never says OPAC; an academic library’s own or shared catalogue does', async () => {
  const { read } = await buildOnce();
  const { indiaPageClasses } = await import('./shelf-pages.mjs');
  const rows = indiaGeneratedRows(), classes = indiaPageClasses([...shelfPages().libraries.filter(row => row.guide), ...rows]);
  const count = { union: 0, opac: 0 };
  for (const row of rows) {
    const cls = classes.get(row.path), { title, description, h1, words } = metaOf(read(row.path));
    const host = new URL(row.library.catalogUrl).host;
    assert.equal(cls.host === 'union', ['indcat.inflibnet.ac.in', 'kalnet.kshec.kerala.gov.in'].includes(host), row.path);
    if (cls.host === 'union') {
      count.union += 1;
      assert.ok(!/OPAC/i.test(title + ' ' + description + ' ' + h1 + ' ' + words), row.path);
      assert.ok(words.includes(host === 'indcat.inflibnet.ac.in' ? 'Its books are listed in IndCat, the national union catalogue, at' : 'Its books are listed in KALNET,'), row.path);
      assert.ok(!words.includes('Library’s own catalogue ↗') && !words.includes('Library’s own OPAC ↗'), row.path);
    } else if (cls.opac) {
      count.opac += 1;
      assert.ok(/How to search the .+ catalogue \(OPAC\)/.test(words) && words.includes('online catalogue (OPAC)'), row.path);
    } else {
      assert.ok(!/OPAC/.test(title + ' ' + description + ' ' + h1), row.path);
    }
    if (cls.host === 'shared') assert.ok(/It is part of a shared (e-Granthalaya )?catalogue at/.test(words) && words.includes('pick this library there.'), row.path);
  }
  assert.ok(count.union >= 150 && count.opac >= 30, JSON.stringify(count));
});

test('India wording: state pages and the India hub link each library page as "<Library> catalogue"', async () => {
  const { read } = await buildOnce();
  const goa = read('/libraries/goa-libraries');
  assert.ok(goa.includes('<h3><a href="/libraries/goa-university-panaji">Goa University Library, Panaji catalogue</a></h3>'));
  const hub = read('/libraries/india');
  assert.ok(hub.includes('<h3><a href="/libraries/anna-centenary-library">Anna Centenary Library catalogue</a></h3>'));
  for (const html of [goa, hub]) for (const m of html.matchAll(/<h3><a href="\/libraries\/(?!india)(?![a-z-]+-libraries")[^"]+">([^<]+)<\/a><\/h3>/g)) assert.ok(/ catalogue$/.test(m[1]) && !/^The /.test(m[1]), m[1]);
});

test('India wording: the check script’s own words say "catalogue" on an Indian page, and a tap needs no account', async () => {
  const { JSDOM } = await import('jsdom');
  const { read } = await buildOnce();
  const path = '/libraries/government-district-library-aligarh';
  const dom = new JSDOM(read(path), { url: origin + path, runScripts: 'outside-only' });
  const { window } = dom, doc = window.document;
  const api = fakeFetch();
  window.fetch = api.fetch;
  try {
    window.eval(libraryCheckScriptSource());
    await settle();
    assert.equal(api.calls.length, 0);
    const row = doc.querySelector('[data-book-key]');
    row.querySelector('[data-check]').click();
    await settle();
    assert.equal(api.calls.length, 1);
    // The check is sent with no cookie: a signed-out reader gets the answer.
    assert.equal(api.calls[0].options.credentials, 'omit');
    assert.match(row.querySelector('[data-check-answer]').textContent, /Checking the library’s catalogue…/);
    api.reply(0, { answer: 'unknown', reason: 'timeout' });
    await settle();
    const answer = row.querySelector('[data-check-answer]').textContent;
    assert.match(answer, /The library’s catalogue did not answer in time\./);
    assert.ok(!/\bcatalog\b/.test(answer), answer);
  } finally { dom.window.close(); }
});

// ---------------------------------------------------------------------------
// The search box on library pages ("Does this library have your book?").
// ---------------------------------------------------------------------------
const BOX_FORM = /<form class="page-search(?: page-search-tight)?"[^]*?<\/form>/g;
const BOX_SCRIPT = '<script src="/page-search.js" defer></script>';
const filesUnder = dir => readdirSync(dir).flatMap(name => { const path = join(dir, name); return statSync(path).isDirectory() ? filesUnder(path) : [path]; });
let builtWithout;
/** The same build with the box left out (a test seam only: no setting or environment variable turns it off in a release). */
async function buildWithoutBox() {
  if (builtWithout) return builtWithout;
  const { buildPages } = await import('./build-pages.mjs');
  const { mkdtemp, writeFile } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const out = await mkdtemp(join(tmpdir(), 'check-pages-nobox-'));
  await writeFile(join(out, 'index.html'), APP_SHELL);
  await buildPages(out, { analytics: false, siteVerification: null, policyEffectiveDate: null, searchBox: false });
  return (builtWithout = out);
}
const BOX_LIBRARY = { name: 'Anna Centenary Library', selectionPath: '/select/anna-centenary-library', capabilities: { publicAvailability: true } };

test('the search box: the agreed words, one field called find (never q), a plain GET to the library’s own link', () => {
  const html = searchBox(BOX_LIBRARY, { escape });
  assert.equal(html, '<form class="page-search" action="/select/anna-centenary-library" method="get" role="search" data-page-search><label for="page-search-find">Does this library have your book?</label><div class="page-search-row"><input id="page-search-find" name="find" type="search" required maxlength="100" pattern=".*\\S.*" title="Type a book title, author or ISBN" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="search" aria-describedby="page-search-note" placeholder="Book title, author or ISBN"><button class="button" type="submit">Check this library</button></div><p class="page-search-hint" data-page-search-hint role="alert" hidden>Type a book title, author or ISBN first.</p><p class="note" id="page-search-note">Free, no sign-up. MyBookshelf is independent of the library.</p></form>');
  assert.equal(SEARCH_BOX_MAX, 100);
  assert.ok(!/name="q"|[?&]q=/.test(html));
  // No promise the app cannot keep, and no "catalog" word for India's spelling pass to change.
  assert.ok(!/alert me|notify|catalog/i.test(html.replace('role="alert"', '')));
  // After a long heading the form asks for the smaller heading on phones; nothing else changes.
  assert.equal(searchBox(BOX_LIBRARY, { escape, heading: 'x'.repeat(61) }), html.replace('class="page-search"', 'class="page-search page-search-tight"'));
  assert.equal(searchBox(BOX_LIBRARY, { escape, heading: 'x'.repeat(60) }), html);
  // A catalogue that takes no ISBN does not offer one.
  assert.ok(searchBox({ ...BOX_LIBRARY, capabilities: { publicAvailability: true, isbnLookup: false } }, { escape }).includes('placeholder="Book title or author"'));
  // No box where there is nothing to check, or for a link of any other shape (nothing a name could inject).
  assert.equal(searchBox({ ...BOX_LIBRARY, capabilities: { publicAvailability: false } }, { escape }), '');
  for (const selectionPath of [undefined, '', '/select/', '/select/a b', '/select/a"><script>', '/select/a?find=x', '//evil.example/select/a', '/select/A', '/app/x'])
    assert.equal(hasSearchBox({ ...BOX_LIBRARY, selectionPath }), false, String(selectionPath));
});

test('how-to step 1 points to the box and keeps the word catalogue', () => {
  const cls = { union: null, host: 'own', opac: false, ip: false, catalogHost: 'catalog.example.test' };
  const library = { ...BOX_LIBRARY, catalogUrl: 'https://catalog.example.test/' };
  const step = html => html.match(/<ol><li>([^]*?)<\/li>/)[1];
  assert.equal(step(catalogueFacts(library, cls, { escape, hasBox: true })), '<strong>Let MyBookshelf check for you:</strong> type a title, author or ISBN in the search box above to see whether its catalogue lists the book.');
  assert.equal(step(catalogueFacts(library, cls, { escape })), '<strong>Let MyBookshelf check for you:</strong> type a title, author or ISBN, pick this library, and see whether its catalogue lists the book.');
});

test('every kind of library page has the box right under its H1, before the lede, with its script; pages with nothing to check keep the old button', async () => {
  const { out, read } = await buildOnce();
  // A guide, an India shelf page, a US page and an India tap-to-check page.
  const kinds = ['/libraries/anna-centenary-library', shelfPages().libraries.find(row => row.library.country === 'IN').path, '/libraries/oakland-public-library', indiaCheckPages(shelfPages()).libraries[0].path];
  assert.equal(new Set(kinds).size, 4);
  for (const path of kinds) {
    const html = read(path);
    assert.equal((html.match(BOX_FORM) || []).length, 1, path);
    assert.match(html, /<\/h1><form class="page-search(?: page-search-tight)?" action="\/select\/[a-z0-9]+(?:-[a-z0-9]+)*" method="get"[^]*?<\/form><p class="lede">/, path);
    assert.equal(html.split(BOX_SCRIPT).length, 2, path);
    assert.ok(html.indexOf(BOX_SCRIPT) < html.indexOf('</head>'), path);
    assert.ok(html.includes('<label for="page-search-find">Does this library have your book?</label>') && html.includes('>Check this library</button>') && html.includes('Free, no sign-up. MyBookshelf is independent of the library.'), path);
    assert.ok(!html.includes('Find a book to check here'), path);
    // One id each on the page.
    for (const id of ['page-search-find', 'page-search-note']) assert.equal(html.split(`id="${id}"`).length, 2, path + ' ' + id);
  }
  // India's how-to step names the box and still says catalogue.
  assert.match(read(kinds[1]), /<li><strong>Let MyBookshelf check for you:<\/strong> type a [^<]* in the search box above to see whether [^<]*catalogue[^<]* lists the book\.<\/li>/);
  // Counted over the whole build: most library pages have it, and no other page does.
  const pages = filesUnder(out).filter(file => file.endsWith('.html'));
  const boxed = pages.filter(file => readFileSync(file, 'utf8').includes('data-page-search'));
  assert.ok(boxed.length > 1000, String(boxed.length));
  for (const file of boxed) assert.match(file.slice(out.length), /^\/libraries\/[^/]+\.html$/);
  for (const path of ['/about', '/libraries', '/privacy']) assert.ok(!read(path).includes('page-search'), path);
});

test('the box changes nothing a ranking reads: title, description, canonical, H1, lede and JSON-LD are byte for byte the same, and the rest of each page too', async () => {
  const { out } = await buildOnce(), plain = await buildWithoutBox();
  const files = filesUnder(plain).map(file => file.slice(plain.length)).sort();
  assert.deepEqual(filesUnder(out).map(file => file.slice(out.length)).filter(file => file !== '/page-search.js').sort(), files);
  const parts = html => ({
    title: html.match(/<title>[^<]*<\/title>/g), description: html.match(/<meta name="description"[^>]*>/g), canonical: html.match(/<link rel="canonical"[^>]*>/g),
    robots: html.match(/<meta name="robots"[^>]*>/g), h1: html.match(/<h1[^>]*>[^]*?<\/h1>/g), lede: html.match(/<p class="lede">[^]*?<\/p>/g),
    data: html.match(/<script type="application\/ld\+json">[^]*?<\/script>/g), h2: html.match(/<h2[^>]*>[^]*?<\/h2>/g), og: html.match(/<meta property="og:[^>]*>/g),
  });
  let changed = 0;
  for (const file of files) {
    const withBox = readFileSync(join(out, file), 'utf8'), without = readFileSync(join(plain, file), 'utf8');
    if (withBox === without) continue;
    changed += 1;
    assert.ok(file.endsWith('.html'), file);
    assert.deepEqual(parts(withBox), parts(without), file);
    assert.ok(parts(withBox).title && parts(withBox).h1 && parts(withBox).lede && parts(withBox).data, file);
    // All that differs: the form and its script in; the old button out; step 1 of India's how-to names the box.
    const rest = withBox.replace(BOX_FORM, '').replace(BOX_SCRIPT, '').replace(' in the search box above to see whether', ', pick this library, and see whether');
    assert.equal(rest, without.replace(/<a class="button" href="\/select\/[a-z0-9-]+" rel="nofollow">Find a book to check here →<\/a>/, '').replace('<div class="actions"></div>', ''), file);
  }
  assert.ok(changed > 1000, String(changed));
  // robots.txt and both sitemaps are among the unchanged files.
  for (const file of ['/robots.txt', '/sitemap.xml', '/sitemap-india.xml']) assert.equal(readFileSync(join(out, file), 'utf8'), readFileSync(join(plain, file), 'utf8'), file);
});

test('no structured data for the box, no link that carries a search, and /select is closed to crawlers', async () => {
  const { out } = await buildOnce();
  for (const file of filesUnder(out).filter(file => /\.(html|xml|txt)$/.test(file))) {
    const text = readFileSync(file, 'utf8'), name = file.slice(out.length);
    assert.ok(!/SearchAction|potentialAction|query-input|search_term_string/.test(text), name);
    // Never a link, form address or sitemap entry with typed text in it; the field's own name is the one `find`.
    assert.ok(!/[?&#](?:find|q)=/.test(text), name);
    assert.ok(!/name="q"/.test(text), name);
    for (const action of text.match(/<form[^>]*>/g) || []) assert.match(action, /^<form class="page-search(?: page-search-tight)?" action="\/select\/[a-z0-9]+(?:-[a-z0-9]+)*" method="get" role="search" data-page-search>$/, name);
    if (file.endsWith('.html')) {
      for (const anchor of text.match(/<a\b[^>]*href="\/select\/[^"]*"[^>]*>/g) || []) {
        assert.match(anchor, /\brel="nofollow"/, `${name}: missing rel="nofollow" on ${anchor}`);
      }
    }
  }
  const robots = readFileSync(join(out, 'robots.txt'), 'utf8');
  assert.ok(robots.startsWith('User-agent: *\nDisallow: /api/\nDisallow: /select/\n'));
  assert.ok(!/<loc>[^<]*\/select/.test(readFileSync(join(out, 'sitemap.xml'), 'utf8')));
  // The host still answers /select with noindex (for a crawler that ignores robots.txt).
  const routes = JSON.parse(readFileSync('vercel.json', 'utf8')).services.web.routes;
  assert.ok(routes.some(route => /select/.test(route.src || '') && /noindex/.test(route.headers?.['X-Robots-Tag'] || '')));
});

test('the box’s script is one same-origin file that sends and stores nothing', async () => {
  const { out } = await buildOnce();
  const script = readFileSync(join(out, 'page-search.js'), 'utf8');
  assert.equal(script, pageSearchScriptSource());
  assert.ok(!/fetch|XMLHttpRequest|sendBeacon|gtag|dataLayer|localStorage|sessionStorage|indexedDB|document\.cookie|https?:\/\//.test(script.replace(/\/\/[^\n]*/g, '')));
  assert.ok(!/innerHTML|insertAdjacentHTML|eval\(|new Function|\.style\b/.test(script));
  assert.ok(script.includes("'#find='") && !/[?&]q=|'q'/.test(script));
});

/** A built page in jsdom with the box's script installed; `went` collects where the reader was sent. */
async function boxPage(path = '/libraries/anna-centenary-library') {
  const { JSDOM } = await import('jsdom');
  const { read } = await buildOnce();
  const dom = new JSDOM(read(path), { url: origin + path });
  const went = [], { document } = dom.window;
  const win = { location: { assign: address => went.push(address) } };
  const count = installPageSearch(win, document);
  const form = document.querySelector('form[data-page-search]'), input = form.querySelector('input'), hint = form.querySelector('[data-page-search-hint]');
  const submit = text => { input.value = text; return form.dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true })); };
  return { dom, count, went, form, input, hint, submit, document };
}

test('with scripts, the typed text goes after "#" (never in the request) and is cut to 100 characters', async () => {
  const { count, went, submit, form } = await boxPage();
  assert.equal(count, 1);
  assert.equal(form.noValidate, true);
  // The browser's own submit is stopped each time.
  assert.equal(submit('  wings   of fire '), false);
  assert.equal(submit('பொன்னியின் செல்வன்'), false);
  assert.equal(submit('a&b=c#d?e/<script>"'), false);
  assert.equal(submit('क्‍ष ' + 'x'.repeat(200)), false);
  assert.equal(submit('😀'.repeat(150)), false);
  assert.deepEqual(went.slice(0, 3), ['/select/anna-centenary-library#find=wings%20of%20fire', '/select/anna-centenary-library#find=' + encodeURIComponent('பொன்னியின் செல்வன்'), '/select/anna-centenary-library#find=a%26b%3Dc%23d%3Fe%2F%3Cscript%3E%22']);
  // The joiner Indic titles need is kept; the cut counts characters and never halves a pair.
  const long = decodeURIComponent(went[3].split('#find=')[1]);
  assert.ok(long.startsWith('क्‍ष xxx') && Array.from(long).length === 100);
  assert.equal(decodeURIComponent(went[4].split('#find=')[1]), '😀'.repeat(100));
  for (const address of went) assert.match(address, /^\/select\/anna-centenary-library#find=[^#?&=\s]+$/);
});

test('an empty box, or only spaces, stays on the page with the hint; typing clears it', async () => {
  const { dom, went, submit, input, hint } = await boxPage('/libraries/oakland-public-library');
  assert.equal(hint.hidden, true);
  for (const text of ['', '   ', '\t\n ']) {
    assert.equal(submit(text), false);
    assert.equal(hint.hidden, false);
    assert.equal(input.getAttribute('aria-invalid'), 'true');
    assert.equal(input.value, '');
  }
  assert.deepEqual(went, []);
  assert.equal(hint.textContent, 'Type a book title, author or ISBN first.');
  input.value = 'w';
  input.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
  assert.equal(hint.hidden, true);
  assert.equal(input.hasAttribute('aria-invalid'), false);
  submit('wings');
  assert.deepEqual(went, ['/select/oakland-public-library#find=wings']);
});

test('without scripts the form itself is a plain GET with ?find=, and refuses an empty or blank box', async () => {
  const { JSDOM } = await import('jsdom');
  const { read } = await buildOnce();
  const { document } = new JSDOM(read('/libraries/anna-centenary-library')).window;
  const form = document.querySelector('form[data-page-search]'), input = form.querySelector('input');
  assert.equal(form.getAttribute('method'), 'get');
  assert.equal(form.getAttribute('action'), '/select/anna-centenary-library');
  assert.deepEqual([...form.elements].filter(element => element.name).map(element => element.name), ['find']);
  assert.equal(form.noValidate, false);
  assert.equal(form.checkValidity(), false);
  input.value = '   ';
  assert.equal(form.checkValidity(), false);
  input.value = 'wings of fire';
  assert.equal(form.checkValidity(), true);
  assert.equal(input.maxLength, 100);
});

test('the script leaves alone a form whose address is not a library link, and a page with no box', async () => {
  const { JSDOM } = await import('jsdom');
  const { read } = await buildOnce();
  for (const action of ['https://evil.example/select/a', '/select/a?find=x', '/app/search', '']) {
    const dom = new JSDOM(`<form data-page-search action="${action}"><input name="find"></form>`);
    assert.equal(installPageSearch({ location: { assign() { throw new Error('went'); } } }, dom.window.document), 0, action);
  }
  const about = new JSDOM(read('/about'));
  assert.equal(installPageSearch(about.window, about.window.document), 0);
  assert.equal(installPageSearch({}, null), 0);
});
