import assert from 'node:assert/strict';
import test from 'node:test';

import { createShortLinkStore, STORE_TTL_MS, STORE_TIMEOUT_MS, STORE_UNAVAILABLE_LOG } from './store.js';

function clock(start = 1_000_000) {
  let time = start;
  return { now: () => time, advance: (ms) => { time += ms; } };
}

test('with no EDGE_CONFIG setting the store is empty and nothing is loaded or logged', async () => {
  const lines = [];
  const store = createShortLinkStore({ connectionString: '', log: line => lines.push(line) });
  assert.equal(store.enabled, false);
  assert.deepEqual(await store.getAll(), {});
  assert.deepEqual(await store.getAll(), {});
  assert.deepEqual(lines, []);
  // The default reads the environment; tests run without the setting.
  assert.equal(process.env.EDGE_CONFIG, undefined);
  assert.equal(createShortLinkStore().enabled, false);
});

test('the whole store is read once per minute per instance, and concurrent requests share one read', async () => {
  const time = clock();
  let reads = 0;
  const store = createShortLinkStore({ load: async () => { reads += 1; return { iitr: ['/libraries', 'a', 'email', `c${reads}`] }; }, now: time.now, log: () => {} });
  const [first, second] = await Promise.all([store.getAll(), store.getAll()]);
  assert.equal(reads, 1);
  assert.equal(first, second);
  time.advance(STORE_TTL_MS - 1);
  assert.equal((await store.getAll()).iitr[3], 'c1');
  assert.equal(reads, 1);
  time.advance(1);
  assert.equal((await store.getAll()).iitr[3], 'c2');
  assert.equal(reads, 2);
  assert.equal(STORE_TTL_MS, 60_000);
  assert.equal(STORE_TIMEOUT_MS, 1_500);
});

test('a failed read answers the last good copy, logs one fixed line and waits a minute before asking again', async () => {
  const time = clock();
  const lines = [];
  let reads = 0, fail = false;
  const store = createShortLinkStore({
    load: async () => { reads += 1; if (fail) throw new Error('https://edge-config.vercel.com/ecfg_x?token=secret slug=iitr'); return { iitr: ['/libraries', 'a', 'email', 'c'] }; },
    now: time.now, log: line => lines.push(line),
  });
  const good = await store.getAll();
  fail = true;
  time.advance(STORE_TTL_MS);
  assert.equal(await store.getAll(), good);
  assert.equal(await store.getAll(), good);
  assert.equal(reads, 2, 'not asked again within the minute');
  assert.deepEqual(lines, [STORE_UNAVAILABLE_LOG]);
  assert.equal(STORE_UNAVAILABLE_LOG, 'short-link-store-unavailable');
  fail = false;
  time.advance(STORE_TTL_MS);
  assert.deepEqual(Object.keys(await store.getAll()), ['iitr']);
  assert.equal(lines.length, 1);
});

test('a first read that fails answers an empty store', async () => {
  const lines = [];
  for (const load of [async () => { throw new Error('down'); }, async () => null, async () => [], async () => 'text', () => { throw new Error('sync'); }]) {
    const store = createShortLinkStore({ load, log: line => lines.push(line) });
    assert.deepEqual(await store.getAll(), {});
  }
  assert.deepEqual(lines, Array(5).fill(STORE_UNAVAILABLE_LOG));
});

test('a read that takes too long is given up after the timeout', async () => {
  const lines = [];
  let release;
  const store = createShortLinkStore({ load: () => new Promise(resolve => { release = resolve; }), timeoutMs: 20, log: line => lines.push(line) });
  const started = Date.now();
  assert.deepEqual(await store.getAll(), {});
  assert.ok(Date.now() - started < 1_000);
  assert.deepEqual(lines, [STORE_UNAVAILABLE_LOG]);
  release({ late: ['/libraries', 'a', 'email', 'c'] });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(await store.getAll(), {}, 'a late answer is not taken');
});
