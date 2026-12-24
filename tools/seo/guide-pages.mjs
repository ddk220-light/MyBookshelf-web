// Visitor guides (/guides and /guides/<slug>): plain how-to articles that
// answer what readers want to know before a library visit (timings, fees, how
// to join, how to find a book), each pointing to the library pages it is about.
//
// Source: docs/guides/<slug>.md. A guide opens with a small header between
// "---" lines:
//   title        the page <title> and the structured-data headline
//   heading      the short H1 and card title (60 characters at most)
//   description  the meta description and the card text
//   lede         optional: the one benefit line under the H1
//   published, updated   YYYY-MM-DD
//   state        the state the guide is about ("All India" for a guide about
//                no one library); /guides groups by it and "More guides" lists
//                the same state first
//   libraries    a comma list of /libraries/ slugs the guide covers
//   check        the libraries the check buttons are for: one or two slugs
//                (default: the first library), "all" (a list of every library
//                in the guide) or "app" (the reading shelf, for a guide about
//                no one library). Library pages for these libraries link the guide.
//   checked      what the quick facts were checked against ("the library's own
//                website"); the date shown is the updated date
// then a small Markdown subset: "## " and "### " headings, paragraphs, "- "
// and "1. " lists, "| a | b |" tables (first row is the header, the |---| row
// is skipped), **bold**, *italic* and [text](link). Two sections are special:
//   "## Quick facts" must be the first section and hold one list of
//     "Label: value" lines; it shows as the box at the top with the check button.
//   "## Common questions" must be the last section: up to four "### question"
//     headings with their answers, shown as <details>.
// Links are site paths ("/libraries/..."), https addresses, tel: numbers or
// mailto: addresses. Links to mybookshelf.cloud become site paths with no
// query (no campaign tags on the site's own links). A bare http(s) address or
// a stray asterisk in the text fails the build, so no raw address or
// unrendered Markdown reaches a reader. Research notes never ship: a "Sources"
// heading fails the build, so the checked sources stay in the marketing files.
//
// Every guide address comes from guidePath(slug, lang). Only English exists;
// a site-wide language scheme plugs in there later.
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const SITE = 'https://mybookshelf.cloud';
export const HEADING_MAX = 60;
export const FAQ_MAX = 4;
export const ALL_INDIA = 'All India';
export const GUIDES_LABEL = 'Visitor guides';
// The quick facts every guide about one or two libraries gives, in this order.
export const FACT_LABELS = ['Open', 'Closed', 'To join', 'Bring', 'Borrow', 'Call'];
export const DEFAULT_LEDE = 'Timings, fees and what to bring, and a free way to see if your book is there before you travel.';
const FAQ_HEADING = /^common questions$/i;
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const longDate = iso => { const [y, m, d] = iso.split('-').map(Number); return `${d} ${MONTHS[m - 1]} ${y}`; };

/**
 * The address of a guide, or of the guide list when slug is empty. English is
 * the only language; another language throws until the site has a language
 * scheme for it to plug into.
 */
export function guidePath(slug, lang = 'en') {
  if (lang !== 'en') throw Error('Guides are published in English only: ' + lang);
  if (!slug) return '/guides';
  if (!SLUG.test(slug)) throw Error('Invalid guide slug: ' + slug);
  return '/guides/' + slug;
}

/** A link target as the page writes it: a site path without query, an https address, tel: or mailto:. */
export function guideHref(href) {
  const raw = String(href || '').trim();
  if (raw.startsWith(SITE + '/') || raw === SITE) {
    const url = new URL(raw);
    return url.pathname;
  }
  if (raw.startsWith('/') && !raw.startsWith('//')) return raw.split(/[?#]/)[0];
  if (/^https:\/\/[^\s/]+\.[^\s/]+/.test(raw)) return raw;
  if (/^tel:\+?\d{6,15}$/.test(raw)) return raw;
  if (/^mailto:[^\s@/]+@[^\s@/]+\.[a-z]{2,}$/i.test(raw)) return raw;
  throw Error('Guide link must be a site path, an https address, tel: or mailto: ' + raw);
}

/** Plain text of an inline string (for labels and checks): links keep their text, emphasis marks go. */
export const guidePlain = text => String(text).replace(/\[([^\]]+)\]\([^)\s]+\)/g, '$1').replace(/\*\*([^*]+)\*\*/g, '$1').replace(/\*([^*\s][^*]*)\*/g, '$1');

/** Inline text: **bold**, *italic* and [text](link), everything else escaped. Site links found are added to `found`. */
export function guideInline(text, found = new Set()) {
  return String(text).split(/(\[[^\]]+\]\([^)\s]+\)|\*\*[^*]+\*\*|\*[^*\s][^*]*\*)/).map(part => {
    const link = /^\[([^\]]+)\]\(([^)\s]+)\)$/.exec(part);
    if (link) {
      const href = guideHref(link[2]);
      if (/^https?:\/\//i.test(link[1].trim())) throw Error('Guide link text must be words, not an address: ' + link[1]);
      const label = guideInline(link[1]);
      if (href.startsWith('/')) { found.add(href); return `<a href="${escape(href)}"${href.startsWith('/select/') ? ' rel="nofollow"' : ''}>${label}</a>`; }
      if (href.startsWith('https:')) return `<a href="${escape(href)}" rel="noopener">${label}</a>`;
      return `<a href="${escape(href)}">${label}</a>`;
    }
    if (/^\*\*[^*]+\*\*$/.test(part)) return `<strong>${guideInline(part.slice(2, -2), found)}</strong>`;
    if (/^\*[^*\s][^*]*\*$/.test(part)) return `<em>${guideInline(part.slice(1, -1), found)}</em>`;
    if (/https?:\/\//i.test(part)) throw Error('A guide shows no bare address; make it a link with words: ' + part.trim());
    if (part.includes('*')) throw Error('A stray asterisk would show on the page: ' + part.trim());
    return escape(part);
  }).join('');
}

/** One guide file: its header and body blocks. */
export function parseGuide(text, slug) {
  if (!SLUG.test(slug)) throw Error('Invalid guide slug: ' + slug);
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text.replace(/\r\n?/g, '\n'));
  if (!match) throw Error('Guide needs a --- header: ' + slug);
  const head = Object.fromEntries(match[1].split('\n').filter(Boolean).map(line => {
    const at = line.indexOf(':');
    if (at < 1) throw Error('Guide header line needs a key: ' + slug);
    return [line.slice(0, at).trim(), line.slice(at + 1).trim()];
  }));
  for (const key of ['title', 'heading', 'description', 'published', 'updated', 'state', 'libraries', 'checked']) if (!head[key]) throw Error(`Guide ${slug} needs ${key}`);
  for (const key of ['published', 'updated']) if (!DATE.test(head[key])) throw Error(`Guide ${slug}: ${key} must be YYYY-MM-DD`);
  if (head.published > head.updated) throw Error(`Guide ${slug}: published comes after updated`);
  if (head.heading.length > HEADING_MAX) throw Error(`Guide ${slug}: heading is longer than ${HEADING_MAX} characters`);
  const libraries = head.libraries.split(',').map(s => s.trim()).filter(Boolean);
  if (!libraries.length || libraries.some(s => !SLUG.test(s))) throw Error(`Guide ${slug}: libraries must be slugs`);
  const checkValue = head.check || libraries[0];
  const check = checkValue === 'all' ? [...libraries] : checkValue === 'app' ? [] : checkValue.split(',').map(s => s.trim()).filter(Boolean);
  const checkMode = checkValue === 'all' ? 'list' : checkValue === 'app' ? 'app' : 'buttons';
  if (checkMode === 'buttons' && (!check.length || check.length > 2 || check.some(s => !libraries.includes(s)))) throw Error(`Guide ${slug}: check must name one or two of its libraries, "all" or "app"`);
  const blocks = [];
  let paragraph = [], list = null;
  const flush = () => {
    if (paragraph.length) blocks.push({ type: 'p', text: paragraph.join(' ') });
    if (list) blocks.push(list);
    paragraph = []; list = null;
  };
  for (const raw of match[2].split('\n')) {
    const line = raw.trimEnd();
    if (!line.trim()) { flush(); continue; }
    const heading = /^(#{1,3}) (.+)$/.exec(line);
    if (heading) {
      flush();
      if (/^sources\b/i.test(heading[2].trim())) throw Error(`Guide ${slug}: research sources stay out of published guides`);
      if (heading[1] === '#') continue; // the H1 comes from the header
      blocks.push({ type: heading[1] === '##' ? 'h2' : 'h3', text: heading[2].trim() });
      continue;
    }
    if (/^\|.*\|$/.test(line.trim())) {
      const cells = line.trim().slice(1, -1).split('|').map(c => c.trim());
      if (!list || list.type !== 'table') { flush(); list = { type: 'table', head: cells, rows: [] }; continue; }
      if (cells.every(c => /^:?-+:?$/.test(c))) continue;
      list.rows.push(cells);
      continue;
    }
    const bullet = /^- (.+)$/.exec(line), numbered = /^\d+\. (.+)$/.exec(line);
    if (bullet || numbered) {
      const type = bullet ? 'ul' : 'ol';
      if (!list || list.type !== type) { flush(); list = { type, items: [] }; }
      list.items.push((bullet || numbered)[1].trim());
      continue;
    }
    if (list && /^\s+\S/.test(raw)) { list.items[list.items.length - 1] += ' ' + line.trim(); continue; }
    if (list) flush();
    paragraph.push(line.trim());
  }
  flush();
  // Quick facts: the first section, one "Label: value" list.
  let facts = [];
  const factsAt = blocks.findIndex(b => b.type === 'h2' && /^quick facts$/i.test(b.text));
  if (factsAt >= 0) {
    if (blocks.findIndex(b => b.type === 'h2') !== factsAt) throw Error(`Guide ${slug}: Quick facts must be the first section`);
    const items = blocks[factsAt + 1];
    if (items?.type !== 'ul' || (blocks[factsAt + 2] && blocks[factsAt + 2].type !== 'h2')) throw Error(`Guide ${slug}: Quick facts holds one list of "Label: value" lines`);
    facts = items.items.map(item => {
      const at = item.indexOf(': ');
      if (at < 1) throw Error(`Guide ${slug}: a quick fact needs "Label: value": ${item}`);
      return [item.slice(0, at).trim(), item.slice(at + 2).trim()];
    });
    blocks.splice(factsAt, 2);
  }
  if (checkMode === 'buttons') {
    if (facts.map(f => f[0]).join('|') !== FACT_LABELS.join('|')) throw Error(`Guide ${slug}: quick facts must be ${FACT_LABELS.join(', ')}`);
  } else if (checkMode === 'list' && !facts.length) throw Error(`Guide ${slug} needs quick facts`);
  // Common questions: the last section, at most four, shown as <details>.
  const faqAt = blocks.findIndex(b => b.type === 'h2' && FAQ_HEADING.test(b.text));
  if (faqAt >= 0) {
    const rest = blocks.slice(faqAt + 1);
    if (rest.some(b => b.type === 'h2')) throw Error(`Guide ${slug}: Common questions must be the last section`);
    const items = [];
    for (const block of rest) {
      if (block.type === 'h3') items.push({ question: block.text, answer: [] });
      else if (!items.length) throw Error(`Guide ${slug}: Common questions start with a ### question`);
      else items.at(-1).answer.push(block);
    }
    if (!items.length || items.length > FAQ_MAX) throw Error(`Guide ${slug}: Common questions holds 1 to ${FAQ_MAX} questions`);
    if (items.some(item => !item.answer.length)) throw Error(`Guide ${slug}: every question needs an answer`);
    blocks.splice(faqAt, blocks.length - faqAt, { type: 'faq', text: blocks[faqAt].text, items });
  }
  if (!blocks.some(b => b.type === 'h2' || b.type === 'faq')) throw Error(`Guide ${slug} needs at least one ## section`);
  return { slug, lang: 'en', path: guidePath(slug), title: head.title, heading: head.heading, description: head.description, lede: head.lede || DEFAULT_LEDE,
    published: head.published, updated: head.updated, state: head.state, checked: head.checked, libraries, check, checkMode, facts, blocks };
}

/** The all-India guides first, then by state, then by heading. */
export const sortGuides = guides => [...guides].sort((a, b) => (b.state === ALL_INDIA) - (a.state === ALL_INDIA) || a.state.localeCompare(b.state, 'en') || a.heading.localeCompare(b.heading, 'en'));

/** Every guide in docs/guides, in list order (sortGuides). */
export function readGuides(dir) {
  const folder = resolve(dir, 'docs/guides');
  if (!existsSync(folder)) return [];
  return sortGuides(readdirSync(folder).filter(name => name.endsWith('.md') && name !== 'README.md')
    .map(name => parseGuide(readFileSync(resolve(folder, name), 'utf8'), name.slice(0, -3))));
}

/** One block's HTML. */
function blockHtml(block, found) {
  const inline = text => guideInline(text, found);
  if (block.type === 'h2' || block.type === 'h3') return `<${block.type}>${inline(block.text)}</${block.type}>`;
  if (block.type === 'p') return `<p>${inline(block.text)}</p>`;
  if (block.type === 'table') {
    // Each cell carries its column's name, so on a phone a row can show as a card.
    const labels = block.head.map(cell => guidePlain(cell));
    const head = `<tr>${block.head.map(c => `<th scope="col">${inline(c)}</th>`).join('')}</tr>`;
    const rows = block.rows.map(r => `<tr>${r.map((c, i) => `<td data-label="${escape(labels[i] || '')}">${inline(c)}</td>`).join('')}</tr>`).join('');
    return `<div class="table-wrap"><table><thead>${head}</thead><tbody>${rows}</tbody></table></div>`;
  }
  if (block.type === 'faq') return `<section class="guide-faq"><h2>${inline(block.text)}</h2>${block.items.map(item => `<details><summary>${inline(item.question)}</summary>${item.answer.map(b => blockHtml(b, found)).join('')}</details>`).join('')}</section>`;
  return `<${block.type}>${block.items.map(item => `<li>${inline(item)}</li>`).join('')}</${block.type}>`;
}

/** The guide's body HTML (everything after the quick facts), its quick facts rows and the site paths it links to. */
export function guideHtml(guide) {
  const found = new Set();
  const html = guide.blocks.map(block => blockHtml(block, found)).join('');
  const facts = guide.facts.map(([label, value]) => `<div><dt>${guideInline(label, found)}</dt><dd>${guideInline(value, found)}</dd></div>`).join('');
  return { html, facts, links: [...found] };
}

/**
 * The whole guide article. `libraries` maps a library slug to its page:
 * { name, path, selectionPath, found, checkedOn } (found and checkedOn come
 * from the library's published shelf, when it has one). `others` are the
 * guides listed under "More visitor guides".
 */
export function guideArticle(guide, { libraries, others = [] }) {
  const { html, facts, links } = guideHtml(guide);
  const library = slug => {
    const row = libraries.get(slug);
    if (!row) throw Error(`Guide ${guide.slug}: no library page /libraries/${slug}`);
    if (!row.selectionPath) throw Error(`Guide ${guide.slug}: ${row.name} has no check link`);
    return row;
  };
  guide.libraries.forEach(library);
  const a = (href, text, cls) => `<a${cls ? ` class="${cls}"` : ''} href="${escape(href)}"${String(href).startsWith('/select/') ? ' rel="nofollow"' : ''}>${escape(text)}</a>`;
  const checks = guide.check.map(library);
  const checkButtons = () => checks.map(row => a(row.selectionPath, `Check a book at ${row.name} →`, 'button')).join('');
  const topButtons = guide.checkMode === 'app' ? a('/', 'Check a book now →', 'button')
    : guide.checkMode === 'list' ? a('#check-a-book', 'Check a book at your district library ↓', 'button')
    : checkButtons();
  const factsBox = facts ? `<section class="quick-facts" aria-labelledby="quick-facts"><h2 id="quick-facts">Quick facts</h2><dl>${facts}</dl><p class="note">Checked against ${escape(guide.checked)} on ${longDate(guide.updated)}.</p><div class="actions">${topButtons}</div><p class="note">Free. No account needed.</p></section>`
    : `<div class="actions guide-top-actions">${topButtons}<small>Free. No account needed.</small></div>`;
  // Proof from each library's own MyBookshelf page: how many books it found there, and when.
  const proof = row => row.found ? `MyBookshelf has found ${row.found} ${row.found === 1 ? 'book' : 'books'} in ${escape(row.name)}’s catalogue, last checked ${longDate(row.checkedOn)}. ` : '';
  const endActions = guide.checkMode === 'list'
    ? `<h3>Check a book at:</h3><ul class="guide-check-list">${checks.map(row => `<li>${a(row.selectionPath, row.name + ' →')}</li>`).join('')}</ul>`
    : guide.checkMode === 'app' ? `<div class="actions">${a('/', 'Check a book now →', 'button')}</div>`
    : `<div class="actions">${checkButtons()}</div>` + checks.map(row => `<p>${proof(row)}${a(row.path, checks.length > 1 ? `See books we’ve found at ${row.name} →` : 'See books we’ve found here →')}</p>`).join('');
  const endBox = `<aside class="guide-check" id="check-a-book" aria-labelledby="check-a-book-heading"><h2 id="check-a-book-heading">Is your book there? Check before you go.</h2><p>MyBookshelf looks in the library’s own catalogue and tells you found, not found, or couldn’t check. Free, no account, no ads.</p>${endActions}<p>Want to keep a list? ${a('/', 'Save books to your reading shelf.')}</p></aside>`;
  const more = others.length ? `<section class="guide-more"><h2>More visitor guides</h2>${guideCards(others)}</section>` : '';
  const body = `<article class="prose guide"><p class="eyebrow">${a(guidePath(), GUIDES_LABEL)} · Updated ${longDate(guide.updated)}</p><h1>${escape(guide.heading)}</h1><p class="lede">${escape(guide.lede)}</p>${factsBox}${html}${endBox}${more}</article>`;
  return { body, links };
}

/** Guide cards for /guides and "More visitor guides". */
export function guideCards(guides) {
  const a = (href, text) => `<a href="${escape(href)}">${escape(text)}</a>`;
  return `<ul class="library-grid">${guides.map(g => `<li><h3>${a(g.path, g.heading)}</h3><p>${escape(g.description)}</p>${a(g.path, 'Read the guide →')}</li>`).join('')}</ul>`;
}

/** Up to `count` other guides: the same state first, then the all-India guides, then the rest in list order. */
export function moreGuides(guide, guides, count = 3) {
  const rank = g => g.state === guide.state ? 0 : g.state === ALL_INDIA ? 1 : 2;
  return guides.filter(g => g.slug !== guide.slug).map((g, i) => [g, i])
    .sort(([a, i], [b, j]) => rank(a) - rank(b) || i - j).slice(0, count).map(([g]) => g);
}

/** The /guides page body: the all-India guides first ("Start here"), then one group per state. */
export function guideIndex(guides) {
  const groups = [...Map.groupBy(sortGuides(guides), g => g.state).entries()];
  const id = state => 'state-' + state.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  return `<p class="eyebrow">${GUIDES_LABEL}</p><h1>Before you go to the library</h1><p class="lede">Timings, fees, what to bring and how to join, for public libraries across India. See if the library lists your book before you travel. Free, no account, no ads.</p>`
    + groups.map(([state, items]) => `<section class="guide-group" id="${id(state)}"><h2>${escape(state === ALL_INDIA ? 'Start here' : state)}</h2>${guideCards(items)}</section>`).join('');
}

/** Article and breadcrumb structured data for one guide. */
export function guideSchema(guide, origin) {
  return [
    { '@context': 'https://schema.org', '@type': 'Article', headline: guide.title, description: guide.description, inLanguage: guide.lang, datePublished: guide.published, dateModified: guide.updated,
      author: { '@type': 'Organization', name: 'MyBookshelf', url: origin + '/' }, publisher: { '@type': 'Organization', name: 'MyBookshelf', url: origin + '/' }, mainEntityOfPage: origin + guide.path },
    { '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: [
      { '@type': 'ListItem', position: 1, name: GUIDES_LABEL, item: origin + guidePath() },
      { '@type': 'ListItem', position: 2, name: guide.heading, item: origin + guide.path }] }
  ];
}
