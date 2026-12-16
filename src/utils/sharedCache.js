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
 * asks the same thing gets the stored copy and Jira is not called at all.
 *
 * Freshness (v6.4.1: event-driven, as agreed with the QA lead)
 * ---------
 *  - A copy is loaded ONCE per day: it is valid while it belongs to the same calendar day in
 *    Mexico City time. The first person who opens Test Pulse each day pays the Jira points.
 *  - After that, Jira is read again only on specific events:
 *      · any change made THROUGH Test Pulse (create / edit / delete / move a case, link to a
 *        folder or requirement…) calls `bumpSharedCacheVersion()`;
 *      · the refresh button of the Diseño module (resolver `refreshSharedCache`), for changes
 *        made directly in Jira.
 *    The version is part of the check, so all copies become stale at once.
 *  - KVS deletes the entries by itself after `KVS_TTL_HOURS` (no clean-up job needed).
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
// KVS removes entries on its own after this time (longer than one day, the longest a copy is used).
const KVS_TTL_HOURS = 26;
// Calendar day used to decide whether a copy is still "today's".
const CACHE_TIME_ZONE = 'America/Mexico_City';
const VERSION_KEY = 'tpsc-version';
// v6.5.1: time of the last HARD invalidation (refresh button, project configuration).
const HARD_KEY = 'tpsc-hard';
// v6.5.1: after an ordinary change (move/edit a case) a copy stays valid for this long. Without it,
// a team editing cases all day invalidated the copy on every move and EVERY visitor reloaded the
// 500-case pages from Jira (≈500 points each): 535 reloads / 211,000 points in one day, and a 429.
// Now a copy is rebuilt at most once per GRACE_MS after changes; the person who made the change
// already sees it on screen (optimistic update), the others see it within a few minutes.
const GRACE_MS = 3 * 60_000;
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

/** Calendar day (YYYY-MM-DD) of a timestamp in Mexico City time. */
export function mexicoDay(ms) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: CACHE_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
}

/**
 * Is a copy written at `at` still usable now?
 *  - `{ sameDay: true }`: only while it is the same calendar day in Mexico City.
 *  - `{ maxAgeMs }`: only while it is younger than that.
 *  - `{ byAgeOnly: true }` (v8.0.5, used by readSharedCache): changes made in Test Pulse do not
 *    retire the copy, only its age does. For answers that are very expensive to read again.
 */
export function isFresh(at, freshness, now = Date.now()) {
  if (!at) return false;
  if (freshness?.sameDay && mexicoDay(at) !== mexicoDay(now)) return false;
  if (freshness?.maxAgeMs && now - at > freshness.maxAgeMs) return false;
  return true;
}

/** Current version of the shared cache (0 if it was never bumped). */
async function readVersion() {
  const v = await storage.get(VERSION_KEY).catch(() => null);
  return Number(v?.v) || 0;
}

/**
 * Mark every shared copy as outdated. Called after any Test Pulse change to cases, folders or
 * requirements. Cheap: a single KVS write, no Jira call.
 *  - Ordinary change (default): copies younger than GRACE_MS keep being served, older ones reload.
 *  - `hard: true` (refresh button, project configuration): every copy written before now is ignored.
 */
export async function bumpSharedCacheVersion({ hard = false } = {}) {
  const now = Date.now();
  await storage.set(VERSION_KEY, { v: now }).catch(() => {});
  if (hard) await storage.set(HARD_KEY, { t: now }).catch(() => {});
}

async function readHardTime() {
  const h = await storage.get(HARD_KEY).catch(() => null);
  return Number(h?.t) || 0;
}

/**
 * HARD invalidation for the refresh BUTTON: ignored if another hard invalidation happened less
 * than `minGapMs` ago, so several people pressing refresh at once (or one person pressing it
 * repeatedly) cause a single reload from Jira. Returns true if it invalidated.
 */
export async function bumpSharedCacheVersionThrottled(minGapMs = 60_000) {
  const lastHard = await readHardTime();
  if (lastHard && Date.now() - lastHard < minGapMs) return false;
  await bumpSharedCacheVersion({ hard: true });
  return true;
}

/**
 * Read a shared copy. Returns `undefined` on a miss (absent, from another day / too old, older
 * than the last change, or unreadable) so the caller asks Jira; never throws.
 */
export async function readSharedCache(name, payload, freshness = { sameDay: true }) {
  try {
    const key = sharedCacheKey(name, payload);
    const [meta, version, hardTime] = await Promise.all([storage.get(key), readVersion(), readHardTime()]);
    if (!meta || (!Array.isArray(meta.c) && !(meta.n > 0))) return undefined;
    const writtenAt = Number(meta.at || 0);
    if (!isFresh(writtenAt, freshness)) return undefined;
    if (!freshness?.byAgeOnly) {
      // A hard invalidation (refresh button, configuration) kills every older copy at once.
      if (writtenAt < hardTime) return undefined;
      // After an ordinary change the copy is still served for GRACE_MS, then rebuilt once.
      if (Number(meta.ver || 0) !== version && Date.now() - writtenAt >= GRACE_MS) return undefined;
    }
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
    const ttl = { ttl: { value: KVS_TTL_HOURS, unit: 'HOURS' } };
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
/** Exposed for tests. */
export const SHARED_CACHE_GRACE_MS = GRACE_MS;
