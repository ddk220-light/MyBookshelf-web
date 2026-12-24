import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeBookQuery, expandInitials, indicPhoneticKey, normalizeLanguageCode } from './bookQuery.js';

test('indicPhoneticKey folds common South-Asian Romanization differences', () => {
  assert.equal(indicPhoneticKey('chinamalai'), indicPhoneticKey('chinnamalai'));
  assert.equal(indicPhoneticKey('aggarwal'), indicPhoneticKey('agarwal'));
  assert.equal(indicPhoneticKey('subramaniya'), indicPhoneticKey('subramania'));
  assert.equal(indicPhoneticKey('siva'), indicPhoneticKey('shiva'));
  assert.equal(indicPhoneticKey('kosh'), indicPhoneticKey('kosa'));
  assert.equal(indicPhoneticKey('brajbhasha'), indicPhoneticKey('brajabhasha'));
  assert.equal(indicPhoneticKey('krishna'), indicPhoneticKey('krushna'));
  assert.equal(indicPhoneticKey('yoge'), indicPhoneticKey('yog'));
  assert.equal(indicPhoneticKey('youg'), indicPhoneticKey('yog'));
});

test('expandInitials handles fused and dotted initials without breaking normal short words', () => {
  assert.deepEqual(expandInitials('Hc verma'), { text: 'H. C. Verma', changed: true, likelyAuthor: true });
  assert.deepEqual(expandInitials('Rd sharma'), { text: 'R. D. Sharma', changed: true, likelyAuthor: true });
  assert.deepEqual(expandInitials('Rs aggarwal'), { text: 'R. S. Aggarwal', changed: true, likelyAuthor: true });
  assert.deepEqual(expandInitials('AC Kapur'), { text: 'A. C. Kapur', changed: true, likelyAuthor: true });
  assert.deepEqual(expandInitials('bm hegde'), { text: 'B. M. Hegde', changed: true, likelyAuthor: true });
  assert.deepEqual(expandInitials('R.D.Sharma'), { text: 'R. D. Sharma', changed: true, likelyAuthor: true });
  assert.equal(expandInitials('Stand by me').changed, false);
  assert.equal(expandInitials('my life').changed, false);
  assert.equal(expandInitials('MBA NOTES').changed, false);
});

test('analyzeBookQuery splits "<title> by <author>" without breaking real titles', () => {
  const veer = analyzeBookQuery('veer surendra sai by nabin kumar sahu');
  assert.deepEqual(veer.bySplit, { title: 'veer surendra sai', author: 'nabin kumar sahu' });
  assert.equal(veer.authorText, 'nabin kumar sahu');

  const paschima = analyzeBookQuery('Paschima odishara adibasi lokasahitya by Mahendra Kumar Mishra');
  assert.equal(paschima.bySplit?.author, 'Mahendra Kumar Mishra');

  const sita = analyzeBookQuery('sita prema tarangini pdf by balabhadra ji');
  assert.equal(sita.bySplit?.author, 'balabhadra ji');
  assert.ok(!sita.coreWords.includes('pdf'));

  assert.equal(analyzeBookQuery('Stand by me').bySplit, null);
});

test('analyzeBookQuery extracts soft qualifiers, language hints, scripts, and sub-phrases', () => {
  const physics = analyzeBookQuery('hc verma class 11 physics');
  assert.equal(physics.levelHint, 11);
  assert.equal(physics.initialsExpanded, true);
  assert.ok(!physics.coreWords.includes('class'));
  assert.ok(!physics.coreWords.includes('11'));

  const assamese = analyzeBookQuery('Assamese literature hem barua');
  assert.ok(assamese.subPhrases.includes('hem barua'));
  assert.ok(assamese.subPhrases.includes('assamese literature'));

  const marathi = analyzeBookQuery('संशोधन पद्धती');
  assert.equal(marathi.nonLatin, true);
  assert.ok(marathi.scripts.includes('Devanagari'));

  const thai = analyzeBookQuery('คอลลีน ฮูเวอร์');
  assert.equal(thai.nonLatin, true);
  assert.ok(thai.scripts.includes('Thai'));

  const ross = analyzeBookQuery('ross and wilson anatomy and physiology 14 th edition');
  assert.ok(ross.coreWords.includes('anatomy'));
  assert.ok(!ross.coreWords.includes('edition'));

  // Bare language words stay normal title/subject searches (never bury "Kannada" / "English" textbooks).
  const kannada = analyzeBookQuery('Kannada');
  assert.equal(kannada.isLanguageQuery, false);
  const booksInKannada = analyzeBookQuery('books in Kannada');
  assert.equal(booksInKannada.isLanguageQuery, true);
  assert.equal(booksInKannada.languageHint, 'kan');

  const structured = analyzeBookQuery({ author: 'Verma', subject: 'Physics', language: 'eng' });
  assert.equal(structured.hasExplicitFilters, true);
  assert.equal(structured.explicitLanguage, 'eng');
  assert.equal(normalizeLanguageCode('Tamil'), 'tam');
  assert.equal(normalizeLanguageCode('hi'), 'hin');
});

test('analyzeBookQuery handles mixed Latin+Thai, citations, possessives, and non-Latin language hints', () => {
  const mixed1 = analyzeBookQuery('ugly love รัก...ร้าย');
  assert.ok(mixed1.subPhrases.some(p => /ugly love/i.test(p)));
  assert.equal(mixed1.languageHint, 'tha');

  const mixed2 = analyzeBookQuery('พราวbridgerton');
  assert.ok(mixed2.subPhrases.some(p => /bridgerton/i.test(p)));

  const cite = analyzeBookQuery('Donald F Kuratko, “Entrepreneurship – Theory, Process and Practice” 9th Edition, Cenage Learning');
  assert.equal(cite.authorText, 'Donald F Kuratko');
  assert.ok(cite.coreWords.includes('entrepreneurship'));
  assert.ok(!cite.coreWords.includes('cenage'));

  const poss = analyzeBookQuery("Bamandev Chakraborty's Ucchatara Bangla Byakaran");
  assert.ok(poss.coreWords.includes('chakraborty'));
  assert.ok(!poss.coreWords.includes('chakrabortys'));
  assert.ok(poss.subPhrases.includes('Ucchatara Bangla Byakaran'));

  const kalki = analyzeBookQuery("Kalki's Parthiban kanavu =");
  assert.ok(kalki.subPhrases.includes('Parthiban kanavu'));

  const gulliver = analyzeBookQuery("Gulliver's Travels");
  assert.ok(!gulliver.subPhrases.includes('Travels'));

  assert.equal(analyzeBookQuery('கல்கி பொன்னியின்').languageHint, 'tam');
  assert.equal(analyzeBookQuery('રાવણ').languageHint, 'guj');
});
