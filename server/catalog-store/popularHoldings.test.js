import assert from 'node:assert/strict';
import test from 'node:test';
import { createCatalogPolicy } from './policy.js';
import {
  createPgPopularHoldingsReader,
  isAcademicTextbookTitle,
  normalizeTitleKey,
  withPopularHoldingsFallback,
} from './popularHoldings.js';

const FUTURE_MS = Date.now() + 30 * 24 * 60 * 60 * 1000;
const STORABLE_LIB = 'koha:anna-centenary-library';
const LIVE_ONLY_LIB = 'bc:sfpl';
const POLICY = createCatalogPolicy({
  policies: {
    schemaVersion: 1,
    platforms: {
      bc: { storeAnswers: false, reason: 'Live-only platform', reviewedOn: '2026-11-23', sourceUrl: 'https://www.bibliocommons.com/terms' },
    },
    libraries: {},
  },
});

test('normalizeTitleKey mirrors bulk-harvest title_key normalization', () => {
  assert.equal(normalizeTitleKey('Wings of Fire: An Autobiography'), 'wings of fire');
  assert.equal(normalizeTitleKey("Harry Potter and the Philosopher's Stone"), 'harry potter and the philosophers stone');
  assert.equal(normalizeTitleKey('The God of Small Things (2nd ed.)'), 'god of small things');
  assert.equal(normalizeTitleKey('[Café] / by Author'), 'cafe');
  assert.equal(normalizeTitleKey('ISBN 9788173711466'), '');
  assert.equal(normalizeTitleKey('An autobiography'), 'autobiography');
});

test('isAcademicTextbookTitle filters Indian syllabus textbooks while keeping popular reads', () => {
  for (const title of ['Fundamentals of Computers', 'Marketing management', 'Concise inorganic chemistry', 'Research methodology', 'Database system concepts', 'Computer Networks', 'Word Power Made Easy']) {
    assert.equal(isAcademicTextbookTitle(title), true, title);
  }
  for (const title of ['Atomic Habits', 'The God of Small Things', 'Animal Farm', 'Pride and Prejudice', 'Wings of Fire', 'To Kill a Mockingbird']) {
    assert.equal(isAcademicTextbookTitle(title), false, title);
  }
});

test('readAnswers blocks live-only libraries and never synthesizes not_found', async () => {
  const queries = [];
  const db = {
    async query(sql, params) {
      queries.push({ sql, params });
      return { rows: [] };
    },
  };
  const reader = createPgPopularHoldingsReader(db, { policyFor: POLICY.policyFor });
  assert.deepEqual(await reader.readAnswers(LIVE_ONLY_LIB, [{ kind: 'isbn13', value: '9788173711466' }]), []);
  assert.equal(queries.length, 0, 'must never query DB for live-only library');

  // Empty result for storable library returns [] (never not_found!)
  assert.deepEqual(await reader.readAnswers(STORABLE_LIB, [{ kind: 'ol_work', value: 'OL1037811W' }]), []);
  assert.equal(queries.length, 1);
  assert.match(queries[0].sql, /store_allowed = true/);
  assert.match(queries[0].sql, /::char\(13\)\[\]/);
});

test('searchBookHoldings matches ISBN-13, work ID, and title key with 10-row ranking, and enforces exact ISBN scope', async () => {
  const captured = [];
  const db = {
    async query(sql, params) {
      captured.push({ sql, params });
      return {
        rows: [
          {
            book_id: 2590006,
            ol_work_id: null,
            primary_isbn13: null,
            isbn13s: [],
            title: 'Wings of Fire',
            title_key: 'wings of fire',
            author: 'Karnad Girish',
            matched_isbn13: null,
            catalog_url: 'http://catalog.example/bib/10',
            catalog_link_kind: 2,
            found_expires_ms: FUTURE_MS,
            priority: 3,
            match_source: 'title',
          },
          {
            book_id: 14,
            ol_work_id: null,
            primary_isbn13: null,
            isbn13s: [],
            title: 'Wings of fire : an autobiography',
            title_key: 'wings of fire',
            author: 'A. P. J. Abdul Kalam',
            matched_isbn13: null,
            catalog_url: 'http://catalog.example/bib/14',
            catalog_link_kind: 2,
            found_expires_ms: FUTURE_MS,
            priority: 3,
            match_source: 'title',
          },
          {
            book_id: 99,
            ol_work_id: null,
            primary_isbn13: null,
            isbn13s: [],
            title: 'Wing of Fire',
            title_key: 'wing of fire',
            author: 'Other',
            matched_isbn13: null,
            catalog_url: 'http://catalog.example/bib/99',
            catalog_link_kind: 2,
            found_expires_ms: FUTURE_MS,
            priority: 3,
            match_source: 'title',
          },
        ],
      };
    },
  };
  const reader = createPgPopularHoldingsReader(db, { policyFor: POLICY.policyFor });
  const hit = await reader.searchBookHoldings(STORABLE_LIB, {
    title: 'Wings of Fire',
    authors: ['A. P. J. Abdul Kalam'],
    isbn13: '9788173711466',
  });
  assert.equal(hit.outcome, 'found');
  assert.equal(hit.preindexed, true);
  assert.equal(hit.catalogUrl, 'http://catalog.example/bib/14', 'author match ranks above unrelated same-title row');
  assert.equal(hit.catalogLinkKind, 'record');
  assert.deepEqual(hit.matches.map(m => m.title), ['Wings of fire : an autobiography', 'Wings of Fire'], 'Wing of Fire (2/3 words) dropped by 80% rule');

  // Strict exact-edition scope refuses title-only / work-only rows
  const exactMiss = await reader.searchBookHoldings(STORABLE_LIB, {
    title: 'Wings of Fire',
    workId: 'OL1037811W',
    isbn13: '9788173711466',
  }, { editionScope: 'exact' });
  assert.equal(exactMiss, null);
  assert.equal(captured[1].params[1], null, 'exact scope sends null workId');
  assert.equal(captured[1].params[3], '', 'exact scope sends empty titleKey');
});

test('searchBookHoldings fails open on DB error and skips prefix range for 2-char titles like "It"', async () => {
  const paramsSeen = [];
  const reader = createPgPopularHoldingsReader({
    async query(_sql, params) {
      paramsSeen.push(params);
      return { rows: [] };
    },
  }, { policyFor: POLICY.policyFor });
  assert.equal(await reader.searchBookHoldings(STORABLE_LIB, { title: 'It' }), null);
  assert.equal(paramsSeen[0][3], 'it');
  assert.equal(paramsSeen[0][4], false, '2-char title must use exact equality only');

  const failing = createPgPopularHoldingsReader({
    async query() { throw new Error('connection refused'); },
  }, { policyFor: POLICY.policyFor });
  assert.equal(await failing.searchBookHoldings(STORABLE_LIB, { title: 'Wings of Fire' }), null);
  assert.deepEqual(await failing.listLibrarySuggestions(STORABLE_LIB), []);
});

test('searchHoldingsBatch matches by ISBN, work ID, and title key in one query', async () => {
  const db = {
    async query() {
      return {
        rows: [
          {
            book_id: 14,
            ol_work_id: null,
            primary_isbn13: null,
            isbn13s: [],
            title: 'Wings of Fire',
            title_key: 'wings of fire',
            author: 'A. P. J. Abdul Kalam',
            matched_isbn13: null,
            catalog_url: 'http://catalog.example/bib/14',
            catalog_link_kind: 2,
            found_expires_ms: FUTURE_MS,
          },
          {
            book_id: 7,
            ol_work_id: 'OL1168007W',
            primary_isbn13: '9780451518019',
            isbn13s: ['9780451518019'],
            title: 'Animal Farm',
            title_key: 'animal farm',
            author: 'George Orwell',
            matched_isbn13: '9780451518019',
            catalog_url: 'http://catalog.example/bib/7',
            catalog_link_kind: 2,
            found_expires_ms: FUTURE_MS,
          },
        ],
      };
    },
  };
  const reader = createPgPopularHoldingsReader(db, { policyFor: POLICY.policyFor });
  const hits = await reader.searchHoldingsBatch(STORABLE_LIB, [
    { bookKey: 'v1:openlibrary:OL999999W', title: 'Wings of Fire', authors: ['A. P. J. Abdul Kalam'] },
    { bookKey: 'v1:isbn:9780451518019', isbn13: '9780451518019', title: 'Animal Farm' },
    { bookKey: 'v1:openlibrary:OL888888W', title: 'Completely Missing Book' },
  ]);
  assert.equal(hits.size, 2);
  assert.equal(hits.get('v1:openlibrary:OL999999W').outcome, 'found');
  assert.equal(hits.get('v1:isbn:9780451518019').evidence, 'exact_isbn');
  assert.equal(hits.has('v1:openlibrary:OL888888W'), false, 'miss is absent, never not_found');
});

test('listLibrarySuggestions filters textbooks, dedupes titles, uses MATERIALIZED top pool, and blocks live-only libraries', async () => {
  const seenSql = [];
  const db = {
    async query(sql) {
      seenSql.push(sql);
      return {
        rows: [
          { book_id: 1, ol_work_id: 'OL17930368W', primary_isbn13: '9780735211292', title: 'Atomic Habits', author: 'James Clear', cover_id: 12539702 },
          { book_id: 2, ol_work_id: 'OL5915717W', primary_isbn13: '9788120340114', title: 'Fundamentals of Computers', author: 'V. Rajaraman', cover_id: 14052913 },
          { book_id: 3, ol_work_id: 'OL1168007W', primary_isbn13: '9780451518019', title: 'Animal Farm', author: 'George Orwell', cover_id: 11261770 },
          { book_id: 4, ol_work_id: 'OL9999999W', primary_isbn13: null, title: 'The Animal Farm', author: 'George Orwell', cover_id: 111111 },
        ],
      };
    },
  };
  const reader = createPgPopularHoldingsReader(db, { policyFor: POLICY.policyFor });
  assert.deepEqual(await reader.listLibrarySuggestions(LIVE_ONLY_LIB), []);
  assert.equal(seenSql.length, 0);

  const books = await reader.listLibrarySuggestions(STORABLE_LIB, { limit: 10 });
  assert.match(seenSql[0], /MATERIALIZED/);
  assert.deepEqual(books.map(b => b.title), ['Atomic Habits', 'Animal Farm']);
  assert.equal(books[0].bookKey, 'v1:openlibrary:OL17930368W');
  assert.equal(books[0].coverUrl, 'https://covers.openlibrary.org/b/id/12539702-M.jpg');
});

test('withPopularHoldingsFallback falls back to popularHoldings only for misses on storable libraries', async () => {
  const base = {
    async readAnswers() {
      return [{ libraryId: STORABLE_LIB, kind: 'ol_work', value: 'OL1W', answer: 'found', evidence: 'catalog_record' }];
    },
    async writeAnswers() {},
  };
  const popularCalls = [];
  const popular = {
    async readAnswers(libraryId, identities) {
      popularCalls.push({ libraryId, identities });
      return [{ libraryId, kind: 'isbn13', value: '9788173711466', answer: 'found', evidence: 'exact_isbn', preindexed: true }];
    },
  };
  const wrapped = withPopularHoldingsFallback(base, popular, POLICY.policyFor);
  const rows = await wrapped.readAnswers(STORABLE_LIB, [
    { kind: 'ol_work', value: 'OL1W' },
    { kind: 'isbn13', value: '9788173711466' },
  ]);
  assert.equal(rows.length, 2);
  assert.deepEqual(popularCalls[0].identities, [{ kind: 'isbn13', value: '9788173711466' }]);
});
