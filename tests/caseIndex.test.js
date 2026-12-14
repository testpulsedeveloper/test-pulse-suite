/**
 * Tests for the case index (v7.0.0): src/utils/caseIndexHelpers.js and src/caseIndexService.js.
 *
 * All data is made up (projects 10001/10002, cases "TC-n" with invented summaries).
 * The SQL layer is replaced by an in-memory fake that follows the same rules as the real
 * statements (soft deletes, rebuild vs sync upserts, newest-first pages with a cursor), and Jira
 * by a fake search over an in-memory list of issues.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  toSqlDateTime, fromSqlDateTime, fieldsSignature, encodeCursor, decodeCursor, isIndexToken,
  caseToRow, rowToCase, buildUpsertStatement, chunkRowsByBytes, syncWindowMinutes, canReadFromIndex
} from '../src/utils/caseIndexHelpers.js';
import { createCaseIndexService, createCaseIndexWrites, typesToServe, issueToCase } from '../src/caseIndexService.js';
import { getTestCaseJqlFields } from '../src/utils/customFieldConfig.js';

// ---------------------------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------------------------

test('SQL datetimes round-trip in UTC with milliseconds', () => {
  const ms = Date.UTC(2026, 11, 12, 6, 30, 15, 123);
  assert.equal(toSqlDateTime(ms), '2026-12-12 06:30:15.123');
  assert.equal(fromSqlDateTime(toSqlDateTime(ms)), ms);
  assert.equal(toSqlDateTime('2026-12-12T00:30:15.123-0600'), '2026-12-12 06:30:15.123');
  assert.equal(toSqlDateTime('not a date'), null);
});

test('the fields signature ignores order and duplicates, but not a different field', () => {
  assert.equal(fieldsSignature(['summary', 'status']), fieldsSignature(['status', 'summary', 'status']));
  assert.notEqual(fieldsSignature(['summary', 'status']), fieldsSignature(['summary', 'status', 'labels']));
});

test('index page tokens round-trip and are never confused with Jira tokens', () => {
  const token = encodeCursor(1765500000000, '10077');
  assert.ok(isIndexToken(token));
  assert.deepEqual(decodeCursor(token), { createdMs: 1765500000000, issueId: '10077' });
  assert.equal(isIndexToken('CAEaAggD'), false);
  assert.equal(decodeCursor('CAEaAggD'), null);
  assert.equal(decodeCursor('sql:%%%broken'), null);
});

test('a case survives the trip to a SQL row and back unchanged', () => {
  const caseObj = {
    id: '10050', key: 'TC-50', summary: 'Validar alta de cliente inventado', status: 'Ready',
    created: '2026-11-03T10:15:00.000-0600', folderId: 'f-9',
    rawFields: { summary: 'Validar alta de cliente inventado', labels: ['demo'], issuetype: { name: 'Test Case' } }
  };
  const issue = { fields: { updated: '2026-12-01T08:00:00.000-0600', issuetype: { name: 'Test Case' } } };
  const row = caseToRow(caseObj, issue, '10001', 'sig', Date.UTC(2026, 11, 8));
  assert.equal(row.issue_type, 'Test Case');
  assert.equal(row.created_at, '2026-11-03 16:15:00.000');
  assert.equal(row.jira_updated_at, '2026-12-01 14:00:00.000');
  assert.deepEqual(rowToCase(row), caseObj);
});

test('sync upserts never go backwards and leave folders alone; rebuilds overwrite everything', () => {
  const rows = [{ issue_id: '1' }, { issue_id: '2' }];
  const sync = buildUpsertStatement(rows);
  assert.equal(sync.params.length, 24);
  assert.match(sync.query, /summary = IF\(VALUES\(jira_updated_at\) >= jira_updated_at/);
  assert.doesNotMatch(sync.query, /folder_id = /);
  assert.match(sync.query, /deleted_at = IF\(VALUES\(jira_updated_at\) >= jira_updated_at, NULL, deleted_at\)/);
  // The stored update time is replaced last, so every IF() above compares with the old value.
  assert.match(sync.query, /jira_updated_at = GREATEST\(jira_updated_at, VALUES\(jira_updated_at\)\)$/);
  const rebuild = buildUpsertStatement(rows, { rebuild: true });
  assert.match(rebuild.query, /folder_id = VALUES\(folder_id\), deleted_at = NULL/);
  assert.equal(buildUpsertStatement([]), null);
});

test('rows are split so no INSERT passes the byte budget', () => {
  const rows = Array.from({ length: 10 }, (_, i) => ({ issue_id: String(i), raw_fields: 'x'.repeat(300) }));
  const chunks = chunkRowsByBytes(rows, 1000);
  assert.ok(chunks.length > 1);
  assert.equal(chunks.flat().length, 10);
  for (const chunk of chunks) assert.ok(JSON.stringify(chunk).length < 1000 + 400);
});

test('the sync window covers the time since the last sync plus a safety margin', () => {
  const now = Date.UTC(2026, 11, 12, 12, 0, 0);
  assert.equal(syncWindowMinutes(now - 30_000, now), 3);
  assert.equal(syncWindowMinutes(now - 10 * 60_000, now), 12);
  assert.equal(syncWindowMinutes(null, now), null);
});

test('the index is only read when switched on, ready and built with the same fields', () => {
  const state = { read_enabled: 1, status: 'ready', fields_signature: 'abc' };
  assert.equal(canReadFromIndex(state, 'abc'), true);
  // v7.8.0: no per-project switch any more — a READY index is served even with read_enabled 0.
  assert.equal(canReadFromIndex({ ...state, read_enabled: 0 }, 'abc'), true);
  assert.equal(canReadFromIndex({ ...state, status: 'building' }, 'abc'), false);
  assert.equal(canReadFromIndex(state, 'other'), false);
  assert.equal(canReadFromIndex(null, 'abc'), false);
});

test('types: a reader that knows the project types must be fully covered by the index', () => {
  assert.deepEqual(typesToServe(['test case'], ['Test Case'], true), ['Test Case']);
  assert.equal(typesToServe(['Test Case', 'Prueba'], ['Test Case'], true), null);
  // Without the project's types the reader lists every candidate; only the real ones are served.
  assert.deepEqual(typesToServe(['Test Case', 'Caso de prueba', 'Test'], ['Test Case'], false), ['Test Case']);
  assert.equal(typesToServe(['Prueba'], ['Test Case'], false), null);
});

test('fields the index reads for itself never reach the browser', () => {
  const issue = { id: '1', key: 'TC-1', fields: { summary: 'S', updated: '2026-12-01T00:00:00.000Z', security: null, created: '2026-11-01T00:00:00.000Z' } };
  const out = issueToCase(issue, ['summary', 'created']);
  assert.equal('updated' in out.rawFields, false);
  assert.equal('security' in out.rawFields, false);
  assert.equal(issueToCase(issue, ['summary', 'updated']).rawFields.updated, '2026-12-01T00:00:00.000Z');
});

// ---------------------------------------------------------------------------------------------
// Service with fakes
// ---------------------------------------------------------------------------------------------

/** In-memory stand-in for src/sql/caseIndex.js. */
function fakeDb() {
  const states = new Map();
  const rows = new Map();
  return {
    rows,
    states,
    async getCaseIndexState(id) { return states.get(String(id)) || null; },
    async listCaseIndexStates() { return [...states.values()]; },
    async saveCaseIndexState(id, patch) {
      const current = states.get(String(id)) || { project_id: String(id), status: 'off', read_enabled: 0 };
      states.set(String(id), { ...current, ...patch });
    },
    async upsertCaseRows(list, { rebuild = false } = {}) {
      for (const row of list) {
        const old = rows.get(row.issue_id);
        if (!old) { rows.set(row.issue_id, { ...row, deleted_at: null }); continue; }
        if (rebuild) { rows.set(row.issue_id, { ...old, ...row, deleted_at: null }); continue; }
        const newer = row.jira_updated_at >= old.jira_updated_at;
        rows.set(row.issue_id, newer
          ? { ...old, ...row, folder_id: old.folder_id, deleted_at: null }
          : { ...old, indexed_at: row.indexed_at });
      }
      return list.length;
    },
    async setCaseFolder(ids, folderId) { for (const id of ids) if (rows.has(String(id))) rows.get(String(id)).folder_id = folderId; },
    async markCasesDeleted(ids) {
      const set = new Set(ids.map(String));
      for (const row of rows.values()) if (set.has(row.issue_id) || set.has(row.issue_key)) row.deleted_at = 'now';
    },
    async markUntouchedDeleted(projectId, startedAt) {
      for (const row of rows.values()) if (row.project_id === String(projectId) && !row.deleted_at && row.indexed_at < startedAt) row.deleted_at = 'now';
    },
    async countActiveCases(projectId) { return [...rows.values()].filter((r) => r.project_id === String(projectId) && !r.deleted_at).length; },
    async readCasePage(projectId, types, limit, after) {
      return [...rows.values()]
        .filter((r) => r.project_id === String(projectId) && !r.deleted_at && types.includes(r.issue_type))
        .filter((r) => !after || r.created_at < after.createdAt || (r.created_at === after.createdAt && r.issue_id < after.issueId))
        .sort((a, b) => (a.created_at === b.created_at ? (a.issue_id < b.issue_id ? 1 : -1) : (a.created_at < b.created_at ? 1 : -1)))
        .slice(0, limit);
    }
  };
}

const CONFIG = { testCaseType: 'Test Case' };
const READER_FIELDS = getTestCaseJqlFields(CONFIG, {});

/** Made-up Jira: issues of project 10001 and a search that understands the index's JQL. */
function fakeJira(count) {
  const t0 = Date.UTC(2026, 10, 1);
  const issues = Array.from({ length: count }, (_, i) => ({
    id: String(10000 + i),
    key: `TC-${i + 1}`,
    fields: {
      summary: `Caso inventado ${i + 1}`,
      status: { name: 'Ready' },
      created: new Date(t0 + i * 3_600_000).toISOString(),
      updated: new Date(t0 + i * 3_600_000).toISOString(),
      issuetype: { name: 'Test Case' },
      security: null
    },
    properties: {}
  }));
  const calls = [];
  async function searchPage(jql, fields, token) {
    calls.push(jql);
    const afterId = /id > (\d+)/.exec(jql)?.[1];
    const window = /updated >= -(\d+)m/.exec(jql)?.[1];
    let list = issues.filter((i) => !i.deleted);
    if (afterId) list = list.filter((i) => Number(i.id) > Number(afterId));
    if (window) list = list.filter((i) => Date.parse(i.fields.updated) >= jira.now - Number(window) * 60_000);
    const start = token ? Number(token) : 0;
    const page = list.slice(start, start + 100);
    const next = start + 100 < list.length ? String(start + 100) : null;
    return { issues: page, nextPageToken: next, isLast: !next };
  }
  const jira = {
    issues,
    calls,
    now: Date.UTC(2026, 11, 12, 6, 0, 0),
    searchPage,
    countIssues: async () => issues.filter((i) => !i.deleted).length,
    loadProject: async () => ({ id: '10001', key: 'DEMO', issueTypes: [{ id: '1', name: 'Test Case' }, { id: '2', name: 'Story' }], config: CONFIG })
  };
  return jira;
}

function setup(count = 250) {
  const db = fakeDb();
  const jira = fakeJira(count);
  const silent = { log() {}, warn() {}, error() {} };
  const service = createCaseIndexService({
    searchPage: jira.searchPage, countIssues: jira.countIssues, loadProject: jira.loadProject,
    db, now: () => jira.now, log: silent
  });
  return { db, jira, service };
}

async function buildFully(service, jira) {
  await service.requestRebuild('10001');
  for (let i = 0; i < 20; i++) {
    const step = await service.rebuildStep('10001', { budgetMs: 1e9, maxIssues: 100 });
    jira.now += 1000;
    if (step.done) return step;
  }
  throw new Error('build did not finish');
}

const readAll = async (service, req) => {
  const all = [];
  let token = null;
  for (let i = 0; i < 50; i++) {
    const out = await service.readCases({ projectId: '10001', types: ['Test Case'], readerKnowsProjectTypes: true, fields: READER_FIELDS, token, pagesPerCall: 1, ...req });
    if (!out.result) return out;
    all.push(...out.result.issues);
    token = out.result.nextPageToken;
    if (!token) break;
  }
  return { cases: all };
};

test('a build runs in resumable steps and ends ready, serving reads right away (v7.8.0)', async () => {
  const { db, jira, service } = setup(250);
  await service.requestRebuild('10001');
  const first = await service.rebuildStep('10001', { budgetMs: 1e9, maxIssues: 100 });
  assert.equal(first.done, false);
  assert.equal(first.written, 100);
  assert.equal(db.states.get('10001').rebuild_cursor, '10099');
  const done = await buildFully(service, jira);
  assert.equal(done.done, true);
  const state = db.states.get('10001');
  assert.equal(state.status, 'ready');
  assert.equal(state.case_count, 250);
  assert.equal(state.rebuild_cursor, null);
  const out = await service.readCases({ projectId: '10001', types: ['Test Case'], readerKnowsProjectTypes: true, fields: READER_FIELDS, token: null, pagesPerCall: 5 });
  assert.equal(out.fallback, undefined);
  assert.equal(out.source, 'sql');
});

test('ensureIndexed enrolls a new project once and schedules its first build (v7.8.0)', async () => {
  const { db, jira, service } = setup(120);
  const first = await service.ensureIndexed('10001');
  assert.equal(first.enrolled, true);
  assert.equal(db.states.get('10001').status, 'building');
  assert.ok(db.states.get('10001').rebuild_cursor);
  // A second visit does not restart the build.
  const cursorBefore = db.states.get('10001').rebuild_cursor;
  await service.rebuildStep('10001', { budgetMs: 1e9, maxIssues: 100 });
  const second = await service.ensureIndexed('10001');
  assert.deepEqual(second, { enrolled: false, reason: 'exists' });
  assert.notEqual(db.states.get('10001').rebuild_cursor, cursorBefore);
  // The scheduled trigger finishes it and reads come from SQL with no switch.
  await service.runScheduled({ budgetMs: 1e9 });
  jira.now += 1000;
  assert.equal(db.states.get('10001').status, 'ready');
  const out = await service.readCases({ projectId: '10001', types: ['Test Case'], readerKnowsProjectTypes: true, fields: READER_FIELDS, token: null, pagesPerCall: 5 });
  assert.equal(out.source, 'sql');
});

test('ensureIndexed ignores project keys and never throws', async () => {
  const { db, service } = setup(10);
  assert.deepEqual(await service.ensureIndexed('CUQ'), { enrolled: false, reason: 'project-key' });
  db.getCaseIndexState = async () => { throw new Error('SQL caído'); };
  assert.deepEqual(await service.ensureIndexed('10001'), { enrolled: false, reason: 'error' });
});

test('reading from the index returns every case once, newest first, in pages', async () => {
  const { db, jira, service } = setup(250);
  await buildFully(service, jira);
  await db.saveCaseIndexState('10001', { read_enabled: 1 });
  const { cases } = await readAll(service, {});
  assert.equal(cases.length, 250);
  assert.equal(new Set(cases.map((c) => c.id)).size, 250);
  assert.equal(cases[0].key, 'TC-250');
  assert.equal(cases[249].key, 'TC-1');
});

test('the index never answers for other fields, other types, or a Jira page token', async () => {
  const { db, jira, service } = setup(20);
  await buildFully(service, jira);
  await db.saveCaseIndexState('10001', { read_enabled: 1 });
  const base = { projectId: '10001', types: ['Test Case'], readerKnowsProjectTypes: true, fields: READER_FIELDS, token: null, pagesPerCall: 1 };
  assert.equal((await service.readCases({ ...base, fields: [...READER_FIELDS, 'customfield_99999'] })).fallback, 'fields');
  assert.equal((await service.readCases({ ...base, types: ['Test Case', 'Story'] })).fallback, 'types');
  assert.equal((await service.readCases({ ...base, token: 'CAEaAggD' })).fallback, 'jira-token');
  assert.equal((await service.readCases({ ...base, projectId: 'DEMO' })).fallback, 'project-key');
});

test('a first-page read syncs what changed in Jira since the last sync', async () => {
  const { db, jira, service } = setup(30);
  await buildFully(service, jira);
  await db.saveCaseIndexState('10001', { read_enabled: 1 });
  jira.now += 5 * 60_000;
  jira.issues[3].fields.summary = 'Resumen editado en Jira';
  jira.issues[3].fields.updated = new Date(jira.now - 60_000).toISOString();
  const out = await service.readCases({ projectId: '10001', types: ['Test Case'], readerKnowsProjectTypes: true, fields: READER_FIELDS, token: null, pagesPerCall: 5 });
  assert.equal(out.sync, 'ok:1');
  assert.equal(out.result.issues.find((c) => c.key === 'TC-4').summary, 'Resumen editado en Jira');
  // A second read within the minute does not ask Jira again.
  const before = jira.calls.length;
  await service.readCases({ projectId: '10001', types: ['Test Case'], readerKnowsProjectTypes: true, fields: READER_FIELDS, token: null, pagesPerCall: 5 });
  assert.equal(jira.calls.length, before);
});

test('a sync keeps the folder written through by Test Pulse', async () => {
  const { db, jira, service } = setup(5);
  await buildFully(service, jira);
  await service.folderMoved(['10002'], 'folder-x');
  jira.now += 2 * 60_000;
  jira.issues[2].fields.updated = new Date(jira.now - 30_000).toISOString();
  await service.syncProject(db.states.get('10001'), READER_FIELDS);
  assert.equal(db.rows.get('10002').folder_id, 'folder-x');
});

test('deleted cases leave the index, and a rebuild marks cases gone from Jira', async () => {
  const { db, jira, service } = setup(10);
  await buildFully(service, jira);
  jira.issues[0].deleted = true; // deleted through Test Pulse: gone from Jira…
  await service.casesDeleted(['TC-1']); // …and written through to the index
  assert.equal(await db.countActiveCases('10001'), 9);
  jira.issues[5].deleted = true; // deleted directly in Jira
  jira.now += 60_000;
  await buildFully(service, jira);
  assert.equal(await db.countActiveCases('10001'), 8);
});

test('the hourly check rebuilds only when the count differs twice in a row', async () => {
  const { db, jira, service } = setup(10);
  await buildFully(service, jira);
  jira.issues[0].deleted = true;
  const first = await service.checkProject(db.states.get('10001'));
  assert.equal(first.rebuild, false);
  assert.match(db.states.get('10001').last_error, /^count-mismatch/);
  const second = await service.checkProject(db.states.get('10001'));
  assert.equal(second.rebuild, true);
  assert.equal(db.states.get('10001').rebuild_cursor, 'start');
});

test('a case under a security level stops the project from being served', async () => {
  const { db, jira, service } = setup(10);
  jira.issues[4].fields.security = { id: '1', name: 'Restringido' };
  await service.requestRebuild('10001');
  const step = await service.rebuildStep('10001', { budgetMs: 1e9, maxIssues: 1000 });
  assert.match(step.error, /SECURITY_LEVEL/);
  assert.equal(db.states.get('10001').status, 'error');
});

test('a write-through that fails twice switches index reads off for a rebuild', async () => {
  const db = fakeDb();
  await db.saveCaseIndexState('10001', { status: 'ready', read_enabled: 1 });
  db.setCaseFolder = async () => { throw new Error('sql down'); };
  const writes = createCaseIndexWrites({ db, log: { warn() {}, error() {} } });
  assert.equal(await writes.folderMoved(['1'], 'f'), false);
  assert.equal(db.states.get('10001').status, 'building');
  assert.equal(db.states.get('10001').rebuild_cursor, 'start');
});
