import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { parseGuide, guideHtml, guideHref, guideInline, guideSchema, readGuides, guidePath, guideArticle, guideIndex, moreGuides, sortGuides,
  FACT_LABELS, HEADING_MAX, ALL_INDIA } from './guide-pages.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const head = (extra = '') => `---
title: Sample Library: timings, membership and how to find a book
heading: Sample Library: before you go
description: How to join and find a book.
published: 2026-12-01
updated: 2026-12-02
state: Tamil Nadu
libraries: anna-centenary-library
checked: the library's own website
${extra}---
`;
const facts = `## Quick facts

- Open: 8:00 AM to 8:00 PM.
- Closed: Mondays.
- To join: ₹250.
- Bring: A photo.
- Borrow: 4 books.
- Call: [044-22201011](tel:+914422201011)
`;
const sample = head() + `# Sample Library

One sentence about the library.

${facts}
## Timings
Open **daily**. See [the library page](https://mybookshelf.cloud/libraries/anna-centenary-library?utm_source=guide&utm_medium=article).

### Holidays
- One
- Two
  continues
1. First
2. Second

## Common questions

### Is it free?
Yes.

### Can I borrow?
Yes, with a card.
`;
const libraries = new Map([['anna-centenary-library', { name: 'Anna Centenary Library', path: '/libraries/anna-centenary-library', selectionPath: '/select/anna-centenary-library', found: 10, checkedOn: '2026-11-20' }]]);

test('guidePath gives every guide address, English only for now', () => {
  assert.equal(guidePath('anna-centenary-library-chennai'), '/guides/anna-centenary-library-chennai');
  assert.equal(guidePath('anna-centenary-library-chennai', 'en'), '/guides/anna-centenary-library-chennai');
  assert.equal(guidePath(), '/guides');
  assert.throws(() => guidePath('Bad Slug'));
  assert.throws(() => guidePath('x', 'ta'), /English only/);
  assert.equal(parseGuide(sample, 'sample-library').path, guidePath('sample-library'));
});

test('a guide parses its header, quick facts, body and questions; the # line is not repeated', () => {
  const guide = parseGuide(sample, 'sample-library');
  assert.equal(guide.heading, 'Sample Library: before you go');
  assert.equal(guide.published, '2026-12-01');
  assert.deepEqual(guide.libraries, ['anna-centenary-library']);
  assert.deepEqual(guide.check, ['anna-centenary-library'], 'the check defaults to the first library');
  assert.deepEqual(guide.facts.map(f => f[0]), FACT_LABELS);
  assert.deepEqual(guide.blocks.map(b => b.type), ['p', 'h2', 'p', 'h3', 'ul', 'ol', 'faq']);
  assert.equal(guide.blocks[4].items[1], 'Two continues');
  assert.equal(guide.blocks.at(-1).items.length, 2);
});

test('site links lose their campaign tags; outside links must be https, tel: or mailto:', () => {
  assert.equal(guideHref('https://mybookshelf.cloud/libraries/x?utm_source=a'), '/libraries/x');
  assert.equal(guideHref('/books/y#top'), '/books/y');
  assert.equal(guideHref('https://example.org/page'), 'https://example.org/page');
  assert.equal(guideHref('tel:+914422201011'), 'tel:+914422201011');
  assert.equal(guideHref('mailto:kclmdu@gmail.com'), 'mailto:kclmdu@gmail.com');
  assert.throws(() => guideHref('http://example.org'));
  assert.throws(() => guideHref('javascript:alert(1)'));
  assert.throws(() => guideHref('//evil.example'));
  assert.throws(() => guideHref('tel:call-us'));
  const { html, links } = guideHtml(parseGuide(sample, 'sample-library'));
  assert.deepEqual(links, ['/libraries/anna-centenary-library']);
  assert.ok(!html.includes('utm_'));
  assert.ok(html.includes('<strong>daily</strong>'));
});

test('italics render, and a bare address or a stray asterisk fails the build', () => {
  assert.equal(guideInline('*Wings of Fire* and **bold**'), '<em>Wings of Fire</em> and <strong>bold</strong>');
  assert.equal(guideInline('[*Godaan*](/books/godaan-premchand)'), '<a href="/books/godaan-premchand"><em>Godaan</em></a>');
  assert.equal(guideInline('[044-22201011](tel:+914422201011)'), '<a href="tel:+914422201011">044-22201011</a>');
  assert.throws(() => guideInline('See https://emp.rmc.gov.in/rmclibrary'), /bare address/);
  assert.throws(() => guideInline('Visit http://office.example.org/LMS'), /bare address/);
  assert.throws(() => guideInline('[https://example.org](https://example.org)'), /words/);
  assert.throws(() => guideInline('a deposit of 1,600* here'), /asterisk/);
});

test('tables keep a header row, drop the divider and label each cell for phones', () => {
  const guide = parseGuide(sample.replace('1. First', '| Plan | Fee |\n|---|---|\n| A | **100** |\n\n1. First'), 'sample-library');
  const table = guide.blocks.find(b => b.type === 'table');
  assert.deepEqual(table.head, ['Plan', 'Fee']);
  assert.deepEqual(table.rows, [['A', '**100**']]);
  assert.ok(guideHtml(guide).html.includes('<thead><tr><th scope="col">Plan</th><th scope="col">Fee</th></tr></thead><tbody><tr><td data-label="Plan">A</td><td data-label="Fee"><strong>100</strong></td></tr></tbody>'));
});

test('text is escaped and outside links are marked noopener', () => {
  assert.equal(guideInline('<b> & [x](https://example.org/a)'), '&lt;b&gt; &amp; <a href="https://example.org/a" rel="noopener">x</a>');
});

test('research sources, incomplete headers, long headings and misplaced sections never publish', () => {
  assert.throws(() => parseGuide(sample + '\n## Sources (internal, not for publication)\n- x\n', 'sample-library'), /sources/);
  for (const key of ['updated', 'published', 'heading', 'state', 'checked'])
    assert.throws(() => parseGuide(sample.replace(new RegExp(`^${key}: .*\\n`, 'm'), ''), 'sample-library'), new RegExp(key));
  assert.throws(() => parseGuide(sample.replace('heading: Sample Library: before you go', 'heading: ' + 'x'.repeat(HEADING_MAX + 1)), 'sample-library'), /heading/);
  assert.throws(() => parseGuide(sample.replace('published: 2026-12-01', 'published: 2026-12-09'), 'sample-library'), /published/);
  assert.throws(() => parseGuide(sample, 'Bad Slug'));
  assert.throws(() => parseGuide('no header', 'x'));
  // Quick facts come first and give the six facts; questions come last, four at most.
  assert.throws(() => parseGuide(sample.replace(facts, '').replace('## Timings', facts + '\n## Timings').replace('One sentence about the library.', '## Intro\n\nOne sentence.'), 'sample-library'), /first section/);
  assert.throws(() => parseGuide(sample.replace('- Bring: A photo.\n', ''), 'sample-library'), /quick facts must be/);
  assert.throws(() => parseGuide(sample.replace(facts, ''), 'sample-library'), /quick facts must be/);
  const five = '\n### Q3\nA.\n\n### Q4\nA.\n\n### Q5\nA.\n';
  assert.throws(() => parseGuide(sample + five, 'sample-library'), /1 to 4 questions/);
  assert.throws(() => parseGuide(sample + '\n## After the questions\n\nText.\n', 'sample-library'), /last section/);
  assert.throws(() => parseGuide(head('check: harekrushna-mahtab-state-library\n') + facts + '\n## A\n\nB.\n', 'sample-library'), /check must name/);
});

test('the article opens with quick facts and a real check button, and ends with the check box and one link to the library page', () => {
  const guide = parseGuide(sample, 'sample-library');
  const { body, links } = guideArticle(guide, { libraries, others: [] });
  assert.match(body, /<h1>Sample Library: before you go<\/h1><p class="lede">[^<]+<\/p><section class="quick-facts"/);
  assert.match(body, /<dt>Call<\/dt><dd><a href="tel:\+914422201011">044-22201011<\/a><\/dd>/);
  assert.ok(body.includes('Checked against the library&#39;s own website on 2 December 2026.'));
  assert.equal(body.split('<a class="button" href="/select/anna-centenary-library" rel="nofollow">Check a book at Anna Centenary Library →</a>').length - 1, 2, 'one button at the top, one at the end');
  assert.ok(body.includes('Free. No account needed.'));
  assert.ok(body.includes('<h2 id="check-a-book-heading">Is your book there? Check before you go.</h2>'));
  assert.ok(body.includes('MyBookshelf has found 10 books in Anna Centenary Library’s catalogue, last checked 20 November 2026.'));
  assert.ok(body.includes('<a href="/libraries/anna-centenary-library">See books we’ve found here →</a>'));
  assert.ok(body.includes('Want to keep a list? <a href="/">Save books to your reading shelf.</a>'));
  assert.ok(body.includes('<details><summary>Is it free?</summary><p>Yes.</p></details>'));
  assert.deepEqual(links, ['/libraries/anna-centenary-library']);
  assert.throws(() => guideArticle(guide, { libraries: new Map() }), /no library page/);
});

test('a guide about many libraries lists them in the end box; a guide about none checks from the reading shelf', () => {
  const many = parseGuide(head('check: all\n').replace('libraries: anna-centenary-library', 'libraries: anna-centenary-library,other-library') + '## Quick facts\n\n- Cost: Free.\n\n## A\n\nB.\n', 'many');
  const two = new Map([...libraries, ['other-library', { name: 'Other Library', path: '/libraries/other-library', selectionPath: '/select/other-library', found: 0 }]]);
  const { body } = guideArticle(many, { libraries: two });
  assert.ok(body.includes('href="#check-a-book">Check a book at your district library ↓</a>'));
  assert.ok(body.includes('<ul class="guide-check-list"><li><a href="/select/anna-centenary-library" rel="nofollow">Anna Centenary Library →</a></li><li><a href="/select/other-library" rel="nofollow">Other Library →</a></li></ul>'));
  const none = parseGuide(head('check: app\n').replace('state: Tamil Nadu', 'state: ' + ALL_INDIA) + '## A\n\nB.\n', 'none');
  assert.ok(guideArticle(none, { libraries }).body.includes('<a class="button" href="/">Check a book now →</a>'));
});

test('/guides lists the all-India guide first, then one group per state; more guides start with the same state', () => {
  const g = (slug, state, heading) => ({ slug, state, heading, path: guidePath(slug), description: 'd' });
  const guides = [g('b', 'Tamil Nadu', 'B'), g('a', 'Kerala', 'A'), g('india', ALL_INDIA, 'How to check'), g('c', 'Tamil Nadu', 'C'), g('d', 'Gujarat', 'D')];
  assert.deepEqual(sortGuides(guides).map(x => x.slug), ['india', 'd', 'a', 'b', 'c']);
  const html = guideIndex(guides);
  assert.deepEqual([...html.matchAll(/<h2>([^<]+)<\/h2>/g)].map(m => m[1]), ['Start here', 'Gujarat', 'Kerala', 'Tamil Nadu']);
  assert.deepEqual(moreGuides(guides[0], sortGuides(guides)).map(x => x.slug), ['c', 'india', 'd']);
});

test('structured data names the article, its dates and its place under /guides', () => {
  const [article, crumbs] = guideSchema(parseGuide(sample, 'sample-library'), 'https://mybookshelf.cloud');
  assert.equal(article['@type'], 'Article');
  assert.equal(article.datePublished, '2026-12-01');
  assert.equal(article.dateModified, '2026-12-02');
  assert.equal(article.inLanguage, 'en');
  assert.equal(article.mainEntityOfPage, 'https://mybookshelf.cloud/guides/sample-library');
  assert.equal(crumbs.itemListElement[0].name, 'Visitor guides');
  assert.equal(crumbs.itemListElement.length, 2);
});

test('every committed guide parses, with a short heading and its dates', () => {
  const guides = readGuides(root);
  assert.equal(guides.length, 11);
  assert.equal(guides[0].slug, 'check-if-a-book-is-in-a-library-india', 'the all-India guide comes first');
  assert.equal(new Set(guides.map(g => g.slug)).size, guides.length);
  for (const guide of guides) {
    assert.ok(guide.description.length <= 200, guide.slug + ' description too long');
    assert.ok(guide.heading.length <= HEADING_MAX, guide.slug);
    assert.equal(guide.published, '2026-12-02', guide.slug);
    assert.equal(guide.updated, '2026-12-02', guide.slug);
    if (guide.state !== ALL_INDIA) assert.ok(guide.facts.length, guide.slug + ' opens with quick facts');
  }
});

test('the guides read well: ₹, catalogue, no closing sign-off, no repeated sentence, no merged contact lines', async () => {
  const { readFileSync } = await import('node:fs');
  for (const guide of readGuides(root)) {
    const text = readFileSync(`${root}docs/guides/${guide.slug}.md`, 'utf8').split('\n---\n').slice(1).join('\n---\n');
    assert.ok(!/\bRs\.?\s?\d|\bRe\.\s?\d/.test(text), guide.slug + ': amounts use ₹');
    assert.ok(!/\bcatalog\b/i.test(text), guide.slug + ': catalogue, not catalog');
    assert.ok(!/^(Planning a visit|Heading to|Going to|Visiting|Looking for a book|Planning a trip)\b/m.test(text), guide.slug + ': no closing sign-off paragraph');
    assert.ok(!/Before you travel[^.]*\. Before you travel/i.test(text), guide.slug);
    assert.ok(!/Phone:[^\n]*\nEmail:/.test(text), guide.slug + ': phone and email on their own lines');
    const plain = text.split('\n').filter(line => !line.startsWith('|')).join('\n').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/[*#]/g, ' ');
    const sentences = plain.split(/(?<=[.!?])\s+|\n+/).map(s => s.trim().toLowerCase()).filter(s => s.length > 40);
    const seen = new Set();
    for (const sentence of sentences) { assert.ok(!seen.has(sentence), `${guide.slug} repeats: ${sentence}`); seen.add(sentence); }
  }
});

test('built guides: quick facts first, real check buttons, tappable contacts, links from library pages and /libraries', async () => {
  const { buildPages } = await import('./build-pages.mjs');
  const { mkdtemp, writeFile, readFile, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const out = await mkdtemp(join(tmpdir(), 'guides-'));
  try {
    await writeFile(join(out, 'index.html'), '<!doctype html><html lang="en"><head><title>x</title></head><body><div id="root"></div></body></html>');
    await buildPages(out, { analytics: false, siteVerification: null, policyEffectiveDate: null });
    const read = path => readFile(join(out, path.slice(1) + '.html'), 'utf8');
    const guides = readGuides(root);
    for (const guide of guides) {
      const html = await read(guide.path);
      const main = html.slice(html.indexOf('<main'), html.indexOf('</main>'));
      const words = main.replace(/<[^>]+>/g, ' ');
      assert.ok(!/https?:\/\//.test(words), guide.slug + ': no raw address shows');
      assert.ok(!words.includes('*'), guide.slug + ': no asterisk shows');
      assert.ok(html.includes(`"datePublished":"${guide.published}"`), guide.slug);
      if (guide.state === ALL_INDIA) continue;
      assert.match(main, /<\/h1><p class="lede">[^<]+<\/p><section class="quick-facts"/, guide.slug + ': quick facts come straight after the H1');
      const at = main.indexOf('<section class="quick-facts"'), top = main.slice(at, main.indexOf('</section>', at));
      assert.match(top, /<a class="button" href="(\/select\/[a-z0-9-]+|#check-a-book)"(?: rel="nofollow")?>Check a book at [^<]+<\/a>/, guide.slug + ': a check button in the quick facts');
      assert.ok(top.includes('href="tel:+91'), guide.slug + ': a phone number to tap');
      for (const slug of guide.check) {
        const page = await read('/libraries/' + slug);
        assert.ok(page.includes(`<a href="${guide.path}">Timings, fees and how to join →</a>`), slug + ' links its guide');
        assert.ok(main.includes(`href="/select/${slug}"`), guide.slug + ' checks at ' + slug);
      }
    }
    // A library page without a guide of its own gets no guide link.
    assert.ok(!(await read('/libraries/indian-institute-of-technology-bombay')).includes('Timings, fees and how to join'));
    const hub = await read('/libraries');
    assert.ok(hub.includes('<a href="/guides">Visitor guides</a>'), '/libraries links the guides in its body, not only in the nav');
    const index = await read('/guides');
    assert.ok(index.indexOf('check-if-a-book-is-in-a-library-india') < index.indexOf('anna-centenary-library-chennai'), 'the all-India guide is listed first');
    assert.match(index, /<h2>Start here<\/h2>/);
    // Bhubaneswar: the guide sends readers to the same catalogue its library page links.
    const bbsr = await read('/guides/harekrushna-mahtab-state-library-bhubaneswar');
    const catalogue = /href="([^"]+)">Library’s own catalog/.exec(await read('/libraries/harekrushna-mahtab-state-library'))[1];
    assert.ok(bbsr.includes(`href="${catalogue}"`), 'the guide links the library page’s catalogue');
    assert.ok(!/could not find a public online catalogue|couldn.t find an official public OPAC/i.test(bbsr));
    const sitemap = await readFile(join(out, 'sitemap.xml'), 'utf8');
    for (const guide of guides) assert.ok(sitemap.includes(`<loc>https://mybookshelf.cloud${guide.path}</loc><lastmod>${guide.updated}</lastmod>`), guide.slug);
  } finally { await rm(out, { recursive: true, force: true }); }
});
