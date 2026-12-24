// Library links in the one-shelf app (plan Phase 12, 8.2): /select/<slug> and
// the public guide pages choose the library without asking, then open the
// shelf (or the shared book). The guide's own search box is used from the
// built static page, so the form the public site publishes is the one tested.
import { expect, test } from '@playwright/test';
import { BOOK, LINKED_LIBRARY, installPublicV2Fixture } from './public-v2-fixture.js';

const key = 'mybookshelf.anonymous-web.v1';
const pilots = [
  ['koha:anna-centenary-library', 'Anna Centenary Library', 'Chennai', 'anna-centenary-library'],
  ['koha:kalaignar-centenary-library', 'Kalaignar Centenary Library', 'Madurai', 'kalaignar-centenary-library'],
  ['koha:ernakulam-public-library', 'Ernakulam Public Library', 'Kochi', 'ernakulam-public-library'],
  ['vpl:visakhapatnam-public-library', 'Visakhapatnam Public Library', 'Visakhapatnam', 'visakhapatnam-public-library'],
].map(([id, name, city, slug]) => ({ ...LINKED_LIBRARY, id, name, city, selectionPath: '/select/' + slug }));
const oldLibrary = { ...LINKED_LIBRARY, id: 'koha:previous', name: 'Previously chosen library' };
const savedBook = { ...BOOK, source: 'direct', viewedAt: '2026-10-27T00:00:00.000Z' };
const chosen = page => page.evaluate(key => JSON.parse(localStorage.getItem(key) || '{}').selectedLibraryId ?? null, key);

async function fixture(page, remember = false) {
  const result = await installPublicV2Fixture(page);
  await page.route('**/api/account/capabilities', route => route.fulfill({ json: { email: true, google: false, apple: false, canonicalOrigin: 'http://127.0.0.1:4173' } }));
  await page.route('**/api/v2/holdings/**', route => route.fulfill({ json: { answers: {} } }));
  await page.route('**/api/v2/libraries/*', async route => {
    const endpoint = new URL(route.request().url()).pathname;
    const body = route.request().postDataJSON();
    if (!endpoint.endsWith('/resolve') && !endpoint.endsWith('/resolve-link')) return route.fallback();
    const library = [oldLibrary, ...pilots].find(row => endpoint.endsWith('/resolve-link') ? row.selectionPath === `/select/${body.slug}` : row.id === body.libraryId);
    return route.fulfill(library ? { json: { library } } : { status: 404, json: { error: { code: 'LIBRARY_NOT_FOUND' } } });
  });
  if (remember) await page.addInitScript(({ key, id, book }) => {
    if (!localStorage.getItem(key)) localStorage.setItem(key, JSON.stringify({ version: 1, selectedLibraryId: id, recentBooks: [book], savedBooks: [book] }));
  }, { key, id: oldLibrary.id, book: savedBook });
  return result;
}

// The search box on a library page (tools/seo/shelf-pages.mjs searchBox). The
// catalogue is never asked here: the marking request is answered by the test.
const marksReply = (lines) => ({ status: 200, contentType: 'application/x-ndjson; charset=utf-8', body: lines.map(line => JSON.stringify(line) + '\n').join('') });
const FOUND = [{ type: 'mark', bookKey: BOOK.bookKey, answer: 'found' }, { type: 'done', unchecked: [], notFound: [], couldntCheck: [] }];
async function marks(page, lines = FOUND) {
  const asked = [];
  await page.route('**/api/v2/holdings/search', route => { asked.push(route.request().postDataJSON()); return route.fulfill(marksReply(lines)); });
  return asked;
}
const searchesOf = calls => calls.filter(call => call.endpoint === '/books/search').map(call => call.body.query);

test('a guide page’s search box chooses its library, runs the search once and says what the library has; the text is never sent in an address', async ({ page }) => {
  const { calls } = await fixture(page, true);
  const asked = await marks(page);
  const addresses = [];
  page.on('request', request => addresses.push(request.url()));
  await page.goto('/libraries/anna-centenary-library');
  // The old button is gone: the form is the way in.
  await expect(page.getByRole('link', { name: 'Find a book to check here →' })).toHaveCount(0);
  const form = page.getByRole('search');
  await expect(form).toHaveAttribute('action', '/select/anna-centenary-library');
  await expect(form).toHaveAttribute('method', 'get');
  const box = page.getByLabel('Does this library have your book?');
  await expect(box).toHaveAttribute('name', 'find');
  await expect(box).toHaveAttribute('placeholder', 'Book title, author or ISBN');
  await expect(form).toContainText('Free, no sign-up. MyBookshelf is independent of the library.');
  await box.fill('  wings of   fire ');
  await page.getByRole('button', { name: 'Check this library' }).click();
  await expect(page).toHaveURL(/\/\/[^/]+\/$/);
  await expect(page.getByRole('searchbox', { name: 'Search for a book' })).toHaveValue('wings of fire');
  // The results take the place of the shelf's library row; the verdict names the library.
  await expect(page.locator('.results-verdict')).toContainText('Anna Centenary Library has 1 of these books.');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(await chosen(page)).toBe(pilots[0].id);
  expect(searchesOf(calls)).toEqual(['wings of fire']);
  expect(asked).toHaveLength(1);
  expect(asked[0]).toMatchObject({ libraryId: pilots[0].id, query: 'wings of fire' });
  // No request line ever held the typed text (what follows "#" is not sent), and nothing the browser keeps does.
  expect(addresses.filter(address => /wings|find=/i.test(address.split('#')[0]))).toEqual([]);
  expect(await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }, history.state, location.href]))).not.toMatch(/wings/i);
  // One press of Back returns to the library page.
  await page.goBack();
  await expect(page).toHaveURL(/\/libraries\/anna-centenary-library$/);
  await page.goForward();
  await expect(page).toHaveURL(/\/\/[^/]+\/$/);
  // The saved shelf is untouched, and the library survives reload.
  await page.reload();
  await expect(page.getByRole('searchbox', { name: 'Search for a book' })).toBeVisible();
  expect(await chosen(page)).toBe(pilots[0].id);
  expect(await page.evaluate(key => JSON.parse(localStorage.getItem(key)).savedBooks.length, key)).toBe(1);
});

test('the box is on the first screen of a 360x640 phone, right under the heading, on an India and a US page', async ({ page }) => {
  await fixture(page);
  await page.setViewportSize({ width: 360, height: 640 });
  // The third has one of the longest names: its heading is set smaller on phones so the box still fits.
  for (const path of ['/libraries/anna-centenary-library', '/libraries/oakland-public-library', '/libraries/1905-govt-jawaharlal-nehru-smrati-college-shujalpur-dist-shajapur-library-vikram']) {
    await page.goto(path);
    const button = await page.getByRole('button', { name: 'Check this library' }).boundingBox();
    const note = await page.locator('#page-search-note').boundingBox();
    const heading = await page.getByRole('heading', { level: 1 }).boundingBox();
    const lede = await page.locator('.lede').first().boundingBox();
    expect(button.y + button.height, path).toBeLessThanOrEqual(640);
    // The helper line too, except under the longest names, where the field and button still fit.
    if (!path.includes('1905-govt')) expect(note.y + note.height, path).toBeLessThanOrEqual(640);
    expect(heading.y + heading.height, path).toBeLessThanOrEqual(button.y);
    expect(lede.y, path).toBeGreaterThanOrEqual(note.y + note.height);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), path).toBe(true);
  }
});

test('an empty box, or only spaces, stays on the library page with a hint', async ({ page }) => {
  const { calls } = await fixture(page);
  await page.goto('/libraries/anna-centenary-library');
  const hint = page.locator('[data-page-search-hint]');
  await expect(hint).toBeHidden();
  for (const text of ['', '    ']) {
    await page.getByLabel('Does this library have your book?').fill(text);
    await page.getByRole('button', { name: 'Check this library' }).click();
    await expect(hint).toBeVisible();
    await expect(hint).toHaveText('Type a book title, author or ISBN first.');
    await expect(page).toHaveURL(/\/libraries\/anna-centenary-library$/);
  }
  await page.getByLabel('Does this library have your book?').pressSequentially('w');
  await expect(hint).toBeHidden();
  expect(searchesOf(calls)).toEqual([]);
});

test('without scripts the form is a plain GET with ?find=; the app then runs that search and clears the address', async ({ page, browser }) => {
  const plain = await browser.newContext({ javaScriptEnabled: false });
  const still = await plain.newPage();
  await still.goto('/libraries/anna-centenary-library');
  await still.getByLabel('Does this library have your book?').fill('wings of fire');
  await still.getByRole('button', { name: 'Check this library' }).click();
  await expect(still).toHaveURL(/\/select\/anna-centenary-library\?find=wings\+of\+fire$/);
  await plain.close();
  const { calls } = await fixture(page);
  await marks(page, [{ type: 'done', unchecked: [], notFound: [BOOK.bookKey], couldntCheck: [] }]);
  await page.goto('/select/anna-centenary-library?find=wings+of+fire');
  await expect(page).toHaveURL(/\/\/[^/]+\/$/);
  await expect(page.getByRole('searchbox', { name: 'Search for a book' })).toHaveValue('wings of fire');
  await expect(page.locator('.results-verdict')).toContainText('Not found in Anna Centenary Library’s catalog for this search.');
  expect(searchesOf(calls)).toEqual(['wings of fire']);
});

test('when the library could not be asked, the page says so and Try again asks once more', async ({ page }) => {
  await fixture(page);
  let failing = true, count = 0;
  await page.route('**/api/v2/holdings/search', route => { count += 1; return failing ? route.fulfill({ status: 503, json: { error: { code: 'CATALOG_TIMEOUT' } } }) : route.fulfill(marksReply(FOUND)); });
  await page.goto('/select/anna-centenary-library#find=wings%20of%20fire');
  const verdict = page.locator('.results-verdict');
  await expect(verdict).toContainText('Couldn’t check Anna Centenary Library right now.');
  failing = false;
  await verdict.getByRole('button', { name: 'Try again' }).click();
  await expect(verdict).toContainText('Anna Centenary Library has 1 of these books.');
  expect(count).toBe(2);
});

test('an unknown library link with typed text keeps the typing: the search runs for the reader’s own library', async ({ page }) => {
  const { calls } = await fixture(page, true);
  await marks(page);
  await page.goto('/select/no-such-library#find=wings%20of%20fire');
  await expect(page).toHaveURL(/\/\/[^/]+\/$/);
  await expect(page.locator('.home-notice')).toContainText('Your book search still ran');
  await expect(page.getByRole('searchbox', { name: 'Search for a book' })).toHaveValue('wings of fire');
  expect(await chosen(page)).toBe(oldLibrary.id);
  await expect.poll(() => searchesOf(calls)).toEqual(['wings of fire']);
});

for (const library of pilots) test(`/select link for ${library.name} works on a fresh visit with no account`, async ({ page }) => {
  await fixture(page);
  await page.goto(library.selectionPath + '?next=/app/search');
  await expect(page).toHaveURL(/\/\/[^/]+\/$/);
  await expect(page.locator('.home-library')).toHaveText(library.name);
  expect(await chosen(page)).toBe(library.id);
  await expect(page.locator('input[type="password"]')).toHaveCount(0);
});

test('a second link switches libraries', async ({ page }) => {
  await fixture(page);
  await page.goto(pilots[0].selectionPath);
  await expect(page.locator('.home-library')).toHaveText(pilots[0].name);
  await page.goto(pilots[1].selectionPath);
  await expect(page.locator('.home-library')).toHaveText(pilots[1].name);
  expect(await chosen(page)).toBe(pilots[1].id);
});

test('an unknown link keeps the chosen library and the saved books', async ({ page }) => {
  await fixture(page, true);
  await page.goto('/select/no-such-library');
  await expect(page).toHaveURL(/\/\/[^/]+\/$/);
  await expect(page.locator('.home-notice')).toBeVisible();
  expect(await chosen(page)).toBe(oldLibrary.id);
  expect(await page.evaluate(key => JSON.parse(localStorage.getItem(key)).savedBooks.length, key)).toBe(1);
});

test('a slow response for the previous library cannot undo the link selection', async ({ page }) => {
  await fixture(page, true);
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  await page.route('**/api/v2/libraries/resolve', async route => {
    if (route.request().postDataJSON().libraryId !== oldLibrary.id) return route.fallback();
    await gate;
    await route.fulfill({ json: { library: oldLibrary } });
  });
  await page.goto(pilots[0].selectionPath);
  await expect(page.locator('.home-library')).toHaveText(pilots[0].name);
  release();
  await page.waitForTimeout(300);
  await expect(page.locator('.home-library')).toHaveText(pilots[0].name);
  expect(await chosen(page)).toBe(pilots[0].id);
});

test('a shared book link survives reload and Back returns to the shelf', async ({ page }) => {
  await fixture(page);
  await page.route('**/api/v2/holdings/check', route => route.fulfill({ json: { answer: 'found' } }));
  await page.goto(pilots[0].selectionPath + '?book=' + encodeURIComponent(BOOK.bookKey));
  await expect(page.getByRole('heading', { name: BOOK.title })).toBeVisible();
  await expect(page.getByRole('group', { name: 'In your library' })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('heading', { name: BOOK.title })).toBeVisible();
  await page.getByRole('link', { name: 'Back' }).click();
  await expect(page).toHaveURL(/\/\/[^/]+\/$/);
});
