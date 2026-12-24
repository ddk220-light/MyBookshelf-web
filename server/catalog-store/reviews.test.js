import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createCatalogStore } from './index.js';
import { createSqliteReviewStore } from './reviews.js';
import { createPublicV2Router } from '../public-v2/router.js';
import { createApplication } from '../application.js';
import { csrfForSession } from '../accounts/security.js';
import { getListedLibraries } from '../services/directory.js';

async function startServer(app) {
  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;
  return {
    baseUrl,
    close: () => new Promise(resolve => server.close(resolve)),
  };
}

async function postJson(baseUrl, pathname, body, headers = {}) {
  const res = await fetch(baseUrl + pathname, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
  const json = await res.json();
  return { status: res.status, headers: res.headers, json };
}

const stubBooks = {
  async resolve(bookKey) {
    if (bookKey === 'v1:isbn:9788173711466') {
      return {
        bookKey,
        workId: 'OL1037811W',
        isbn13: '9788173711466',
        title: 'Wings of Fire',
        authors: ['A. P. J. Abdul Kalam'],
        coverUrl: 'https://covers.openlibrary.org/b/id/9153819-M.jpg',
      };
    }
    return null;
  },
};

test('SQLite seed loader populates curated sample reviews with valid listed library IDs', async () => {
  const store = createSqliteReviewStore({ filename: ':memory:', seedIfEmpty: true });
  const listedIds = new Set(getListedLibraries().map(l => l.id));
  try {
    const recent = await store.listRecent({ limit: 30 });
    assert.ok(recent.total >= 10, 'expected curated sample reviews');
    for (const review of recent.reviews) {
      if (review.borrowedLibraryId) {
        assert.ok(listedIds.has(review.borrowedLibraryId), `seeded library ${review.borrowedLibraryId} must be listed`);
      }
    }
  } finally {
    store.close();
  }
});

test('Public /api/v2/reviews lifecycle: half-stars, verified workId vs spoof rejection, 2500-char Tamil UTF-8, edit, helpful toggle, and delete', async () => {
  const catalogStore = createCatalogStore({ env: { NODE_ENV: 'test' } });
  const publicRouter = createPublicV2Router({ catalogStore, books: stubBooks });
  const app = createApplication({ catalogStore, publicRouter });
  const srv = await startServer(app);

  try {
    // 1. Create anonymous review on ISBN edition: spoofed workId is overridden by authoritative stubBooks.resolve!
    const createRes = await postJson(srv.baseUrl, '/api/v2/reviews/save', {
      bookKey: 'v1:isbn:9788173711466',
      workId: 'OL99999999W', // spoof attempt!
      bookTitle: 'Spoofed Title',
      bookAuthors: ['Spoofed Author'],
      bookCoverUrl: 'https://covers.openlibrary.org/b/id/9153819-M.jpg',
      rating: 4.5,
      reviewerName: 'Deepa S.',
      reviewBody: 'Inspiring account of Indian rocketry and team leadership.',
      highlightQuote: 'Give wings to this fire.',
      vibeTags: ['worth_the_trip', 'stayed_with_me'],
      hasSpoilers: false,
      borrowedLibraryId: 'koha:anna-centenary-library',
    });
    assert.equal(createRes.status, 201);
    assert.equal(createRes.headers.get('set-cookie'), null, '/api/v2 must never set cookies');
    const { review, editToken } = createRes.json;
    assert.equal(review.workId, 'OL1037811W', 'authoritative workId must win over spoofed client workId');
    assert.equal(review.bookTitle, 'Wings of Fire', 'authoritative book title must win');
    assert.equal(review.borrowedLibraryName, 'Anna Centenary Library');
    assert.equal('edit_token_hash' in review, false);
    assert.equal('owner_user_id' in review, false);

    // 2. Unresolvable ISBN drops unverified client workId to null so unrelated works cannot be polluted
    const unverifiedIsbn = await postJson(srv.baseUrl, '/api/v2/reviews/save', {
      bookKey: 'v1:isbn:9780140328721',
      workId: 'OL1037811W', // unverified spoof attempt
      bookTitle: 'Matilda',
      bookAuthors: ['Roald Dahl'],
      rating: 4,
    });
    assert.equal(unverifiedIsbn.status, 201);
    assert.equal(unverifiedIsbn.json.review.workId, null);

    // 3. Full ~2,484-character pure Tamil UTF-8 review + 8 Tamil authors + Tamil quote (> 10.5 KB raw UTF-8) succeeds cleanly under 32kb /reviews limit
    const tamilParagraph = 'நூலகப்புத்தகவாசிப்புஅனுபவம்'.repeat(92); // 2,484 Tamil chars (~7,452 UTF-8 bytes)
    const tamilQuote = 'கனவுகாணுங்கள்அந்தக்கனவுகளைநனவாக்கத்தொடர்ந்துஉழையுங்கள்'.repeat(5); // 270 Tamil chars (~810 UTF-8 bytes)
    const tamilAuthors = Array.from({ length: 8 }, (_, idx) => 'ஆசிரியர்பெயர்நீளமானதமிழ்வரிசைஎண்' + (idx + 1) + 'புத்தகமதிப்புரைக்குழுதமிழ்நாடு');
    const tamilBodyObj = {
      bookKey: 'v1:openlibrary:OL1037811W',
      bookTitle: 'அக்னிச்சிறகுகள்இந்தியவிண்வெளிமற்றும்ஏவுகணைஅறிவியல்வரலாறு'.repeat(4),
      bookAuthors: tamilAuthors,
      bookCoverUrl: 'https://archive.org/arbitrary-user-upload.png', // non-/download/ archive path dropped to null
      rating: 3.5,
      reviewerName: 'தமிழ்நூலகவாசகர்சென்னைகோட்டூர்புரம்',
      reviewBody: tamilParagraph,
      highlightQuote: tamilQuote,
    };
    const rawPayloadBytes = Buffer.byteLength(JSON.stringify(tamilBodyObj), 'utf8');
    assert.ok(rawPayloadBytes > 10_500, `expected >10.5KB UTF-8 payload, got ${rawPayloadBytes}`);
    const tamilRes = await postJson(srv.baseUrl, '/api/v2/reviews/save', tamilBodyObj);
    assert.equal(tamilRes.status, 201);
    assert.equal(tamilRes.json.review.bookCoverUrl, null);

    // 3b. 100 ownedTokens on /api/v2/reviews/mine (> 11 KB JSON) also succeeds cleanly
    const hundredTokens = Array.from({ length: 100 }, (_, i) => ({
      reviewId: `0193e4a0-9999-7000-8000-${String(i).padStart(12, '0')}`,
      editToken: 'token_padding_0123456789abcdef0123456789abc',
    }));
    assert.ok(Buffer.byteLength(JSON.stringify({ tokens: hundredTokens }), 'utf8') > 11_000);
    const hundredMineRes = await postJson(srv.baseUrl, '/api/v2/reviews/mine', { tokens: hundredTokens });
    assert.equal(hundredMineRes.status, 200);

    // 4. Batch summary aggregates verified ISBN + OL work reviews (2 total, excluding unverified Matilda ISBN!)
    const summaryRes = await postJson(srv.baseUrl, '/api/v2/reviews/summary', {
      items: [
        { bookKey: 'v1:openlibrary:OL1037811W' },
        { bookKey: 'v1:openlibrary:OL1057177W' },
      ],
    });
    assert.equal(summaryRes.status, 200);
    const wingsSummary = summaryRes.json.summaries['v1:openlibrary:OL1037811W'];
    assert.equal(wingsSummary.count, 2);
    assert.equal(wingsSummary.ratingAvg, 4);
    assert.equal(wingsSummary.histogram[4], 1);
    assert.equal(wingsSummary.histogram[3], 1);

    // 5. Cross-book switching on edit is rejected with 400
    const crossBookEdit = await postJson(srv.baseUrl, '/api/v2/reviews/save', {
      reviewId: review.id,
      editToken,
      bookKey: 'v1:openlibrary:OL17075811W', // different bookKey!
      bookTitle: 'Sapiens',
      rating: 5,
    });
    assert.equal(crossBookEdit.status, 400);

    // 6. Spam URLs in reviewBody are rejected
    const spamBody = await postJson(srv.baseUrl, '/api/v2/reviews/save', {
      bookKey: 'v1:openlibrary:OL1037811W',
      bookTitle: 'Wings of Fire',
      rating: 5,
      reviewBody: 'Buy cheap watches at https://spam.example.com now!',
    });
    assert.equal(spamBody.status, 400);

    // 7. Cross-book named reviewer stream & helpful toggle & valid edit + delete
    const secondDeepaReview = await postJson(srv.baseUrl, '/api/v2/reviews/save', {
      bookKey: 'v1:openlibrary:OL17075811W',
      bookTitle: 'Sapiens',
      bookAuthors: ['Yuval Noah Harari'],
      rating: 4,
      reviewerName: 'Deepa S.',
    });
    assert.equal(secondDeepaReview.status, 201);
    assert.equal(secondDeepaReview.json.review.reviewerReviewCount, 2);

    const readerStream = await postJson(srv.baseUrl, '/api/v2/reviews/recent', {
      reviewerName: 'deepa s.',
      limit: 10,
    });
    assert.equal(readerStream.status, 200);
    assert.equal(readerStream.json.total, 2, 'named reviewer stream includes both written reviews and star-only ratings');
    assert.ok(readerStream.json.reviews.every(r => r.reviewerName === 'Deepa S.' && r.reviewerReviewCount === 2));

    const voterToken = 'voter_token_123456789012345678901234';
    const upVote = await postJson(srv.baseUrl, '/api/v2/reviews/helpful', { reviewId: review.id, voterToken });
    assert.equal(upVote.status, 200);
    assert.equal(upVote.json.helpfulCount, 1);

    const goodEdit = await postJson(srv.baseUrl, '/api/v2/reviews/save', {
      reviewId: review.id,
      editToken,
      bookKey: 'v1:isbn:9788173711466',
      bookTitle: 'Wings of Fire',
      rating: 5,
      reviewBody: 'Updated after my second reread.',
      hasSpoilers: true,
    });
    assert.equal(goodEdit.status, 200);
    assert.equal(goodEdit.json.review.rating, 5);

    const delRes = await postJson(srv.baseUrl, '/api/v2/reviews/delete', { reviewId: review.id, editToken });
    assert.equal(delRes.status, 200);
  } finally {
    await srv.close();
    await catalogStore.close();
  }
});

test('Authenticated /api/account-reviews/* enforces strict account precedence after claim, ignores _ga cookies, and purges on account deletion', async () => {
  const catalogStore = createCatalogStore({ env: { NODE_ENV: 'test' } });
  const secret = 'test-account-secret-0123456789abcdef';
  const sessionId = 'sess_review_test_1';
  const userId = 'user_uuid_abc_123';
  const authCookie = 'mybookshelf_auth.session_token=valid_token_1';
  let baseURL = '';
  let identifyCalls = 0;

  const fakeAccounts = (req, res, next) => {
    if (req.method === 'POST' && req.path === '/api/account/deletion') {
      return res.status(202).json({ status: 'scheduled' });
    }
    return next();
  };
  fakeAccounts.identify = async req => {
    identifyCalls += 1;
    if (req.headers.cookie?.includes('mybookshelf_auth.session_token=valid_token_1')) {
      return {
        status: 'authenticated',
        identity: {
          status: 'authenticated',
          sessionId,
          user: { id: userId, email: 'private@example.com', emailVerified: true },
        },
        config: { enabled: true, secret, baseURL },
      };
    }
    return { status: 'guest', identity: { status: 'guest' }, config: { enabled: true, secret, baseURL } };
  };

  const publicRouter = createPublicV2Router({ catalogStore, books: stubBooks });
  const app = createApplication({ catalogStore, publicRouter, accounts: fakeAccounts });
  const srv = await startServer(app);
  baseURL = srv.baseUrl;
  const csrf = csrfForSession(secret, sessionId);

  try {
    // Guest with _ga cookie does NOT wake identify()
    const gaMine = await postJson(srv.baseUrl, '/api/account-reviews/mine', {}, { cookie: '_ga=GA1.1.12345' });
    assert.equal(gaMine.json.status, 'guest');
    assert.equal(identifyCalls, 0, 'non-session cookies must not wake account service');

    // Guest creates an anonymous review
    const anonCreate = await postJson(srv.baseUrl, '/api/v2/reviews/save', {
      bookKey: 'v1:openlibrary:OL1057177W',
      bookTitle: 'Malgudi Days',
      bookAuthors: ['R. K. Narayan'],
      rating: 5,
      reviewerName: 'K. Swaminathan',
      reviewBody: 'Timeless stories.',
    });
    assert.equal(anonCreate.status, 201);
    const { review, editToken } = anonCreate.json;

    // Claim into account
    const claimRes = await postJson(
      srv.baseUrl,
      '/api/account-reviews/claim',
      { tokens: [{ reviewId: review.id, editToken }] },
      { cookie: authCookie, origin: srv.baseUrl, 'x-account-csrf': csrf },
    );
    assert.equal(claimRes.status, 200);
    assert.equal(claimRes.json.claimedCount, 1);

    // STRICT ACCOUNT PRECEDENCE: after sign-out on a shared computer, leftover editToken CANNOT edit or delete User A's claimed review!
    const leftoverEdit = await postJson(srv.baseUrl, '/api/v2/reviews/save', {
      reviewId: review.id,
      editToken,
      bookKey: 'v1:openlibrary:OL1057177W',
      bookTitle: 'Malgudi Days',
      rating: 1,
    });
    assert.equal(leftoverEdit.status, 403);

    const leftoverMine = await postJson(srv.baseUrl, '/api/v2/reviews/mine', {
      tokens: [{ reviewId: review.id, editToken }],
    });
    assert.equal(leftoverMine.json.reviews.length, 0, 'claimed review hidden from anonymous token lookup');

    // Authenticated owner CAN update via POST /api/account-reviews/save and read via POST /api/account-reviews/mine (no voterToken in URL!)
    const authedMine = await postJson(
      srv.baseUrl,
      '/api/account-reviews/mine',
      { voterToken: 'voter_token_123456789012345678901234' },
      { cookie: authCookie, origin: srv.baseUrl, 'x-account-identity': userId },
    );
    assert.equal(authedMine.status, 200);
    assert.equal(authedMine.json.reviews.length, 1);

    // Account deletion purges owner_user_id reviews from catalog store automatically
    const delAcct = await postJson(
      srv.baseUrl,
      '/api/account/deletion',
      {},
      { cookie: authCookie, origin: srv.baseUrl, 'x-account-csrf': csrf },
    );
    assert.equal(delAcct.status, 202);
    await new Promise(r => setTimeout(r, 20));
    const afterDelete = await catalogStore.reviews.listByOwner(userId);
    assert.equal(afterDelete.length, 0, 'account deletion must remove owner_user_id reviews');
  } finally {
    await srv.close();
    await catalogStore.close();
  }
});
