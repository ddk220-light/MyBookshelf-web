import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  RESERVED_SLUGS, UNKNOWN_DESTINATION, destinationFor, fromStoredValue, isAllowedPath, isValidLink, isValidSlug, parseLongUrl,
  safeDestinationFor, toStoredValue, validateLink,
} from '../../shared/short-links.mjs';
import { CSV_COLUMNS, formatEvergreen, knownPages, patchItems, prepare, pruneItems, readEvergreen, readStoreItems, run, sizeReport, storeBytes } from './add.mjs';

// The marketing link registry's 16 rows as they stood on 2 December 2026, with
// the audience column left empty: campaign tags and addresses only.
const registryText = readFileSync(new URL('../../testdata/short-links/link-registry.csv', import.meta.url), 'utf8').trim().split('\n');
const header = registryText[0].split(',');
const registry = registryText.slice(1).map(line => Object.fromEntries(line.split(',').map((cell, index) => [header[index], cell])));
const DATE = '2026-12-02';
const somePages = { library: slug => slug !== 'no-such-library', book: () => true };

function scratch(t) {
  const folder = mkdtempSync(path.join(tmpdir(), 'mybookshelf-short-links-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const evergreenFile = path.join(folder, 'short-links.json');
  writeFileSync(evergreenFile, readFileSync(new URL('../../shared/short-links.json', import.meta.url)));
  return { folder, evergreenFile };
}

test('every registry address makes a valid link that lands on exactly that address', () => {
  assert.equal(registry.length, 16);
  for (const row of registry) {
    const link = parseLongUrl(row.full_url);
    assert.deepEqual(validateLink(link), [], row.link_id);
    assert.equal(link.to, row.landing_page, row.link_id);
    assert.deepEqual([link.source, link.medium, link.campaign, link.content], [row.utm_source, row.utm_medium, row.utm_campaign, row.utm_content], row.link_id);
    assert.equal(`https://mybookshelf.cloud${destinationFor(link)}`, row.full_url, row.link_id);
    assert.deepEqual(fromStoredValue(toStoredValue(link)), link, row.link_id);
    assert.equal(JSON.stringify(toStoredValue(link)).includes('http'), false, 'a stored value holds no host');
  }
});

test('the lasting links are the registry’s rows L110 to L114', () => {
  const evergreen = readEvergreen();
  for (const [slug, id] of [['ig', 'L110'], ['yt', 'L111'], ['ig-anna', 'L112'], ['yt-ps', 'L113'], ['ig-find', 'L114']]) {
    const { note, ...link } = evergreen[slug];
    assert.equal(`https://mybookshelf.cloud${destinationFor(link)}`, registry.find(row => row.link_id === id).full_url, slug);
    assert.ok(note.startsWith(id), slug);
  }
  assert.equal(formatEvergreen(evergreen), readFileSync(new URL('../../shared/short-links.json', import.meta.url), 'utf8'), 'the file is in the tool’s own format');
});

test('slugs: lower-case words joined by single hyphens, 2 to 32 long, none reserved', () => {
  for (const slug of ['ig', 'du-dlis', 'iitr', 'a1', '2026-12-x', 'a'.repeat(32)]) assert.ok(isValidSlug(slug), slug);
  for (const slug of ['', 'a', 'a'.repeat(33), 'IG', 'ig_', '-ig', 'ig-', 'ig--x', 'ig.x', 'ig/x', 'ig x', '_meta', 'é', null, undefined, 7, ['ig']]) assert.ok(!isValidSlug(slug), String(slug));
  for (const slug of RESERVED_SLUGS) assert.ok(!isValidSlug(slug), slug);
  assert.deepEqual([...RESERVED_SLUGS].sort(), ['add', 'admin', 'api', 'app', 'assets', 'edit', 'favicon', 'go', 'health', 'index', 'new', 'null', 'robots', 'sitemap', 'static', 'test', 'undefined', 'unknown', 'www']);
});

test('destinations: only the listed pages of this site', () => {
  for (const to of ['/', '/libraries', '/books', '/guides', '/libraries/anna-centenary-library', '/books/wings-of-fire-kalam', '/guides/how-to-find-a-book',
    '/select/anna-centenary-library', '/about', '/how-it-works', '/open-source', '/support'])
    assert.ok(isAllowedPath(to), to);
  for (const to of ['', 'libraries', '//example.com', '/\\example.com', 'https://mybookshelf.cloud/', 'https://example.com/', '/api', '/api/health', '/app', '/app/admin',
    '/go', '/go/ig', '/uploads/x', '/privacy', '/terms', '/select', '/libraries/', '/libraries/a/b', '/libraries/..', '/libraries/%2e%2e', '/libraries/Anna', '/libraries/a_b',
    '/libraries?x=1', '/libraries#x', '/libraries/a?x=1', '/about/', '/ /', '/libraries/a\n', `/libraries/${'a'.repeat(200)}`, null, undefined, 3])
    assert.ok(!isAllowedPath(to), String(to));
});

test('campaign values: plain lower-case tags; content may be left out', () => {
  const base = { to: '/libraries', source: 'lis', medium: 'email', campaign: '2026-12_india-colleges' };
  assert.ok(isValidLink(base));
  assert.ok(isValidLink({ ...base, content: '' }));
  assert.ok(isValidLink({ ...base, content: 'share-ask' }));
  assert.equal(destinationFor(base), '/libraries?utm_source=lis&utm_medium=email&utm_campaign=2026-12_india-colleges');
  assert.equal(destinationFor({ ...base, content: '' }), destinationFor(base));
  assert.equal(destinationFor({ ...base, content: 'share-ask' }), `${destinationFor(base)}&utm_content=share-ask`);
  for (const bad of ['', 'A', 'a b', 'a&b', 'a=b', 'someone@example.com', '-a', 'a'.repeat(61), 'é', 5, null, undefined]) {
    assert.ok(!isValidLink({ ...base, source: bad }), `source ${bad}`);
    assert.ok(!isValidLink({ ...base, medium: bad }), `medium ${bad}`);
    assert.ok(!isValidLink({ ...base, campaign: bad }), `campaign ${bad}`);
  }
  for (const bad of ['A', 'a b', 'someone@example.com', 5]) assert.ok(!isValidLink({ ...base, content: bad }), `content ${bad}`);
  assert.equal(safeDestinationFor({ ...base, to: '//example.com' }), null);
  assert.equal(safeDestinationFor(null), null);
  assert.match(UNKNOWN_DESTINATION, /^\/\?utm_source=short-link&/);
});

test('--from-url takes only an exact https://mybookshelf.cloud campaign address', () => {
  const good = 'https://mybookshelf.cloud/libraries?utm_source=lis&utm_medium=email&utm_campaign=lis-dec26';
  assert.deepEqual(parseLongUrl(good), { to: '/libraries', source: 'lis', medium: 'email', campaign: 'lis-dec26' });
  for (const bad of [
    'http://mybookshelf.cloud/libraries?utm_source=lis&utm_medium=email&utm_campaign=lis-dec26',
    'https://www.mybookshelf.cloud/libraries?utm_source=lis&utm_medium=email&utm_campaign=lis-dec26',
    'https://mybookshelf.cloud.example.com/libraries?utm_source=lis&utm_medium=email&utm_campaign=lis-dec26',
    'https://example.com/libraries?utm_source=lis&utm_medium=email&utm_campaign=lis-dec26',
    'https://user@mybookshelf.cloud/libraries?utm_source=lis&utm_medium=email&utm_campaign=lis-dec26',
    'https://mybookshelf.cloud:8443/libraries?utm_source=lis&utm_medium=email&utm_campaign=lis-dec26',
    '//mybookshelf.cloud/libraries?utm_source=lis&utm_medium=email&utm_campaign=lis-dec26',
    '/libraries?utm_source=lis&utm_medium=email&utm_campaign=lis-dec26',
    `${good}#top`, `${good}&q=wings`, `${good}&utm_source=other`, `${good}&utm_term=x`,
    'https://mybookshelf.cloud/libraries',
    'https://mybookshelf.cloud/libraries?utm_medium=email&utm_source=lis&utm_campaign=lis-dec26',
    'https://mybookshelf.cloud/libraries/../api/health?utm_source=lis&utm_medium=email&utm_campaign=lis-dec26',
    'https://mybookshelf.cloud/app/shelf?utm_source=lis&utm_medium=email&utm_campaign=lis-dec26',
    'https://mybookshelf.cloud/libraries?utm_source=LIS&utm_medium=email&utm_campaign=lis-dec26',
    'not an address', '', undefined,
  ]) assert.throws(() => parseLongUrl(bad), Error, String(bad));
});

test('a batch makes ONE patch of create operations, with the stored value and a dated description', () => {
  const entries = registry.slice(0, 3).map((row, index) => ({ slug: ['bbb', 'iitr', 'vasagasalai'][index], url: row.full_url, note: `registry ${row.link_id}`, id: row.link_id }));
  const { links, problems, warnings } = prepare(entries, { date: DATE, pages: somePages });
  assert.deepEqual(problems, []);
  assert.deepEqual(warnings, []);
  const items = patchItems(links, DATE);
  assert.deepEqual(items[1], {
    operation: 'create', key: 'iitr',
    value: ['/libraries/indian-institute-of-technology-roorkee', 'iitr-library', 'email', '2026-12_india-colleges', 'user-education'],
    description: '2026-12-02 registry L002',
  });
  assert.deepEqual(items.map(item => item.operation), ['create', 'create', 'create']);
  assert.ok(storeBytes(items) < 600);
});

test('the tool run: one patch, the short addresses and registry rows; files only where asked', (t) => {
  const { folder, evergreenFile } = scratch(t);
  const batch = path.join(folder, 'batch.json'), patch = path.join(folder, 'patch.json'), csv = path.join(folder, 'rows.csv');
  writeFileSync(batch, JSON.stringify([
    { slug: 'iitr', url: registry[1].full_url, note: 'registry L002', id: 'L002', date: '2026-11-28', audience: 'IIT Roorkee students, via the library' },
    { slug: 'plain', to: '/libraries', source: 'lis', medium: 'email', campaign: 'lis-dec26' },
  ]));
  const before = readFileSync(evergreenFile, 'utf8');
  const result = run(['--batch', batch, '--date', DATE, '--out-patch', patch, '--out-csv', csv, '--evergreen-file', evergreenFile]);
  assert.equal(result.code, 0, result.err.join('\n'));
  const items = JSON.parse(readFileSync(patch, 'utf8'));
  assert.equal(items.length, 2);
  assert.deepEqual(items[1], { operation: 'create', key: 'plain', value: ['/libraries', 'lis', 'email', 'lis-dec26', ''], description: DATE });
  const text = result.out.join('\n');
  assert.equal((text.match(/"operation"/g) ?? []).length, 2);
  assert.ok(text.includes('ONE patch_edge_config_items call'));
  assert.ok(text.includes(`https://mybookshelf.cloud/go/iitr  ->  ${registry[1].full_url.slice('https://mybookshelf.cloud'.length)}`));
  assert.ok(text.includes("of the store's 1 MB"));
  const rows = readFileSync(csv, 'utf8').trim().split('\n');
  assert.equal(rows[0], CSV_COLUMNS.join(','));
  assert.equal(rows[0], `${header.join(',')},short_slug,short_url`);
  assert.equal(rows[1], `L002,2026-11-28,email,"IIT Roorkee students, via the library",/libraries/indian-institute-of-technology-roorkee,iitr-library,email,2026-12_india-colleges,user-education,${registry[1].full_url},draft,iitr,https://mybookshelf.cloud/go/iitr`);
  assert.equal(rows[2], `,${DATE},email,,/libraries,lis,email,lis-dec26,,https://mybookshelf.cloud/libraries?utm_source=lis&utm_medium=email&utm_campaign=lis-dec26,draft,plain,https://mybookshelf.cloud/go/plain`);
  assert.equal(readFileSync(evergreenFile, 'utf8'), before, 'the repository file is untouched without --evergreen');
});

test('refused, with nothing made: reserved, malformed, repeated, taken and off-site', () => {
  const url = registry[1].full_url;
  const cases = [
    [[{ slug: 'api', url }], /reserved/],
    [[{ slug: 'unknown', url }], /reserved/],
    [[{ slug: 'IITR', url }], /a slug is 2 to 32/],
    [[{ slug: 'x', url }], /a slug is 2 to 32/],
    [[{ url }], /no slug/],
    [[{ slug: 'iitr', url }, { slug: 'iitr', url: registry[0].full_url }], /twice in this batch/],
    [[{ slug: 'ig', url }], /already a lasting link/],
    [[{ slug: 'yt-ps', url }], /already a lasting link/],
    [[{ slug: 'iitr', url: 'https://example.com/?utm_source=a&utm_medium=b&utm_campaign=c' }], /Only https:\/\/mybookshelf\.cloud/],
    [[{ slug: 'iitr', url: `${url}&q=wings` }], /Only utm_source/],
    [[{ slug: 'iitr', to: '//example.com', source: 'a', medium: 'b', campaign: 'c' }], /on-site page/],
    [[{ slug: 'iitr', to: '/libraries', source: 'a', medium: 'b' }], /needed|campaign/],
    [[{ slug: 'iitr', url, to: '/libraries' }], /not both/],
    [[{ slug: 'iitr', url, note: 'for someone@example.com' }], /no "@"/],
    [[{ slug: 'iitr', url, note: 'x'.repeat(101) }], /longer than 100/],
    [[], /no links/],
  ];
  for (const [entries, pattern] of cases) {
    const { links, problems } = prepare(entries, { date: DATE, pages: somePages });
    assert.deepEqual(links, [], JSON.stringify(entries));
    assert.match(problems.join('\n'), pattern);
  }
  // One bad entry stops the whole batch: a patch is all or nothing.
  const mixed = prepare([{ slug: 'iitr', url }, { slug: 'test', url }], { date: DATE, pages: somePages });
  assert.deepEqual(mixed.links, []);
  assert.equal(mixed.problems.length, 1);
  // A slug already in the store (when its items are given) is refused too.
  assert.match(prepare([{ slug: 'iitr', url }], { date: DATE, pages: somePages, taken: ['iitr'] }).problems.join(), /already in the store/);
  assert.equal(run(['--slug', 'api', '--from-url', url]).code, 1);
  assert.equal(run(['--slug', 'iitr', '--from-url', url, '--batch', 'x.json']).code, 1);
  assert.equal(run(['--no-such-option']).code, 1);
});

test('a library page the repository does not know is a warning, not a refusal', () => {
  const entry = { slug: 'nowhere', to: '/libraries/no-such-library', source: 'lis', medium: 'email', campaign: 'lis-dec26' };
  const { links, problems, warnings } = prepare([entry], { date: DATE, pages: somePages });
  assert.deepEqual(problems, []);
  assert.equal(links.length, 1);
  assert.match(warnings.join(), /not a page this repository knows/);
  const pages = knownPages();
  for (const row of registry.filter(row => row.landing_page.startsWith('/libraries/'))) assert.ok(pages.library(row.landing_page.slice('/libraries/'.length)), row.landing_page);
  assert.ok(!pages.library('no-such-library'));
});

test('--evergreen writes the sorted repository file and no store patch', (t) => {
  const { evergreenFile } = scratch(t);
  const result = run(['--evergreen', '--slug', 'ig-chennai', '--to', '/libraries/anna-centenary-library', '--source', 'instagram', '--medium', 'social',
    '--campaign', '2026-12_ig-organic', '--content', 'story-chennai', '--note', 'L120 story', '--date', DATE, '--evergreen-file', evergreenFile]);
  assert.equal(result.code, 0, result.err.join('\n'));
  const written = readFileSync(evergreenFile, 'utf8');
  const entries = JSON.parse(written);
  assert.deepEqual(Object.keys(entries), ['ig', 'ig-anna', 'ig-chennai', 'ig-find', 'threads', 'tt', 'tw', 'yt', 'yt-ps']);
  assert.deepEqual(entries['ig-chennai'], { to: '/libraries/anna-centenary-library', source: 'instagram', medium: 'social', campaign: '2026-12_ig-organic', content: 'story-chennai', note: 'L120 story' });
  assert.equal(written, formatEvergreen(entries));
  const text = result.out.join('\n');
  assert.ok(!text.includes('patch_edge_config_items'));
  assert.ok(text.includes('https://mybookshelf.cloud/go/ig-chennai'));
  // The slug is now taken.
  assert.equal(run(['--evergreen', '--slug', 'ig-chennai', '--to', '/', '--source', 'a', '--medium', 'b', '--campaign', 'c', '--evergreen-file', evergreenFile]).code, 1);
});

test('--delete and --prune-before print delete operations; lasting links are not deleted here', (t) => {
  const { folder, evergreenFile } = scratch(t);
  const removed = run(['--delete', 'du-dlis', '--delete', 'kla', '--evergreen-file', evergreenFile]);
  assert.equal(removed.code, 0);
  assert.deepEqual(JSON.parse(removed.out[1]), [{ operation: 'delete', key: 'du-dlis' }, { operation: 'delete', key: 'kla' }]);
  assert.equal(run(['--delete', 'ig', '--evergreen-file', evergreenFile]).code, 1);
  assert.equal(run(['--delete', '_meta', '--evergreen-file', evergreenFile]).code, 1);
  const store = path.join(folder, 'items.json');
  const items = [
    { key: '_meta', value: { v: 1 }, description: '2026-01-01 store notes' },
    { key: 'old', value: ['/libraries', 'lis', 'email', 'lis-jul26', ''], description: '2026-07-01 queue1 L01' },
    { key: 'new', value: ['/libraries', 'lis', 'email', 'lis-dec26', ''], description: '2026-12-02 queue4 L01' },
    { key: 'undated', value: ['/libraries', 'lis', 'email', 'lis-dec26', ''] },
  ];
  writeFileSync(store, JSON.stringify(items));
  assert.deepEqual(pruneItems(readStoreItems(items), '2026-08-04'), [{ operation: 'delete', key: 'old' }]);
  const pruned = run(['--prune-before', '2026-08-04', '--store', store, '--evergreen-file', evergreenFile]);
  assert.equal(pruned.code, 0);
  assert.deepEqual(JSON.parse(pruned.out[1]), [{ operation: 'delete', key: 'old' }]);
  assert.equal(run(['--prune-before', '2026-08-04', '--evergreen-file', evergreenFile]).code, 1);
  assert.equal(run(['--delete', 'missing', '--store', store, '--evergreen-file', evergreenFile]).code, 1);
  // With the store's items, a taken slug is refused and the total is reported.
  const taken = run(['--slug', 'old', '--to', '/', '--source', 'a', '--medium', 'b', '--campaign', 'c', '--store', store, '--evergreen-file', evergreenFile]);
  assert.equal(taken.code, 1);
  const added = run(['--slug', 'newer', '--to', '/', '--source', 'a', '--medium', 'b', '--campaign', 'c', '--store', store, '--evergreen-file', evergreenFile]);
  assert.equal(added.code, 0);
  assert.match(added.out[0], /Store after it: 5 items, about \d+ bytes \(0\.0% of 1 MB\)/);
});

test('the size report warns from 70% of 1 MB', () => {
  const item = { key: 'iitr', value: ['/libraries', 'a', 'email', 'c', ''] };
  assert.equal(sizeReport([item]).warn, false);
  const big = Array.from({ length: 7000 }, (_, index) => ({ key: `k${index}`, value: ['/libraries/' + 'a'.repeat(80), 'lis', 'email', 'lis-dec26', 'x'] }));
  const report = sizeReport([item], big);
  assert.equal(report.warn, true);
  assert.match(report.text, /Over 70%/);
});
