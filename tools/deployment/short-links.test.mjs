import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';

// Short links (docs/SHORT_LINKS.md) are answered by the api service. In
// vercel.json the top-level rewrites choose the service, first match wins, and
// the web service's own routes (its 404 catch-all among them) only see what
// the last rewrite, `/(.*)`, sends to it. So /go and /go/* must be sent to the
// api before that catch-all, exactly as /api and /app/shelf are.
const vercel = JSON.parse(readFileSync(new URL('../../vercel.json', import.meta.url), 'utf8'));

// The rewrite sources used in this file are plain paths or end in `(.*)`.
function matches(source, path) {
  return new RegExp(`^${source}$`).test(path);
}

function serviceFor(path) {
  return vercel.rewrites.find(rewrite => matches(rewrite.source, path))?.destination?.service;
}

test('/go and everything under it reach the api service, before the web catch-all', () => {
  const sources = vercel.rewrites.map(rewrite => rewrite.source);
  const catchAll = sources.indexOf('/(.*)');
  assert.equal(catchAll, sources.length - 1, 'the web catch-all is the last rewrite');
  assert.deepEqual(vercel.rewrites[catchAll].destination, { service: 'web' });
  for (const source of ['/go', '/go/(.*)']) {
    const index = sources.indexOf(source);
    assert.ok(index >= 0, `${source} has a rewrite`);
    assert.ok(index < catchAll, `${source} comes before the web catch-all`);
    assert.deepEqual(vercel.rewrites[index].destination, { service: 'api' });
  }
  for (const path of ['/go', '/go/', '/go/ig', '/go/ig/', '/go/IG', '/go/nope', '/go/a/b', '/go/%2e%2e'])
    assert.equal(serviceFor(path), 'api', path);
  // Not short links: pages whose address only starts with the same letters.
  for (const path of ['/', '/gopher', '/goals', '/guides/go', '/libraries/go'])
    assert.equal(serviceFor(path), 'web', path);
  // The paths that already used this mechanism are unchanged.
  for (const path of ['/api', '/api/health', '/uploads/x', '/app', '/app/', '/app/shelf', '/app/shelf/'])
    assert.equal(serviceFor(path), 'api', path);
});

test('no redirect in vercel.json answers /go: a vercel.json redirect would pass the visitor’s query on', () => {
  for (const redirect of vercel.redirects ?? []) {
    const hostOnly = redirect.source === '/:path*' && redirect.has?.some(rule => rule.type === 'host');
    assert.ok(hostOnly || !/^\/go\b/.test(redirect.source), `redirect ${redirect.source}`);
  }
  for (const route of vercel.services.web.routes)
    assert.ok(!/^\/go\b/.test(route.src ?? ''), 'the web service has no /go route');
});

test('short-link answers are marked noindex at the platform too', () => {
  for (const source of ['/go', '/go/:path*']) {
    const rule = vercel.headers.find(entry => entry.source === source);
    assert.ok(rule, `${source} has a header rule`);
    assert.deepEqual(rule.headers, [{ key: 'X-Robots-Tag', value: 'noindex' }]);
  }
});
