import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  US_LIST_PATH,
  INDIA_LISTS_PATH,
  selectVerificationList,
  parseEgranthalayaLibStat,
  verifyLibrary,
} from './verify-library-gate.mjs';

const usBooks = JSON.parse(fs.readFileSync(US_LIST_PATH, 'utf8'));
const usPool = JSON.parse(fs.readFileSync(new URL('../../shared/us-book-pool.json', import.meta.url), 'utf8'));
const indiaLists = JSON.parse(fs.readFileSync(INDIA_LISTS_PATH, 'utf8'));

test('verification book lists have the required counts, distinct authors for US, and valid pool references', () => {
  assert.equal(usBooks.books.length, 25);
  assert.equal(usBooks.canaryCount, 5);
  const poolKeys = new Set(usPool.books.map(b => b.bookKey));
  for (const book of usBooks.books) {
    assert.ok(poolKeys.has(book.bookKey), `US verification book ${book.title} must come from us-book-pool.json`);
  }
  assert.equal(new Set(usBooks.books.map(b => b.author)).size, 25);

  for (const name of ['public-en', 'public-hi', 'public-south', 'academic-tech', 'academic-general']) {
    assert.equal(indiaLists.lists[name].length, 25, `India base list ${name} must have 25 books`);
  }
  for (const overlay of ['medical', 'school']) {
    assert.equal(indiaLists.overlays[overlay].length, 10, `India overlay ${overlay} must have 10 books`);
  }
});

test('selectVerificationList routes US and India libraries by country, domain, and region, with --list override', () => {
  assert.equal(selectVerificationList({ country: 'US', name: 'Seattle Public Library' }, { usBooks, indiaLists }).listName, 'us');
  assert.equal(selectVerificationList({ country: 'IN', region: 'Uttar Pradesh', name: 'District Public Library Sitapur' }, { usBooks, indiaLists }).listName, 'public-hi');
  assert.equal(selectVerificationList({ country: 'IN', region: 'Tamil Nadu', name: 'Anna Centenary Library' }, { usBooks, indiaLists }).listName, 'public-south');
  assert.equal(selectVerificationList({ country: 'IN', region: 'Maharashtra', name: 'Asiatic Society Library' }, { usBooks, indiaLists }).listName, 'public-en');
  assert.equal(selectVerificationList({ country: 'IN', region: 'Tamil Nadu', name: 'IIT Madras Central Library' }, { usBooks, indiaLists }).listName, 'academic-tech');
  assert.equal(selectVerificationList({ country: 'IN', region: 'Delhi', name: 'University of Delhi Central Library' }, { usBooks, indiaLists }).listName, 'academic-general');
  const med = selectVerificationList({ country: 'IN', region: 'Delhi', name: 'AIIMS Medical Library' }, { usBooks, indiaLists });
  assert.equal(med.listName, 'academic-general+medical');
  assert.equal(med.books.length, 25);
  assert.equal(med.books[0].title, "Gray's Anatomy");
  const school = selectVerificationList({ country: 'IN', region: 'Kerala', name: 'Kendriya Vidyalaya Kochi' }, { usBooks, indiaLists });
  assert.equal(school.listName, 'public-south+school');
  assert.equal(school.books.length, 25);
  assert.equal(selectVerificationList({ country: 'US', name: 'Any' }, { usBooks, indiaLists, listOverride: 'academic-tech' }).listName, 'academic-tech');
});

test('parseEgranthalayaLibStat reads titles and holdings from GridView_MyLibStat', () => {
  const zeroHtml = '<table id="GridView_MyLibStat"><tr><th>Total Titles</th><th>Total Copies</th></tr><tr><td>0</td><td>0</td></tr></table>';
  assert.deepEqual(parseEgranthalayaLibStat(zeroHtml), { titles: 0, holdings: 0 });
  const populatedHtml = '<table id="GridView_MyLibStat"><tr><td>Total Titles</td><td>14,250</td></tr><tr><td>Total Copies</td><td>32,100</td></tr></table>';
  assert.deepEqual(parseEgranthalayaLibStat(populatedHtml), { titles: 14250, holdings: 32100 });
  assert.equal(parseEgranthalayaLibStat('<html><body>No stat table</body></html>'), null);
});

test('verifyLibrary fails fast on robots disallow and on e-Granthalaya Stage-0 empty catalog with 0 book lookups', async () => {
  let lookups = 0;
  const lookup = { lookupBook: async () => { lookups += 1; return { outcome: 'found', matches: [] }; } };
  const entry = { id: 'koha:test-robots', platform: 'koha', country: 'US', name: 'Blocked Robots PL', baseUrl: 'https://blocked.example.org' };
  const robotsBlocked = await verifyLibrary(entry, {
    lookup,
    robots: { check: async () => ({ allowed: false, delayMs: 0 }) },
    usBooks,
    indiaLists,
    gapMs: 0,
  });
  assert.equal(robotsBlocked.verdict, 'FAIL');
  assert.equal(robotsBlocked.reason, 'robots_disallowed');
  assert.equal(robotsBlocked.checked, 0);
  assert.equal(lookups, 0);

  const egEntry = {
    id: 'egranthalaya:empty-test', platform: 'egranthalaya', country: 'IN', region: 'Uttar Pradesh',
    name: 'Empty District Library', baseUrl: 'https://eg4.nic.in',
    egranthalayaCluster: 'UPPUBLIC', egranthalayaLibraryCode: 'EMPTY01',
  };
  const stage0Empty = await verifyLibrary(egEntry, {
    lookup,
    robots: { check: async () => ({ allowed: true, delayMs: 0 }) },
    usBooks,
    indiaLists,
    gapMs: 0,
    fetchStage0: async () => '<table id="GridView_MyLibStat"><tr><th>Titles</th></tr><tr><td>0</td></tr></table>',
  });
  assert.equal(stage0Empty.verdict, 'FAIL');
  assert.equal(stage0Empty.reason, 'empty_catalog_stage0');
  assert.equal(stage0Empty.stage0Titles, 0);
  assert.equal(stage0Empty.checked, 0);
  assert.equal(lookups, 0);
});

test('verifyLibrary early-stops PASS at 5 finds, enforces US author rate >= 0.8 and RTT bounds excluding pacing gap, and never leaks book data for no-store libraries', async () => {
  const bcEntry = { id: 'bc:sfpl', platform: 'bc', country: 'US', name: 'San Francisco Public Library', baseUrl: 'https://sfpl.bibliocommons.com' };
  let clock = 10_000;
  const now = () => clock;
  const wait = async ms => { clock += ms; };
  const allowRobots = { check: async () => ({ allowed: true, delayMs: 0 }) };

  const goodLookup = {
    lookupBook: async ({ book }) => {
      clock += 400; // 400 ms catalog RTT (pacing gap of 20000 ms must NOT inflate RTT)
      return { outcome: 'found', matches: [{ title: book.title, author: book.authors[0] }] };
    },
  };
  const pass = await verifyLibrary(bcEntry, {
    lookup: goodLookup, robots: allowRobots, usBooks, indiaLists,
    gapMs: 20_000, now, wait,
  });
  assert.equal(pass.verdict, 'PASS');
  assert.equal(pass.reason, 'ok');
  assert.equal(pass.checked, 5);
  assert.equal(pass.found, 5);
  assert.equal(pass.medianRttMs, 400, 'pacing gap excluded from catalog RTT');
  assert.equal(pass.firstRowAuthorRate, 1);
  assert.equal(pass.storeAnswers, false);
  // Strict no-store guarantee: zero book-level fields in report
  assert.equal(Object.hasOwn(pass, 'books'), false);
  assert.equal(Object.hasOwn(pass, 'matches'), false);
  assert.equal(JSON.stringify(pass).includes('Mockingbird'), false);

  // Author rate < 0.8 fails US gate
  let idx = 0;
  const badAuthorLookup = {
    lookupBook: async ({ book }) => {
      idx += 1;
      clock += 200;
      return { outcome: 'found', matches: [{ title: book.title, author: idx <= 3 ? book.authors[0] : 'Unrelated Person' }] };
    },
  };
  const lowAuthor = await verifyLibrary(bcEntry, {
    lookup: badAuthorLookup, robots: allowRobots, usBooks, indiaLists,
    gapMs: 0, now, wait,
  });
  assert.equal(lowAuthor.verdict, 'FAIL');
  assert.equal(lowAuthor.reason, 'author_precision_below_threshold');
  assert.equal(lowAuthor.firstRowAuthorRate, 0.6);
});

test('verifyLibrary early-stops FAIL on 1 block, 3 consecutive failures, and 0/15 misses', async () => {
  const entry = { id: 'tlc:test-lib', platform: 'tlc', country: 'US', name: 'Test TLC Library', baseUrl: 'https://test.tlcdelivers.com' };
  const allowRobots = { check: async () => ({ allowed: true, delayMs: 0 }) };

  // 1 block
  const blocked = await verifyLibrary(entry, {
    lookup: { lookupBook: async () => ({ outcome: 'couldnt_check', reason: 'blocked' }) },
    robots: allowRobots, usBooks, indiaLists, gapMs: 0,
  });
  assert.equal(blocked.verdict, 'FAIL');
  assert.equal(blocked.reason, 'blocked_or_waf');
  assert.equal(blocked.checked, 1);

  // 3 consecutive failures
  const failures = await verifyLibrary(entry, {
    lookup: { lookupBook: async () => ({ outcome: 'couldnt_check', reason: 'unavailable' }) },
    robots: allowRobots, usBooks, indiaLists, gapMs: 0,
  });
  assert.equal(failures.verdict, 'FAIL');
  assert.equal(failures.reason, 'consecutive_failures');
  assert.equal(failures.checked, 3);

  // 0/15 misses
  const misses = await verifyLibrary(entry, {
    lookup: { lookupBook: async () => ({ outcome: 'not_found' }) },
    robots: allowRobots, usBooks, indiaLists, gapMs: 0,
  });
  assert.equal(misses.verdict, 'FAIL');
  assert.equal(misses.reason, 'zero_of_15_misses');
  assert.equal(misses.checked, 15);
  assert.equal(misses.found, 0);
});
