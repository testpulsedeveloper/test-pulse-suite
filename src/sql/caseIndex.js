/**
 * @file caseIndex.js
 * @description Forge SQL access for the case index (Test Pulse 7.0.0).
 *
 * Two tables (migrations v004 / v005 in executionIndexSchema.js):
 *   - `test_cases`: one row per test case, in the same shape getTestCases returns;
 *   - `case_index_state`: one row per project: build status, read switch, fingerprint, counters.
 *
 * IMPORTANT: Jira is the source of truth. This is an index: it can be emptied and rebuilt at
 * any time, and every reader falls back to Jira when the index of a project is not healthy.
 * Every value goes through bound parameters (`?`), never string concatenation.
 */
import { sql } from '@forge/sql';
import { buildUpsertStatement, chunkRowsByBytes, toSqlDateTime } from '../utils/caseIndexHelpers.js';

const rowsOf = (result) => (Array.isArray(result?.rows) ? result.rows : []);

/** Runs a parameterized statement and returns its rows. */
async function run(query, params = []) {
  const statement = sql.prepare(query);
  if (params.length > 0) statement.bindParams(...params);
  return rowsOf(await statement.execute());
}

/** State of one project, or null if it was never indexed. */
export async function getCaseIndexState(projectId) {
  const rows = await run('SELECT * FROM case_index_state WHERE project_id = ?', [String(projectId)]);
  return rows[0] || null;
}

/** State of every project that has an index row. */
export async function listCaseIndexStates() {
  return run('SELECT * FROM case_index_state ORDER BY project_id');
}

const STATE_COLUMNS = new Set(['status', 'read_enabled', 'fields_signature', 'issue_types', 'rebuild_cursor',
  'rebuild_started_at', 'case_count', 'last_rebuild_at', 'last_sync_at', 'last_check_at', 'last_error']);

/**
 * Creates or updates a project's state. Only known columns are written (the column names come
 * from the fixed list above, never from the caller).
 */
export async function saveCaseIndexState(projectId, patch) {
  const entries = Object.entries(patch || {}).filter(([col]) => STATE_COLUMNS.has(col));
  if (entries.length === 0) return;
  const cols = entries.map(([col]) => col);
  const values = entries.map(([, value]) => (value === undefined ? null : value));
  const insertCols = ['project_id', ...cols];
  // A brand-new row needs a status; the update leaves it alone unless the patch sets it.
  if (!cols.includes('status')) {
    insertCols.push('status');
    values.push('off');
  }
  const query = `INSERT INTO case_index_state (${insertCols.join(', ')}) VALUES (${insertCols.map(() => '?').join(', ')}) ` +
    `ON DUPLICATE KEY UPDATE ${cols.map((col) => `${col} = VALUES(${col})`).join(', ')}`;
  await run(query, [String(projectId), ...values]);
}

/** Writes rows from Jira. `rebuild: true` overwrites everything (see buildUpsertStatement). */
export async function upsertCaseRows(rows, { rebuild = false } = {}) {
  let written = 0;
  for (const chunk of chunkRowsByBytes(rows)) {
    const statement = buildUpsertStatement(chunk, { rebuild });
    if (!statement) continue;
    await run(statement.query, statement.params);
    written += chunk.length;
  }
  return written;
}

/** Write-through of a folder move made in Test Pulse (the folder is an issue property). */
export async function setCaseFolder(issueIds, folderId) {
  const ids = [...new Set((issueIds || []).map(String).filter(Boolean))];
  for (let i = 0; i < ids.length; i += 200) {
    const part = ids.slice(i, i + 200);
    await run(`UPDATE test_cases SET folder_id = ?, indexed_at = ? WHERE issue_id IN (${part.map(() => '?').join(', ')})`,
      [folderId ? String(folderId) : null, toSqlDateTime(Date.now()), ...part]);
  }
}

/** Write-through of a deletion made in Test Pulse. */
export async function markCasesDeleted(issueIds) {
  const ids = [...new Set((issueIds || []).map(String).filter(Boolean))];
  const now = toSqlDateTime(Date.now());
  for (let i = 0; i < ids.length; i += 200) {
    const part = ids.slice(i, i + 200);
    await run(`UPDATE test_cases SET deleted_at = ? WHERE deleted_at IS NULL AND (issue_id IN (${part.map(() => '?').join(', ')}) OR issue_key IN (${part.map(() => '?').join(', ')}))`,
      [now, ...part, ...part]);
  }
}

/**
 * After a full rebuild, every row of the project that the rebuild did not touch is gone from
 * Jira (deleted, moved to another project or changed to another type): mark it deleted.
 */
export async function markUntouchedDeleted(projectId, rebuildStartedAt) {
  await run('UPDATE test_cases SET deleted_at = ? WHERE project_id = ? AND deleted_at IS NULL AND indexed_at < ?',
    [toSqlDateTime(Date.now()), String(projectId), rebuildStartedAt]);
}

/** Cases of a project that are not deleted. */
export async function countActiveCases(projectId) {
  const rows = await run('SELECT COUNT(*) AS total FROM test_cases WHERE project_id = ? AND deleted_at IS NULL', [String(projectId)]);
  return Number(rows[0]?.total || 0);
}

/**
 * One page of a project's repository, most recent first (the order of getTestCases).
 * `after` = position of the last case of the previous page ({ createdAt, issueId }).
 */
export async function readCasePage(projectId, issueTypes, limit, after = null) {
  const types = (issueTypes || []).map(String).filter(Boolean);
  if (types.length === 0) return [];
  const params = [String(projectId), ...types];
  let where = `project_id = ? AND deleted_at IS NULL AND issue_type IN (${types.map(() => '?').join(', ')})`;
  if (after) {
    where += ' AND (created_at < ? OR (created_at = ? AND issue_id < ?))';
    params.push(after.createdAt, after.createdAt, after.issueId);
  }
  // v7.7.1: the page size goes into the SQL text as a validated integer (1..1000). A bound
  // `LIMIT ?` failed in production with "Unknown SQL execution error" (the driver can send the
  // number as a non-integer type, which TiDB rejects in LIMIT). This is the ONE exception to
  // "every value is a bound parameter": it is a clamped integer, never user text.
  const pageSize = Math.max(1, Math.min(1000, Math.trunc(Number(limit)) || 100));
  // v7.7.1: two steps to keep the query memory small. First only the ids of the page, sorted
  // (narrow rows, served by idx_project_list); then the full rows of just those ids. Sorting
  // thousands of full rows (raw_fields JSON ≈ 2 KB each) can exceed Forge SQL's per-query
  // memory limit.
  const idRows = await run(`SELECT issue_id FROM test_cases WHERE ${where} ORDER BY created_at DESC, issue_id DESC LIMIT ${pageSize}`, params);
  const ids = idRows.map((r) => String(r.issue_id)).filter(Boolean);
  if (ids.length === 0) return [];
  const rows = await run(`SELECT * FROM test_cases WHERE issue_id IN (${ids.map(() => '?').join(', ')})`, ids);
  // Put the full rows back in the order of the first query (IN does not keep it).
  const byId = new Map(rows.map((r) => [String(r.issue_id), r]));
  return ids.map((id) => byId.get(id)).filter(Boolean);
}
