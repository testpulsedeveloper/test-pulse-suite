import { QueryClient } from '@tanstack/react-query';
import { invoke as forgeInvoke } from '@forge/bridge';

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 180_000,
      gcTime: 600_000,
      refetchOnWindowFocus: false,
      retry: 1,
    },
  },
});

// ── IndexedDB + L1 Memory Cache (No 5 MB sessionStorage ceiling, non-blocking, 0 calls within TTL) ──
const IDB_NAME = 'testpulse_cache_db_v6';
const IDB_STORE = 'queries';
const _l1Cache = new Map(); // key -> { ts, data }
let _idbPromise = null;
let _idbHydratedPromise = null;

const openCacheDb = () => {
  if (_idbPromise) return _idbPromise;
  _idbPromise = new Promise((resolve) => {
    try {
      if (typeof window === 'undefined' || !window.indexedDB) {
        resolve(null);
        return;
      }
      const req = window.indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE, { keyPath: 'key' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch (_) {
      resolve(null);
    }
  });
  return _idbPromise;
};

// Preload all IndexedDB entries into L1 memory on iframe startup (~5ms)
const ensureIdbHydrated = () => {
  if (_idbHydratedPromise) return _idbHydratedPromise;
  _idbHydratedPromise = (async () => {
    try {
      // Clean up legacy sessionStorage entries that could waste quota
      if (typeof window !== 'undefined' && window.sessionStorage) {
        const toDelete = [];
        for (let i = 0; i < window.sessionStorage.length; i++) {
          const k = window.sessionStorage.key(i);
          if (k && (k.startsWith('tp_sc_v1:') || (k.startsWith('tp_') && k.endsWith('_tc')))) {
            toDelete.push(k);
          }
        }
        toDelete.forEach((k) => window.sessionStorage.removeItem(k));
      }
    } catch (_) {}

    const db = await openCacheDb();
    if (!db) return;
    await new Promise((resolve) => {
      try {
        const tx = db.transaction(IDB_STORE, 'readonly');
        const store = tx.objectStore(IDB_STORE);
        const req = store.getAll();
        req.onsuccess = () => {
          const rows = req.result || [];
          const now = Date.now();
          rows.forEach((row) => {
            if (row && row.key && typeof row.ts === 'number' && now - row.ts < 1_800_000) {
              _l1Cache.set(row.key, { ts: row.ts, data: row.data });
            }
          });
          resolve();
        };
        req.onerror = () => resolve();
      } catch (_) {
        resolve();
      }
    });
  })();
  return _idbHydratedPromise;
};

// Start hydrating immediately on module load
ensureIdbHydrated();

// ── Folder backup (v4.35.0) ──
// On 2026-11-19 a Jira outage made the server replace the folder tree of a project with a single
// folder. The only copies of the lost tree were the ones cached in users' browsers, and every
// reload overwrote them. Now, before the cached tree of a project is replaced by one that LACKS
// some of its folders, the old copy is kept under a separate key (`tpbackup:` prefix, which the
// cache invalidation never touches). A project admin can then restore it from the repository.
const FOLDERS_BACKUP_PREFIX = 'tpbackup:';

/** Ids of the folders in a cached getFolders answer. */
const folderIdsOf = (data) => new Set((Array.isArray(data) ? data : []).map((f) => String(f?.id)));

/** true when `previous` has at least one folder that `next` does not have. */
const losesFolders = (previous, next) => {
  if (!Array.isArray(previous) || previous.length === 0) return false;
  const kept = folderIdsOf(next);
  return previous.some((f) => !kept.has(String(f?.id)));
};

const writePersistentCache = (key, data) => {
  if (data && (data._isError || data.error)) return;
  const entry = { ts: Date.now(), data };
  _l1Cache.set(key, entry);
  openCacheDb().then((db) => {
    if (!db) return;
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      const store = tx.objectStore(IDB_STORE);
      if (key.startsWith('getFolders|')) {
        // Read the copy about to be replaced (and any older backup) in the SAME transaction, so
        // the backup is written before the old copy is gone.
        const backupKey = `${FOLDERS_BACKUP_PREFIX}${key}`;
        const oldReq = store.get(key);
        oldReq.onsuccess = () => {
          const old = oldReq.result;
          const backupReq = store.get(backupKey);
          backupReq.onsuccess = () => {
            const backup = backupReq.result;
            // Keep the backup with the most folders; a smaller copy never replaces a bigger one.
            if (old && losesFolders(old.data, data) && (!backup || (old.data?.length || 0) >= (backup.data?.length || 0))) {
              store.put({ key: backupKey, ts: old.ts, data: old.data });
            }
            store.put({ key, ts: entry.ts, data: entry.data });
          };
          backupReq.onerror = () => store.put({ key, ts: entry.ts, data: entry.data });
        };
        oldReq.onerror = () => store.put({ key, ts: entry.ts, data: entry.data });
        return;
      }
      store.put({ key, ts: entry.ts, data: entry.data });
    } catch (_) {}
  });
};

/**
 * Best copy of the folder tree of a project kept in THIS browser that has folders the server no
 * longer has (v4.35.0). Looks at the backups and also at any cached getFolders answer for the
 * project (an old one may still be there if it was not overwritten yet).
 *
 * @param {string|number} projectId - Project of the repository.
 * @param {Array<Object>} currentFolders - Folders the server returned now.
 * @returns {Promise<{folders: Array<Object>, savedAt: number, missing: number}|null>}
 *   `missing` = how many folders of the copy are not in `currentFolders`; null when none.
 */
export const findFoldersBackup = async (projectId, currentFolders) => {
  const db = await openCacheDb();
  if (!db) return null;
  const rows = await new Promise((resolve) => {
    try {
      const req = db.transaction(IDB_STORE, 'readonly').objectStore(IDB_STORE).getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => resolve([]);
    } catch (_) {
      resolve([]);
    }
  });
  const current = folderIdsOf(currentFolders);
  let best = null;
  for (const row of rows) {
    const key = String(row?.key || '');
    const bare = key.startsWith(FOLDERS_BACKUP_PREFIX) ? key.slice(FOLDERS_BACKUP_PREFIX.length) : key;
    if (!bare.startsWith('getFolders|') || !Array.isArray(row.data)) continue;
    let payload = null;
    try {
      payload = JSON.parse(bare.slice('getFolders|'.length));
    } catch (_) {
      continue;
    }
    if (String(payload?.projectId) !== String(projectId)) continue;
    const missing = row.data.filter((f) => !current.has(String(f?.id))).length;
    if (missing > 0 && (!best || missing > best.missing)) best = { folders: row.data, savedAt: row.ts, missing };
  }
  return best;
};

export const clearPersistentCache = () => {
  _l1Cache.clear();
  openCacheDb().then((db) => {
    if (!db) return;
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).clear();
    } catch (_) {}
  });
};

// ── Perf instrumentation (Fase 0) + @tanstack/react-query + IndexedDB Cache Bridge ──
const TP_PERF = { startedAt: Date.now(), byName: {} };
const _computePercentile = (sortedArr, p) => {
  if (!sortedArr.length) return 0;
  const idx = Math.min(sortedArr.length - 1, Math.max(0, Math.ceil((p / 100) * sortedArr.length) - 1));
  return sortedArr[idx];
};
const _tpStat = (name) =>
  (TP_PERF.byName[name] = TP_PERF.byName[name] || {
    calls: 0,
    deduped: 0,
    cached: 0,
    diskHits: 0,
    errors: 0,
    r429: 0,
    totalMs: 0,
    maxMs: 0,
    samples: [],
  });

if (typeof window !== 'undefined') {
  window.tpStats = (reset = false) => {
    if (reset) {
      TP_PERF.byName = {};
      TP_PERF.startedAt = Date.now();
      queryClient.clear();
      clearPersistentCache();
      return 'reset';
    }
    const mins = ((Date.now() - TP_PERF.startedAt) / 60000).toFixed(1);
    const rows = Object.entries(TP_PERF.byName)
      .map(([name, s]) => {
        const sorted = Array.isArray(s.samples) ? [...s.samples].sort((a, b) => a - b) : [];
        const p50 = _computePercentile(sorted, 50);
        const p95 = _computePercentile(sorted, 95);
        const maxMs = sorted.length ? sorted[sorted.length - 1] : (s.maxMs || 0);
        return {
          resolver: name,
          calls: s.calls,
          deduped: s.deduped,
          ramHits: s.cached,
          diskHits: s.diskHits,
          errors: s.errors,
          r429: s.r429,
          avgMs: s.calls ? Math.round(s.totalMs / s.calls) : 0,
          p50,
          p95,
          maxMs,
        };
      })
      .sort((a, b) => b.calls - a.calls);
    const total = rows.reduce((acc, r) => acc + r.calls, 0);
    console.log(`[tpStats] ${total} llamadas reales al backend en ${mins} min`);
    console.table(rows);
    return rows;
  };
}

// v6.1.5 — data is loaded the FIRST time a module is opened in the work session and then kept
// (memory + IndexedDB): coming back to Jira, reopening Test Pulse or switching modules spends no
// Jira calls. Jira limits the app with an HOURLY quota shared by everybody (2026-12-02), so data
// is refreshed only by the person's own changes (mutations invalidate what they touch) and by the
// refresh button, which reloads ONLY the module being shown (invalidateModuleCache).
const SESSION_TTL = 12 * 60 * 60 * 1000;
// Details of one case / bug / run: kept 30 min (they are opened one at a time).
const DETAIL_TTL = 30 * 60 * 1000;

// All read-only resolvers with their freshness TTL in ms (0 calls to Jira while within TTL)
const TP_QUERY_RESOLVERS = {
  // Static / metadata catalogs (10 min TTL)
  getFields: 600_000,
  getProjectIssueTypes: 600_000,
  getProjectIssueTypeFields: 600_000,
  getTestCaseCreateMeta: 600_000,
  getIssueLinkTypes: 600_000,
  getSnapshotFieldMapping: 600_000,
  getBulkMapping: 600_000,
  getAttachmentContent: 600_000,
  getProjects: 300_000,
  getAllowedProjects: 300_000,
  isProjectAllowed: 300_000,
  checkAdminPermission: 300_000,
  getConfig: SESSION_TTL,
  // One-call project bootstrap (v4.14.0). Not preserved on any mutation: it includes cycles.
  getProjectBootstrap: SESSION_TTL,
  getReportAutomationConfig: SESSION_TTL,
  getProjectCyclesMigrationStatus: SESSION_TTL,
  // Operational test management data (3 min strict TTL -> 0 JQL calls when re-entering)
  getFolders: SESSION_TTL,
  getTestPlans: SESSION_TTL,
  getTestCycles: SESSION_TTL,
  getTestCases: SESSION_TTL,
  getRequirements: SESSION_TTL,
  // Ciclo de vida (v4.17.0): figures of phases 3 and 4 for the epics of an initiative.
  // v8.0.5: kept only a minute here. The server has a copy for everybody that costs no Jira points;
  // a long copy in this browser would keep showing figures from before a change.
  getLifecycleProgress: 60_000,
  getExecutionReport: SESSION_TTL,
  getProjectUnlinkedBugs: SESSION_TTL,
  getCycleExecutionSummary: SESSION_TTL,
  getCycleExecution: SESSION_TTL,
  getCycleTestRuns: SESSION_TTL,
  getTestCaseDetails: DETAIL_TTL,
  getTestCaseDetailsBatch: DETAIL_TTL,
  getBugsBatch: DETAIL_TTL,
  getBugDetailsBatch: DETAIL_TTL,
  getBugsResolutionTime: SESSION_TTL,
  getTestCaseHistory: DETAIL_TTL,
  getIssueDescription: DETAIL_TTL,
  getBugFullDetails: DETAIL_TTL,
  getTestExecution: 45_000,
  searchAssignableUsers: 120_000,
};

/**
 * v6.1.5 — what the refresh button reloads in each module (and nothing else). The project
 * bootstrap is included wherever cycles / plans / folders change, so reopening Test Pulse later
 * shows the refreshed data too.
 */
const MODULE_RESOLVERS = {
  home: ['getProjectBootstrap', 'getTestCycles', 'getTestPlans', 'getExecutionReport', 'getCycleExecutionSummary'],
  design: ['getProjectBootstrap', 'getTestCases', 'getFolders', 'getRequirements', 'getTestCaseDetails', 'getTestCaseDetailsBatch', 'getTestCaseHistory', 'getIssueDescription'],
  planning: ['getProjectBootstrap', 'getTestCycles', 'getTestPlans', 'getCycleExecutionSummary', 'getCycleExecution', 'getCycleTestRuns'],
  execution: ['getProjectBootstrap', 'getTestCycles', 'getTestPlans', 'getCycleExecutionSummary', 'getCycleExecution', 'getCycleTestRuns', 'getTestExecution', 'getBugsBatch', 'getBugDetailsBatch', 'getBugFullDetails'],
  reports: ['getProjectBootstrap', 'getTestCycles', 'getTestPlans', 'getExecutionReport', 'getProjectUnlinkedBugs', 'getBugsBatch', 'getBugDetailsBatch', 'getBugsResolutionTime', 'getCycleExecutionSummary'],
  lifecycle: ['getLifecycleProgress'],
  config: ['getProjectBootstrap', 'getConfig', 'getReportAutomationConfig', 'getFields', 'getProjectIssueTypes', 'getBulkMapping', 'getSnapshotFieldMapping']
};


// Static catalogs that should NEVER be wiped during operational test/cycle/execution mutations
const TP_STATIC_CATALOG_RESOLVERS = new Set([
  'getFields',
  'getProjectIssueTypes',
  'getProjectIssueTypeFields',
  'getTestCaseCreateMeta',
  'getIssueLinkTypes',
  'getProjects',
  'isProjectAllowed',
  'checkAdminPermission',
  'getAttachmentContent',
  'searchAssignableUsers',
]);

// Mutations that only affect Cycles, Plans, Execution & Reports (preserve Test Case Repository & Requirements cache)
const TP_EXECUTION_OR_SCHEDULE_MUTATIONS = new Set([
  'saveCycleSchedule',
  'savePlanSchedule',
  'linkCycleToPlan',
  'unlinkCycleFromPlan',
  'updateTestStatus',
  'saveTestExecution',
  'updateTestRunExecution',
  'bulkAssignTestRuns',
  'syncCycleIndexWithRuns',
  'rebuildCycleIndex',
]);

// Queries preserved when an execution/schedule mutation occurs
const TP_REPOSITORY_PRESERVED_ON_EXEC_MUTATION = new Set([
  ...TP_STATIC_CATALOG_RESOLVERS,
  'getConfig',
  'getSnapshotFieldMapping',
  'getBulkMapping',
  'getReportAutomationConfig',
  'getFolders',
  'getTestCases',
  'getRequirements',
]);

// Explicit write/mutation resolvers that modify state and should invalidate cache
const TP_MUTATION_RESOLVERS = new Set([
  // v5.7.0: applying an AREX suggestion rewrites the issue description.
  'applyArexSuggestion',
  'setConfig',
  'saveReportAutomationConfig',
  'saveBulkMapping',
  'setSnapshotFieldMapping',
  'createTestCase',
  'bulkCreateTestCases',
  'bulkLinkToFolder',
  'saveTestCaseDetails',
  'saveTestCase',
  'linkCaseToFolder',
  'linkCasesToRequirement',
  'createFolder',
  'updateFolder',
  'deleteFolder',
  'restoreFolders',
  'restoreFolderVersion',
  'moveFolder',
  'createTestSet',
  'createTestCycle',
  'renameTestIssue',
  'addTestToCycle',
  'addMultipleTestsToCycle',
  'removeTestFromCycle',
  'removeManyTestsFromCycle',
  'linkTestToFolder',
  'updateTestStatus',
  'saveTestExecution',
  'updateTestRunExecution',
  'createTestRunsForCycle',
  'uploadAttachment',
  'deleteAttachment',
  'linkCycleToPlan',
  'unlinkCycleFromPlan',
  'savePlanSchedule',
  'saveCycleSchedule',
  'createBugAndLink',
  'updateBugIssue',
  'addBugComment',
  'linkBugToTest',
  'bulkAssignTestRuns',
  'addBulkTestsToCycle',
  'syncCycleIndexWithRuns',
  'rebuildCycleIndex',
  'setAllowedProjects',
  'resyncTestRunsBatch',
  'deleteProjectEntity',
  'deleteTestCases',
  'deleteTestCycle',
]);

// Selective cache invalidation: preserves immutable catalogs & unrelated modules to prevent post-mutation JQL storms
export const invalidateScopedCache = (mutationName) => {
  const preserveSet = TP_EXECUTION_OR_SCHEDULE_MUTATIONS.has(mutationName)
    ? TP_REPOSITORY_PRESERVED_ON_EXEC_MUTATION
    : TP_STATIC_CATALOG_RESOLVERS;

  const keysToDelete = [];
  for (const key of _l1Cache.keys()) {
    const resolverName = key.split('|')[0];
    if (!preserveSet.has(resolverName)) {
      keysToDelete.push(key);
    }
  }
  keysToDelete.forEach((k) => _l1Cache.delete(k));

  openCacheDb().then((db) => {
    if (!db || keysToDelete.length === 0) return;
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      const store = tx.objectStore(IDB_STORE);
      keysToDelete.forEach((k) => store.delete(k));
    } catch (_) {}
  });

  queryClient.invalidateQueries({
    predicate: (query) => {
      const resolverName = Array.isArray(query.queryKey) ? query.queryKey[1] : null;
      return !resolverName || !preserveSet.has(resolverName);
    },
  });
};

/**
 * Forgets every cached answer of ONE resolver (memory, IndexedDB and React Query), so the next
 * call goes to the server. Used by "Actualizar" buttons that must show fresh data (v4.29.0).
 *
 * @param {string} resolverName - e.g. 'getLifecycleProgress'.
 */
export const invalidateResolverCache = (resolverName) => {
  const keysToDelete = [..._l1Cache.keys()].filter((key) => key.split('|')[0] === resolverName);
  keysToDelete.forEach((k) => _l1Cache.delete(k));
  openCacheDb().then((db) => {
    if (!db || keysToDelete.length === 0) return;
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      const store = tx.objectStore(IDB_STORE);
      keysToDelete.forEach((k) => store.delete(k));
    } catch (_) {}
  });
  queryClient.removeQueries({
    predicate: (query) => Array.isArray(query.queryKey) && query.queryKey[1] === resolverName,
  });
};

// v4.30.2: views kept in memory (Lifecycle) subscribe here to learn that data changed elsewhere
// (a cycle created in Planning, a status saved in Execution…) and refresh when shown again.
const _mutationListeners = new Set();

/**
 * Calls `listener(resolverName)` after every successful change made through `invoke`.
 *
 * @param {(name: string) => void} listener
 * @returns {() => void} Unsubscribe function.
 */
export const subscribeToMutations = (listener) => {
  _mutationListeners.add(listener);
  return () => _mutationListeners.delete(listener);
};

const _tpInFlight = new Map();

// Frontend concurrency semaphore for read queries (prevents simultaneous Forge bridge stampedes -> HTTP 429)
const MAX_CONCURRENT_READS = 4;
let _activeReadCount = 0;
const _readWaitQueue = [];

const acquireReadSlot = () => {
  if (_activeReadCount < MAX_CONCURRENT_READS) {
    _activeReadCount++;
    return Promise.resolve();
  }
  return new Promise((resolve) => _readWaitQueue.push(resolve));
};

const releaseReadSlot = () => {
  if (_readWaitQueue.length > 0) {
    const next = _readWaitQueue.shift();
    next();
  } else {
    _activeReadCount = Math.max(0, _activeReadCount - 1);
  }
};

export const rawInvoke = async (name, payload) => {
  const s = _tpStat(name);
  const isReadQuery = TP_QUERY_RESOLVERS[name] !== undefined;
  if (isReadQuery) {
    await acquireReadSlot();
  }
  const t0 = Date.now();
  try {
    const maxAttempts = isReadQuery ? 2 : 1;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      s.calls++;
      try {
        const res = await forgeInvoke(name, payload);
        // Check if resolver returned a soft 429 error object
        if (
          isReadQuery &&
          attempt < maxAttempts &&
          res &&
          typeof res === 'object' &&
          String(res.error || '').includes('429')
        ) {
          s.r429++;
          await new Promise((r) => setTimeout(r, 1200 + Math.floor(Math.random() * 600)));
          continue;
        }
        return res;
      } catch (e) {
        const is429 = Boolean(e && (e.status === 429 || String(e.message || '').includes('429')));
        if (is429) s.r429++;
        if (isReadQuery && is429 && attempt < maxAttempts) {
          await new Promise((r) => setTimeout(r, 1400 + Math.floor(Math.random() * 600)));
          continue;
        }
        s.errors++;
        console.warn('Forge invoke failed:', e);
        if (!e) {
          throw new Error('NEEDS_AUTHENTICATION_ERR');
        }
        throw e;
      }
    }
  } finally {
    const elapsed = Date.now() - t0;
    s.totalMs += elapsed;
    if (elapsed > (s.maxMs || 0)) s.maxMs = elapsed;
    if (Array.isArray(s.samples)) {
      s.samples.push(elapsed);
      if (s.samples.length > 200) s.samples.shift();
    }
    if (isReadQuery) {
      releaseReadSlot();
    }
  }
};

export const invoke = async (name, payload) => {
  const staleTime = TP_QUERY_RESOLVERS[name];
  if (staleTime === undefined) {
    const res = await rawInvoke(name, payload);
    if (TP_MUTATION_RESOLVERS.has(name)) {
      // Selective invalidation preserves static catalogs & unaffected modules
      invalidateScopedCache(name);
      _mutationListeners.forEach((listener) => { try { listener(name); } catch (_) { /* never break the call */ } });
    }
    return res;
  }

  let serializedPayload = null;
  try {
    serializedPayload = JSON.stringify(payload ?? null);
  } catch (_) {
    return rawInvoke(name, payload);
  }

  const queryKey = ['tp', name, serializedPayload];
  const inflightKey = `${name}|${serializedPayload}`;

  if (_tpInFlight.has(inflightKey)) {
    _tpStat(name).deduped++;
    return _tpInFlight.get(inflightKey);
  }

  // 1. Check React Query RAM cache
  const state = queryClient.getQueryState(queryKey);
  if (
    state &&
    state.status === 'success' &&
    !state.isInvalidated &&
    Date.now() - state.dataUpdatedAt < staleTime
  ) {
    _tpStat(name).cached++;
    return state.data;
  }

  // 2. Ensure IndexedDB is hydrated into _l1Cache (~5ms on very first call after iframe open)
  await ensureIdbHydrated();
  const diskEntry = _l1Cache.get(inflightKey);
  if (diskEntry && Date.now() - diskEntry.ts < staleTime) {
    // Fresh in IndexedDB -> 0 calls to Jira, instant return!
    _tpStat(name).diskHits++;
    queryClient.setQueryData(queryKey, diskEntry.data, { updatedAt: diskEntry.ts });
    return diskEntry.data;
  }

  // 3. Network fetch via React Query (only when cache is missing or expired > TTL)
  const promise = queryClient
    .fetchQuery({
      queryKey,
      queryFn: async () => {
        const result = await rawInvoke(name, payload);
        const isErr =
          !result ||
          result._isError ||
          result.error ||
          (Array.isArray(result) && result.length > 0 && result[0]?.id === '999999');
        if (isErr) {
          setTimeout(() => queryClient.removeQueries({ queryKey, exact: true }), 0);
        } else {
          writePersistentCache(inflightKey, result);
        }
        return result;
      },
      staleTime,
    })
    .finally(() => {
      _tpInFlight.delete(inflightKey);
    });

  _tpInFlight.set(inflightKey, promise);
  return promise;
};

/**
 * Rewrites (or deletes) every cached folder tree of a project in this browser: the backups and
 * the plain getFolders answers (v4.35.0). `change(rowData)` returns the new list, or null to
 * delete the row.
 */
const rewriteFolderRows = async (projectId, change) => {
  const db = await openCacheDb();
  if (!db) return;
  await new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      const store = tx.objectStore(IDB_STORE);
      const req = store.getAll();
      req.onsuccess = () => {
        for (const row of req.result || []) {
          const key = String(row?.key || '');
          const bare = key.startsWith(FOLDERS_BACKUP_PREFIX) ? key.slice(FOLDERS_BACKUP_PREFIX.length) : key;
          if (!bare.startsWith('getFolders|')) continue;
          let payload = null;
          try { payload = JSON.parse(bare.slice('getFolders|'.length)); } catch (_) { continue; }
          if (String(payload?.projectId) !== String(projectId)) continue;
          const next = change(Array.isArray(row.data) ? row.data : []);
          if (next === null) {
            store.delete(key);
            _l1Cache.delete(key);
          } else {
            store.put({ ...row, data: next });
          }
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch (_) {
      resolve();
    }
  });
};

/**
 * "Descartar": forgets every copy of this browser that has folders the server no longer has,
 * so the restore notice does not come back for them.
 */
export const discardFoldersBackup = (projectId, currentFolders) => {
  const current = folderIdsOf(currentFolders);
  return rewriteFolderRows(projectId, (data) => (data.some((f) => !current.has(String(f?.id))) ? null : data));
};

/**
 * After a folder is deleted ON PURPOSE from this browser, removes it (and its subfolders) from
 * the cached copies, so it is never offered back as "lost".
 */
export const dropFoldersFromCache = (projectId, deletedIds) => {
  const gone = new Set([...(deletedIds || [])].map(String));
  if (gone.size === 0) return Promise.resolve();
  return rewriteFolderRows(projectId, (data) => data.filter((f) => !gone.has(String(f?.id))));
};

/** v6.1.5 — forgets the cached data of ONE module (the refresh button of that module). */
export const invalidateModuleCache = (moduleId) => {
  (MODULE_RESOLVERS[moduleId] || MODULE_RESOLVERS.home).forEach((name) => invalidateResolverCache(name));
};
