// Consolidated >=5-of-25 library onboarding verification gate for US and India
// candidate libraries. Runs through the app's exact `createCatalogLookup` /
// `searchLibraryBook` path, enforces robots.txt preflight, optional e-Granthalaya
// Stage-0 empty-catalog skip, regional/domain list routing, early-stop pass/fail
// rules, catalog-RTT latency bounds, and first-row author precision checks.
//
// Policy guarantee (AGENTS.md / server/data/catalog-policies.json):
// For any library where `storeAnswers: false` (`!storesAvailability(entry.id)`),
// NO book-level holdings, titles, keys, or matches are ever written or emitted —
// only aggregate gate metrics.
//
// Usage:
//   node tools/directory/verify-library-gate.mjs --ids koha:anna-centenary-library,tlc:lapl
//   node tools/directory/verify-library-gate.mjs --id apollo:lawton-ok --min-found 5 --gap 15
//   node tools/directory/verify-library-gate.mjs --id egranthalaya:pylib-rrlpy --list public-south --out report.json

import { readFile, writeFile, rename } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getLibraryById, publicLibrary } from '../../server/services/directory.js';
import { createCatalogLookup, createLookupRecorder, createMemoryHealthRecord, hostFor } from '../../server/services/catalog-lookup/index.js';
import { createRobotsPolicy } from '../../server/services/providers/robots.js';
import { getText } from '../../server/services/providers/http.js';
import { carriesAuthor } from '../../server/services/libraryBookSearch.js';
import { storesAvailability } from '../../server/catalog-store/policy.js';

const root = fileURLToPath(new URL('../../', import.meta.url));
export const US_LIST_PATH = resolve(root, 'shared/us-verification-books.json');
export const INDIA_LISTS_PATH = resolve(root, 'shared/india-verify-lists.json');

export const DEFAULT_MIN_FOUND = 5;
export const DEFAULT_MAX_CONSECUTIVE_FAILURES = 3;
export const DEFAULT_ZERO_HIT_STOP = 15;
export const DEFAULT_MAX_MEDIAN_RTT_MS = 15_000;
export const DEFAULT_MAX_P95_RTT_MS = 30_000;
export const DEFAULT_US_MIN_AUTHOR_RATE = 0.8;
export const DEFAULT_GAP_MS = 2_000;
export const DEFAULT_CHECK_TIMEOUT_MS = 45_000;

const HINDI_BELT_STATES = new Set([
  'uttar pradesh', 'bihar', 'madhya pradesh', 'rajasthan', 'delhi', 'nct of delhi',
  'haryana', 'uttarakhand', 'jharkhand', 'chhattisgarh', 'himachal pradesh', 'chandigarh',
]);
const SOUTH_STATES = new Set([
  'tamil nadu', 'kerala', 'karnataka', 'andhra pradesh', 'telangana', 'puducherry', 'lakshadweep',
]);

const MEDICAL_RE = /\b(?:medical|aiims|hospital|pharma(?:cy|ceutical)?|dental|nursing|ayurveda|homeopath|health sciences|mbbs|jipmer|pgimer|nimhans|cmc)\b/i;
const SCHOOL_RE = /\b(?:kendriya vidyalaya|navodaya|\bjnv\b|public school|high school|higher secondary|senior secondary|vidyalaya|sainik school|school library)\b/i;
const TECH_RE = /\b(?:iit|nit|iiit|bits|polytechnic|engineering|technolog(?:y|ical)|technical|csir|isro|drdo|infotech|computer|science and technology|iisc|iiser)\b/i;
const ACADEMIC_RE = /\b(?:university|college|institute|institution|\biim\b|academy|vidyapeeth|faculty|law school|management|research centre|research center|post graduate|pg centre|degree)\b/i;

const sleep = ms => new Promise(r => setTimeout(r, ms));

function dedupeByTitle(books) {
  const seen = new Set();
  const out = [];
  for (const book of books) {
    const key = String(book?.title || '').normalize('NFC').toLowerCase().replace(/\s+/g, ' ').trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(book);
  }
  return out;
}

export function selectVerificationList(entry, { usBooks, indiaLists, listOverride = null } = {}) {
  const lists = indiaLists?.lists || {};
  const overlays = indiaLists?.overlays || {};
  if (listOverride) {
    const name = String(listOverride).trim();
    if (name === 'us') return { listName: 'us', books: (usBooks?.books || []).slice(0, 25) };
    if (lists[name]) return { listName: name, books: lists[name].slice(0, 25) };
    if (overlays[name]) {
      const base = name === 'medical' ? (lists['academic-general'] || []) : (lists['public-en'] || []);
      return { listName: name, books: dedupeByTitle([...overlays[name], ...base]).slice(0, 25) };
    }
    throw new Error(`Unknown verification list: ${name}`);
  }
  if (entry?.country === 'US') {
    return { listName: 'us', books: (usBooks?.books || []).slice(0, 25) };
  }
  const text = `${entry?.name || ''} ${entry?.slug || ''}`;
  const region = String(entry?.region || '').trim().toLowerCase();
  const publicBase = HINDI_BELT_STATES.has(region) ? 'public-hi'
    : SOUTH_STATES.has(region) ? 'public-south'
    : 'public-en';

  if (MEDICAL_RE.test(text) && overlays.medical) {
    return {
      listName: 'academic-general+medical',
      books: dedupeByTitle([...overlays.medical, ...(lists['academic-general'] || [])]).slice(0, 25),
    };
  }
  if (SCHOOL_RE.test(text) && overlays.school) {
    return {
      listName: `${publicBase}+school`,
      books: dedupeByTitle([...overlays.school, ...(lists[publicBase] || [])]).slice(0, 25),
    };
  }
  if (TECH_RE.test(text)) {
    return { listName: 'academic-tech', books: (lists['academic-tech'] || []).slice(0, 25) };
  }
  if (ACADEMIC_RE.test(text) || entry?.platform === 'indcat' || entry?.platform === 'discovery-academic') {
    return { listName: 'academic-general', books: (lists['academic-general'] || []).slice(0, 25) };
  }
  return { listName: publicBase, books: (lists[publicBase] || []).slice(0, 25) };
}

// Stage-0 parser for e-Granthalaya's `GridView_MyLibStat` summary table on
// `/OPAC/Default.aspx?CL_NAME=...&LIB_CODE=...`. Returns `{ titles, holdings }`
// when recognized, or `null` when the table is absent or unreadable.
export function parseEgranthalayaLibStat(html) {
  const clean = String(html || '').replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '');
  const tableMatch = clean.match(/<table\b[^>]*\bid=["']GridView_MyLibStat["'][^>]*>([\s\S]*?)<\/table\s*>/i);
  if (!tableMatch) return null;
  const table = tableMatch[1];
  const rows = [...table.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr\s*>/gi)];
  const strip = s => String(s || '').replace(/<[^>]*>/g, ' ').replace(/&nbsp;/gi, ' ').replace(/\s+/g, ' ').trim();
  const parsed = {};
  let headers = null;
  for (const row of rows) {
    const ths = [...row[1].matchAll(/<th\b[^>]*>([\s\S]*?)<\/th\s*>/gi)].map(m => strip(m[1]).toLowerCase());
    if (ths.length) { headers = ths; continue; }
    const tds = [...row[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td\s*>/gi)].map(m => strip(m[1]));
    if (!tds.length) continue;
    if (headers && tds.length === headers.length) {
      for (let i = 0; i < headers.length; i += 1) {
        const num = Number(tds[i].replace(/,/g, ''));
        if (!Number.isFinite(num)) continue;
        if (/title|book|biblio/.test(headers[i]) && parsed.titles === undefined) parsed.titles = num;
        if (/cop|holding|accession|item/.test(headers[i]) && parsed.holdings === undefined) parsed.holdings = num;
      }
    }
    if (tds.length >= 2) {
      const label = tds[0].toLowerCase();
      const num = Number(tds[1].replace(/,/g, ''));
      if (Number.isFinite(num)) {
        if (/title|biblio|total\s+books?/.test(label)) parsed.titles = num;
        else if (/cop|holding|accession|item/.test(label)) parsed.holdings = num;
      }
    }
  }
  return parsed.titles !== undefined ? { titles: parsed.titles, ...(parsed.holdings !== undefined ? { holdings: parsed.holdings } : {}) } : null;
}

export function percentile(values, p) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

function preflightTargetUrl(entry) {
  const raw = entry?.baseUrl || entry?.catalogUrl;
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (!['http:', 'https:'].includes(url.protocol)) return null;
    return url.toString();
  } catch {
    return null;
  }
}

export async function verifyLibrary(entry, {
  lookup,
  robots = createRobotsPolicy(),
  usBooks,
  indiaLists,
  listOverride = null,
  minFound = DEFAULT_MIN_FOUND,
  maxConsecutiveFailures = DEFAULT_MAX_CONSECUTIVE_FAILURES,
  zeroHitStop = DEFAULT_ZERO_HIT_STOP,
  maxMedianRttMs = DEFAULT_MAX_MEDIAN_RTT_MS,
  maxP95RttMs = DEFAULT_MAX_P95_RTT_MS,
  minAuthorRate = null,
  gapMs = DEFAULT_GAP_MS,
  checkTimeoutMs = DEFAULT_CHECK_TIMEOUT_MS,
  skipStage0 = false,
  fetchStage0 = null,
  policyFor = undefined,
  now = () => Date.now(),
  wait = sleep,
} = {}) {
  const startedAt = now();
  const canStore = policyFor ? storesAvailability(entry.id, policyFor) : storesAvailability(entry.id);
  const effectiveMinAuthorRate = minAuthorRate ?? (entry.country === 'US' ? DEFAULT_US_MIN_AUTHOR_RATE : 0);
  const { listName, books } = selectVerificationList(entry, { usBooks, indiaLists, listOverride });

  const baseReport = {
    libraryId: entry.id,
    platform: entry.platform,
    country: entry.country || null,
    host: hostFor(entry),
    listName,
    storeAnswers: canStore,
    robotsAllowed: null,
    stage0Titles: null,
    checked: 0,
    found: 0,
    notFound: 0,
    failed: 0,
    firstRowAuthorHits: 0,
    firstRowAuthorRate: null,
    medianRttMs: null,
    p95RttMs: null,
    maxRttMs: null,
    verdict: 'FAIL',
    reason: 'insufficient_finds',
    elapsedMs: 0,
  };

  // 1. Preflight robots.txt check.
  const targetUrl = preflightTargetUrl(entry);
  if (robots && targetUrl) {
    const policy = await robots.check(targetUrl);
    baseReport.robotsAllowed = Boolean(policy?.allowed);
    if (!policy?.allowed) {
      return { ...baseReport, verdict: 'FAIL', reason: 'robots_disallowed', elapsedMs: now() - startedAt };
    }
  } else {
    baseReport.robotsAllowed = true;
  }

  // 2. Optional e-Granthalaya Stage-0 1-GET GridView_MyLibStat check.
  if (!skipStage0 && entry.platform === 'egranthalaya' && entry.egranthalayaCluster && entry.egranthalayaLibraryCode) {
    const stage0Url = `https://eg4.nic.in/OPAC/Default.aspx?CL_NAME=${encodeURIComponent(entry.egranthalayaCluster)}&LIB_CODE=${encodeURIComponent(entry.egranthalayaLibraryCode)}`;
    try {
      const html = fetchStage0
        ? await fetchStage0(stage0Url)
        : (await getText(stage0Url, { retries: 0, redirect: 'manual', timeoutMs: 20_000 })).text;
      const stat = parseEgranthalayaLibStat(html);
      if (stat) {
        baseReport.stage0Titles = stat.titles;
        if (stat.titles === 0) {
          return { ...baseReport, verdict: 'FAIL', reason: 'empty_catalog_stage0', elapsedMs: now() - startedAt };
        }
      }
    } catch {
      // Stage-0 is an optimization only; proceed to normal book checks if unreadable.
    }
  }

  const publicLib = publicLibrary(entry);
  const rtts = [];
  const foundKeys = new Set();
  let consecutiveFailures = 0;
  let blockedReason = null;

  for (let i = 0; i < books.length; i += 1) {
    const book = books[i];
    if (i > 0 && gapMs > 0) await wait(gapMs);

    const bookKey = book.bookKey || `v1:verify:${i}:${book.title}`;
    const bookArg = {
      bookKey,
      title: book.title,
      authors: book.author ? [book.author] : [],
      ...(book.isbn ? { isbn13: book.isbn } : {}),
    };

    const t0 = now();
    let answer;
    try {
      answer = await lookup.lookupBook({
        library: entry,
        publicLibrary: publicLib,
        book: bookArg,
        editionScope: 'work',
        storedChecked: true,
        background: false,
        askedAt: t0,
        deadlineAt: t0 + checkTimeoutMs,
        finishBy: t0 + checkTimeoutMs + 10_000,
      });
    } catch (error) {
      answer = { outcome: 'couldnt_check', reason: error?.code === 'CATALOG_PROVIDER_BLOCKED' ? 'blocked' : 'unavailable', errorCode: error?.code || error?.name };
    }
    const rttMs = Math.max(0, now() - t0);
    rtts.push(rttMs);
    baseReport.checked += 1;

    if (answer.outcome === 'found') {
      consecutiveFailures = 0;
      const distinctId = bookKey;
      if (!foundKeys.has(distinctId)) {
        foundKeys.add(distinctId);
        baseReport.found += 1;
        const firstMatch = Array.isArray(answer.matches) && answer.matches.length ? answer.matches[0] : null;
        if (firstMatch && book.author && carriesAuthor({ author: firstMatch.author }, [book.author])) {
          baseReport.firstRowAuthorHits += 1;
        }
      }
      if (baseReport.found >= minFound) break;
    } else if (answer.outcome === 'not_found') {
      consecutiveFailures = 0;
      baseReport.notFound += 1;
      if (baseReport.found === 0 && baseReport.checked >= zeroHitStop) {
        blockedReason = 'zero_of_15_misses';
        break;
      }
    } else {
      baseReport.failed += 1;
      if (answer.reason === 'blocked' || /BLOCKED|ROBOTS/i.test(String(answer.errorCode || ''))) {
        blockedReason = 'blocked_or_waf';
        break;
      }
      consecutiveFailures += 1;
      if (consecutiveFailures >= maxConsecutiveFailures) {
        blockedReason = 'consecutive_failures';
        break;
      }
    }
  }

  baseReport.medianRttMs = percentile(rtts, 50);
  baseReport.p95RttMs = percentile(rtts, 95);
  baseReport.maxRttMs = rtts.length ? Math.max(...rtts) : null;
  baseReport.firstRowAuthorRate = baseReport.found > 0
    ? Number((baseReport.firstRowAuthorHits / baseReport.found).toFixed(3))
    : null;
  baseReport.elapsedMs = now() - startedAt;

  if (blockedReason) {
    baseReport.verdict = 'FAIL';
    baseReport.reason = blockedReason;
  } else if (baseReport.found < minFound) {
    baseReport.verdict = 'FAIL';
    baseReport.reason = 'insufficient_finds';
  } else if (baseReport.medianRttMs != null && baseReport.medianRttMs > maxMedianRttMs) {
    baseReport.verdict = 'FAIL';
    baseReport.reason = 'median_latency_exceeded';
  } else if (baseReport.p95RttMs != null && baseReport.p95RttMs > maxP95RttMs) {
    baseReport.verdict = 'FAIL';
    baseReport.reason = 'p95_latency_exceeded';
  } else if (effectiveMinAuthorRate > 0 && (baseReport.firstRowAuthorRate ?? 0) < effectiveMinAuthorRate) {
    baseReport.verdict = 'FAIL';
    baseReport.reason = 'author_precision_below_threshold';
  } else {
    baseReport.verdict = 'PASS';
    baseReport.reason = 'ok';
  }

  return baseReport;
}

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i].startsWith('--')) {
      const key = argv[i].slice(2);
      const next = argv[i + 1];
      out[key] = next && !next.startsWith('--') ? argv[++i] : true;
    } else {
      out._.push(argv[i]);
    }
  }
  return out;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const rawIds = [
    ...(opts.id ? [String(opts.id)] : []),
    ...(opts.ids ? String(opts.ids).split(',') : []),
    ...opts._,
  ].map(s => s.trim()).filter(Boolean);
  if (!rawIds.length) {
    console.error('Usage: node tools/directory/verify-library-gate.mjs --ids <id1,id2> [--list <name>] [--min-found 5] [--gap 2] [--out <file>]');
    process.exit(2);
  }

  process.env.CATALOG_LOOKUP_V2 ||= 'all';
  const usBooks = JSON.parse(await readFile(US_LIST_PATH, 'utf8'));
  const indiaLists = JSON.parse(await readFile(INDIA_LISTS_PATH, 'utf8'));
  const robots = createRobotsPolicy();
  const recorder = createLookupRecorder({
    health: createMemoryHealthRecord(),
    telemetry: { emit() {} },
    defer: fn => { fn(); },
    log: () => {},
  });
  const lookup = createCatalogLookup({ recorder, robots });

  const results = [];
  for (const id of rawIds) {
    const entry = getLibraryById(id);
    if (!entry) {
      results.push({ libraryId: id, verdict: 'FAIL', reason: 'not_in_directory' });
      continue;
    }
    const report = await verifyLibrary(entry, {
      lookup,
      robots,
      usBooks,
      indiaLists,
      listOverride: opts.list ? String(opts.list) : null,
      minFound: opts['min-found'] ? Number(opts['min-found']) : DEFAULT_MIN_FOUND,
      gapMs: opts.gap !== undefined ? Number(opts.gap) * 1000 : DEFAULT_GAP_MS,
      maxMedianRttMs: opts['max-median-ms'] ? Number(opts['max-median-ms']) : DEFAULT_MAX_MEDIAN_RTT_MS,
      maxP95RttMs: opts['max-p95-ms'] ? Number(opts['max-p95-ms']) : DEFAULT_MAX_P95_RTT_MS,
      minAuthorRate: opts['min-author-rate'] !== undefined ? Number(opts['min-author-rate']) : null,
      skipStage0: Boolean(opts['skip-stage0']),
    });
    results.push(report);
    console.log(JSON.stringify(report));
  }

  if (opts.out) {
    const outPath = resolve(String(opts.out));
    const payload = JSON.stringify({ generatedOn: new Date().toISOString(), results }, null, 2) + '\n';
    await writeFile(`${outPath}.tmp`, payload);
    await rename(`${outPath}.tmp`, outPath);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
