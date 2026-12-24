import assert from 'node:assert/strict';
import test from 'node:test';
import { ALERT_LIMITS, alertableBookKey, alertsAllowedFor, createAlertKeys, createBookAlerts, isConfirmToken, mailTitle, parseAlertRequest,
  readBookAlertConfig } from './alerts.js';
import { alertLinks, confirmMail, foundMail } from './alertMail.js';
import { ALERT_CHECK_LIMITS, chooseDue, runAlertChecks } from './alertChecks.js';
import { renderMailShell } from '../mail/shell.js';
import { MailNotSent, sendMail } from '../mail/send.js';
import { createCatalogPolicy } from './policy.js';
import { createMemoryBuckets } from './requests.js';

// Book alerts: no test here reaches a library catalog or a mail provider. The
// weekly check is given a fake lookup, and mail goes to a recording function.

const SECRET = 's'.repeat(40);
const ISBN_KEY = 'v1:isbn:9788173711466';
const READER = 'reader@example.org';
const ON = { BOOK_ALERTS: 'on', RESEND_API_KEY: 're_test', ACCOUNTS_MAIL_FROM: 'MyBookshelf <alerts@example.org>' };
const config = readBookAlertConfig(ON, { durable: true, bucketSecret: SECRET });
const readable = { capabilities: { publicAvailability: true } };

test('the request: one address, a known library ID and an ISBN or Open Library book, nothing else', () => {
  assert.deepEqual(parseAlertRequest({ email: '  Reader@Example.org ', libraryId: 'koha:a', bookKey: ISBN_KEY }),
    { email: 'Reader@Example.org', libraryId: 'koha:a', bookKey: ISBN_KEY });
  assert.equal(parseAlertRequest({ email: READER, libraryId: 'koha:a', bookKey: 'v1:openlibrary:OL1W' }).bookKey, 'v1:openlibrary:OL1W');
  for (const email of ['', 'reader', 'a@b', 'a@b.org, c@d.org', 'a b@c.org', '<a@b.org>', 'a@b.org;c@d.org', 'x'.repeat(250) + '@b.org', 'a‮@b.org', 42]) {
    assert.throws(() => parseAlertRequest({ email, libraryId: 'koha:a', bookKey: ISBN_KEY }), { code: 'INVALID_EMAIL' }, String(email));
  }
  for (const body of [null, [], { email: READER, libraryId: 'Koha', bookKey: ISBN_KEY }, { email: READER, libraryId: 'koha:a', bookKey: 'v1:isbn:123' },
    { email: READER, libraryId: 'koha:a', bookKey: ISBN_KEY, title: 'Words of my own' }]) {
    assert.throws(() => parseAlertRequest(body), { code: 'INVALID_REQUEST' });
  }
  // A library's own catalog record is never an alert's book.
  assert.equal(alertableBookKey('v1:catalog:koha:a:123'), false);
  assert.equal(alertableBookKey(ISBN_KEY), true);
});

test('alerts are off unless switched on with the database, the bucket secret and mail', () => {
  assert.equal(readBookAlertConfig({}, { durable: true, bucketSecret: SECRET }).enabled, false, 'off by default');
  assert.equal(config.enabled, true);
  assert.equal(config.siteUrl, 'https://mybookshelf.cloud');
  assert.equal(readBookAlertConfig({ ...ON, BOOK_ALERTS: 'true' }, { durable: true, bucketSecret: SECRET }).enabled, true);
  for (const [env, options] of [[ON, { durable: false, bucketSecret: SECRET }], [ON, { durable: true, bucketSecret: 'short' }],
    [{ ...ON, RESEND_API_KEY: '' }, { durable: true, bucketSecret: SECRET }], [{ ...ON, ACCOUNTS_MAIL_FROM: '' }, { durable: true, bucketSecret: SECRET }],
    [{ ...ON, BOOK_ALERTS_SITE_URL: 'http://mybookshelf.example' }, { durable: true, bucketSecret: SECRET }],
    [{ ...ON, BOOK_ALERTS_SITE_URL: 'https://mybookshelf.example/app' }, { durable: true, bucketSecret: SECRET }]]) {
    assert.equal(readBookAlertConfig(env, options).enabled, false, JSON.stringify(options));
  }
  assert.equal(readBookAlertConfig({ ...ON, BOOK_ALERTS_MAIL_FROM: 'Alerts <a@example.org>' }, { durable: true, bucketSecret: SECRET }).mailFrom, 'Alerts <a@example.org>');
  assert.equal(readBookAlertConfig({ ...ON, BOOK_ALERTS_SITE_URL: 'http://localhost:3000' }, { durable: true, bucketSecret: SECRET }).siteUrl, 'http://localhost:3000');
  // Without the database, the service is never available.
  assert.equal(createBookAlerts({ db: null, config }).available, false);
});

test('only libraries whose rules allow background checks, and catalogs the app can read, offer alerts', () => {
  const policy = createCatalogPolicy();
  assert.equal(alertsAllowedFor({ policyFor: policy.policyFor, libraryId: 'koha:a', library: readable }), true);
  // The live-only catalog systems of the reviewed file.
  for (const id of ['bc:sfpl', 'tlc:x', 'aspen:x', 'evergreen:x']) assert.equal(alertsAllowedFor({ policyFor: policy.policyFor, libraryId: id, library: readable }), false, id);
  const quiet = createCatalogPolicy({ policies: { schemaVersion: 1, libraries: { 'koha:quiet': { backgroundChecks: false } } } });
  assert.equal(alertsAllowedFor({ policyFor: quiet.policyFor, libraryId: 'koha:quiet', library: readable }), false);
  assert.equal(alertsAllowedFor({ policyFor: policy.policyFor, libraryId: 'koha:a', library: { capabilities: { publicAvailability: false } } }), false);
  assert.equal(alertsAllowedFor({ policyFor: () => { throw new Error('x'); }, libraryId: 'koha:a', library: readable }), false);
});

test('stop links are signed: one alert or every alert of an address, nothing else', () => {
  const keys = createAlertKeys(SECRET);
  const id = '2f1b8b1e-5d6c-4c1a-9f7e-0123456789ab';
  const digest = keys.emailDigest(READER);
  assert.equal(digest, keys.emailDigest('  READER@example.ORG'), 'case and spaces do not matter');
  assert.match(digest, /^[A-Za-z0-9_-]{43}$/);
  assert.ok(!digest.includes('reader'));
  assert.deepEqual(keys.readStop(keys.stopOne(id)), { kind: 'one', id });
  assert.deepEqual(keys.readStop(keys.stopAll(digest)), { kind: 'all', digest });
  const other = createAlertKeys('t'.repeat(40));
  assert.equal(other.readStop(keys.stopOne(id)), null, 'another secret');
  const forged = keys.stopOne(id).replace(/.$/, c => (c === 'A' ? 'B' : 'A'));
  assert.equal(keys.readStop(forged), null);
  assert.equal(keys.readStop(`o.${id}`), null);
  assert.equal(keys.readStop(keys.stopOne(id).replace('o.', 'a.')), null);
  assert.equal(keys.readStop(null), null);
  assert.equal(isConfirmToken('x'.repeat(43)), true);
  assert.equal(isConfirmToken('x'.repeat(42)), false);
});

test('the two emails: the plan’s words, tokens after #, a one-click stop, and no address in any link', () => {
  const keys = createAlertKeys(SECRET);
  const id = '2f1b8b1e-5d6c-4c1a-9f7e-0123456789ab';
  const links = alertLinks('https://mybookshelf.cloud', { confirmToken: 'c'.repeat(43), stopToken: keys.stopOne(id), stopAllToken: keys.stopAll(keys.emailDigest(READER)),
    bookPath: '/select/anna?book=v1%3Aisbn%3A9788173711466' });
  assert.equal(links.confirm, `https://mybookshelf.cloud/app/alerts/confirm#token=${'c'.repeat(43)}`);
  assert.match(links.stop, /^https:\/\/mybookshelf\.cloud\/app\/alerts\/stop#token=o\./);
  assert.match(links.stopAll, /^https:\/\/mybookshelf\.cloud\/app\/alerts\/stop#token=a\./);
  assert.match(links.oneClick, /^https:\/\/mybookshelf\.cloud\/api\/v2\/alerts\/unsubscribe\?token=o\./);
  assert.equal(links.book, 'https://mybookshelf.cloud/select/anna?book=v1%3Aisbn%3A9788173711466&utm_source=book_alert&utm_medium=email&utm_campaign=book_alert');
  for (const link of Object.values(links)) assert.ok(!/reader|example\.org|%40|@/.test(link), link);

  const confirm = confirmMail({ id, title: 'Wings of <Fire>', library: 'Anna Centenary Library', links });
  assert.equal(confirm.subject, 'Switch on your alert for Wings of <Fire>');
  assert.ok(confirm.html.includes('One tap and we start looking for Wings of &lt;Fire&gt; at Anna Centenary Library.'));
  assert.ok(!confirm.html.includes('<Fire>'), 'escaped');
  assert.ok(confirm.html.includes('Switch on my alert') && confirm.html.includes(`href="${links.confirm}"`));
  assert.ok(confirm.html.includes('If you didn’t ask for this, ignore this email and nothing happens.'));
  for (const mail of [confirm, foundMail({ id, title: 'Wings of Fire', library: 'Anna Centenary Library', links })]) {
    assert.equal(mail.headers['List-Unsubscribe'], `<${links.oneClick}>`);
    assert.equal(mail.headers['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
    assert.ok(mail.html.includes('You asked for this alert at mybookshelf.cloud.'));
    assert.ok(mail.html.includes('Stop this alert') && mail.html.includes('Stop all my alerts'));
    assert.ok(mail.text.includes(`Stop this alert: ${links.stop}`) && mail.text.includes(`Stop all my alerts: ${links.stopAll}`));
  }
  const found = foundMail({ id, title: 'Wings of Fire', library: 'Anna Centenary Library', links });
  assert.equal(found.subject, 'Wings of Fire is now at Anna Centenary Library');
  assert.ok(found.html.includes('Today we found a match for Wings of Fire at Anna Centenary Library.'));
  assert.ok(found.html.includes('This was your one email for this alert. You won’t get another about it.'));
  assert.ok(found.text.includes(`See the book: ${links.book}`));
  assert.equal(mailTitle('  Wings\nof\u0000 Fire ‮ '), 'Wings of Fire');
  assert.equal(mailTitle('x'.repeat(400)).length, 300);
  assert.ok(renderMailShell({ title: 'T', paragraphs: ['"q"'] }).html.includes('&quot;q&quot;'));
});

test('sending: Resend with an idempotency key, and a failure that says nothing about the message', async () => {
  const calls = [];
  await sendMail({ to: READER, subject: 'S', html: '<p>h</p>', text: 't', headers: { 'X-A': '1' } },
    { resendKey: 're_test', from: 'MyBookshelf <a@example.org>', idempotencyKey: 'book-alert/x/found', fetchImpl: async (url, init) => { calls.push([url, init]); return { ok: true }; } });
  assert.equal(calls[0][0], 'https://api.resend.com/emails');
  assert.equal(calls[0][1].headers['Idempotency-Key'], 'book-alert/x/found');
  assert.deepEqual(JSON.parse(calls[0][1].body), { from: 'MyBookshelf <a@example.org>', to: READER, subject: 'S', html: '<p>h</p>', text: 't', headers: { 'X-A': '1' } });
  for (const fetchImpl of [async () => ({ ok: false }), async () => { throw new Error(`refused ${READER}`); }]) {
    await assert.rejects(sendMail({ to: READER }, { resendKey: 'k', from: 'f', fetchImpl }), error => error instanceof MailNotSent && !error.message.includes('reader'));
  }
  await assert.rejects(sendMail({ to: READER }, { resendKey: '', from: 'f', fetchImpl: async () => ({ ok: true }) }), MailNotSent);
});

// A few statements of the real service, answered from memory: enough for the
// limits and the mail; the SQL itself is tested against Postgres
// (catalog.integration.test.js).
function fakeAlertDb() {
  const rows = [];
  let next = 1;
  return {
    rows,
    async query(sql, values) {
      if (/^SELECT count\(\*\)::int AS alerts/.test(sql.trim())) {
        const [digest, libraryId, bookKey] = values;
        return { rows: [{ alerts: rows.filter(row => row.digest === digest && !(row.libraryId === libraryId && row.bookKey === bookKey)).length }] };
      }
      if (/^INSERT INTO book_alerts/.test(sql.trim())) {
        const [email, digest, libraryId, libraryName, bookKey, title, confirmDigest] = values;
        const existing = rows.find(row => row.digest === digest && row.libraryId === libraryId && row.bookKey === bookKey);
        if (existing && existing.status !== 'pending') return { rows: [] };
        if (existing) { Object.assign(existing, { email, confirmDigest }); return { rows: [{ id: existing.id }] }; }
        const id = `00000000-0000-4000-8000-${String(next++).padStart(12, '0')}`;
        rows.push({ id, email, digest, libraryId, libraryName, bookKey, title, confirmDigest, status: 'pending' });
        return { rows: [{ id }] };
      }
      throw new Error('unexpected query');
    },
  };
}

test('a request: one confirm email after the reply, to the address asked for, and the limits per client and per address', async () => {
  const db = fakeAlertDb();
  const sent = [], deferred = [];
  const alerts = createBookAlerts({ db, config, policyFor: () => ({}), buckets: createMemoryBuckets(), defer: task => deferred.push(task),
    send: async (message, options) => { sent.push({ message, options }); } });
  assert.equal(alerts.available, true);
  assert.equal(alerts.offered({ libraryId: 'koha:a', library: readable, bookKey: ISBN_KEY }), true);
  assert.equal(alerts.offered({ libraryId: 'koha:a', library: readable, bookKey: 'v1:catalog:koha:a:1' }), false);
  const context = { address: '203.0.113.9', libraryName: 'Anna Centenary Library', title: 'Wings of Fire', bookPath: '/app/books/x' };
  assert.equal(await alerts.request({ email: READER, libraryId: 'koha:a', bookKey: ISBN_KEY }, context), 'sent');
  assert.equal(sent.length, 0, 'nothing before the reply');
  await Promise.all(deferred.splice(0).map(task => task()));
  assert.equal(sent.length, 1);
  assert.equal(sent[0].message.to, READER);
  assert.equal(sent[0].message.subject, 'Switch on your alert for Wings of Fire');
  assert.match(sent[0].options.idempotencyKey, /^book-alert\/[0-9a-f-]{36}\/confirm\/[0-9a-f]{16}$/);
  assert.equal(sent[0].options.from, 'MyBookshelf <alerts@example.org>');
  // The stored row keeps a digest of the confirm token, never the token.
  const token = /#token=([A-Za-z0-9_-]{43})/.exec(sent[0].message.html)[1];
  assert.ok(!JSON.stringify(db.rows).includes(token));
  // The same address, three confirm emails an hour.
  for (let i = 0; i < ALERT_LIMITS.confirmMailsPerAddressPerHour - 1; i += 1) {
    assert.equal(await alerts.request({ email: READER.toUpperCase(), libraryId: 'koha:a', bookKey: `v1:openlibrary:OL${i + 1}W` }, context), 'sent');
  }
  assert.equal(await alerts.request({ email: READER, libraryId: 'koha:a', bookKey: 'v1:openlibrary:OL9W' }, context), 'limited');
  // Ten requests an hour from one client, whatever the address.
  const many = createBookAlerts({ db: fakeAlertDb(), config, policyFor: () => ({}), buckets: createMemoryBuckets(), defer: () => {}, send: async () => {} });
  for (let i = 0; i < ALERT_LIMITS.requestsPerClientPerHour; i += 1) {
    assert.equal(await many.request({ email: `r${i}@example.org`, libraryId: 'koha:a', bookKey: ISBN_KEY }, context), 'sent');
  }
  assert.equal(await many.request({ email: 'r99@example.org', libraryId: 'koha:a', bookKey: ISBN_KEY }, context), 'limited');
});

test('five alerts per address at a time, and no second email for an alert already on', async () => {
  const db = fakeAlertDb();
  const sent = [];
  const alerts = createBookAlerts({ db, config, policyFor: () => ({}), buckets: { take: async () => true }, defer: task => task(),
    send: async message => { sent.push(message); } });
  const context = { address: '203.0.113.9', libraryName: 'L', title: 'T', bookPath: '/app/books/x' };
  for (let i = 0; i < ALERT_LIMITS.alertsPerAddress; i += 1) assert.equal(await alerts.request({ email: READER, libraryId: 'koha:a', bookKey: `v1:openlibrary:OL${i + 1}W` }, context), 'sent');
  assert.equal(await alerts.request({ email: READER, libraryId: 'koha:a', bookKey: 'v1:openlibrary:OL6W' }, context), 'limited');
  // The same book again is not a sixth alert: a new link for a pending one.
  assert.equal(await alerts.request({ email: READER, libraryId: 'koha:a', bookKey: 'v1:openlibrary:OL1W' }, context), 'sent');
  assert.equal(sent.length, 6);
  db.rows[0].status = 'active';
  assert.equal(await alerts.request({ email: READER, libraryId: 'koha:a', bookKey: 'v1:openlibrary:OL1W' }, context), 'sent', 'the reply is the same');
  assert.equal(sent.length, 6, 'but nothing is sent for an alert already on');
});

// The weekly check, with a fake lookup and fake rows.
function fakeRows(alerts) {
  const log = [];
  return {
    log,
    async due(limit) { return alerts.filter(alert => !alert.gone).slice(0, limit).map(({ id, libraryId, bookKey }) => ({ id, libraryId, bookKey })); },
    async take(id) { log.push(['take', id]); const alert = alerts.find(item => item.id === id); return alert ? { ...alert, email: `${id}@example.org`, emailDigest: 'd'.repeat(43), title: `Book ${id}`, libraryName: 'Library' } : null; },
    async later(id, days) { log.push(['later', id, days]); },
    async remove(id) { log.push(['remove', id]); alerts.find(item => item.id === id).gone = true; },
  };
}
const uuid = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

test('the weekly check: at most 25 a run and 3 per library, oldest first, allowed libraries only', () => {
  const due = Array.from({ length: 40 }, (_, i) => ({ id: uuid(i), libraryId: `koha:l${i % 6}`, bookKey: ISBN_KEY }));
  due.push({ id: uuid(99), libraryId: 'bc:sfpl', bookKey: ISBN_KEY });
  const { chosen, skipped } = chooseDue(due, { allowed: id => !id.startsWith('bc:') });
  assert.equal(chosen.length, 18, 'six libraries, three each');
  assert.deepEqual(skipped.map(alert => alert.libraryId), ['bc:sfpl']);
  const wide = Array.from({ length: 60 }, (_, i) => ({ id: uuid(i), libraryId: `koha:l${i}`, bookKey: ISBN_KEY }));
  assert.equal(chooseDue(wide, { allowed: () => true }).chosen.length, ALERT_CHECK_LIMITS.maxChecks);
  assert.deepEqual(chooseDue(wide, { allowed: () => true }).chosen.map(alert => alert.id), wide.slice(0, 25).map(alert => alert.id), 'in the order given (oldest first)');
});

test('the weekly check: a find sends the one email and deletes the alert; anything else waits, with no email', async () => {
  const alerts = [
    { id: uuid(1), libraryId: 'koha:a', bookKey: ISBN_KEY },
    { id: uuid(2), libraryId: 'koha:a', bookKey: 'v1:openlibrary:OL2W' },
    { id: uuid(3), libraryId: 'koha:a', bookKey: 'v1:openlibrary:OL3W' },
    { id: uuid(4), libraryId: 'koha:b', bookKey: 'v1:openlibrary:OL4W' },
    { id: uuid(5), libraryId: 'bc:sfpl', bookKey: ISBN_KEY },
    { id: uuid(6), libraryId: 'koha:c', bookKey: ISBN_KEY },
  ];
  const answers = { [uuid(1)]: { answer: 'found' }, [uuid(2)]: { answer: 'not_found' }, [uuid(3)]: { answer: 'unknown', reason: 'timeout' },
    [uuid(4)]: { answer: 'unknown', reason: 'busy' }, [uuid(6)]: { answer: 'found' } };
  const rows = fakeRows(alerts);
  const asked = [], sent = [];
  const check = async ({ libraryId, bookKey }) => {
    asked.push([libraryId, bookKey]);
    return answers[alerts.find(alert => alert.libraryId === libraryId && alert.bookKey === bookKey).id];
  };
  const result = await runAlertChecks({ rows, check, library: () => readable, bookPath: ({ bookKey }) => `/app/books/${encodeURIComponent(bookKey)}`,
    policyFor: createCatalogPolicy().policyFor, config, limits: { ...ALERT_CHECK_LIMITS, concurrency: 1 },
    send: async (message, options) => { if (message.to.startsWith(uuid(6))) throw new MailNotSent(); sent.push({ message, options }); } });
  assert.deepEqual(result, { due: 6, checked: 5, found: 2, mailed: 1, skipped: 1 });
  assert.ok(!asked.some(([libraryId]) => libraryId === 'bc:sfpl'), 'a live-only library is never checked');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].message.to, `${uuid(1)}@example.org`);
  assert.equal(sent[0].message.subject, `Book ${uuid(1)} is now at Library`);
  assert.equal(sent[0].options.idempotencyKey, `book-alert/${uuid(1)}/found`);
  assert.ok(sent[0].message.html.includes('https://mybookshelf.cloud/app/books/v1%3Aisbn%3A9788173711466?utm_source=book_alert'));
  assert.deepEqual(rows.log.filter(([kind]) => kind !== 'take'), [
    ['later', uuid(5), 7],
    ['remove', uuid(1)],
    ['later', uuid(2), 7],
    ['later', uuid(3), 7],
    // uuid(4): over our own budget, already a day on; uuid(6): the email failed, tried again tomorrow.
  ]);
});

test('the weekly check starts nothing new after its start window, and an alert another run took is skipped', async () => {
  const alerts = Array.from({ length: 5 }, (_, i) => ({ id: uuid(i), libraryId: `koha:l${i}`, bookKey: ISBN_KEY }));
  const rows = fakeRows(alerts);
  let clock = 0;
  const checks = [];
  const result = await runAlertChecks({ rows: { ...rows, take: async id => (id === uuid(0) ? null : rows.take(id)) },
    check: async alert => { checks.push(alert); clock += 20_000; return { answer: 'not_found' }; },
    library: () => readable, bookPath: () => '/', policyFor: () => ({}), config, now: () => clock,
    limits: { ...ALERT_CHECK_LIMITS, concurrency: 1, startWindowMs: 45_000 }, send: async () => { throw new Error('no mail'); } });
  assert.equal(result.checked, 3, 'started at 0 s, 20 s and 40 s; not at 60 s');
  assert.equal(checks.length, 3);
  assert.ok(!checks.some(alert => alert.libraryId === 'koha:l0'));
});
