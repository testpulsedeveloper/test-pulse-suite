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
  assert.equal(await sc.readSharedCache('getTestCases', payload, 60_000), undefined);
  const ver = await sc.currentSharedCacheVersion();
  assert.equal(await sc.writeSharedCache('getTestCases', payload, cases(3), ver), true);
  assert.deepEqual(await sc.readSharedCache('getTestCases', payload, 60_000), cases(3));
  // Entries are written with a KVS TTL so they disappear on their own.
  assert.ok(setCalls.every(c => c.options?.ttl?.value > 0));
});

test('a copy older than maxAge is ignored', async () => {
  reset();
  await sc.writeSharedCache('getTestCases', payload, cases(2), 0);
  const key = sc.sharedCacheKey('getTestCases', payload);
  store.set(key, { ...store.get(key), at: Date.now() - 10 * 60_000 });
  assert.equal(await sc.readSharedCache('getTestCases', payload, 5 * 60_000), undefined);
});

test('a change through Test Pulse invalidates every copy', async () => {
  reset();
  await sc.writeSharedCache('getTestCases', payload, cases(2), await sc.currentSharedCacheVersion());
  await sc.writeSharedCache('getRequirements', payload, [{ key: 'DEMO-1' }], await sc.currentSharedCacheVersion());
  await sc.bumpSharedCacheVersion();
  assert.equal(await sc.readSharedCache('getTestCases', payload, 60_000), undefined);
  assert.equal(await sc.readSharedCache('getRequirements', payload, 60_000), undefined);
});

test('a copy tagged with a version older than the current one is stale', async () => {
  reset();
  const before = await sc.currentSharedCacheVersion();
  await sc.bumpSharedCacheVersion(); // someone changed a case while Jira was answering
  await sc.writeSharedCache('getTestCases', payload, cases(2), before);
  assert.equal(await sc.readSharedCache('getTestCases', payload, 60_000), undefined);
});

test('big values are split in chunks and read back; a missing chunk is a miss', async () => {
  reset();
  // Random-looking summaries compress badly, forcing more than one chunk.
  const big = { issues: Array.from({ length: 12000 }, (_, i) => ({ key: `DEMO-${i}`, s: randomBytes(32).toString('hex') })) };
  assert.equal(await sc.writeSharedCache('getTestCases', payload, big, 0), true);
  const key = sc.sharedCacheKey('getTestCases', payload);
  assert.ok(store.get(key).n > 1, 'expected several chunks');
  assert.deepEqual(await sc.readSharedCache('getTestCases', payload, 60_000), big);
  store.delete(`${key}#2`);
  assert.equal(await sc.readSharedCache('getTestCases', payload, 60_000), undefined);
});

test('KVS errors never break the resolver', async () => {
  reset();
  const origGet = kvs.get;
  const origSet = kvs.set;
  kvs.get = async () => { throw new Error('kvs down'); };
  kvs.set = async () => { throw new Error('kvs down'); };
  try {
    assert.equal(await sc.readSharedCache('getTestCases', payload, 60_000), undefined);
    assert.equal(await sc.writeSharedCache('getTestCases', payload, cases(1), 0), false);
    await sc.bumpSharedCacheVersion();
  } finally {
    kvs.get = origGet;
    kvs.set = origSet;
  }
});
