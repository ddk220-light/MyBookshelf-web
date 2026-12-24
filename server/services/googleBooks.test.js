import test from 'node:test';
import assert from 'node:assert/strict';
import { bookFromVolume, buildGoogleBooksStructuredUrl, resetGoogleBooksCoolOff, searchGoogleBooksStructured } from './googleBooks.js';

test('buildGoogleBooksStructuredUrl builds intitle, inauthor, subject, isbn, and langRestrict cleanly', () => {
  const url = buildGoogleBooksStructuredUrl({
    title: 'Concepts of Physics',
    author: 'H. C. Verma',
    subject: 'Physics',
    language: 'hin',
    max: 25,
    offset: 10,
  });
  assert.ok(url);
  const parsed = new URL(url);
  assert.equal(parsed.origin + parsed.pathname, 'https://www.googleapis.com/books/v1/volumes');
  assert.equal(parsed.searchParams.get('q'), 'intitle:Concepts of Physics+inauthor:H. C. Verma+subject:Physics');
  assert.equal(parsed.searchParams.get('langRestrict'), 'hi');
  assert.equal(parsed.searchParams.get('maxResults'), '25');
  assert.equal(parsed.searchParams.get('startIndex'), '10');

  const tamilUrl = new URL(buildGoogleBooksStructuredUrl({ query: 'பொன்னியின் செல்வன்', language: 'ta' }));
  assert.equal(tamilUrl.searchParams.get('langRestrict'), 'ta');
  assert.equal(tamilUrl.searchParams.get('q'), 'பொன்னியின் செல்வன்');

  const thaiUrl = new URL(buildGoogleBooksStructuredUrl({ query: 'ไวลด์ไฟร์', language: 'tha' }));
  assert.equal(thaiUrl.searchParams.get('langRestrict'), 'th');

  const isbnUrl = new URL(buildGoogleBooksStructuredUrl({ isbn: '9788173711466' }));
  assert.equal(isbnUrl.searchParams.get('q'), 'isbn:9788173711466');

  assert.equal(buildGoogleBooksStructuredUrl({}), null);
});

test('bookFromVolume maps cross-script Devanagari, Tamil, and Thai volumes with ISO-639-2 language codes', () => {
  const dev = bookFromVolume({
    id: 'dev-1',
    volumeInfo: {
      title: 'संशोधन पद्धती',
      subtitle: 'एक परिचय',
      authors: ['डॉ. प्रदीप आगलावे'],
      language: 'hi',
      publishedDate: '2020-01-01',
      industryIdentifiers: [{ type: 'ISBN_13', identifier: '9789350000001' }],
      imageLinks: { thumbnail: 'http://books.google.com/thumb.jpg' },
    },
  });
  assert.equal(dev.source, 'googlebooks');
  assert.equal(dev.title, 'संशोधन पद्धती: एक परिचय');
  assert.equal(dev.subtitle, 'एक परिचय');
  assert.deepEqual(dev.authors, ['डॉ. प्रदीप आगलावे']);
  assert.equal(dev.author, 'डॉ. प्रदीप आगलावे');
  assert.equal(dev.language, 'hin');
  assert.deepEqual(dev.languages, ['hin']);
  assert.equal(dev.isbn, '9789350000001');
  assert.equal(dev.cover_image_url, 'https://books.google.com/thumb.jpg');

  const tam = bookFromVolume({
    id: 'tam-1',
    volumeInfo: { title: 'பொன்னியின் செல்வன்', subtitle: 'பொன்னியின் செல்வன்', authors: ['கல்கி'], language: 'ta' },
  });
  assert.equal(tam.title, 'பொன்னியின் செல்வன்');
  assert.equal(tam.language, 'tam');

  const tha = bookFromVolume({
    id: 'tha-1',
    volumeInfo: { title: 'ไวลด์ไฟร์', authors: ['Hannah Grace'], language: 'th' },
  });
  assert.equal(tha.language, 'tha');
  assert.deepEqual(tha.languages, ['tha']);

  const unknownLang = bookFromVolume({
    id: 'unk-1',
    volumeInfo: { title: 'Some Book', authors: ['Author'], language: 'zz' },
  });
  assert.equal(unknownLang.language, undefined);
  assert.equal(unknownLang.languages, undefined);
});

test('searchGoogleBooksStructured skips network on empty input', async () => {
  resetGoogleBooksCoolOff();
  assert.deepEqual(await searchGoogleBooksStructured({}), []);
});
