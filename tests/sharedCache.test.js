/**
 * Tests for src/utils/sharedCache.js (v6.4.0): one copy of the heavy lists for everyone.
 * KVS is replaced by an in-memory Map, so the tests check the real read/write logic:
 * hits, expiry, invalidation by version, chunking of big values and errors.
 * All data is made up.
 */
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';

const store = new Map();
const setCalls = [];
const kvs = {
  get: async (key) => (store.has(key) ? store.get(key) : undefined),
  set: async (key, value, options) => { setCalls.push({ key, options }); store.set(key, value); }
};
mock.module('@forge/kvs', { namedExports: { kvs } });

const sc = await import('../src/utils/sharedCache.js');

const reset = () => { store.clear(); setCalls.length = 0; };
const payload = { projectId: '19769', pagesPerCall: 5, config: { testCaseType: 'Test Case' } };
const cases = (n) => ({
  issues: Array.from({ length: n }, (_, i) => ({ id: String(1000 + i), key: `DEMO-${i}`, summary: `Caso de ejemplo ${i}` })),
  nextPageToken: null,
  isLast: true
});

test('the same payload gives the same key whatever the key order', () => {
  const a = sc.sharedCacheKey('getTestCases', { projectId: '1', config: { b: 2, a: 1 } });
  const b = sc.sharedCacheKey('getTestCases', { config: { a: 1, b: 2 }, projectId: '1' });
  assert.equal(a, b);
  assert.notEqual(a, sc.sharedCacheKey('getTestCases', { projectId: '2', config: { a: 1, b: 2 } }));
  assert.notEqual(a, sc.sharedCacheKey('getRequirements', { projectId: '1', config: { a: 1, b: 2 } }));
});

test('a different page token is a different copy', () => {
  assert.notEqual(
    sc.sharedCacheKey('getTestCases', { ...payload, nextPageToken: null }),
    sc.sharedCacheKey('getTestCases', { ...payload, nextPageToken: 'tok-2' })
  );
});

test('pack / unpack round-trips and compresses', () => {
  const value = cases(500);
  const chunks = sc.packValue(value);
  assert.ok(chunks.length >= 1);
  assert.ok(chunks.join('').length < JSON.stringify(value).length);
  assert.deepEqual(sc.unpackValue(chunks), value);
});

test('miss, then write, then hit', async () => {
  reset();
  assert.equal(await sc.readSharedCache('getTestCases', payload), undefined);
  const ver = await sc.currentSharedCacheVersion();
  assert.equal(await sc.writeSharedCache('getTestCases', payload, cases(3), ver), true);
  assert.deepEqual(await sc.readSharedCache('getTestCases', payload), cases(3));
  // Entries are written with a KVS TTL so they disappear on their own.
  assert.ok(setCalls.every(c => c.options?.ttl?.value > 0));
});

test('a copy from a previous day (Mexico City) is ignored', async () => {
  reset();
  await sc.writeSharedCache('getTestCases', payload, cases(2), 0);
  const key = sc.sharedCacheKey('getTestCases', payload);
  store.set(key, { ...store.get(key), at: Date.now() - 26 * 60 * 60_000 });
  assert.equal(await sc.readSharedCache('getTestCases', payload), undefined);
});

test('freshness is decided by the Mexico City calendar day', () => {
  // 2026-12-03 23:30 in Mexico City = 2026-12-04 05:30 UTC; 00:30 next day = 06:30 UTC.
  const lateNight = Date.UTC(2026, 11, 4, 5, 30);
  const nextMorning = Date.UTC(2026, 11, 4, 14, 0);
  const sameEvening = Date.UTC(2026, 11, 4, 2, 0); // 20:00 of Dec 3 in Mexico City
  assert.equal(sc.mexicoDay(lateNight), '2026-12-03');
  assert.equal(sc.isFresh(sameEvening, { sameDay: true }, lateNight), true);
  assert.equal(sc.isFresh(lateNight, { sameDay: true }, nextMorning), false);
  assert.equal(sc.isFresh(nextMorning - 10 * 60_000, { maxAgeMs: 5 * 60_000 }, nextMorning), false);
  assert.equal(sc.isFresh(0, { sameDay: true }, nextMorning), false);
});

test('the refresh button invalidates at most once per minute, even after ordinary changes', async () => {
  reset();
  await sc.bumpSharedCacheVersion(); // an ordinary change must not block the refresh button
  assert.equal(await sc.bumpSharedCacheVersionThrottled(60_000), true);
  assert.equal(await sc.bumpSharedCacheVersionThrottled(60_000), false);
  store.set('tpsc-hard', { t: Date.now() - 2 * 60_000 });
  assert.equal(await sc.bumpSharedCacheVersionThrottled(60_000), true);
});

test('an ordinary change keeps a young copy but rebuilds an older one', async () => {
  reset();
  await sc.writeSharedCache('getTestCases', payload, cases(2), await sc.currentSharedCacheVersion());
  await sc.bumpSharedCacheVersion(); // someone moved a case
  // Young copy (written just now): still served, so a team editing all day does not reload for everyone.
  assert.deepEqual(await sc.readSharedCache('getTestCases', payload), cases(2));
  // The same copy, older than the grace period: rebuilt from Jira.
  const key = sc.sharedCacheKey('getTestCases', payload);
  store.set(key, { ...store.get(key), at: Date.now() - sc.SHARED_CACHE_GRACE_MS - 1000 });
  assert.equal(await sc.readSharedCache('getTestCases', payload), undefined);
});

test('byAgeOnly: changes never retire the copy, only its age does (Ciclo de vida, v8.0.5)', async () => {
  reset();
  const freshness = { sameDay: true, maxAgeMs: 10 * 60_000, byAgeOnly: true };
  const value = { epics: [], readAt: new Date().toISOString() };
  await sc.writeSharedCache('getLifecycleProgress', payload, value, await sc.currentSharedCacheVersion());
  const key = sc.sharedCacheKey('getLifecycleProgress', payload);
  const written = Date.now() - sc.SHARED_CACHE_GRACE_MS - 60_000; // older than the normal grace
  // Same copy on both sides of midnight would expire by day: keep the test on the same day.
  if (sc.mexicoDay(written) === sc.mexicoDay(Date.now())) {
    store.set(key, { ...store.get(key), at: written });
    await sc.bumpSharedCacheVersion({ hard: true });
    assert.deepEqual(await sc.readSharedCache('getLifecycleProgress', payload, freshness), value);
    assert.equal(await sc.readSharedCache('getLifecycleProgress', payload, { sameDay: true }), undefined);
  }
  store.set(key, { ...store.get(key), at: Date.now() - 11 * 60_000 });
  assert.equal(await sc.readSharedCache('getLifecycleProgress', payload, freshness), undefined);
});

test('a hard invalidation (refresh button / configuration) drops every copy at once', async () => {
  reset();
  await sc.writeSharedCache('getTestCases', payload, cases(2), await sc.currentSharedCacheVersion());
  await sc.writeSharedCache('getRequirements', payload, [{ key: 'DEMO-1' }], await sc.currentSharedCacheVersion());
  await new Promise((r) => setTimeout(r, 5)); // the copies are strictly older than the invalidation
  await sc.bumpSharedCacheVersion({ hard: true });
  assert.equal(await sc.readSharedCache('getTestCases', payload), undefined);
  assert.equal(await sc.readSharedCache('getRequirements', payload), undefined);
});

test('big values are split in chunks and read back; a missing chunk is a miss', async () => {
  reset();
  // Random-looking summaries compress badly, forcing more than one chunk.
  const big = { issues: Array.from({ length: 12000 }, (_, i) => ({ key: `DEMO-${i}`, s: randomBytes(32).toString('hex') })) };
  assert.equal(await sc.writeSharedCache('getTestCases', payload, big, 0), true);
  const key = sc.sharedCacheKey('getTestCases', payload);
  assert.ok(store.get(key).n > 1, 'expected several chunks');
  assert.deepEqual(await sc.readSharedCache('getTestCases', payload), big);
  store.delete(`${key}#2`);
  assert.equal(await sc.readSharedCache('getTestCases', payload), undefined);
});

test('KVS errors never break the resolver', async () => {
  reset();
  const origGet = kvs.get;
  const origSet = kvs.set;
  kvs.get = async () => { throw new Error('kvs down'); };
  kvs.set = async () => { throw new Error('kvs down'); };
  try {
    assert.equal(await sc.readSharedCache('getTestCases', payload), undefined);
    assert.equal(await sc.writeSharedCache('getTestCases', payload, cases(1), 0), false);
    await sc.bumpSharedCacheVersion();
  } finally {
    kvs.get = origGet;
    kvs.set = origSet;
  }
});
