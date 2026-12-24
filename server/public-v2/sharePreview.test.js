import test from 'node:test';
import assert from 'node:assert/strict';
import { createSharePreviewHandler, isPreviewBot } from './sharePreview.js';
import { knownBookPreview } from './knownBooks.js';

function mockReq({ path, query = {}, ua = 'WhatsApp/2.24' }) {
  return {
    method: 'GET',
    path,
    query,
    get(name) { return name.toLowerCase() === 'user-agent' ? ua : undefined; },
  };
}

function mockRes() {
  const headers = new Map();
  return {
    statusCode: 200,
    body: '',
    headers,
    setHeader(k, v) { headers.set(k.toLowerCase(), v); },
    status(code) { this.statusCode = code; return this; },
    send(body) { this.body = body; return this; },
  };
}

test('identifies social preview bots and skips regular browsers when not alwaysServe', async () => {
  assert.equal(isPreviewBot('WhatsApp/2.24.1 N'), true);
  assert.equal(isPreviewBot('Twitterbot/1.0'), true);
  assert.equal(isPreviewBot('Mozilla/5.0 Chrome/130.0'), false);

  let calledNext = false;
  const handler = createSharePreviewHandler({ alwaysServe: false });
  await handler(mockReq({ path: '/app/books/v1:openlibrary:OL1037811W', ua: 'Mozilla/5.0 Chrome/130.0' }), mockRes(), () => { calledNext = true; });
  assert.equal(calledNext, true);
});

test('renders book cover and title OG preview for known books and library shares without leaking query params', async () => {
  const preview = knownBookPreview('v1:openlibrary:OL1037811W');
  assert.ok(preview?.title);
  assert.match(preview.coverUrl || '', /^https:\/\/covers\.openlibrary\.org\/b\/id\/\d+-L\.jpg$/);

  const directory = {
    resolveSelection(slug) {
      return slug === 'anna-centenary-library' ? { id: 'koha:anna-centenary-library', name: 'Anna Centenary Library', country: 'IN' } : null;
    },
  };
  const handler = createSharePreviewHandler({ directory, alwaysServe: true });
  const res = mockRes();
  await handler(mockReq({
    path: '/select/anna-centenary-library',
    query: { book: 'v1:openlibrary:OL1037811W', utm_source: 'whatsapp', q: 'secret-search' },
  }), res, () => { throw new Error('should not call next'); });

  assert.equal(res.statusCode, 200);
  assert.equal(res.headers.get('x-robots-tag'), 'noindex, follow');
  assert.equal(res.headers.get('set-cookie'), undefined);
  assert.ok(res.body.includes(`property="og:image" content="${preview.coverUrl}"`));
  assert.ok(res.body.includes('Anna Centenary Library'));
  assert.ok(res.body.includes('name="twitter:card" content="summary"'));
  assert.ok(!res.body.includes('secret-search'));
  assert.ok(!res.body.includes('utm_source'));
});

test('never calls live bookService for v1:catalog keys and falls back cleanly', async () => {
  let resolveCalls = 0;
  const handler = createSharePreviewHandler({
    bookService: { resolve: async () => { resolveCalls++; return null; } },
    alwaysServe: true,
  });
  const res = mockRes();
  await handler(mockReq({ path: '/app/books/' + encodeURIComponent('v1:catalog:koha:anna:123') }), res, () => {});
  assert.equal(resolveCalls, 0);
  assert.equal(res.statusCode, 200);
  assert.ok(res.body.includes('https://mybookshelf.cloud/og/site.png'));
});
