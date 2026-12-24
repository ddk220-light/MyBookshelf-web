#!/usr/bin/env node
// Makes short links (docs/SHORT_LINKS.md). No network: it checks the links
// and prints what an agent then does by hand.
//
//   One link, for the store:
//     node tools/short-links/add.mjs --slug du-dlis --to /libraries/indian-institute-of-technology-delhi \
//       --source lis --medium email --campaign lis-dec26 --content du-dlis --note "queue4 L01"
//     node tools/short-links/add.mjs --slug du-dlis --from-url "https://mybookshelf.cloud/libraries/...?utm_source=..." --note "queue4 L01"
//   A day's links, as ONE store patch (one write):
//     node tools/short-links/add.mjs --batch links.json
//       links.json: [{ "slug": "du-dlis", "url": "https://mybookshelf.cloud/...", "note": "queue4 L01" }, ...]
//       (or to/source/medium/campaign/content in place of url; optional id, date, channel, audience and status fill the registry row)
//   A lasting link, kept in the repository (shared/short-links.json), for a pull request:
//     node tools/short-links/add.mjs --evergreen --slug ig --from-url "https://mybookshelf.cloud/?utm_source=instagram&..." --note "L110 Instagram bio"
//   Take links out of the store:
//     node tools/short-links/add.mjs --delete du-dlis --delete kla
//     node tools/short-links/add.mjs --prune-before 2026-08-01 --store items.json
//
//   --store items.json   the store's items as the Vercel connector lists them; checks slugs already taken and the store's size
//   --date YYYY-MM-DD    the date written in descriptions and rows (default: today, UTC)
//   --out-patch file     also write the patch items to a file;  --out-csv file  also write the registry rows
//
// It prints the `items` for one patch_edge_config_items call, the short
// addresses and the rows for the marketing link registry. Slugs and notes
// never hold a person's name, an email address or search text.

import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import {
  RESERVED_SLUGS, SHORT_LINK_ORIGIN, SLUG_MAX_LENGTH, SLUG_MIN_LENGTH, destinationFor, fromStoredValue, isValidSlug,
  parseLongUrl, shortUrlFor, toStoredValue, validateLink,
} from '../../shared/short-links.mjs';

const ROOT = new URL('../../', import.meta.url);
export const EVERGREEN_FILE = new URL('shared/short-links.json', ROOT);
export const STORE_LIMIT_BYTES = 1_000_000;
export const STORE_PRUNE_SHARE = 0.7;
export const CSV_COLUMNS = Object.freeze(['link_id', 'date_created', 'channel', 'audience', 'landing_page', 'utm_source', 'utm_medium',
  'utm_campaign', 'utm_content', 'full_url', 'status', 'short_slug', 'short_url']);
const NOTE_MAX_LENGTH = 100;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

export function readEvergreen(file = EVERGREEN_FILE) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

// One entry per line, sorted by slug, so a pull request shows one line per link.
export function formatEvergreen(entries) {
  const lines = Object.keys(entries).sort().map((slug) => {
    const entry = entries[slug];
    const fields = ['to', 'source', 'medium', 'campaign', 'content', 'note'].filter(field => entry[field])
      .map(field => `${JSON.stringify(field)}: ${JSON.stringify(entry[field])}`);
    return `  ${JSON.stringify(slug)}: { ${fields.join(', ')} }`;
  });
  return `{\n${lines.join(',\n')}\n}\n`;
}

// Library and book pages the repository knows, for a warning only: pages are
// also made at build time (state pages), so an unknown one is not refused.
export function knownPages(root = ROOT) {
  const libraries = new Set(), books = new Set();
  const read = (name) => { const file = new URL(`shared/${name}`, root); return existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null; };
  for (const name of ['seo-libraries.json', 'seo-in-libraries.json', 'seo-us-libraries.json']) {
    const data = read(name);
    for (const library of (Array.isArray(data) ? data : data?.libraries) ?? []) if (library?.slug) libraries.add(library.slug);
  }
  const shelves = read('seo-shelves.json');
  for (const library of Object.values(shelves?.libraries ?? {})) if (library?.slug) libraries.add(library.slug);
  for (const book of Object.values(shelves?.books ?? {})) if (book?.slug) books.add(book.slug);
  const built = (folder, slug) => existsSync(new URL(`client/dist/${folder}/${slug}.html`, root));
  return {
    library: slug => libraries.has(slug) || built('libraries', slug),
    book: slug => books.has(slug) || built('books', slug),
  };
}

function noteProblem(note) {
  if (note === undefined || note === '') return null;
  if (typeof note !== 'string') return 'the note must be text';
  if (note.length > NOTE_MAX_LENGTH) return `the note is longer than ${NOTE_MAX_LENGTH} characters`;
  if (/[@\r\n\t]/.test(note)) return 'the note must be one line with no "@" (never an email address or a person)';
  return null;
}

// The store's items as the connector lists them ([{ key, value, description }]),
// as { items: [...] }, or as a plain { key: value } object.
export function readStoreItems(data) {
  const list = Array.isArray(data) ? data : Array.isArray(data?.items) ? data.items : null;
  if (list) return list.filter(item => item && typeof item.key === 'string');
  if (data && typeof data === 'object') return Object.entries(data).map(([key, value]) => ({ key, value }));
  throw new Error('The store file is not a list of items.');
}

export function storeBytes(items) {
  return Buffer.byteLength(JSON.stringify(Object.fromEntries(items.map(item => [item.key, item.value]))));
}

// Checks a list of entries ({ slug, url } or { slug, to, source, medium,
// campaign, content }) and returns the links, with every problem and warning
// in plain words. Nothing is made when there is a problem.
export function prepare(entries, { evergreen = readEvergreen(), taken = [], pages = knownPages(), date } = {}) {
  const problems = [], warnings = [], links = [];
  const seen = new Set(), takenSlugs = new Set(taken);
  if (!Array.isArray(entries) || entries.length === 0) return { links, warnings, problems: ['There are no links to add.'] };
  if (!DATE_PATTERN.test(date ?? '')) problems.push('The date must be YYYY-MM-DD.');
  entries.forEach((entry, index) => {
    const label = typeof entry?.slug === 'string' && entry.slug ? `"${entry.slug}"` : `entry ${index + 1}`;
    const fail = text => problems.push(`${label}: ${text}`);
    if (!entry || typeof entry !== 'object') return fail('not an object.');
    const { slug } = entry;
    if (typeof slug !== 'string' || !slug) return fail('has no slug.');
    if (RESERVED_SLUGS.includes(slug)) return fail('this slug is reserved.');
    if (!isValidSlug(slug)) return fail(`a slug is ${SLUG_MIN_LENGTH} to ${SLUG_MAX_LENGTH} of a-z and 0-9, in words joined by single hyphens.`);
    if (seen.has(slug)) return fail('the slug appears twice in this batch.');
    seen.add(slug);
    if (Object.hasOwn(evergreen, slug)) return fail('the slug is already a lasting link in shared/short-links.json; a slug is never reused.');
    if (takenSlugs.has(slug)) return fail('the slug is already in the store; a slug is never reused.');
    let link;
    if (entry.url !== undefined) {
      if (['to', 'source', 'medium', 'campaign', 'content'].some(field => entry[field] !== undefined)) return fail('give either the long address or its parts, not both.');
      try { link = parseLongUrl(entry.url); } catch (error) { return fail(error.message); }
    } else {
      link = fromStoredValue([entry.to, entry.source, entry.medium, entry.campaign, entry.content ?? '']);
      const found = link ? validateLink(link) : ['"to", "source", "medium" and "campaign" are needed.'];
      if (found.length) return fail(found.join(' '));
    }
    const wrongNote = noteProblem(entry.note);
    if (wrongNote) return fail(`${wrongNote}.`);
    if (entry.date !== undefined && !DATE_PATTERN.test(entry.date)) return fail('its date must be YYYY-MM-DD.');
    const page = /^\/(libraries|books)\/(.+)$/.exec(link.to);
    if (page && !(page[1] === 'libraries' ? pages.library(page[2]) : pages.book(page[2])))
      warnings.push(`${label}: ${link.to} is not a page this repository knows (shared/seo-*.json or a local build). Open it before sending.`);
    links.push({ slug, link, note: entry.note ?? '', id: entry.id ?? '', date: entry.date ?? date, channel: entry.channel ?? link.medium,
      audience: entry.audience ?? '', status: entry.status ?? 'draft' });
  });
  return { links: problems.length ? [] : links, warnings, problems };
}

// The `items` of one patch_edge_config_items call. `create` fails when the key
// exists, so a slug cannot be overwritten by mistake.
export function patchItems(links, date) {
  return links.map(({ slug, link, note }) => ({ operation: 'create', key: slug, value: toStoredValue(link), description: note ? `${date} ${note}` : date }));
}

function csvCell(value) {
  const text = String(value ?? '');
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export function csvRows(links) {
  return links.map(({ slug, link, id, date, channel, audience, status }) => [id, date, channel, audience, link.to, link.source, link.medium,
    link.campaign, link.content ?? '', `${SHORT_LINK_ORIGIN}${destinationFor(link)}`, status, slug, shortUrlFor(slug)].map(csvCell).join(','));
}

export function sizeReport(newItems, existingItems = null) {
  const added = storeBytes(newItems);
  const share = bytes => `${(bytes / STORE_LIMIT_BYTES * 100).toFixed(1)}%`;
  if (!existingItems) return { warn: false, text: `This patch: ${newItems.length} link${newItems.length === 1 ? '' : 's'}, about ${added} bytes (${share(added)} of the store's 1 MB). Pass --store <items.json> to see the store's total.` };
  const total = storeBytes([...existingItems, ...newItems]);
  const warn = total >= STORE_LIMIT_BYTES * STORE_PRUNE_SHARE;
  return { warn, text: `This patch: ${newItems.length} link${newItems.length === 1 ? '' : 's'}, about ${added} bytes. Store after it: ${existingItems.length + newItems.length} items, about ${total} bytes (${share(total)} of 1 MB).${warn ? ' Over 70%: prune old per-recipient links (--prune-before).' : ''}` };
}

// Items whose description starts with a date before the cutoff. Keys starting
// with "_" (the store's own notes) and items with no date are kept.
export function pruneItems(items, before) {
  if (!DATE_PATTERN.test(before ?? '')) throw new Error('--prune-before needs a date, YYYY-MM-DD.');
  return items.filter((item) => {
    if (item.key.startsWith('_')) return false;
    const fromDescription = /^\d{4}-\d{2}-\d{2}/.exec(item.description ?? '')?.[0];
    const made = fromDescription ?? (Number.isFinite(item.createdAt) ? new Date(item.createdAt).toISOString().slice(0, 10) : null);
    return made !== null && made < before;
  }).map(item => ({ operation: 'delete', key: item.key }));
}

const OPTIONS = {
  slug: { type: 'string' }, to: { type: 'string' }, source: { type: 'string' }, medium: { type: 'string' }, campaign: { type: 'string' },
  content: { type: 'string' }, note: { type: 'string' }, 'from-url': { type: 'string' }, batch: { type: 'string' }, evergreen: { type: 'boolean' },
  delete: { type: 'string', multiple: true }, 'prune-before': { type: 'string' }, store: { type: 'string' }, date: { type: 'string' },
  'out-patch': { type: 'string' }, 'out-csv': { type: 'string' }, 'evergreen-file': { type: 'string' }, help: { type: 'boolean' },
};

function usage() {
  const text = readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n');
  return text.slice(1, text.findIndex(line => line.startsWith('import '))).map(line => line.replace(/^\/\/ ?/, '')).join('\n').trim();
}

// Returns { code, out: [lines], err: [lines] }; writes only the files it is asked to.
export function run(argv, { today = new Date().toISOString().slice(0, 10) } = {}) {
  const out = [], err = [];
  const stop = (...lines) => { err.push(...lines); return { code: 1, out, err }; };
  let values;
  try { ({ values } = parseArgs({ args: argv, options: OPTIONS, allowPositionals: false })); } catch (error) { return stop(error.message, '', usage()); }
  if (values.help || argv.length === 0) { out.push(usage()); return { code: 0, out, err }; }
  const date = values.date ?? today;
  const evergreenFile = values['evergreen-file'] ? pathToFileURL(values['evergreen-file']) : EVERGREEN_FILE;
  let evergreen, existing = null;
  try {
    evergreen = readEvergreen(evergreenFile);
    if (values.store) existing = readStoreItems(JSON.parse(readFileSync(values.store, 'utf8')));
  } catch (error) { return stop(`Could not read a file: ${error.message}`); }
  const writePatch = (items) => { if (values['out-patch']) writeFileSync(values['out-patch'], `${JSON.stringify(items, null, 2)}\n`); };

  if (values.delete?.length || values['prune-before']) {
    if (values.evergreen || values.batch || values.slug) return stop('Take links out in a run of their own.');
    let items;
    if (values['prune-before']) {
      if (!existing) return stop('--prune-before needs --store <items.json>: the store\'s items as the connector lists them.');
      try { items = pruneItems(existing, values['prune-before']); } catch (error) { return stop(error.message); }
    } else {
      const slugs = [...new Set(values.delete)];
      const lasting = slugs.filter(slug => Object.hasOwn(evergreen, slug));
      if (lasting.length) return stop(`${lasting.join(', ')}: a lasting link in shared/short-links.json. Change that file in a pull request instead.`);
      const wrong = slugs.filter(slug => !isValidSlug(slug));
      if (wrong.length) return stop(`${wrong.join(', ')}: not a short-link slug.`);
      const missing = existing ? slugs.filter(slug => !existing.some(item => item.key === slug)) : [];
      if (missing.length) return stop(`${missing.join(', ')}: not in the store file given.`);
      items = slugs.map(slug => ({ operation: 'delete', key: slug }));
    }
    writePatch(items);
    out.push(`Patch items (${items.length}): pass as \`items\` to one patch_edge_config_items call. A deleted slug is never used again.`, JSON.stringify(items, null, 2));
    return { code: 0, out, err };
  }

  let entries;
  if (values.batch) {
    if (values.slug || values['from-url'] || values.to) return stop('Use --batch or one link, not both.');
    try { entries = JSON.parse(readFileSync(values.batch, 'utf8')); } catch (error) { return stop(`Could not read the batch file: ${error.message}`); }
  } else {
    const entry = { slug: values.slug, note: values.note };
    if (values['from-url'] !== undefined) entry.url = values['from-url'];
    for (const field of ['to', 'source', 'medium', 'campaign', 'content']) if (values[field] !== undefined) entry[field] = values[field];
    entries = [entry];
  }
  const { links, warnings, problems } = prepare(entries, { evergreen, taken: (existing ?? []).map(item => item.key), date });
  if (problems.length) return stop('Nothing was made:', ...problems.map(problem => `- ${problem}`));
  for (const warning of warnings) err.push(`Warning: ${warning}`);

  if (values.evergreen) {
    const next = { ...evergreen };
    for (const { slug, link, note } of links) next[slug] = { ...link, ...(note ? { note } : {}) };
    writeFileSync(evergreenFile, formatEvergreen(next));
    out.push(`Wrote ${links.length} lasting link${links.length === 1 ? '' : 's'} to shared/short-links.json. They work once a pull request with this change is merged and deployed; the store is not touched.`);
  } else {
    const items = patchItems(links, date);
    writePatch(items);
    const size = sizeReport(items, existing);
    (size.warn ? err : out).push(size.text);
    out.push('', `Patch items (${items.length}): pass as \`items\` to ONE patch_edge_config_items call (one write).`, JSON.stringify(items, null, 2));
  }
  out.push('', 'Short addresses:', ...links.map(({ slug, link }) => `${shortUrlFor(slug)}  ->  ${destinationFor(link)}`));
  const rows = [CSV_COLUMNS.join(','), ...csvRows(links)];
  if (values['out-csv']) writeFileSync(values['out-csv'], `${rows.join('\n')}\n`);
  out.push('', 'Registry rows (link-registry.csv columns, then short_slug and short_url):', ...rows);
  return { code: 0, out, err };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { code, out, err } = run(process.argv.slice(2));
  if (out.length) console.log(out.join('\n'));
  if (err.length) console.error(err.join('\n'));
  process.exit(code);
}
