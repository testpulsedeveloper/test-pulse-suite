/**
 * sharedCache.js — one copy of the heavy lists for EVERYONE (Test Pulse 6.4.0).
 *
 * Why it exists
 * -------------
 * Jira charges "points" for every search: 1 per request + 1 per issue returned, out of a global
 * quota of ~65,000 points per hour for the whole app. Loading the case repository of a project
 * (getTestCases) returns 500 cases per call ≈ 500 points, and every tester who opened Test Pulse
 * paid it again, because the existing cache (queryClient.js) lives in EACH browser. On
 * 2026-12-03 that single screen used 73 % of the points and Jira blocked Test Pulse three times.
 *
 * What it does
 * ------------
 * The answer of a cacheable resolver is stored in Forge KVS (the app's own storage, which costs
 * no Jira points) under a key made of: resolver name + a hash of its payload. The next person who
 * asks the same thing within `maxAgeMs` gets the stored copy and Jira is not called at all.
 *
 * Freshness
 * ---------
 *  - Every copy lives at most `maxAgeMs` (5 minutes by default) — changes made directly in Jira
 *    show up after that.
 *  - Every change made THROUGH Test Pulse (create / edit / delete / move a case, link to a
 *    folder or requirement…) calls `bumpSharedCacheVersion()`. The version is part of the check,
 *    so all copies become stale at once and the next read goes to Jira.
 *  - KVS deletes the entries by itself after `KVS_TTL_MINUTES` (no clean-up job needed).
 *
 * Security
 * --------
 * The caller (src/index.js) only uses this cache for resolvers whose answer depends on the
 * PROJECT and not on the user, and only after `enforceProjectScope` has confirmed that the user
 * can browse that project. The project id is part of the payload, therefore part of the key.
 *
 * Size
 * ----
 * A KVS value can hold ~240 KB. 500 cases are ~770 KB of JSON, so the value is gzip-compressed
 * (JSON compresses ~8×) and, if still too big, split in chunks of CHUNK_CHARS characters.
 */
import { kvs as storage } from '@forge/kvs';
import { createHash } from 'node:crypto';
import { gzipSync, gunzipSync } from 'node:zlib';

// Characters per KVS entry (base64 text). Below the ~240 KB KVS limit with a safety margin.
const CHUNK_CHARS = 200_000;
// Values that would need more chunks than this are not cached (too big to be worth it).
const MAX_CHUNKS = 8;
// KVS removes entries on its own after this time (longer than any maxAgeMs we use).
const KVS_TTL_MINUTES = 30;
const VERSION_KEY = 'tpsc-version';
const PREFIX = 'tpsc:';

/**
 * JSON.stringify with object keys sorted, so the same payload always gives the same text
 * (and therefore the same hash), whatever the order the browser built it in.
 */
export function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const keys = Object.keys(value).filter(k => value[k] !== undefined).sort();
  return `{${keys.map(k => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
}

/** Short, KVS-safe key for a resolver + payload. */
export function sharedCacheKey(name, payload) {
  const hash = createHash('sha1').update(stableStringify(payload || {})).digest('hex');
  return `${PREFIX}${name}:${hash}`;
}

/** Compress a value and split it in base64 chunks. Returns null when it is too big. */
export function packValue(value) {
  const b64 = gzipSync(Buffer.from(JSON.stringify(value), 'utf8')).toString('base64');
  const chunks = [];
  for (let i = 0; i < b64.length; i += CHUNK_CHARS) chunks.push(b64.slice(i, i + CHUNK_CHARS));
  return chunks.length <= MAX_CHUNKS ? chunks : null;
}

/** Inverse of packValue. */
export function unpackValue(chunks) {
  return JSON.parse(gunzipSync(Buffer.from(chunks.join(''), 'base64')).toString('utf8'));
}

/** Current version of the shared cache (0 if it was never bumped). */
async function readVersion() {
  const v = await storage.get(VERSION_KEY).catch(() => null);
  return Number(v?.v) || 0;
}

/**
 * Invalidate EVERY shared copy at once. Called after any Test Pulse change to cases, folders
 * or requirements. Cheap: a single KVS write, no Jira call.
 */
export async function bumpSharedCacheVersion() {
  await storage.set(VERSION_KEY, { v: Date.now() }).catch(() => {});
}

/**
 * Read a shared copy. Returns `undefined` on a miss (absent, too old, older than the last
 * change, or unreadable) so the caller asks Jira; never throws.
 */
export async function readSharedCache(name, payload, maxAgeMs) {
  try {
    const key = sharedCacheKey(name, payload);
    const [meta, version] = await Promise.all([storage.get(key), readVersion()]);
    if (!meta || (!Array.isArray(meta.c) && !(meta.n > 0))) return undefined;
    if (Date.now() - Number(meta.at || 0) > maxAgeMs) return undefined;
    if (Number(meta.ver || 0) !== version) return undefined;
    // Small values live in the meta entry itself; big ones in `<key>#1…#n`.
    let chunks = meta.c;
    if (!chunks) {
      const rest = await Promise.all(Array.from({ length: meta.n }, (_, i) => storage.get(`${key}#${i + 1}`)));
      if (rest.some(part => typeof part !== 'string')) return undefined; // a chunk expired
      chunks = rest;
    }
    return unpackValue(chunks);
  } catch (e) {
    console.warn(`[sharedCache] read failed resolver=${name}: ${e?.message || e}`);
    return undefined;
  }
}

/**
 * Store a shared copy, tagged with the version read BEFORE the Jira call (`versionAtStart`):
 * if someone changed something while Jira was answering, the copy is already stale and the
 * next reader ignores it. Never throws.
 */
export async function writeSharedCache(name, payload, value, versionAtStart) {
  try {
    const chunks = packValue(value);
    if (!chunks) return false;
    const key = sharedCacheKey(name, payload);
    const ttl = { ttl: { value: KVS_TTL_MINUTES, unit: 'MINUTES' } };
    const meta = { at: Date.now(), ver: versionAtStart };
    if (chunks.length === 1) {
      await storage.set(key, { ...meta, c: chunks }, ttl);
    } else {
      // Chunks first, meta last: a reader never sees a meta whose chunks are not written yet.
      await Promise.all(chunks.map((part, i) => storage.set(`${key}#${i + 1}`, part, ttl)));
      await storage.set(key, { ...meta, n: chunks.length }, ttl);
    }
    return true;
  } catch (e) {
    console.warn(`[sharedCache] write failed resolver=${name}: ${e?.message || e}`);
    return false;
  }
}

/** Exposed for the resolver wrapper: version to tag a copy with before calling Jira. */
export const currentSharedCacheVersion = readVersion;
