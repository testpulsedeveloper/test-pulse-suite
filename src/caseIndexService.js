/**
 * @file caseIndexService.js
 * @description Orchestration of the case index (Test Pulse 7.0.0, Forge SQL migration).
 *
 * What it does
 * ------------
 * The repository screens (Diseño / Repositorio / Ejecución) list every test case of a project.
 * Read from Jira, each list costs 1 point per case, and on 2026-12-07 those reads pushed the
 * site into Jira's 429 block. This service keeps a copy of the cases in Forge SQL and answers
 * the list from there, so a 4,000-case project costs a handful of points instead of 4,000.
 *
 * How the copy stays correct
 * --------------------------
 *  1. Full build ("rebuild"), by steps: the project's cases are read from Jira in pages ordered by
 *     id (`id > last ORDER BY id ASC`), so a build can stop at any page and continue later — from
 *     the admin card or from the scheduled trigger — without depending on a Jira page token.
 *  2. Sync on read: when someone opens the repository and the last sync is older than a minute,
 *     the cases UPDATED since then are read from Jira (`updated >= -Nm`, usually 0–5 issues) and
 *     written to SQL before answering.
 *  3. Write-through: changes Jira's `updated` does not reflect (a folder move is an issue property)
 *     and deletions made in Test Pulse are written to SQL right after Jira accepts them.
 *  4. Hourly check: Jira's count of cases is compared with SQL's; a difference (a case deleted or
 *     re-typed directly in Jira) schedules a rebuild.
 *
 * Safety rules
 * ------------
 *  - Jira stays the source of truth. If anything about the index is doubtful (not built, switched
 *    off, fields changed, SQL error), the caller reads from Jira exactly as before.
 *  - v7.8.0: every project that opens Test Pulse is enrolled automatically (ensureIndexed) and
 *    reads from SQL as soon as its first build is READY. There is no per-project switch: the
 *    rollback is the automatic fallback to Jira on any doubt or SQL error.
 *  - The copy is read from Jira AS THE APP, then served to people who can browse the project (the
 *    resolver wrapper checks that first). Jira issue security levels would make that unsafe, so a
 *    project with any case under a security level is never served from the index.
 *
 * Dependencies are passed in (`createCaseIndexService`) so the logic can be unit-tested without
 * Jira or SQL.
 */
import * as defaultDb from './sql/caseIndex.js';
import { compactIssueFields } from './utils/compactIssueFields.js';
import { getTestCaseJqlFields } from './utils/customFieldConfig.js';
import { filterValidIssueTypes, testCaseTypeCandidates } from './utils/testCaseTypes.js';
import {
  caseToRow, rowToCase, fieldsSignature, encodeCursor, decodeCursor, isIndexToken,
  syncWindowMinutes, canReadFromIndex, toSqlDateTime, fromSqlDateTime
} from './utils/caseIndexHelpers.js';

// How old the last sync may be before a first-page read syncs again.
export const SYNC_MAX_AGE_MS = 60_000;
// A sync window longer than this is not worth it: a rebuild is scheduled instead.
const MAX_SYNC_WINDOW_MINUTES = 3 * 24 * 60;
// Pages (100 issues each) a sync may read before giving up and scheduling a rebuild.
const MAX_SYNC_PAGES = 10;
// Same response budget getTestCases uses for Jira pages (Forge's response size limit).
export const RESPONSE_BUDGET_CHARS = 2_500_000;
// The case's folder lives in this issue property (see linkTestToFolder).
const FOLDER_PROPERTY = 'testops-folder-link';
// A rebuild cursor value meaning "start from the first case".
const CURSOR_START = 'start';

const isNumericId = (value) => /^\d{1,20}$/.test(String(value ?? ''));

/** Parses the JSON list of issue types stored in case_index_state.issue_types. */
function parseTypes(value) {
  try {
    const list = JSON.parse(value || '[]');
    return Array.isArray(list) ? list.map(String) : [];
  } catch (_) {
    return [];
  }
}

/**
 * Issue types a reader may be served from the index, or null when the index does not hold what
 * the reader asks for. `readerTypes` is what getTestCases would put in its JQL; when the browser
 * did not send the project's types, that list contains names the project does not have (Jira's
 * query would fail on them and retry with the project's own types), so only names the project
 * really has are kept.
 */
export function typesToServe(readerTypes, stateTypes, readerKnowsProjectTypes) {
  const stored = new Map(stateTypes.map((t) => [t.toLowerCase(), t]));
  const wanted = [...new Set((readerTypes || []).map((t) => String(t).trim()).filter(Boolean))];
  if (readerKnowsProjectTypes) {
    // Every type the reader asks for must be in the index, or the index would miss cases.
    if (!wanted.every((t) => stored.has(t.toLowerCase()))) return null;
    return wanted.map((t) => stored.get(t.toLowerCase()));
  }
  const served = wanted.map((t) => stored.get(t.toLowerCase())).filter(Boolean);
  return served.length > 0 ? [...new Set(served)] : null;
}

/**
 * A Jira issue → the case shape getTestCases returns (and its SQL row).
 * Fields the index asks for only for itself (`updated`, `security`) are removed from rawFields,
 * so the browser receives exactly the same object it gets from the Jira path.
 */
export function issueToCase(issue, readerFields) {
  const fields = { ...(issue?.fields || {}) };
  for (const extra of ['updated', 'security']) {
    if (!readerFields.includes(extra)) delete fields[extra];
  }
  return {
    id: issue.id,
    key: issue.key,
    summary: issue.fields?.summary || '',
    status: issue.fields?.status?.name || '',
    created: issue.fields?.created || '',
    folderId: issue.properties?.[FOLDER_PROPERTY]?.folderId || null,
    rawFields: compactIssueFields(fields)
  };
}

/**
 * @param {Object} deps
 * @param {Function} deps.searchPage - (jql, fields, nextPageToken) → { issues, nextPageToken, isLast } | { error }, AS THE APP.
 * @param {Function} deps.countIssues - (jql) → number | null (Jira's approximate count, AS THE APP).
 * @param {Function} deps.loadProject - (projectId) → { id, key, issueTypes, config } | null, AS THE APP.
 * @param {Object} [deps.db] - The SQL layer (src/sql/caseIndex.js); replaceable in tests.
 * @param {Function} [deps.now] - Clock, replaceable in tests.
 * @param {Function} [deps.log] - Logger.
 */
export function createCaseIndexService({ searchPage, countIssues, loadProject, db = defaultDb, now = () => Date.now(), log = console }) {

  /** What the index of a project must contain: its test-case types, the fields and their signature. */
  async function describeProject(projectId) {
    const project = await loadProject(projectId);
    if (!project?.id) throw new Error(`Proyecto ${projectId} no encontrado`);
    const tcType = project.config?.testCaseType || 'Test Case';
    const types = filterValidIssueTypes(testCaseTypeCandidates(tcType), project.issueTypes, tcType);
    const projectTypeNames = new Set((project.issueTypes || []).map((t) => String(t?.name || t).toLowerCase()));
    const realTypes = types.filter((t) => projectTypeNames.has(t.toLowerCase()));
    if (realTypes.length === 0) throw new Error(`El proyecto ${project.key || projectId} no tiene un tipo de caso de prueba reconocible`);
    const fields = getTestCaseJqlFields(project.config || {}, {});
    return { id: String(project.id), key: project.key, types: realTypes, fields, signature: fieldsSignature(fields) };
  }

  const typeListJql = (types) => types.map((t) => `"${String(t).replace(/["\\]/g, '\\$&')}"`).join(', ');

  /** Jira fields the index reads: the reader's list plus what the index needs for itself. */
  const indexFields = (fields) => [...new Set([...fields, 'updated', 'security'])];

  /**
   * Rows for SQL from a Jira page. Throws when a case has a security level (see "Safety rules").
   */
  function pageToRows(issues, projectId, fields, signature) {
    const nowMs = now();
    return (issues || []).map((issue) => {
      if (issue?.fields?.security) {
        const err = new Error('SECURITY_LEVEL: hay casos con nivel de seguridad; el índice no puede servir este proyecto');
        err.code = 'SECURITY_LEVEL';
        throw err;
      }
      return caseToRow(issueToCase(issue, fields), issue, projectId, signature, nowMs);
    });
  }

  /**
   * Schedules a full build of a project (the trigger or the admin card runs the steps).
   * Reads stay on while an EXISTING index is rebuilt with the same fields; a first build or a
   * change of fields switches reads off until the build ends.
   */
  async function requestRebuild(projectId) {
    const target = await describeProject(projectId);
    const state = await db.getCaseIndexState(target.id);
    const keepServing = state?.status === 'ready' && state.fields_signature === target.signature;
    await db.saveCaseIndexState(target.id, {
      status: keepServing ? 'ready' : 'building',
      rebuild_cursor: CURSOR_START,
      rebuild_started_at: toSqlDateTime(now()),
      last_error: null,
      // While the build runs, the stored signature and types stay those of the rows being served.
      ...(keepServing ? {} : { fields_signature: target.signature, issue_types: JSON.stringify(target.types) })
    });
    return target;
  }

  /**
   * v7.8.0 — enrolls a project in the index the first time Test Pulse sees it (bootstrap or a
   * repository read). Cheap when the project already has a state row (one SQL read); otherwise it
   * schedules the first build, which the scheduled trigger copies in steps every 5 minutes.
   * Never throws: enrollment must not break the screen that triggered it.
   *
   * @param {string|number} projectId - Numeric Jira project id.
   * @returns {Promise<{enrolled: boolean, reason?: string}>}
   */
  async function ensureIndexed(projectId) {
    const id = String(projectId || '');
    if (!isNumericId(id)) return { enrolled: false, reason: 'project-key' };
    try {
      const state = await db.getCaseIndexState(id);
      if (state) return { enrolled: false, reason: 'exists' };
      const target = await requestRebuild(id);
      log.log(`[caseIndex] auto-enrolled project=${target.key || target.id}`);
      return { enrolled: true };
    } catch (err) {
      log.warn(`[caseIndex] auto-enroll failed project=${id}: ${err?.message || err}`);
      return { enrolled: false, reason: 'error' };
    }
  }

  /**
   * Runs one step of a project's build: reads pages from Jira until `budgetMs` is used or
   * `maxIssues` were written, saving the cursor after every page so the next step continues.
   * Returns { done, written, cursor }.
   */
  async function rebuildStep(projectId, { budgetMs = 15_000, maxIssues = 2_000 } = {}) {
    const startedAt = now();
    const state = await db.getCaseIndexState(String(projectId));
    if (!state?.rebuild_cursor) return { done: true, written: 0, cursor: null, idle: true };
    const target = await describeProject(projectId);
    const fields = target.fields;
    let cursor = state.rebuild_cursor;
    let written = 0;
    try {
      while (now() - startedAt < budgetMs && written < maxIssues) {
        const afterId = cursor === CURSOR_START ? null : cursor;
        const jql = `project = ${target.id} AND issuetype in (${typeListJql(target.types)})` +
          `${afterId ? ` AND id > ${afterId}` : ''} ORDER BY id ASC`;
        const page = await searchPage(jql, indexFields(fields), null);
        if (page?.error) throw new Error(`Jira: ${String(page.error).slice(0, 300)}`);
        const issues = page.issues || [];
        if (issues.length > 0) {
          written += await db.upsertCaseRows(pageToRows(issues, target.id, fields, target.signature), { rebuild: true });
          cursor = String(issues[issues.length - 1].id);
          await db.saveCaseIndexState(target.id, { rebuild_cursor: cursor });
        }
        if (issues.length === 0 || page.isLast) {
          // Done: anything the build did not touch no longer exists as a case in Jira.
          await db.markUntouchedDeleted(target.id, state.rebuild_started_at);
          const count = await db.countActiveCases(target.id);
          await db.saveCaseIndexState(target.id, {
            status: 'ready',
            rebuild_cursor: null,
            fields_signature: target.signature,
            issue_types: JSON.stringify(target.types),
            case_count: count,
            last_rebuild_at: toSqlDateTime(now()),
            // Changes made while the build ran are picked up by the next sync.
            last_sync_at: state.rebuild_started_at,
            last_check_at: toSqlDateTime(now()),
            last_error: null
          });
          log.log(`[caseIndex] rebuild done project=${target.key || target.id} cases=${count}`);
          return { done: true, written, cursor: null, count };
        }
      }
      return { done: false, written, cursor };
    } catch (err) {
      const message = String(err?.message || err).slice(0, 500);
      // A security level makes the project unservable until someone looks at it.
      await db.saveCaseIndexState(target.id, err?.code === 'SECURITY_LEVEL'
        ? { status: 'error', rebuild_cursor: null, last_error: message }
        : { last_error: message }).catch(() => {});
      log.error(`[caseIndex] rebuild step failed project=${target.key || target.id}: ${message}`);
      return { done: false, written, cursor, error: message };
    }
  }

  /**
   * Brings a ready index up to date with what changed in Jira since the last sync.
   * Returns { synced, changed } or { synced: false, reason }.
   */
  async function syncProject(state, fields) {
    const projectId = String(state.project_id);
    const window = syncWindowMinutes(fromSqlDateTime(state.last_sync_at), now());
    if (!window || window > MAX_SYNC_WINDOW_MINUTES) {
      if (!state.rebuild_cursor) await requestRebuild(projectId);
      return { synced: false, reason: 'window' };
    }
    const types = parseTypes(state.issue_types);
    const syncStartedAt = now();
    const jql = `project = ${projectId} AND issuetype in (${typeListJql(types)}) AND updated >= -${window}m ORDER BY updated ASC`;
    let token = null;
    let changed = 0;
    for (let page = 0; page < MAX_SYNC_PAGES; page++) {
      const data = await searchPage(jql, indexFields(fields), token);
      if (data?.error) return { synced: false, reason: `jira: ${String(data.error).slice(0, 200)}` };
      try {
        changed += await db.upsertCaseRows(pageToRows(data.issues, projectId, fields, state.fields_signature));
      } catch (err) {
        if (err?.code === 'SECURITY_LEVEL') {
          await db.saveCaseIndexState(projectId, { status: 'error', last_error: err.message });
          return { synced: false, reason: 'security' };
        }
        throw err;
      }
      token = data.nextPageToken;
      if (data.isLast || !token) {
        await db.saveCaseIndexState(projectId, { last_sync_at: toSqlDateTime(syncStartedAt) });
        return { synced: true, changed };
      }
    }
    // Hundreds of changes at once (bulk edit): a rebuild is cheaper and surer than paging on.
    if (!state.rebuild_cursor) await requestRebuild(projectId);
    return { synced: false, reason: 'too-many-changes', changed };
  }

  /**
   * Answers one getTestCases call from the index.
   * Returns { result, source: 'sql' } or { fallback: reason } (then the caller reads from Jira).
   *
   * @param {Object} req
   * @param {string} req.projectId
   * @param {string[]} req.types - Issue types the Jira query would use.
   * @param {boolean} req.readerKnowsProjectTypes - The browser sent the project's types.
   * @param {string[]} req.fields - Jira fields the Jira query would ask for.
   * @param {string|null} req.token - Page token sent by the browser.
   * @param {number} req.pagesPerCall - 1..5 pages of 100 the browser accepts per call.
   */
  async function readCases({ projectId, types, readerKnowsProjectTypes, fields, token, pagesPerCall }) {
    if (!isNumericId(projectId)) return { fallback: 'project-key' };
    if (token && !isIndexToken(token)) return { fallback: 'jira-token' };
    const state = await db.getCaseIndexState(String(projectId));
    const signature = fieldsSignature(fields);
    // A continuation of an index listing keeps going from the index while its rows are served.
    const continuing = Boolean(token);
    if (continuing ? !(state?.status === 'ready' && state.fields_signature === signature) : !canReadFromIndex(state, signature)) {
      return { fallback: !state ? 'no-index' : state.fields_signature !== signature ? 'fields' : `state:${state.status}/${state.read_enabled}` };
    }
    const servedTypes = typesToServe(types, parseTypes(state.issue_types), readerKnowsProjectTypes);
    if (!servedTypes) return { fallback: 'types' };

    let syncInfo = 'none';
    if (!continuing && now() - (fromSqlDateTime(state.last_sync_at) || 0) > SYNC_MAX_AGE_MS) {
      try {
        const sync = await syncProject(state, fields);
        syncInfo = sync.synced ? `ok:${sync.changed}` : `skip:${sync.reason}`;
      } catch (err) {
        // A failed sync still serves the index (at most a few minutes behind); the next read retries.
        syncInfo = 'error';
        log.warn(`[caseIndex] sync failed project=${projectId}: ${err?.message || err}`);
      }
      // A sync that found a security level switched the project off: re-check before serving.
      if (syncInfo === 'skip:security') return { fallback: 'security' };
    }

    let after = null;
    if (continuing) {
      const pos = decodeCursor(token);
      if (!pos) return { fallback: 'bad-token' };
      after = { createdAt: toSqlDateTime(pos.createdMs), issueId: pos.issueId };
    }
    const limit = Math.min(5, Math.max(1, Number(pagesPerCall) || 1)) * 100;
    // One extra row tells whether there is a next page.
    const rows = await db.readCasePage(String(projectId), servedTypes, limit + 1, after);
    const hasMore = rows.length > limit;
    let cases = rows.slice(0, limit).map(rowToCase);
    // Same response-size guard as the Jira path: cut where the budget ends, the rest comes next.
    let size = JSON.stringify(cases).length;
    let cut = cases.length;
    while (size > RESPONSE_BUDGET_CHARS && cut > 1) {
      cut = Math.max(1, Math.floor(cut / 2));
      size = JSON.stringify(cases.slice(0, cut)).length;
    }
    const truncated = cut < cases.length;
    cases = cases.slice(0, cut);
    const lastRow = rows[cut - 1];
    const more = hasMore || truncated;
    const nextPageToken = more && lastRow ? encodeCursor(fromSqlDateTime(lastRow.created_at), lastRow.issue_id) : null;
    return {
      source: 'sql',
      sync: syncInfo,
      result: { issues: cases, nextPageToken, isLast: !nextPageToken }
    };
  }

  /** Jira's count of a project's cases vs SQL's; a difference schedules a rebuild. */
  async function checkProject(state) {
    const projectId = String(state.project_id);
    const types = parseTypes(state.issue_types);
    const jiraCount = await countIssues(`project = ${projectId} AND issuetype in (${typeListJql(types)})`);
    const sqlCount = await db.countActiveCases(projectId);
    const mismatch = jiraCount !== null && jiraCount !== sqlCount;
    // Jira's count is approximate and may lag a few seconds behind a change, so one difference is
    // only noted; the same difference an hour later schedules the rebuild.
    const seenBefore = String(state.last_error || '').startsWith('count-mismatch');
    await db.saveCaseIndexState(projectId, {
      last_check_at: toSqlDateTime(now()),
      case_count: sqlCount,
      last_error: mismatch ? `count-mismatch jira=${jiraCount} sql=${sqlCount}` : null
    });
    if (mismatch && seenBefore && !state.rebuild_cursor) {
      log.warn(`[caseIndex] count mismatch project=${projectId} jira=${jiraCount} sql=${sqlCount}: rebuild scheduled`);
      await requestRebuild(projectId);
      return { jiraCount, sqlCount, rebuild: true };
    }
    return { jiraCount, sqlCount, rebuild: false };
  }

  /**
   * Scheduled trigger (every 5 minutes): continues builds, and once an hour per ready project
   * syncs it and checks its count. Stays inside `budgetMs`.
   */
  async function runScheduled({ budgetMs = 240_000 } = {}) {
    const startedAt = now();
    const states = await db.listCaseIndexStates();
    const summary = [];
    for (const state of states) {
      if (now() - startedAt > budgetMs) break;
      const projectId = String(state.project_id);
      try {
        if (state.rebuild_cursor) {
          const left = budgetMs - (now() - startedAt);
          const step = await rebuildStep(projectId, { budgetMs: Math.min(left, 120_000), maxIssues: 3_000 });
          summary.push(`${projectId}:build+${step.written}${step.done ? ':done' : ''}${step.error ? ':error' : ''}`);
          continue;
        }
        if (state.status !== 'ready') continue;
        const lastCheck = fromSqlDateTime(state.last_check_at) || 0;
        if (now() - lastCheck < 55 * 60_000) continue;
        const fields = (await describeProject(projectId)).fields;
        if (fieldsSignature(fields) !== state.fields_signature) {
          // The project's configuration now asks for other fields: rebuild with them.
          await requestRebuild(projectId);
          summary.push(`${projectId}:fields-changed`);
          continue;
        }
        const sync = await syncProject(state, fields);
        if (!sync.synced) {
          summary.push(`${projectId}:sync=${sync.reason}`);
          continue;
        }
        // Counted only after a good sync, so both sides describe the same moment.
        const check = await checkProject(state);
        summary.push(`${projectId}:sync=${sync.changed}:jira=${check.jiraCount}:sql=${check.sqlCount}${check.rebuild ? ':rebuild' : ''}`);
      } catch (err) {
        summary.push(`${projectId}:error`);
        log.error(`[caseIndex] scheduled run failed project=${projectId}: ${err?.message || err}`);
      }
    }
    if (summary.length > 0) log.log(`[caseIndex] scheduled ${summary.join(' ')}`);
    return summary;
  }

  return {
    describeProject,
    requestRebuild,
    ensureIndexed,
    rebuildStep,
    syncProject,
    readCases,
    checkProject,
    runScheduled,
    ...createCaseIndexWrites({ db, now, log })
  };
}

/**
 * Write-through only (no Jira needed), so resolvers in other modules (configResolvers.js) can
 * tell the index about folder moves without the whole service.
 */
export function createCaseIndexWrites({ db = defaultDb, now = () => Date.now(), log = console } = {}) {
  /**
   * Write-through after Test Pulse changed something in Jira. Never throws: the change already
   * succeeded in Jira, and the index must not turn it into an error for the user. Two attempts;
   * if both fail, every project is rebuilt so the index cannot keep a wrong folder or a deleted case.
   */
  async function writeThrough(label, fn) {
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        await fn();
        return true;
      } catch (err) {
        log.warn(`[caseIndex] write-through ${label} attempt ${attempt} failed: ${err?.message || err}`);
      }
    }
    try {
      const states = await db.listCaseIndexStates();
      for (const state of states) {
        if (state.status === 'ready') await db.saveCaseIndexState(String(state.project_id), { status: 'building', rebuild_cursor: CURSOR_START, rebuild_started_at: toSqlDateTime(now()) });
      }
    } catch (_) { /* SQL is down: reads fail too and fall back to Jira */ }
    log.error(`[caseIndex] write-through ${label} failed twice: index reads switched off until rebuilt`);
    return false;
  }
  return {
    folderMoved: (issueIds, folderId) => writeThrough('folder', () => db.setCaseFolder(issueIds, folderId)),
    casesDeleted: (issueIds) => writeThrough('delete', () => db.markCasesDeleted(issueIds))
  };
}

/** Shared instance for resolvers that only write through. */
export const caseIndexWrites = createCaseIndexWrites();
