// The Google tag (shared/google-tag.mjs): on every page of Vercel's production
// build exactly as Google gave it, on no page of any other build, allowed by the
// security policy, and the public library pages' key events.
// The app's events are tested in client/src/v2/googleTag*.test.
import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { buildPages, origin, pageSettings } from './build-pages.mjs';
import { libraryCheckScriptSource } from './library-check-script.mjs';
import { GOOGLE_TAG_SNIPPET, appShellFor, googleTagFor, googleTagOn } from '../../shared/google-tag.mjs';
import { HTML_SECURITY_POLICY } from '../../shared/security-policy.mjs';

const PRODUCTION = { VERCEL_ENV: 'production' };
// The pages as Vercel's production build makes them (out) and as any other build does (local).
let out, local;
before(async () => {
  [out, local] = await Promise.all([mkdtemp(join(tmpdir(), 'google-tag-')), mkdtemp(join(tmpdir(), 'google-tag-local-'))]);
  const shell = readFileSync('client/index.html', 'utf8');
  await writeFile(join(out, 'index.html'), appShellFor(shell, PRODUCTION));
  await writeFile(join(local, 'index.html'), appShellFor(shell, {}));
  await buildPages(out, pageSettings(PRODUCTION));
  await buildPages(local, pageSettings({}));
});
after(() => Promise.all([out, local].map(dir => rm(dir, { recursive: true, force: true }))));
const pages = dir => ['', 'app', 'libraries', 'books'].flatMap(folder => readdirSync(join(dir, folder)).filter(name => name.endsWith('.html')).map(name => join(folder, name)));
const settle = () => new Promise(resolve => setTimeout(resolve, 5));
const NAMED_PAGES = ['index.html', 'app/index.html', '404.html', 'privacy.html', 'libraries/anna-centenary-library.html', 'books/wings-of-fire-kalam.html'];

/** The snippet once, first in the head, and the page's only inline script. */
function checkPage(html, name) {
  assert.equal(html.split(GOOGLE_TAG_SNIPPET).length, 2, name);
  assert.match(html.slice(0, html.indexOf(GOOGLE_TAG_SNIPPET)), /<head>\s*$/, name);
  assert.ok(!/<script(?![^>]*(?:type="application\/ld\+json"|src="\/))/.test(html.replace(GOOGLE_TAG_SNIPPET, '')), name);
}
/** Nothing of Google's tag, and no inline script at all. */
function checkNoTag(html, name) {
  assert.ok(!/googletagmanager|gtag|dataLayer/.test(html), name);
  assert.ok(!/<script(?![^>]*(?:type="application\/ld\+json"|src="\/))/.test(html), name);
}

test('only a production build carries the tag, and then Google’s snippet unchanged', () => {
  for (const env of [PRODUCTION, { VERCEL_ENV: 'production', NODE_ENV: 'development' }]) {
    assert.equal(googleTagOn(env), true);
    assert.equal(googleTagFor(env), GOOGLE_TAG_SNIPPET);
  }
  for (const env of [{}, { VERCEL_ENV: 'preview' }, { VERCEL_ENV: 'development' }, { VERCEL_ENV: 'Production' }, { NODE_ENV: 'production' }, { VERCEL: '1' }, undefined]) {
    assert.equal(googleTagOn(env), false, JSON.stringify(env));
    assert.equal(googleTagFor(env), '', JSON.stringify(env));
  }
  // The app shell keeps the snippet byte for byte for production and loses all of it otherwise.
  const shell = readFileSync('client/index.html', 'utf8');
  assert.equal(appShellFor(shell, PRODUCTION), shell);
  const without = appShellFor(shell, { VERCEL_ENV: 'preview' });
  assert.equal(without, shell.replace(GOOGLE_TAG_SNIPPET + '\n', ''));
  checkNoTag(without, 'app shell');
  // A changed snippet in the shell stops the build instead of shipping it.
  assert.throws(() => appShellFor(shell.replace("gtag('js', new Date());", "gtag('js', new Date()); "), PRODUCTION), /unchanged/);
});

test('every page of a production build has Google’s snippet, unchanged, first in its head', () => {
  const files = pages(out);
  assert.ok(files.length > 900 && NAMED_PAGES.every(name => files.includes(name)));
  for (const file of files) checkPage(readFileSync(join(out, file), 'utf8'), file);
});

test('no page of any other build has the tag', () => {
  const files = pages(local);
  assert.deepEqual(files, pages(out));
  for (const file of files) checkNoTag(readFileSync(join(local, file), 'utf8'), file);
});

test('the built app, when there is one: the snippet unchanged on every page, or nowhere', () => {
  if (!existsSync('client/dist/app/index.html')) return;
  const files = pages('client/dist');
  const production = readFileSync('client/dist/index.html', 'utf8').includes(GOOGLE_TAG_SNIPPET);
  for (const file of files) (production ? checkPage : checkNoTag)(readFileSync(join('client/dist', file), 'utf8'), 'dist/' + file);
});

test('the security policy: the snippet’s hash, Google’s hosts, nothing unsafe, the same in vercel.json', () => {
  const inline = GOOGLE_TAG_SNIPPET.match(/<script>([\s\S]*?)<\/script>/)[1];
  const directives = Object.fromEntries(HTML_SECURITY_POLICY.split('; ').map(part => [part.split(' ')[0], part.split(' ').slice(1)]));
  const tag = 'https://www.googletagmanager.com';
  assert.deepEqual(directives, {
    'default-src': ["'self'"],
    'script-src': ["'self'", `'sha256-${createHash('sha256').update(inline).digest('base64')}'`, tag, 'https://tagmanager.google.com', 'https://www.googleadservices.com', 'https://www.google.com'],
    'style-src': ["'self'", tag, 'https://tagmanager.google.com', 'https://fonts.googleapis.com'],
    'img-src': ["'self'", 'https://books.google.com', 'https://books.googleusercontent.com', 'https://covers.openlibrary.org', 'https://archive.org/download/',
      'https://*.us.archive.org/view_archive.php', tag, 'https://*.google-analytics.com', 'https://*.google.com', 'https://www.google.co.in', 'https://*.g.doubleclick.net',
      'https://www.googleadservices.com', 'https://pagead2.googlesyndication.com', 'https://ssl.gstatic.com', 'https://www.gstatic.com', 'data:'],
    'connect-src': ["'self'", tag, 'https://*.google-analytics.com', 'https://*.google.com', 'https://www.google.co.in', 'https://*.g.doubleclick.net', 'https://ad.doubleclick.net',
      'https://pagead2.googlesyndication.com', 'https://www.googleadservices.com'],
    'frame-src': ["'self'", tag], 'font-src': ["'self'", 'https://fonts.gstatic.com', 'data:'],
    'object-src': ["'none'"], 'base-uri': ["'self'"], 'frame-ancestors': ["'none'"],
  });
  const policies = [];
  JSON.stringify(JSON.parse(readFileSync('vercel.json', 'utf8')), (key, value) => { if (key === 'Content-Security-Policy') policies.push(value); return value; });
  assert.deepEqual(policies, [HTML_SECURITY_POLICY]);
});

test('a US library page: an answer after a tap and the catalog’s links are key events; the library, never the book', async () => {
  const replies = [{ answer: 'found', catalogUrl: 'https://oaklandlibrary.bibliocommons.com/v2/record/S1', matches: [{ title: 'Remarkably bright creatures', url: 'https://oaklandlibrary.bibliocommons.com/v2/record/S1' }] },
    { answer: 'unknown', reason: 'busy' }, { answer: 'not_found' }];
  const { window } = new JSDOM(readFileSync(join(out, 'libraries/oakland-public-library.html'), 'utf8'), { url: origin + '/libraries/oakland-public-library', runScripts: 'outside-only' });
  const doc = window.document, events = [];
  window.gtag = (...command) => events.push(JSON.parse(JSON.stringify(command)));
  // The page's one question about its library (can it be checked?) is answered apart from the checks.
  window.fetch = async url => (String(url).startsWith('/api/v2/libraries/check-status?') ? { ok: true, json: async () => ({ checkable: true, reason: null }) }
    : { ok: true, json: async () => replies.shift() || {} });
  doc.addEventListener('click', event => event.preventDefault());
  window.eval(libraryCheckScriptSource());
  await settle();
  assert.deepEqual(events, [], 'nothing without a tap');
  const rows = [...doc.querySelectorAll('[data-book-key]')];
  for (const row of rows.slice(0, 3)) { row.querySelector('[data-check]').click(); await settle(); }
  rows[0].querySelector('.check-matches a').click();
  rows[0].querySelector('.check-catalog').click();
  rows[1].querySelector('a[href^="/select/"]').click();
  const library = { library_id: 'bc:oaklandlibrary', library_country: 'US', event_source: 'library_page' };
  assert.deepEqual(events, [['event', 'library_check', { outcome: 'found', ...library }], ['event', 'library_check', { outcome: 'unknown', reason: 'busy', ...library }],
    ['event', 'library_check', { outcome: 'not_found', ...library }], ['event', 'catalog_open', library], ['event', 'catalog_open', library]]);
  // Without the tag the page works the same.
  delete window.gtag;
  rows[3].querySelector('[data-check]').click();
  await settle();
  assert.match(rows[3].querySelector('[data-check-answer]').textContent, /^Couldn’t check/);
  window.close();

  // Automated browsers and preview hosts never send library-page key events.
  for (const [pageUrl, webdriver] of [[origin + '/libraries/oakland-public-library', true], ['https://mybookshelf-abc.vercel.app/libraries/oakland-public-library', false]]) {
    const dom = new JSDOM(readFileSync(join(out, 'libraries/oakland-public-library.html'), 'utf8'), { url: pageUrl, runScripts: 'outside-only' });
    const blocked = [];
    dom.window.gtag = (...command) => blocked.push(command);
    if (webdriver) Object.defineProperty(dom.window.navigator, 'webdriver', { value: true, configurable: true });
    dom.window.fetch = async url => (String(url).startsWith('/api/v2/libraries/check-status?') ? { ok: true, json: async () => ({ checkable: true, reason: null }) }
      : { ok: true, json: async () => ({ answer: 'not_found' }) });
    dom.window.eval(libraryCheckScriptSource());
    await settle();
    dom.window.document.querySelector('[data-book-key] [data-check]').click();
    await settle();
    assert.deepEqual(blocked, [], `${pageUrl} webdriver=${webdriver}`);
    dom.window.close();
  }
});
