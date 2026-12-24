import test from 'node:test';
import assert from 'node:assert/strict';
import { getLocalPoolCount, popularLocalFallback, searchLocalBooks } from './localBooksIndex.js';
import { analyzeBookQuery } from './bookQuery.js';

test('localBooksIndex loads verified shared repository pools cleanly', () => {
  const count = getLocalPoolCount();
  assert.ok(count >= 150, `expected >= 150 verified pool books, got ${count}`);
});

test('localBooksIndex recovers typos, fused initials, and Indian phonetics instantly', () => {
  const wings = searchLocalBooks(analyzeBookQuery('wngs of fire'));
  assert.ok(wings.some(b => /wings of fire/i.test(b.title)), 'wngs of fire should find Wings of Fire');

  const kalam = searchLocalBooks(analyzeBookQuery('apj kalam'));
  assert.ok(kalam.some(b => /kalam/i.test(b.authors.join(' '))), 'apj kalam should find Kalam books');

  const ponniyin = searchLocalBooks(analyzeBookQuery('poniyin selvan'));
  assert.ok(ponniyin.some(b => /ponniyin selvan/i.test(b.title)), 'poniyin selvan should find Ponniyin Selvan');

  const atomic = searchLocalBooks(analyzeBookQuery('atomic habbits'));
  assert.ok(atomic.some(b => /atomic habits/i.test(b.title)), 'atomic habbits should find Atomic Habits');

  const fallback = popularLocalFallback({ limit: 12 });
  assert.equal(fallback.length, 12);
});
