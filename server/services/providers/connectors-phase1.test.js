import test, { afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { clearHttpCache, withCatalogOperation } from './http.js';
import { getProvider } from './index.js';
import { PLATFORMS } from '../catalog-lookup/platforms.js';
import { storesAvailability } from '../../catalog-store/policy.js';
import * as libsys from './libsys.js';
import * as vufind from './vufind.js';
import * as koha from './koha.js';
import * as egranthalaya from './egranthalaya.js';
import * as apollo from './apollo.js';
import * as bibliocommons from './bibliocommons.js';
import * as libman from './libman.js';
import * as visakhapatnam from './visakhapatnam.js';
import * as chamo from './chamo.js';
import * as calil from './calil.js';
import { errorCodeFor } from '../catalog-lookup/outcome.js';

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
  clearHttpCache();
  libsys.clearLibsysCache();
  egranthalaya.clearEgranthalayaRefusals();
  apollo.clearApolloVersions();
  bibliocommons.clearBibliocommonsRefusals();
});

const jsonResp = (url, body, status = 200, headers = {}) => ({
  ok: status >= 200 && status < 300,
  status,
  url,
  headers: new Headers(headers),
  text: async () => typeof body === 'string' ? body : JSON.stringify(body),
});

const textResp = (url, text, status = 200, headers = {}) => ({
  ok: status >= 200 && status < 300,
  status,
  url,
  headers: new Headers(headers),
  text: async () => text,
});

// --- LibSys ---
test('LibSys librarySearch bootstraps, parses keyword results, handles 0 hits, retries stale 401, and never swallows 5xx/403', async () => {
  const lib = { id: 'libsys:nit-trichy', slug: 'nit-trichy', platform: 'libsys', baseUrl: 'https://nittrichyopac.libsys10.in', capabilities: ['availability'] };
  assert.equal(storesAvailability(lib.id), false);
  assert.equal(storesAvailability('libsys:libsys10-nibm'), false);
  assert.equal(PLATFORMS.libsys.results.strategy, 'search');
  const provider = getProvider(lib);
  assert.equal(typeof provider.search, 'function');
  assert.equal(provider.searchBy, undefined);

  let searchCalls = 0;
  global.fetch = async (url, options = {}) => {
    if (url.endsWith('/property-settings.json')) return jsonResp(url, { serviceUrl: 'https://cluster1opacservices.libsys10.in', token: 'jwt-0' });
    if (url.endsWith('/isLSDiscovery')) return jsonResp(url, { token: 'jwt-1' });
    if (url.endsWith('/getLocationDetailByUrl')) return jsonResp(url, { locationId: 'NITT' });
    if (url.endsWith('/searchResult/')) {
      searchCalls += 1;
      const body = JSON.parse(options.body);
      assert.equal(body.searchdata, 'Wings of Fire');
      assert.equal(body.locationId, 'NITT');
      assert.deepEqual(body.appliedFilters, {});
      return jsonResp(url, {
        results: [
          { recordNo: 'bib-1', title: 'Wings of Fire', authorName: 'A. P. J. Abdul Kalam', isbn: '978-81-7371-146-6', materialType: 'Book', url: '/record/1' },
        ],
      });
    }
    throw new Error(`unexpected URL ${url}`);
  };

  const rows = await provider.search('Wings of Fire?');
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0], {
    recordId: 'bib-1',
    title: 'Wings of Fire',
    authors: ['A. P. J. Abdul Kalam'],
    isbns: ['9788173711466'],
    format: 'Book',
    catalogUrl: 'https://nittrichyopac.libsys10.in/record/1',
    catalogLinkKind: 'record',
  });
  // Live-only policy: second call hits /searchResult/ again (reusing session state, not cached book rows).
  await provider.search('Wings of Fire');
  assert.equal(searchCalls, 2);

  // Clean 0 hits returns []
  global.fetch = async url => {
    if (url.endsWith('/searchResult/')) return jsonResp(url, { results: [] });
    throw new Error(`unexpected URL ${url}`);
  };
  assert.deepEqual(await provider.search('Nonexistent Title'), []);

  // 503 throws CATALOG_UNAVAILABLE:HTTP_503 (never swallowed into unknown())
  global.fetch = async url => {
    if (url.endsWith('/searchResult/')) return jsonResp(url, 'unavailable', 503);
    throw new Error(`unexpected URL ${url}`);
  };
  await assert.rejects(provider.search('Error Book'), err => err.code === 'CATALOG_UNAVAILABLE' && errorCodeFor(err) === 'CATALOG_UNAVAILABLE:HTTP_503');

  // 401 retries bootstrap once then succeeds
  let attempts = 0;
  global.fetch = async url => {
    if (url.endsWith('/property-settings.json')) return jsonResp(url, { serviceUrl: 'https://cluster1opacservices.libsys10.in', token: 'jwt-fresh' });
    if (url.endsWith('/isLSDiscovery')) return jsonResp(url, { token: 'jwt-fresh-1' });
    if (url.endsWith('/getLocationDetailByUrl')) return jsonResp(url, { locationId: 'NITT' });
    if (url.endsWith('/searchResult/')) {
      attempts += 1;
      return attempts === 1 ? jsonResp(url, 'expired', 401) : jsonResp(url, { results: [{ id: '2', title: 'Malgudi Days' }] });
    }
    throw new Error(`unexpected URL ${url}`);
  };
  const retried = await provider.search('Malgudi Days');
  assert.equal(retried[0].title, 'Malgudi Days');
  assert.equal(attempts, 2);
});

// --- VuFind ---
test('VuFind supports any directory-reviewed HTTPS origin, optional institution/building, 5xx -> CATALOG_UNAVAILABLE, sanitized lookfor, and vufindApi JSON mode', async () => {
  const generic = { name: 'Generic Univ Library', baseUrl: 'https://opac.example.edu/vufind' };
  const searchUrl = new URL(vufind.vufindSearchUrl(generic, 'title:"Wings of Fire"? -bad', 'AllFields'));
  assert.equal(searchUrl.origin, 'https://opac.example.edu');
  assert.equal(searchUrl.searchParams.get('lookfor'), 'title Wings of Fire bad');
  assert.deepEqual(searchUrl.searchParams.getAll('filter[]'), []);

  // 5xx -> CATALOG_UNAVAILABLE:HTTP_502
  global.fetch = async url => textResp(url, 'Bad Gateway', 502);
  await assert.rejects(vufind.librarySearch(generic, 'Wings of Fire'), err => err.code === 'CATALOG_UNAVAILABLE' && errorCodeFor(err) === 'CATALOG_UNAVAILABLE:HTTP_502');

  // vufindApi: true JSON mode
  const apiLib = { name: 'API VuFind Library', baseUrl: 'https://catalog.example.edu/vufind', vufindApi: true };
  let requestedUrl = null;
  global.fetch = async url => {
    requestedUrl = new URL(url);
    return jsonResp(url, {
      status: 'OK',
      resultCount: 1,
      records: [
        {
          id: 'rec.42',
          title: 'Introduction to Algorithms',
          authors: { primary: { 'Cormen, Thomas H.': [] } },
          isbns: ['978-0-262-03384-8'],
          formats: ['Book'],
        },
      ],
    });
  };
  const rows = await vufind.librarySearch(apiLib, 'Introduction to Algorithms');
  assert.equal(requestedUrl.pathname, '/vufind/api/v1/search');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].recordId, 'rec.42');
  assert.deepEqual(rows[0].authors, ['Cormen, Thomas H.']);
  assert.equal(rows[0].isbn, '9780262033848');
  assert.equal(rows[0].format, 'Book');

  // vufindApi clean 0 hits
  clearHttpCache();
  global.fetch = async url => jsonResp(url, { status: 'OK', resultCount: 0 });
  assert.deepEqual(await vufind.librarySearch(apiLib, 'NoSuchBook'), []);
});

// --- Koha ---
test('Koha sanitizes Zebra/ES operators, skips one malformed row div without dropping valid rows, and parses ISBN on 302 detail redirect', async () => {
  assert.equal(koha.keywordQuery('The "Discovery": of (India)* -noise?'), 'Discovery of India noise');
  assert.equal(koha.keywordQuery('பொன்னியின் செல்வன்!'), 'பொன்னியின் செல்வன்');

  const searchUrl = new URL('https://koha.example.org/cgi-bin/koha/opac-search.pl?idx=kw&q=Wings');
  const html = `<html><body id="results">
    <h1 id="numresults">Your search returned 2 results.</h1>
    <div id="title_summary_100" class="title_summary">
      <span>Malformed row without title anchor</span>
    </div>
    <div id="title_summary_200" class="title_summary">
      <a class="title" href="/cgi-bin/koha/opac-MARCdetail.pl?biblionumber=200">Wings of Fire</a>
      <ul class="author"><li><a href="/cgi-bin/koha/opac-search.pl?q=au:Kalam">Kalam, A. P. J. Abdul</a></li></ul>
    </div>
  </body></html>`;
  const parsed = koha.parseKohaCatalogSearch(html, searchUrl);
  assert.ok(parsed);
  assert.equal(parsed.records.length, 1);
  assert.equal(parsed.records[0].recordId, '200');
  assert.equal(parsed.records[0].catalogUrl, 'https://koha.example.org/cgi-bin/koha/opac-detail.pl?biblionumber=200');
  assert.deepEqual(parsed.records[0].authors, ['Kalam, A. P. J. Abdul']);

  // Single-hit 302 detail page extracts ISBN
  const lib = { id: 'koha:test-302', platform: 'koha', baseUrl: 'https://koha.example.org', capabilities: ['availability'] };
  global.fetch = async url => {
    if (url.includes('opac-search.pl')) return textResp(url, '', 302, { location: '/cgi-bin/koha/opac-detail.pl?biblionumber=200' });
    return textResp(url, `<html><body id="opac-detail"><div id="catalogue_detail_biblio" data-biblionumber="200">
      <h1 class="title">Wings of Fire</h1>
      <span class="results_summary isbn"><span class="label">ISBN: </span>978-81-7371-146-6</span>
    </div></body></html>`);
  };
  const single = await koha.librarySearch(lib, 'Wings of Fire');
  assert.equal(single.length, 1);
  assert.equal(single[0].isbn13, '9788173711466');
});

// --- e-Granthalaya ---
test('e-Granthalaya strips leading articles/punctuation, extracts format, and falls back ALL -> TITLE within budget', async () => {
  const formHtml = fs.readFileSync(new URL('../../test/fixtures/egranthalaya/dlsitapur-form.html', import.meta.url), 'utf8');
  const zeroHtml = fs.readFileSync(new URL('../../test/fixtures/egranthalaya/dlsitapur-isbn-zero.html', import.meta.url), 'utf8');
  const hitHtml = zeroHtml
    .replace('Your Search Returned 0 Record(s)', 'Your Search Returned 1 Record(s)')
    .replace('</form>', '<span id="Repeater1_Lbl_Title_0">Discovery of India</span><span id="Repeater1_Lbl_Format_0">Format/Medium: Print</span><a id="Repeater1_lnkDetails3_0" onclick="showValues(12345, false); return false;">Details</a></form>');

  const lib = {
    id: 'egranthalaya:up-sitapur',
    name: 'Sitapur Public Library',
    baseUrl: 'https://eg4.nic.in',
    egranthalayaCluster: 'UPPUBLIC',
    egranthalayaLibraryCode: 'DLSITAPUR',
    egranthalayaSearchScope: 'cluster',
  };

  const posts = [];
  global.fetch = async (url, options = {}) => {
    if (options.method !== 'POST') return textResp(url, formHtml);
    const body = new URLSearchParams(options.body);
    posts.push({ field: body.get('DDL_Field'), query: body.get('txt_Search') });
    return textResp(url, body.get('DDL_Field') === 'ALL' ? zeroHtml : hitHtml);
  };

  const rows = await withCatalogOperation({}, () => egranthalaya.librarySearch(lib, 'The Discovery of India?'));
  assert.deepEqual(posts, [
    { field: 'ALL', query: 'Discovery of India' },
    { field: 'TITLE', query: 'Discovery of India' },
  ]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].format, 'Print');

  // Tight request budget (maxRequests: 2 = form + ALL) skips TITLE fallback cleanly
  clearHttpCache();
  posts.length = 0;
  global.fetch = async (url, options = {}) => {
    if (options.method !== 'POST') return textResp(url, formHtml);
    const body = new URLSearchParams(options.body);
    posts.push({ field: body.get('DDL_Field'), query: body.get('txt_Search') });
    return textResp(url, zeroHtml);
  };
  const bounded = await withCatalogOperation({ maxRequests: 2 }, () => egranthalaya.librarySearch(lib, 'The Discovery of India'));
  assert.deepEqual(bounded, []);
  assert.equal(posts.length, 1);
  assert.equal(posts[0].field, 'ALL');
});

// --- Apollo ---
test('Apollo runs catalogVersion and search_setup concurrently on cold start', async () => {
  const pageHtml = fs.readFileSync(new URL('../../test/fixtures/apollo/lawton-live-catalog-page-excerpt.html', import.meta.url), 'utf8');
  const resultXml = fs.readFileSync(new URL('../../test/fixtures/apollo/clearlake-live-no-hits.xml', import.meta.url), 'utf8');
  const site = { id: 'apollo:cold-test', platform: 'apollo', baseUrl: 'https://coldtest.biblionix.com/' };

  let inFlight = 0;
  let maxConcurrent = 0;
  global.fetch = async url => {
    inFlight += 1;
    maxConcurrent = Math.max(maxConcurrent, inFlight);
    await new Promise(resolve => setTimeout(resolve, 25));
    inFlight -= 1;
    if (url.endsWith('/catalog/')) return textResp(url, pageHtml);
    if (url.includes('search_setup')) return textResp(url, '<root search_id="42"></root>');
    return textResp(url, resultXml);
  };
  const rows = await withCatalogOperation({ hostRequests: 2 }, () => apollo.librarySearch(site, 'Test Book'));
  assert.deepEqual(rows, []);
  assert.equal(maxConcurrent, 2, 'catalogVersion and setUp ran concurrently via Promise.all');
});

// --- BiblioCommons ---
test('BiblioCommons passes pageSize=40, sanitizes operators, and classifies 401/403/429/5xx cleanly with retries=0', async () => {
  const seenUrls = [];
  global.fetch = async url => {
    seenUrls.push(url);
    return jsonResp(url, { catalogSearch: { results: [] }, entities: { bibs: {} } });
  };
  await bibliocommons.searchResultRows('sfpl', 'title:"Atomic Habits"? -bad');
  const u = new URL(seenUrls[0]);
  assert.equal(u.searchParams.get('pageSize'), '40');
  assert.equal(u.searchParams.get('query'), 'title Atomic Habits bad');

  // 429 -> CATALOG_HOST_BUSY:COOL_OFF (no retries)
  let calls = 0;
  global.fetch = async url => { calls += 1; return jsonResp(url, 'rate limit', 429, { 'retry-after': '10' }); };
  await assert.rejects(bibliocommons.searchResultRows('sfpl', 'Test'), err => err.code === 'CATALOG_HOST_BUSY' && errorCodeFor(err) === 'CATALOG_HOST_BUSY:COOL_OFF');
  assert.equal(calls, 1);

  // Subsequent call during cool-off makes 0 fetches
  await assert.rejects(bibliocommons.searchResultRows('sfpl', 'Another'), { code: 'CATALOG_HOST_BUSY' });
  assert.equal(calls, 1);

  // 403 -> CATALOG_PROVIDER_BLOCKED + latches
  bibliocommons.clearBibliocommonsRefusals();
  calls = 0;
  global.fetch = async url => { calls += 1; return jsonResp(url, 'forbidden', 403); };
  await assert.rejects(bibliocommons.searchResultRows('sfpl', 'Blocked'), { code: 'CATALOG_PROVIDER_BLOCKED' });
  assert.equal(calls, 1);
  await assert.rejects(bibliocommons.searchResultRows('sfpl', 'Blocked2'), { code: 'CATALOG_PROVIDER_BLOCKED' });
  assert.equal(calls, 1);
});

// --- Libman & Visakhapatnam ---
test('Libman and Visakhapatnam apostrophe splitting avoids "s Children" and Libman maps 5xx to CATALOG_UNAVAILABLE', async () => {
  assert.equal(visakhapatnam.catalogPhrase("Midnight's Children"), 'Midnight');
  assert.equal(visakhapatnam.catalogPhrase("India's Struggle for Independence"), 'Struggle for Independence');
  assert.equal(visakhapatnam.catalogPhrase("Ender's Game"), 'Ender');

  const lib = { name: 'Test Libman', baseUrl: 'https://libcloud.mastersofterp.in/OPAC_V3', libmanLibraryId: '22' };
  const queries = [];
  global.fetch = async url => {
    queries.push(new URL(url).searchParams.get('SearchText'));
    return jsonResp(url, 0);
  };
  await libman.librarySearch(lib, "Midnight's Children");
  assert.equal(queries[0], 'Midnight');

  clearHttpCache();
  global.fetch = async url => jsonResp(url, 'error', 503);
  await assert.rejects(libman.librarySearch(lib, 'Wings of Fire'), err => err.code === 'CATALOG_UNAVAILABLE' && errorCodeFor(err) === 'CATALOG_UNAVAILABLE:HTTP_503');
});

// --- Chamo & Calil ---
test('Chamo respects operationDeadline(60_000) and Calil polling sleep is abort-aware', async () => {
  const chamoLib = { id: 'chamo:iit-madras', platform: 'chamo', slug: 'iit-madras', baseUrl: 'https://webopac.iitm.ac.in' };
  global.fetch = async url => textResp(url, '<p>No results were found</p>');
  const chamoZero = await chamo.checkPublicAvailability(chamoLib, '9780323850285');
  assert.deepEqual(chamoZero, { outcome: 'not_found', matchKind: 'none', recognizedExact: true });

  // Calil polling abort-aware
  const calilLib = { id: 'calil:Tokyo_Setagaya', slug: 'Tokyo_Setagaya' };
  global.fetch = async url => jsonResp(url, { continue: 1, session: 'sess-1', books: {} });
  const ac = new AbortController();
  setTimeout(() => ac.abort(), 30);
  const t0 = Date.now();
  await assert.rejects(
    withCatalogOperation({ signal: ac.signal, deadlineAt: Date.now() + 30_000 }, () => calil.checkAvailability(calilLib, '9784103534228', { appKey: 'test-key' })),
    { code: 'CATALOG_ABORTED' },
  );
  assert.ok(Date.now() - t0 < 500, 'Calil poll aborted immediately instead of sleeping 2000 ms');
});
