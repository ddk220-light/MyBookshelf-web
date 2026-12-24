import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { INDEXNOW_KEY, INDEXNOW_ENDPOINT, keyFileName, keyLocation, parseSitemap, selectUrls, buildPayloads, parseArgs, run } from './indexnow-core.mjs';

const origin = 'https://mybookshelf.cloud';
const sitemap = '<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>https://mybookshelf.cloud/</loc></url><url><loc>https://mybookshelf.cloud/libraries</loc><lastmod>2026-11-24</lastmod></url><url><loc>https://mybookshelf.cloud/books/a-&amp;-b</loc><lastmod>2026-12-02</lastmod></url></urlset>';

test('the IndexNow key is 32 lowercase hex characters and the key file sits at the site root', () => {
  assert.match(INDEXNOW_KEY, /^[0-9a-f]{32}$/);
  assert.equal(keyFileName(), INDEXNOW_KEY + '.txt');
  assert.equal(keyLocation(origin), `${origin}/${INDEXNOW_KEY}.txt`);
});

test('the built site carries the key file holding exactly the key', t => {
  if (!existsSync('client/dist/sitemap.xml')) return t.skip('no build in client/dist');
  assert.equal(readFileSync(`client/dist/${keyFileName()}`, 'utf8'), INDEXNOW_KEY);
});

test('parseSitemap reads the one-line sitemap, with and without lastmod, and unescapes', () => {
  assert.deepEqual(parseSitemap(sitemap), [
    { loc: 'https://mybookshelf.cloud/', lastmod: null },
    { loc: 'https://mybookshelf.cloud/libraries', lastmod: '2026-11-24' },
    { loc: 'https://mybookshelf.cloud/books/a-&-b', lastmod: '2026-12-02' },
  ]);
});

test('selectUrls keeps only https URLs on this exact host, once each, and applies since', () => {
  const entries = [...parseSitemap(sitemap), { loc: 'https://www.mybookshelf.cloud/x', lastmod: null }, { loc: 'http://mybookshelf.cloud/y', lastmod: null }, { loc: 'https://example.com/z', lastmod: null }, { loc: 'not a url', lastmod: null }, { loc: 'https://mybookshelf.cloud/libraries', lastmod: '2026-11-24' }];
  assert.deepEqual(selectUrls(entries, { origin }), ['https://mybookshelf.cloud/', 'https://mybookshelf.cloud/libraries', 'https://mybookshelf.cloud/books/a-&-b']);
  assert.deepEqual(selectUrls(entries, { origin, since: '2026-11-24' }), ['https://mybookshelf.cloud/libraries', 'https://mybookshelf.cloud/books/a-&-b']);
  assert.deepEqual(selectUrls(entries, { origin, since: '2026-11-25' }), ['https://mybookshelf.cloud/books/a-&-b']);
});

test('buildPayloads gives the IndexNow shape in batches of at most 10,000', () => {
  const [one] = buildPayloads(['https://mybookshelf.cloud/'], { origin });
  assert.deepEqual(one, { host: 'mybookshelf.cloud', key: INDEXNOW_KEY, keyLocation: keyLocation(origin), urlList: ['https://mybookshelf.cloud/'] });
  const many = buildPayloads(Array.from({ length: 10001 }, (_, i) => `${origin}/p${i}`), { origin });
  assert.deepEqual(many.map(p => p.urlList.length), [10000, 1]);
});

test('parseArgs is a dry run by default and refuses to submit from CI', () => {
  assert.deepEqual(parseArgs([], {}), { submit: false, since: null });
  assert.deepEqual(parseArgs(['--submit', '--since', '2026-12-01'], {}), { submit: true, since: '2026-12-01' });
  assert.deepEqual(parseArgs(['--submit', '--since=2026-12-01'], {}), { submit: true, since: '2026-12-01' });
  assert.throws(() => parseArgs(['--since', 'yesterday'], {}));
  assert.throws(() => parseArgs(['--since'], {}));
  assert.throws(() => parseArgs(['--sumbit'], {}), /Unknown option/);
  assert.throws(() => parseArgs(['--submit'], { CI: 'true' }), /never from CI/);
  assert.throws(() => parseArgs(['--submit'], { GITHUB_ACTIONS: 'true' }), /never from CI/);
  assert.deepEqual(parseArgs([], { CI: 'true' }), { submit: false, since: null });
});

test('a dry run reads the local build and never touches the network', async () => {
  const logs = [];
  const result = await run({ args: { submit: false, since: null }, origin, fetchImpl: () => { throw new Error('network'); }, readFile: async () => sitemap, log: l => logs.push(l) });
  assert.equal(result.sent, 0);
  assert.equal(result.urls.length, 3);
  assert.match(logs[0], /Nothing was sent/);
});

const response = (status, body) => ({ ok: status >= 200 && status < 300, status, text: async () => body });

test('a submission stops before sending anything when the live key file is not the key', async () => {
  const calls = [];
  const fetchImpl = async url => { calls.push(url); return response(404, '<html>not found</html>'); };
  await assert.rejects(run({ args: { submit: true, since: null }, origin, fetchImpl, readFile: async () => '', log: () => {} }), /nothing was sent/);
  assert.deepEqual(calls, [keyLocation(origin)]);
});

test('a submission reads the live sitemap and posts its pages', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    if (url === keyLocation(origin)) return response(200, INDEXNOW_KEY);
    if (url === `${origin}/sitemap.xml`) return response(200, sitemap);
    return response(202, '');
  };
  const result = await run({ args: { submit: true, since: '2026-12-01' }, origin, fetchImpl, readFile: async () => { throw new Error('local build not used'); }, log: () => {} });
  assert.equal(result.sent, 1);
  const post = calls.at(-1);
  assert.equal(post.url, INDEXNOW_ENDPOINT);
  assert.equal(post.init.method, 'POST');
  assert.deepEqual(JSON.parse(post.init.body).urlList, ['https://mybookshelf.cloud/books/a-&-b']);
});

test('a submission reports an IndexNow refusal', async () => {
  const fetchImpl = async url => url === keyLocation(origin) ? response(200, INDEXNOW_KEY) : url.endsWith('sitemap.xml') ? response(200, sitemap) : response(403, '');
  await assert.rejects(run({ args: { submit: true, since: null }, origin, fetchImpl, readFile: async () => '', log: () => {} }), /answered 403/);
});

test('a submission accepts a key file with a trailing newline and stops on a missing live sitemap', async () => {
  const fetchImpl = async url => url === keyLocation(origin) ? response(200, INDEXNOW_KEY + '\n') : response(500, '');
  await assert.rejects(run({ args: { submit: true, since: null }, origin, fetchImpl, readFile: async () => '', log: () => {} }), /live sitemap \(500\); nothing was sent/);
});

test('a refusal on a later batch says how many URLs were already accepted', async () => {
  const big = '<urlset>' + Array.from({ length: 10001 }, (_, i) => `<url><loc>${origin}/p${i}</loc></url>`).join('') + '</urlset>';
  let posts = 0;
  const fetchImpl = async url => url === keyLocation(origin) ? response(200, INDEXNOW_KEY) : url.endsWith('sitemap.xml') ? response(200, big) : response(++posts === 1 ? 200 : 429, '');
  await assert.rejects(run({ args: { submit: true, since: null }, origin, fetchImpl, readFile: async () => '', log: () => {} }), /answered 429 after 10000 URLs/);
});

test('a network failure says that nothing was sent', async () => {
  const fetchImpl = async () => { throw new Error('fetch failed'); };
  await assert.rejects(run({ args: { submit: true, since: null }, origin, fetchImpl, readFile: async () => '', log: () => {} }), /could not be reached \(fetch failed\); nothing was sent/);
});
